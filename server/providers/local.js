// A language model server on this PC: llama.cpp's llama-server, Ollama, LM Studio, vLLM or anything
// else that answers the chat completions API (/v1/chat/completions, /v1/models).
//   - Only this PC: the address must be 127.0.0.1, localhost or [::1].
//   - The answer is held to the output's JSON schema (strict) and thinking is off unless asked for.
//   - Before every call the model list is read: a model the server has not loaded is not called (a
//     router would load it, and the PC may not have room), unless checkLoaded is off.
//   - Errors: server down, 502/503, model missing or not loaded -> infra; timeout, 504 and other 5xx,
//     an answer that is not JSON or was cut off -> transient; other 4xx (a request the server refuses,
//     such as too long a prompt) -> permanent.
import http from 'node:http';
import https from 'node:https';
import { ProviderError } from './error.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const MODELS_TIMEOUT = 15_000;

/** The server's base address without a trailing /v1, or null when it is not on this PC. */
export function localBase(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK.has(u.hostname) || u.username || u.password || u.search || u.hash) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}

/**
 * One request with node:http, not fetch: fetch gives up waiting for the response headers after five
 * minutes, and a server that answers a long summary in one piece sends its headers only at the end.
 * Here the only limit is timeoutMs (the method's time limit per call), and signal.
 * Resolves to { status, text }. Rejects with a ProviderError: timeout or stop -> transient, no
 * connection or a dropped one -> infra.
 */
function request(url, { method = 'GET', body, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(v); };
    const req = lib.request(url, { method, agent: false, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => finish(resolve, { status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', (e) => finish(reject, new ProviderError('infra', 'unavailable', e.code || e.message)));
    });
    const stop = (why) => { finish(reject, new ProviderError('transient', 'timeout', why)); req.destroy(); };
    const onAbort = () => stop('stopped');
    const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    req.on('error', (e) => finish(reject, new ProviderError('infra', 'unavailable', e.code || e.message)));
    req.end(data);
  });
}

function statusError(status, body) {
  const msg = String(body || '').slice(0, 300);
  if ([404, 502, 503].includes(status)) return new ProviderError('infra', 'unavailable', `HTTP ${status} ${msg}`);
  if (status === 504 || status === 408) return new ProviderError('transient', 'timeout', `HTTP ${status}`);
  if (status === 429 || status >= 500) return new ProviderError('transient', 'server_error', `HTTP ${status} ${msg}`);
  return new ProviderError('permanent', 'refused', `HTTP ${status} ${msg}`);
}

/** The context each request gets, from llama-server's router arguments: ctx-size / parallel. */
function slotContext(m) {
  const args = Array.isArray(m?.status?.args) ? m.status.args : [];
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? Number(args[i + 1]) : NaN; };
  const ctx = at('--ctx-size');
  const par = at('--parallel');
  if (Number.isFinite(ctx) && ctx > 0) return Math.floor(ctx / (Number.isFinite(par) && par > 0 ? par : 1));
  return Number.isFinite(m?.context_length) ? m.context_length : null;
}

/**
 * connection: { baseUrl, checkLoaded = true, jsonSchema = true }; model, thinking ('on' | 'off') come
 * from the summary method.
 */
export function createLocal(connection, { model = '', effort = '' } = {}) {
  const base = localBase(connection.baseUrl);
  const checkLoaded = connection.checkLoaded !== false;
  const strict = connection.jsonSchema !== false;

  async function models() {
    if (!base) throw new ProviderError('permanent', 'address');
    let res;
    try { res = await request(`${base}/v1/models`, { timeoutMs: MODELS_TIMEOUT }); } catch (e) {
      // A server too busy to list its models within the limit is as good as not there for now.
      throw e.code === 'timeout' ? new ProviderError('infra', 'unavailable', e.message) : e;
    }
    if (res.status !== 200) throw statusError(res.status, res.text);
    let data;
    try { data = JSON.parse(res.text).data; } catch { throw new ProviderError('infra', 'unavailable', 'the model list is not JSON'); }
    return (Array.isArray(data) ? data : []).map((m) => ({
      id: String(m.id),
      aliases: Array.isArray(m.aliases) ? m.aliases.map(String) : [],
      // A server without load states (one model) serves what it lists.
      loaded: !m.status?.value || m.status.value === 'loaded',
      context: slotContext(m),
    }));
  }

  async function check() {
    if (!base) throw new ProviderError('permanent', 'address');
    const list = await models();
    if (!checkLoaded) return;
    const m = list.find((x) => x.id === model || x.aliases.includes(model));
    if (!m) throw new ProviderError('infra', 'model_missing', `no model "${model}" on the server`);
    if (!m.loaded) throw new ProviderError('infra', 'model_unloaded', `"${model}" is not loaded`);
  }

  async function call({ system, user, schema, maxTokens, timeoutMs, signal }) {
    // Checked again right before the call: the model may have been unloaded since the last unit.
    await check();
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: strict ? user : `${user}\n\nAnswer with JSON only, in this schema:\n${JSON.stringify(schema)}` }],
      temperature: 0.3,
      top_p: 0.9,
      stream: false,
      chat_template_kwargs: { enable_thinking: effort === 'on' },
      ...(maxTokens && { max_tokens: maxTokens }),
      response_format: strict ? { type: 'json_schema', json_schema: { name: 'notes', schema, strict: true } } : { type: 'json_object' },
    };
    const res = await request(`${base}/v1/chat/completions`, { method: 'POST', body, timeoutMs, signal });
    const raw = res.text;
    if (res.status !== 200) throw statusError(res.status, raw);
    let out;
    try { out = JSON.parse(raw); } catch { throw Object.assign(new ProviderError('transient', 'server_error', 'the answer is not JSON'), { raw }); }
    const choice = out.choices?.[0];
    const content = choice?.message?.content ?? '';
    const answerModel = String(out.model || model);
    if (choice?.finish_reason === 'length') throw Object.assign(new ProviderError('transient', 'cut_off'), { raw: content, model: answerModel });
    let json;
    try { json = JSON.parse(content); } catch { throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: content, model: answerModel }); }
    return { json, raw: content, model: answerModel, usage: { input: out.usage?.prompt_tokens ?? null, output: out.usage?.completion_tokens ?? null } };
  }

  return { kind: 'local', usesLocalMemory: true, check, models, countTokens: async () => null, call };
}
