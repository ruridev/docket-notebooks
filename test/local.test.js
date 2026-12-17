// The local LLM provider against a stand-in model server: what it sends, the record it keeps, and how the answer
// and its errors are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createLocal } from '../server/providers/local.js';
import { tmpDir } from './helpers.js';
import { modelServer } from './model-server.js';

const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const REQ = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const SKILL = { name: 'docket-notebooks-study-notes-part', uses: [{ name: 'docket-notebooks-study-notes' }] };
const reply = (content, extra = {}) => ({ json: { model: 'm', choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3 }, ...extra } });
const records = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));

async function withServer(answer, fn) {
  const server = await modelServer(['m'], answer);
  try { return await fn(server); } finally { server.close(); }
}

test('a call sends the skill as the system message and the request with its schema, and keeps a record of it', () => withServer(() => reply('{"lead":["a"]}'), async (server) => {
  const runsDir = tmpDir('local-runs');
  const p = createLocal({ baseUrl: server.url, runsDir }, { model: 'm' });
  const got = await p.call({ ...REQ, skill: SKILL });
  assert.deepEqual([got.json, got.model, got.usage], [{ lead: ['a'] }, 'm', { input: 12, output: 3 }]);
  const sent = server.requests[0];
  assert.equal(sent.model, 'm');
  assert.equal(sent.max_tokens, 500);
  assert.deepEqual(sent.messages[0], { role: 'system', content: 'You write notes.' });
  assert.ok(sent.messages[1].content.startsWith('The book text.\n\nAnswer with one JSON object'));
  assert.deepEqual(sent.response_format.json_schema.schema, SCHEMA);
  const [[head, end]] = records(runsDir);
  assert.deepEqual([head.type, head.agent, head.skills, head.model, head.meta.system, head.meta.server], ['docket-run', 'local', [SKILL.name, 'docket-notebooks-study-notes'], 'm', 'You write notes.', server.url]);
  assert.equal(end.status, 200);
}));

test('a server that refuses the schema gets the call again without, and is not sent one again', () => withServer((body) => (body.response_format
  ? { status: 400, text: '{"error":"response_format json_schema is not supported"}' }
  : reply('<think>{"lead":["draft"]}</think>```json\n{"lead":["b"]}\n```')), async (server) => {
  const p = createLocal({ baseUrl: `${server.url}/`, runsDir: tmpDir('local-runs') }, { model: 'm' });
  assert.deepEqual((await p.call(REQ)).json, { lead: ['b'] });
  assert.deepEqual((await p.call(REQ)).json, { lead: ['b'] });
  assert.deepEqual(server.requests.map((r) => Boolean(r.response_format)), [true, false, false]);
}));

test('errors are sorted the way the processor treats them', async () => {
  const runsDir = tmpDir('local-runs');
  const codeOf = (p) => p.then(() => null, (e) => `${e.kind}/${e.code}`);
  assert.equal(await codeOf(createLocal({ baseUrl: '' }, { model: 'm' }).call(REQ)), 'infra/no_server');
  assert.equal(await codeOf(createLocal({ baseUrl: 'http://127.0.0.1:9/v1', runsDir }, { model: 'm' }).call(REQ)), 'infra/server_unreachable');
  await withServer((body) => ({ max: reply('x', { choices: [{ message: { content: '{"le' }, finish_reason: 'length' }] }), prose: reply('No JSON here.'), big: { status: 400, text: 'prompt too long' }, busy: { status: 503, text: 'loading' } })[body.model], async (server) => {
    const at = (model) => codeOf(createLocal({ baseUrl: server.url, runsDir }, { model }).call({ ...REQ, schema: null }));
    assert.deepEqual([await at('max'), await at('prose'), await at('big'), await at('busy')], ['transient/cut_off', 'transient/bad_output', 'permanent/refused', 'infra/server_unreachable']);
    assert.equal(await codeOf(createLocal({ baseUrl: server.url, runsDir }).call(REQ)), 'infra/no_model');
  });
});

test('a server on this PC takes its memory; one elsewhere does not', () => {
  assert.equal(createLocal({ baseUrl: 'http://127.0.0.1:8080/v1' }).usesLocalMemory, true);
  assert.equal(createLocal({ baseUrl: 'http://localhost:1234/v1' }).usesLocalMemory, true);
  assert.equal(createLocal({ baseUrl: 'https://llm.example.com/v1' }).usesLocalMemory, false);
});

test('the models are the ones the server lists', () => withServer(undefined, async (server) => {
  assert.deepEqual(await createLocal({ baseUrl: server.url }).models(), [{ id: 'm' }]);
}));
