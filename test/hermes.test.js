// The Hermes Agent provider against a stand-in CLI: what it is run with, the fresh home and the skill copy it
// gets, the prompt, the record it keeps, and how the answer and its errors are read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHermes, jsonIn, hermesRunsDir } from '../server/providers/hermes.js';
import { ROOT } from './helpers.js';
import { modelServer } from './model-server.js';

// A Hermes home of the tests' own, so no record goes into a real one.
process.env.DOCKET_NOTEBOOKS_HERMES_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-home-'));

const BIN = path.join(ROOT, 'test', 'fake-hermes.js');
const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const callArgs = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const SKILL = { name: 'docket-notebooks-study-notes', from: 'app', dir: path.join(ROOT, 'skills', 'study-notes'), plugin: 'study-notes' };
const withEnv = async (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};
const logFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-')), 'log.jsonl');
const seenIn = (log) => JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop());
const runsDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-runs-'));
const recordsIn = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));

let server;
let conn;
before(async () => { server = await modelServer(['local-model']); conn = (more = {}) => ({ bin: BIN, baseUrl: server.url, runsDir: runsDir(), ...more }); });
after(() => server.close());
const METHOD = { model: 'local-model', effort: 'low' };

test('a call runs one quiet turn with only the skills tools, the model server and model given, in a fresh home it leaves behind', async () => {
  const log = logFile();
  const r = await withEnv({ FAKE_HERMES_LOG: log }, () => createHermes(conn(), METHOD).call(callArgs));
  assert.deepEqual(r.json.lead, ['From hermes.']);
  assert.equal(r.model, 'local-model');
  assert.deepEqual(r.usage, { input: 300, output: 40 });
  const seen = seenIn(log);
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.equal(seen.args[0], 'chat');
  assert.equal(at('--query-file'), '-');
  assert.equal(at('-t'), 'skills');
  assert.equal(at('--source'), 'tool');
  assert.equal(at('--reasoning'), 'low');
  assert.deepEqual([at('--provider'), at('--base-url'), at('-m')], ['custom', server.url, 'local-model']);
  for (const flag of ['--quiet', '--ignore-user-config', '--ignore-rules']) assert.ok(seen.args.includes(flag), flag);
  assert.equal(at('--format'), 'stream-json');
  for (const flag of ['-s', '--skills', '--yolo']) assert.ok(!seen.args.includes(flag), flag);
  assert.ok(seen.stdin.startsWith('You write notes.\n\nThe book text.'));
  assert.ok(seen.stdin.endsWith(JSON.stringify(SCHEMA)));
  // Not the user's Hermes home: one of the run's own, gone with the folder it ran in.
  assert.notEqual(path.resolve(seen.home), path.resolve(process.env.DOCKET_NOTEBOOKS_HERMES_HOME));
  assert.deepEqual(seen.skills, []);
  assert.ok(!fs.existsSync(seen.cwd));
  assert.ok(!fs.existsSync(seen.home));
});

test('the skill is called as a slash command from a read-only copy in the run’s home, and the original never changes', async () => {
  const log = logFile();
  const before = fs.readFileSync(path.join(SKILL.dir, 'SKILL.md'), 'utf8');
  await withEnv({ FAKE_HERMES_LOG: log }, () => createHermes(conn(), { model: 'local-model' }).call({ ...callArgs, skill: SKILL }));
  const seen = seenIn(log);
  assert.ok(seen.stdin.startsWith('/docket-notebooks-study-notes The book text.'));
  assert.ok(!seen.stdin.includes('You write notes.'));
  assert.ok(!seen.args.includes('--reasoning'));
  assert.deepEqual(seen.skills.map((s) => [s.name, s.changed]), [[SKILL.name, false]]);
  assert.match(seen.skills[0].text, /^---\r?\nname: docket-notebooks-study-notes\r?\n/);
  assert.equal(fs.readFileSync(path.join(SKILL.dir, 'SKILL.md'), 'utf8'), before);
});

test('a gateway Hermes started in the run’s home is stopped when the run ends, and the folder goes', async () => {
  const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-gw-')), 'pid');
  const log = logFile();
  await withEnv({ FAKE_HERMES_GATEWAY: pidFile, FAKE_HERMES_LOG: log }, () => createHermes(conn(), METHOD).call(callArgs));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.ok(!fs.existsSync(seenIn(log).home));
});

test('every run keeps a record of its own: the prompt, then each event as it came, even when it fails', async () => {
  const dir = runsDir();
  const hermes = createHermes(conn({ runsDir: dir }), METHOD);
  await hermes.call(callArgs);
  await assert.rejects(withEnv({ FAKE_HERMES: 'fail' }, () => hermes.call(callArgs)), { kind: 'transient' });
  const records = recordsIn(dir);
  assert.equal(records.length, 2);
  for (const r of records) {
    assert.deepEqual([r[0].type, r[0].v, r[0].app, r[0].agent, r[0].skills, r[0].model], ['docket-run', 1, 'docket-notebooks', 'hermes', [], 'local-model']);
    assert.ok(r[0].prompt.startsWith('You write notes.\n\nThe book text.'));
    assert.ok(!Number.isNaN(Date.parse(r[0].startedAt)));
    assert.equal(r[1].type, 'system');
    assert.equal(r.at(-1).type, 'result');
  }
  assert.deepEqual(records.map((r) => r.at(-1).exit_code).sort(), [0, 1]);
  assert.ok(records.some((r) => r.map((e) => e.type).join() === 'docket-run,system,text,text,result'));
});

test('records go to <Hermes home>/runs/docket-notebooks unless the settings name a folder; a folder that cannot be made is a wait', async () => {
  assert.equal(hermesRunsDir('', { HERMES_HOME: path.join(os.tmpdir(), 'hh') }), path.join(os.tmpdir(), 'hh', 'runs', 'docket-notebooks'));
  assert.equal(hermesRunsDir('~/hermes-runs'), path.join(os.homedir(), 'hermes-runs'));
  const home = process.env.DOCKET_NOTEBOOKS_HERMES_HOME;
  await createHermes(conn({ runsDir: '' }), METHOD).call(callArgs);
  assert.equal(fs.readdirSync(path.join(home, 'runs', 'docket-notebooks')).length, 1);
  const file = path.join(runsDir(), 'a-file');
  fs.writeFileSync(file, '');
  await assert.rejects(createHermes(conn({ runsDir: path.join(file, 'below') }), METHOD).call(callArgs), { kind: 'infra', code: 'no_record' });
});

test('the JSON is found in the final answer or a code block in it; no JSON or a failed run is tried again later', async () => {
  const hermes = createHermes(conn(), METHOD);
  assert.deepEqual((await withEnv({ FAKE_HERMES: 'fenced' }, () => hermes.call(callArgs))).json.lead, ['From hermes.']);
  await assert.rejects(withEnv({ FAKE_HERMES: 'prose' }, () => hermes.call(callArgs)), { kind: 'transient', code: 'bad_output' });
  await assert.rejects(withEnv({ FAKE_HERMES: 'fail' }, () => hermes.call(callArgs)), { kind: 'transient', code: 'server_error' });
  await assert.rejects(withEnv({ FAKE_HERMES: 'slow' }, () => hermes.call({ ...callArgs, timeoutMs: 300 })), { kind: 'transient', code: 'timeout' });
  assert.deepEqual(jsonIn('{"a":1}\n\nsession_id: x'), { a: 1 });
  assert.equal(jsonIn('[1, 2]'), null);
  // Thinking written before the answer: only what follows the last </think> is read, even with a draft in it.
  assert.deepEqual(jsonIn('Let me draft: {"lead": ["half\n</think>\n\n{"a":2}'), { a: 2 });
  assert.deepEqual(jsonIn('<think>{"a":1}</think>\n```json\n{"a":3}\n```'), { a: 3 });
  assert.equal(jsonIn('<think>{"a":1}</think>\nI will write it now.'), null);
});

test('a missing CLI, model server or model is a wait, not a failure; the models are the server’s', async () => {
  await assert.rejects(createHermes(conn({ bin: path.join(os.tmpdir(), 'no-such-hermes') })).check(), { kind: 'infra', code: 'cli_missing' });
  await assert.rejects(createHermes(conn({ baseUrl: '' }), METHOD).call(callArgs), { kind: 'infra', code: 'no_server' });
  await assert.rejects(createHermes(conn(), { model: '' }).call(callArgs), { kind: 'infra', code: 'no_model' });
  const hermes = createHermes(conn());
  assert.deepEqual((await hermes.models()).map((m) => m.id), ['local-model']);
  await assert.rejects(createHermes(conn({ baseUrl: 'http://127.0.0.1:9/v1' })).models(), { kind: 'infra', code: 'server_unreachable' });
  assert.equal(hermes.usesLocalMemory, true);
});

test('with no server or model set, Hermes’ own defaults are used: only model.base_url and model.default from config.yaml', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-home-'));
  fs.writeFileSync(path.join(home, 'config.yaml'), `model:\n  default: "local-llm"  # an alias\n  provider: custom\n  base_url: ${server.url}\n  api_key: not-a-real-key\nagent:\n  default: other\n`);
  const env = { DOCKET_NOTEBOOKS_HERMES_HOME: home };
  const { hermesDefaults } = await import('../server/providers/hermes.js');
  assert.deepEqual(hermesDefaults(env), { baseUrl: server.url, model: 'local-llm', file: path.join(home, 'config.yaml') });
  const log = logFile();
  const r = await withEnv({ ...env, FAKE_HERMES_LOG: log }, () => createHermes(conn({ baseUrl: '' }), { model: '' }).call(callArgs));
  const seen = seenIn(log);
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.deepEqual([at('--base-url'), at('-m'), r.model], [server.url, 'local-llm', 'local-llm']);
  assert.ok(!JSON.stringify(seen).includes('not-a-real-key'));
  // What the connection and method name wins.
  await withEnv({ ...env, FAKE_HERMES_LOG: log }, () => createHermes(conn({ baseUrl: 'http://127.0.0.1:9/v1' }), { model: 'mine' }).call(callArgs));
  assert.deepEqual([seenIn(log).args[seenIn(log).args.indexOf('--base-url') + 1], seenIn(log).args[seenIn(log).args.indexOf('-m') + 1]], ['http://127.0.0.1:9/v1', 'mine']);
  // A config.yaml without them is the same as none.
  fs.writeFileSync(path.join(home, 'config.yaml'), 'model: \nagent:\n  max_turns: 3\n');
  await assert.rejects(withEnv(env, () => createHermes(conn({ baseUrl: '' }), { model: 'm' }).call(callArgs)), { kind: 'infra', code: 'no_server' });
});
