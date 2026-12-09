// The Hermes Agent provider against a stand-in CLI: what it is run with, the prompt it gets, and how
// the answer and its errors are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHermes, jsonIn, hermesRunsDir } from '../server/providers/hermes.js';
import { ROOT } from './helpers.js';

// A Hermes home of the tests' own, so no record goes into a real one.
process.env.DOCKET_NOTEBOOKS_HERMES_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-home-'));

const BIN = path.join(ROOT, 'test', 'fake-hermes.js');
const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const callArgs = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const withEnv = async (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};
const logFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-')), 'log.jsonl');
const seenIn = (log) => JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop());
const runsDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-runs-'));
const recordsIn = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));

test('a call runs one quiet turn with only the skills tools, the prompt on stdin, in an empty folder of its own', async () => {
  const log = logFile();
  const r = await withEnv({ FAKE_HERMES_LOG: log }, () => createHermes({ bin: BIN, runsDir: runsDir() }, { model: 'ignored', effort: 'low' }).call(callArgs));
  assert.deepEqual(r.json.lead, ['From hermes.']);
  assert.equal(r.model, 'hermes');
  assert.deepEqual(r.usage, { input: 300, output: 40 });
  const seen = seenIn(log);
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.equal(seen.args[0], 'chat');
  assert.equal(at('--query-file'), '-');
  assert.equal(at('-t'), 'skills');
  assert.equal(at('--source'), 'tool');
  assert.equal(at('--reasoning'), 'low');
  assert.ok(seen.args.includes('--quiet'));
  assert.equal(at('--format'), 'stream-json');
  for (const flag of ['--provider', '--base-url', '--model', '-m', '-s', '--skills', '--yolo']) assert.ok(!seen.args.includes(flag), flag);
  assert.ok(seen.stdin.startsWith('You write notes.\n\nThe book text.'));
  assert.ok(seen.stdin.endsWith(JSON.stringify(SCHEMA)));
  assert.ok(!fs.existsSync(seen.cwd));
});

test('a skill that lives in Hermes is called as a slash command instead of sending its instructions', async () => {
  const log = logFile();
  const hermes = createHermes({ bin: BIN, runsDir: runsDir() });
  await withEnv({ FAKE_HERMES_LOG: log }, () => hermes.call({ ...callArgs, skill: { name: 'docket-notebooks-study-notes', from: 'hermes', dir: '/tmp/x' } }));
  const seen = seenIn(log);
  assert.ok(seen.stdin.startsWith('/docket-notebooks-study-notes The book text.'));
  assert.ok(!seen.stdin.includes('You write notes.'));
  assert.ok(!seen.args.includes('--reasoning'));
  // A skill read from anywhere else goes in as instructions.
  await withEnv({ FAKE_HERMES_LOG: log }, () => hermes.call({ ...callArgs, skill: { name: 'docket-notebooks-study-notes', from: 'app', dir: '/tmp/x' } }));
  assert.ok(seenIn(log).stdin.startsWith('You write notes.\n\nThe book text.'));
});

test('every run keeps a record of its own: the prompt, then each event as it came, even when it fails', async () => {
  const dir = runsDir();
  const hermes = createHermes({ bin: BIN, runsDir: dir });
  await hermes.call(callArgs);
  await assert.rejects(withEnv({ FAKE_HERMES: 'fail' }, () => hermes.call(callArgs)), { kind: 'transient' });
  const records = recordsIn(dir);
  assert.equal(records.length, 2);
  for (const r of records) {
    assert.equal(r[0].type, 'query');
    assert.ok(r[0].text.startsWith('You write notes.\n\nThe book text.'));
    assert.equal(r[1].type, 'system');
    assert.equal(r.at(-1).type, 'result');
  }
  assert.deepEqual(records.map((r) => r.at(-1).exit_code).sort(), [0, 1]);
  assert.ok(records.some((r) => r.map((e) => e.type).join() === 'query,system,text,text,result'));
});

test('records go to <Hermes home>/runs/docket-notebooks unless the settings name a folder; a folder that cannot be made is a wait', async () => {
  assert.equal(hermesRunsDir('', { HERMES_HOME: path.join(os.tmpdir(), 'hh') }), path.join(os.tmpdir(), 'hh', 'runs', 'docket-notebooks'));
  assert.equal(hermesRunsDir('~/hermes-runs'), path.join(os.homedir(), 'hermes-runs'));
  const home = process.env.DOCKET_NOTEBOOKS_HERMES_HOME;
  await createHermes({ bin: BIN }).call(callArgs);
  assert.equal(fs.readdirSync(path.join(home, 'runs', 'docket-notebooks')).length, 1);
  const file = path.join(runsDir(), 'a-file');
  fs.writeFileSync(file, '');
  await assert.rejects(createHermes({ bin: BIN, runsDir: path.join(file, 'below') }).call(callArgs), { kind: 'infra', code: 'no_record' });
});

test('the JSON is found in the final answer or a code block in it; no JSON or a failed run is tried again later', async () => {
  const hermes = createHermes({ bin: BIN, runsDir: runsDir() });
  assert.deepEqual((await withEnv({ FAKE_HERMES: 'fenced' }, () => hermes.call(callArgs))).json.lead, ['From hermes.']);
  await assert.rejects(withEnv({ FAKE_HERMES: 'prose' }, () => hermes.call(callArgs)), { kind: 'transient', code: 'bad_output' });
  await assert.rejects(withEnv({ FAKE_HERMES: 'fail' }, () => hermes.call(callArgs)), { kind: 'transient', code: 'server_error' });
  await assert.rejects(withEnv({ FAKE_HERMES: 'slow' }, () => hermes.call({ ...callArgs, timeoutMs: 300 })), { kind: 'transient', code: 'timeout' });
  assert.deepEqual(jsonIn('{"a":1}\n\nsession_id: x'), { a: 1 });
  assert.equal(jsonIn('[1, 2]'), null);
});

test('a missing CLI is a wait, not a failure; Hermes picks the model', async () => {
  await assert.rejects(createHermes({ bin: path.join(os.tmpdir(), 'no-such-hermes') }).check(), { kind: 'infra', code: 'cli_missing' });
  const hermes = createHermes({ bin: BIN });
  assert.deepEqual(await hermes.models(), []);
  assert.equal(hermes.usesLocalMemory, true);
});
