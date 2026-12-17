// A local LLM: any server that answers the OpenAI chat completions API (llama.cpp's llama-server, LM Studio,
// Ollama, vLLM, or a proxy in front of one). The connection holds only its base URL, such as
// http://127.0.0.1:8080/v1; the app sends POST <baseUrl>/chat/completions and lists GET <baseUrl>/models.
//   - The app writes the whole request itself: the step skill's instructions as the system message, the skills it
//     uses and the step's prompt as the user message (prompt.js), then the answer's schema.
//   - The schema also goes to the server as response_format (json_schema), so a server that can hold an answer to
//     one can't write broken JSON in a long answer. A server that refuses it gets the call again without, and is not
//     sent one again while the app runs.
//   - Every call keeps a record: one JSONL file per call in the records folder (by default the workspace's runs/), the docket
//     apps' common first line (with what was asked), then the server's answer. The app never removes them.
//   - Errors: no server set, no answer, 404/502/503 -> infra (wait); a timeout, 504, 429 and other 5xx, an answer
//     without JSON or cut off -> transient; other 4xx (a request the server refuses, such as too long a prompt) -> permanent.
//   - A server on this PC's loopback runs its model here, so the memory check applies to it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './error.js';
import { DATA_DIR } from '../paths.js';

/** Whether a base URL is one the settings take: http(s) and nothing else. */
export const isServerUrl = (v) => { try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; } };

/** Whether the server is on this PC's loopback, where its model takes this PC's memory. */
export function onLoopback(baseUrl) {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname); } catch { return false; }
}

/** The records folder: the one in the settings (a leading ~ is the home folder), or fallback (<data>/runs). */
export function localRunsDir(set = '', fallback = path.join(DATA_DIR, 'runs')) {
  const s = String(set || '').trim();
  if (!s) return fallback;
  return path.resolve(/^~(?=$|[\\/])/.test(s) ? path.join(os.homedir(), s.slice(1)) : s);
}

/**
 * The first line of a run record, the same in every docket app: { type: 'docket-run', v: 1, app, agent, skills,
 * model, prompt, startedAt }, with anything only this app records in meta. skill: the step skill the call is
 * written with ({ name, uses }), listed first, then the skills it uses.
 */
export const runHeader = ({ agent, skill, model, prompt, meta, now = new Date() }) => ({
  type: 'docket-run', v: 1, app: 'docket-notebooks', agent, skills: skill ? [skill.name, ...(skill.uses || []).map((u) => u.name)] : [], model, prompt, startedAt: now.toISOString(),
  ...(meta && { meta }),
});

/** A new record's file name: when it started, then a few random characters. */
const recordName = (now = new Date()) => `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}.jsonl`;

/**
 * The first JSON object in a text: the whole text, a fenced block, or the span from the first { to the last }.
 * A model whose server doesn't keep its thinking apart writes it before the answer, up to </think>: only what
 * follows the last one is read, as a draft of the answer in the thinking would spoil the span.
 */
export function jsonIn(text) {
  const all = String(text || '');
  const end = all.lastIndexOf('</think>');
  const t = end < 0 ? all : all.slice(end + '</think>'.length);
  const tries = [t, /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1], t.includes('{') ? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1) : null];
  for (const s of tries) {
    if (!s) continue;
    try {
      const v = JSON.parse(s.trim());
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* next */ }
  }
  return null;
}

/** What follows the request in the user message: the answer's schema. */
export const askFor = (user, schema) => `${user}\n\nAnswer with one JSON object and nothing else. It must follow this JSON schema:\n${JSON.stringify(schema)}`;

/**
 * One request with node:http, not fetch: fetch gives up waiting for the response headers after five minutes, and a
 * server that answers a long summary in one piece sends its headers only at the end. Here the only limit is
 * timeoutMs, and signal. Resolves to { status, text }; a timeout or a stop rejects as transient, no connection or a
 * dropped one as infra.
 */
function request(url, { method = 'GET', body, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(v); };
    let req;
    try {
      req = lib.request(url, { method, agent: false, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => finish(resolve, { status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
        res.on('error', (e) => finish(reject, new ProviderError('infra', 'server_unreachable', e.code || e.message)));
      });
    } catch (e) {
      return reject(new ProviderError('infra', 'server_unreachable', e.code || e.message));
    }
    const stop = (why) => { finish(reject, new ProviderError('transient', 'timeout', why)); req.destroy(); };
    const onAbort = () => stop('stopped');
    const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    req.on('error', (e) => finish(reject, new ProviderError('infra', 'server_unreachable', e.code || e.message)));
    req.end(data);
  });
}

function statusError(status, body) {
  const msg = String(body || '').slice(0, 300);
  if ([404, 502, 503].includes(status)) return new ProviderError('infra', 'server_unreachable', `HTTP ${status} ${msg}`);
  if (status === 504 || status === 408) return new ProviderError('transient', 'timeout', `HTTP ${status}`);
  if (status === 429 || status >= 500) return new ProviderError('transient', 'server_error', `HTTP ${status} ${msg}`);
  return new ProviderError('permanent', 'refused', `HTTP ${status} ${msg}`);
}

/** An error that says the server can't take the schema (response_format), rather than that the call failed. */
const SCHEMA_REFUSED = /response_format|json_schema|grammar/i;
const refused = new Set(); // `baseUrl model` of the servers that refused a schema

/**
 * connection: { baseUrl, runsDir, defaultRunsDir }: defaultRunsDir is the records folder when the connection names
 * none (the workspace's runs/). The model comes from the summary method.
 */
export function createLocal(connection, { model = '' } = {}) {
  const baseUrl = String(connection.baseUrl || '').replace(/\/+$/, '');
  const runsDir = localRunsDir(connection.runsDir, connection.defaultRunsDir || undefined);

  async function check() {
    if (!baseUrl) throw new ProviderError('infra', 'no_server', 'no model server is set for this connection');
    if (!isServerUrl(baseUrl)) throw new ProviderError('permanent', 'base_url', 'the model server address is not http(s)');
  }

  /** The models the server lists at <baseUrl>/models (it loads nothing). */
  async function models() {
    await check();
    const res = await request(`${baseUrl}/models`, { timeoutMs: 15_000 }).catch((e) => {
      throw e.code === 'timeout' ? new ProviderError('infra', 'server_unreachable', e.message) : e;
    });
    if (res.status !== 200) throw new ProviderError('infra', 'server_unreachable', `the model server answered ${res.status}`);
    let data = null;
    try { data = JSON.parse(res.text)?.data; } catch { /* not JSON */ }
    return (Array.isArray(data) ? data : []).filter((m) => typeof m?.id === 'string').map((m) => ({ id: m.id }));
  }

  async function call(req) {
    await check();
    if (!model) throw new ProviderError('infra', 'no_model', 'no model is set for this summary method');
    const key = `${baseUrl} ${model}`;
    if (!req.schema || refused.has(key)) return once(req, false);
    try {
      return await once(req, true);
    } catch (e) {
      if (!['refused', 'server_error'].includes(e.code) || !SCHEMA_REFUSED.test(e.message)) throw e;
      refused.add(key);
      return once(req, false);
    }
  }

  /** One request; held: the server is given the schema to hold the answer to. */
  async function once({ system, user, schema, skill = null, maxTokens, timeoutMs, signal }, held) {
    const message = schema ? askFor(user, schema) : user;
    const body = {
      model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: message }],
      stream: false,
      ...(maxTokens && { max_tokens: maxTokens }),
      ...(held && { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } }),
    };
    const file = record(runHeader({ agent: 'local', skill, model, prompt: message, meta: { server: baseUrl, system, schemaHeld: held } }));
    let res;
    try {
      res = await request(`${baseUrl}/chat/completions`, { method: 'POST', body, timeoutMs, signal });
    } catch (e) {
      append(file, { error: e.code, message: e.message });
      throw e;
    }
    append(file, { status: res.status, answer: parsed(res.text) ?? res.text });
    if (res.status !== 200) throw Object.assign(statusError(res.status, res.text), { raw: res.text });
    const out = parsed(res.text);
    const choice = out?.choices?.[0];
    const content = String(choice?.message?.content ?? '');
    const answerModel = String(out?.model || model);
    if (choice?.finish_reason === 'length') throw Object.assign(new ProviderError('transient', 'cut_off'), { raw: content, model: answerModel });
    const json = jsonIn(content);
    if (!json) throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: content || res.text, model: answerModel });
    return { json, raw: content, model: answerModel, usage: { input: out.usage?.prompt_tokens ?? null, output: out.usage?.completion_tokens ?? null } };
  }

  /** Starts a call's record with its first line; a record that can't be written stops the call (infra). */
  function record(header) {
    try {
      fs.mkdirSync(runsDir, { recursive: true, mode: 0o700 });
      const file = path.join(runsDir, recordName());
      fs.writeFileSync(file, JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600 });
      return file;
    } catch (e) {
      throw new ProviderError('infra', 'no_record', e.code || 'unwritable');
    }
  }

  return { kind: 'local', usesLocalMemory: onLoopback(baseUrl), check, models, countTokens: async () => null, call };
}

const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };
// A record that stops being written does not stop the summary.
const append = (file, line) => { try { fs.appendFileSync(file, JSON.stringify(line) + '\n'); } catch { /* left as it is */ } };
