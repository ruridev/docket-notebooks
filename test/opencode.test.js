// The OpenCode provider against a stand-in CLI: what it is run with, the fresh home and the skill copy it
// gets, the configuration it is given, the record it keeps, and how the answer and its errors are read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOpencode, opencodeRunsDir, readEvents } from '../server/providers/opencode.js';
import { ROOT } from './helpers.js';
import { modelServer } from './model-server.js';

// OpenCode folders of the tests' own, so no record goes into a real one.
process.env.DOCKET_NOTEBOOKS_OPENCODE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-opencode-data-'));

const BIN = path.join(ROOT, 'test', 'fake-opencode.js');
const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const callArgs = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const SKILL = { name: 'docket-notebooks-study-notes', from: 'app', dir: path.join(ROOT, 'skills', 'study-notes'), plugin: 'study-notes' };
const METHOD = { model: 'local-model', contextTokens: 16384 };
const withEnv = async (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};
const logFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-opencode-')), 'log.jsonl');
const seenIn = (log) => JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop());
const runsDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-runs-'));
const recordsIn = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));

let server;
let conn;
before(async () => { server = await modelServer(['local-model']); conn = (more = {}) => ({ bin: BIN, baseUrl: server.url, runsDir: runsDir(), ...more }); });
after(() => server.close());

test('a skill runs as --command from a read-only copy in a fresh home, with a title, the model server, and every tool off', async () => {
  const log = logFile();
  const before = fs.readFileSync(path.join(SKILL.dir, 'SKILL.md'), 'utf8');
  const r = await withEnv({ FAKE_OPENCODE_LOG: log }, () => createOpencode(conn(), METHOD).call({ ...callArgs, skill: SKILL }));
  assert.deepEqual(r.json.lead, ['From opencode.']);
  assert.deepEqual([r.model, r.usage], ['local-model', { input: 320, output: 40 }]);
  const seen = seenIn(log);
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.deepEqual([seen.args[0], at('--format'), at('--command')], ['run', 'json', SKILL.name]);
  assert.ok(at('--title'));
  assert.ok(seen.stdin.startsWith('The book text.'));
  assert.ok(seen.stdin.endsWith(JSON.stringify(SCHEMA)));
  assert.ok(!seen.stdin.includes('You write notes.'));
  // The run's own home: the skill alone, read-only; the database in the run folder; all of it gone after.
  assert.deepEqual(seen.skills.map((s) => [s.name, s.changed]), [[SKILL.name, false]]);
  assert.match(seen.skills[0].text, /^---\r?\nname: docket-notebooks-study-notes\r?\n/);
  assert.equal(fs.readFileSync(path.join(SKILL.dir, 'SKILL.md'), 'utf8'), before);
  const { env } = seen;
  assert.ok(path.resolve(env.XDG_CONFIG_HOME).startsWith(path.resolve(env.HOME)));
  assert.ok(path.resolve(env.OPENCODE_DB).startsWith(path.dirname(path.resolve(env.HOME))));
  for (const k of ['OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_DISABLE_MODELS_FETCH', 'OPENCODE_DISABLE_LSP_DOWNLOAD']) assert.equal(env[k], '1', k);
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual([config.model, config.provider.docket.options.baseURL, config.provider.docket.models['local-model'].limit], ['docket/local-model', server.url, { context: 16384, output: 500 }]);
  assert.deepEqual([config.autoupdate, config.share], [false, 'disabled']);
  assert.ok(Object.values(config.tools).every((on) => on === false) && config.tools.bash === false && config.tools.edit === false);
  assert.ok(!fs.existsSync(env.HOME) && !fs.existsSync(env.OPENCODE_DB) && !fs.existsSync(seen.cwd));
});

test('a call without a skill sends its instructions in the message', async () => {
  const log = logFile();
  await withEnv({ FAKE_OPENCODE_LOG: log }, () => createOpencode(conn(), METHOD).call(callArgs));
  const seen = seenIn(log);
  assert.ok(!seen.args.includes('--command'));
  assert.ok(seen.stdin.startsWith('You write notes.\n\nThe book text.'));
  assert.deepEqual(seen.skills, []);
});

test('every run keeps a JSONL record of its own: what was asked, then each event as it came, even when it fails', async () => {
  const dir = runsDir();
  const oc = createOpencode(conn({ runsDir: dir }), METHOD);
  await oc.call({ ...callArgs, skill: SKILL });
  await assert.rejects(withEnv({ FAKE_OPENCODE: 'fail' }, () => oc.call(callArgs)), { kind: 'transient', code: 'server_error', message: 'model server unavailable' });
  const records = recordsIn(dir);
  assert.equal(records.length, 2);
  for (const r of records) assert.deepEqual([r[0].type, r[0].v, r[0].app, r[0].agent, r[0].model], ['docket-run', 1, 'docket-notebooks', 'opencode', 'local-model']);
  const ok = records.find((r) => r[0].skills[0] === SKILL.name);
  assert.deepEqual(ok.map((e) => e.type), ['docket-run', 'step_start', 'text', 'step_finish']);
  assert.ok(ok[0].prompt.startsWith('The book text.') && ok[0].meta.title && ok[0].meta.command === SKILL.name);
  assert.deepEqual(records.find((r) => r !== ok)[0].skills, []);
  assert.ok(records.some((r) => r.at(-1).type === 'error'));
});

test('records go to ~/.local/share/opencode/runs/docket-notebooks unless the settings name a folder', async () => {
  assert.equal(opencodeRunsDir('', { XDG_DATA_HOME: path.join(os.tmpdir(), 'xd') }), path.join(os.tmpdir(), 'xd', 'opencode', 'runs', 'docket-notebooks'));
  assert.equal(opencodeRunsDir('~/oc-runs'), path.join(os.homedir(), 'oc-runs'));
  await createOpencode(conn({ runsDir: '' }), METHOD).call(callArgs);
  assert.equal(fs.readdirSync(path.join(process.env.DOCKET_NOTEBOOKS_OPENCODE_DATA, 'runs', 'docket-notebooks')).length, 1);
});

test('the answer’s JSON is read from the text events; no JSON, a failed run or a slow one is tried again later', async () => {
  const oc = createOpencode(conn(), METHOD);
  assert.deepEqual((await withEnv({ FAKE_OPENCODE: 'fenced' }, () => oc.call(callArgs))).json.lead, ['From opencode.']);
  await assert.rejects(withEnv({ FAKE_OPENCODE: 'prose' }, () => oc.call(callArgs)), { kind: 'transient', code: 'bad_output' });
  await assert.rejects(withEnv({ FAKE_OPENCODE: 'slow' }, () => oc.call({ ...callArgs, timeoutMs: 300 })), { kind: 'transient', code: 'timeout' });
  assert.deepEqual(readEvents('{"type":"text","part":{"text":"a"}}\nnoise\n{"type":"text","part":{"text":"b"}}'), { text: 'ab', usage: { input: 0, output: 0 }, error: null });
});

test('a missing CLI, model server or model is a wait, not a failure; the models are the server’s', async () => {
  await assert.rejects(createOpencode(conn({ bin: path.join(os.tmpdir(), 'no-such-opencode') })).check(), { kind: 'infra', code: 'cli_missing' });
  await assert.rejects(createOpencode(conn({ baseUrl: '' }), METHOD).call(callArgs), { kind: 'infra', code: 'no_server' });
  await assert.rejects(createOpencode(conn(), { model: '' }).call(callArgs), { kind: 'infra', code: 'no_model' });
  const oc = createOpencode(conn());
  assert.deepEqual((await oc.models()).map((m) => m.id), ['local-model']);
  assert.deepEqual([oc.kind, oc.usesLocalMemory], ['opencode', true]);
});
