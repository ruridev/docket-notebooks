// The local model provider against a stand-in server: this PC only, loaded models only, errors sorted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createLocal, localBase } from '../server/providers/local.js';
import { startLlmServer } from './llm-server.js';
import { freePort } from './helpers.js';

let srv;
before(async () => { srv = await startLlmServer({ models: [{ id: 'small', status: 'loaded', args: ['--ctx-size', '65536', '--parallel', '2'] }, { id: 'big', status: 'unloaded' }] }); });
after(() => srv.stop());

const SCHEMA = { type: 'object' };
const callArgs = { system: 'sys', user: 'text', schema: SCHEMA, maxTokens: 500, timeoutMs: 5000 };
const provider = (extra = {}, method = { model: 'small' }) => createLocal({ kind: 'local', baseUrl: srv.url, ...extra }, method);
const rejects = async (p, kind, code) => { await assert.rejects(p, (e) => { assert.equal(e.kind, kind); assert.equal(e.code, code); return true; }); };

test('only addresses on this PC are accepted', () => {
  assert.equal(localBase('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080');
  assert.equal(localBase('http://localhost:1234'), 'http://localhost:1234');
  assert.equal(localBase('http://[::1]:8080'), 'http://[::1]:8080');
  for (const bad of ['http://192.168.0.5:8080', 'http://example.com', 'http://127.0.0.1.example.com', 'file:///etc/passwd', 'http://user:pw@127.0.0.1:8080', 'nonsense', '']) assert.equal(localBase(bad), null, bad);
});

test('the model list tells loaded models apart and gives the context of one request', async () => {
  const models = await provider().models();
  assert.deepEqual(models.map((m) => [m.id, m.loaded, m.context]), [['small', true, 32768], ['big', false, null]]);
});

test('a call asks for the JSON schema, no thinking and the answer length, and returns the parsed answer', async () => {
  srv.state.reply = () => ({ json: { lead: ['hello'] } });
  const n = srv.requests.length;
  const r = await provider().call(callArgs);
  assert.deepEqual(r.json, { lead: ['hello'] });
  assert.deepEqual(r.usage, { input: 120, output: 30 });
  const sent = srv.requests.slice(n).find((x) => x.url === '/v1/chat/completions').body;
  assert.equal(sent.model, 'small');
  assert.equal(sent.max_tokens, 500);
  assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: false });
  assert.deepEqual(sent.response_format, { type: 'json_schema', json_schema: { name: 'notes', schema: SCHEMA, strict: true } });
  assert.deepEqual(sent.messages.map((m) => m.role), ['system', 'user']);
  // The model list is read right before the call.
  assert.equal(srv.requests[n].url, '/v1/models');
  const on = await provider({}, { model: 'small', effort: 'on' }).call(callArgs);
  assert.ok(on);
  assert.deepEqual(srv.requests.at(-1).body.chat_template_kwargs, { enable_thinking: true });
});

test('a model that is not loaded, or not there, is not called', async () => {
  const n = srv.requests.length;
  await rejects(provider({}, { model: 'big' }).call(callArgs), 'infra', 'model_unloaded');
  await rejects(provider({}, { model: 'nope' }).call(callArgs), 'infra', 'model_missing');
  assert.ok(srv.requests.slice(n).every((x) => x.url === '/v1/models'));
  // With the check off, the server decides.
  srv.state.reply = () => ({ json: { lead: ['x'] } });
  assert.ok(await provider({ checkLoaded: false }, { model: 'big' }).call(callArgs));
});

test('errors are sorted: no server and 503 wait, timeouts and 500 are tried again, other refusals fail', async () => {
  const closed = await freePort();
  await rejects(createLocal({ baseUrl: `http://127.0.0.1:${closed}` }, { model: 'small' }).call(callArgs), 'infra', 'unavailable');
  srv.state.reply = () => ({ status: 503, text: 'loading' });
  await rejects(provider().call(callArgs), 'infra', 'unavailable');
  srv.state.reply = () => ({ status: 500, text: 'oops' });
  await rejects(provider().call(callArgs), 'transient', 'server_error');
  srv.state.reply = () => ({ status: 400, text: 'context too long' });
  await rejects(provider().call(callArgs), 'permanent', 'refused');
  srv.state.reply = () => ({ delayMs: 300 });
  await rejects(provider().call({ ...callArgs, timeoutMs: 50 }), 'transient', 'timeout');
});

test('an answer cut off at the length limit, or not JSON, is kept and tried again', async () => {
  srv.state.reply = () => ({ content: '{"lead": ["half', finish: 'length' });
  await assert.rejects(provider().call(callArgs), (e) => e.code === 'cut_off' && e.raw === '{"lead": ["half');
  srv.state.reply = () => ({ content: 'Sure! Here are the notes.' });
  await assert.rejects(provider().call(callArgs), (e) => e.kind === 'transient' && e.code === 'bad_output' && e.raw.startsWith('Sure'));
});

test('without JSON schema support the schema goes into the prompt instead', async () => {
  srv.state.reply = () => ({ json: { lead: ['x'] } });
  await provider({ jsonSchema: false }).call(callArgs);
  const sent = srv.requests.at(-1).body;
  assert.deepEqual(sent.response_format, { type: 'json_object' });
  assert.match(sent.messages[1].content, /Answer with JSON only/);
});

test('a slow answer is waited for as long as the time limit of the call, and a dropped connection means no server', async () => {
  srv.state.reply = () => ({ delayMs: 1200, json: { lead: ['late'] } });
  assert.deepEqual((await provider().call({ ...callArgs, timeoutMs: 5000 })).json, { lead: ['late'] });
  await rejects(provider().call({ ...callArgs, timeoutMs: 400 }), 'transient', 'timeout');
  const ctrl = new AbortController();
  const p = provider().call({ ...callArgs, timeoutMs: 5000, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 300);
  await rejects(p, 'transient', 'timeout');
  srv.state.reply = () => ({ drop: true });
  await rejects(provider().call(callArgs), 'infra', 'unavailable');
});

