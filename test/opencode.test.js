// The OpenCode provider against a stand-in CLI: what it is run with, the fresh home and the skill copy it
// gets, the configuration it is given, the record it keeps, and how the answer and its errors are read.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SYSTEM_PROMPT, createOpencode, opencodeRunsDir, readEvents } from '../server/providers/opencode.js';
import { desktopBins, findBin } from '../server/providers/opencode-cli.js';
import { command } from '../server/providers/agent-run.js';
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
// The stand-in as another OpenCode version (fake-opencode.js FAKE_OPENCODE_VERSION), each its own binary, as what a
// binary offers is read once per binary.
const binOf = (version) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-oc-bin-')), `opencode-${version}.js`);
  fs.writeFileSync(file, `process.env.FAKE_OPENCODE_VERSION = ${JSON.stringify(version)};\nawait import(${JSON.stringify(pathToFileURL(BIN).href)});\n`);
  return file;
};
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
  assert.ok(!seen.args.includes('--standalone'));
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
  // The answer's schema goes to the model server too, for it to hold the answer to.
  assert.deepEqual(config.provider.docket.models['local-model'].options.response_format, { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: SCHEMA } });
  // The app's system prompt, not OpenCode's coding-agent one, which has a model plan and call tools instead of answering.
  assert.equal(config.agent.build.prompt, SYSTEM_PROMPT);
  assert.match(SYSTEM_PROMPT, /no tools/);
  assert.ok(!fs.existsSync(env.HOME) && !fs.existsSync(env.OPENCODE_DB) && !fs.existsSync(seen.cwd));
});

test('a model server that refuses the schema gets the call again without it, and is not sent one again', async () => {
  const log = logFile();
  const method = { model: 'no-schema-model', contextTokens: 16384 };
  const sent = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => Boolean(JSON.parse(JSON.parse(l).env.OPENCODE_CONFIG_CONTENT).provider.docket.models[method.model].options));
  const r = await withEnv({ FAKE_OPENCODE_LOG: log, FAKE_OPENCODE: 'no_schema' }, () => createOpencode(conn(), method).call(callArgs));
  assert.deepEqual(r.json.lead, ['From opencode.']);
  assert.deepEqual(sent(), [true, false]);
  await withEnv({ FAKE_OPENCODE_LOG: log, FAKE_OPENCODE: 'no_schema' }, () => createOpencode(conn(), method).call(callArgs));
  assert.deepEqual(sent(), [true, false, false]);
  // Any other failure is not taken for a refusal: no second run.
  const other = logFile();
  await assert.rejects(withEnv({ FAKE_OPENCODE_LOG: other, FAKE_OPENCODE: 'fail' }, () => createOpencode(conn(), { model: 'failing-model' }).call(callArgs)), { code: 'server_error' });
  assert.equal(fs.readFileSync(other, 'utf8').trim().split('\n').length, 1);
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

test('an OpenCode with a background service and no --command runs standalone, with the skill’s text in the message', async () => {
  const log = logFile();
  const oc = createOpencode(conn({ bin: binOf('2.5.1') }), METHOD);
  const r = await withEnv({ FAKE_OPENCODE_LOG: log }, () => oc.call({ ...callArgs, skill: SKILL }));
  assert.deepEqual(r.json.lead, ['From opencode.']);
  const seen = seenIn(log);
  assert.deepEqual([seen.args[0], seen.args.includes('--standalone'), seen.args.includes('--command'), seen.args[seen.args.indexOf('--format') + 1]], ['run', true, false, 'json']);
  assert.ok(seen.args.includes('--title'));
  const body = fs.readFileSync(path.join(SKILL.dir, 'SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  assert.ok(seen.stdin.startsWith(body.slice(0, 200)));
  assert.match(seen.stdin, /Base directory for this skill: .*docket-notebooks-study-notes\n\nThe book text\./);
  assert.ok(seen.stdin.endsWith(JSON.stringify(SCHEMA)));
  assert.deepEqual(await oc.about(), { version: '2.5.1', checked: ['1.19.6', '2.5.1'], verified: true });
});

test('a version never checked still runs, and the connection check says it was not checked', async () => {
  const oc = createOpencode(conn({ bin: binOf('9.0.0') }), METHOD);
  assert.deepEqual((await oc.call(callArgs)).json.lead, ['From opencode.']);
  assert.deepEqual(await oc.about(), { version: '9.0.0', checked: ['1.19.6', '2.5.1'], verified: false });
});

test('an OpenCode that lacks what a run needs is a wait that says what to do, and nothing is run', async () => {
  for (const [version, need] of [['0.9.0', /OpenCode 0\.9\.0 lacks `opencode run --format json`.*Update OpenCode/], ['service', /OpenCode 3\.0\.0 .*background service.*--standalone.*Update OpenCode/]]) {
    const log = logFile();
    await assert.rejects(withEnv({ FAKE_OPENCODE_LOG: log }, () => createOpencode(conn({ bin: binOf(version) }), METHOD).call(callArgs)), (e) => e.kind === 'infra' && e.code === 'cli_unsupported' && need.test(e.message));
    assert.ok(!fs.existsSync(log), version);
  }
});

test('opencode is the connection’s command, else the one on PATH, else OpenCode Desktop’s CLI', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-oc-find-'));
  const local = path.join(dir, 'local');
  const desktop = path.join(local, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe');
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, '');
  const env = { PATH: path.join(dir, 'empty'), PATHEXT: '.EXE;.CMD', LOCALAPPDATA: local };
  assert.deepEqual(desktopBins(env, dir, 'win32'), [desktop]);
  assert.equal(findBin('opencode', env, dir, 'win32'), desktop);
  assert.equal(findBin('', env, dir, 'win32'), desktop);
  assert.equal(findBin('my-opencode', env, dir, 'win32'), null);
  const onPath = path.join(dir, 'bin');
  fs.mkdirSync(onPath);
  fs.writeFileSync(path.join(onPath, 'opencode.cmd'), '');
  assert.equal(findBin('opencode', { ...env, PATH: onPath }, dir, 'win32').toLowerCase(), path.join(onPath, 'opencode.cmd').toLowerCase());
  assert.deepEqual(desktopBins({}, dir, 'darwin'), ['/Applications/OpenCode.app/Contents/Resources/opencode-cli', path.join(dir, 'Applications', 'OpenCode.app', 'Contents', 'Resources', 'opencode-cli')]);
  assert.deepEqual(desktopBins({}, dir, 'linux'), ['/opt/OpenCode/resources/opencode-cli']);
});

test('on Windows an agent npm installed is started by the program its .cmd launches, as a .cmd can’t be started by itself', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-npm-bin-'));
  const shim = (name, target) => fs.writeFileSync(path.join(dir, `${name}.cmd`), `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`);
  shim('opencode', 'node_modules\\opencode-ai\\bin\\opencode');
  shim('claude', 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe');
  fs.writeFileSync(path.join(dir, 'opencode'), '#!/bin/sh\n');
  const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.deepEqual(command('opencode', ['run'], env, 'win32'), [process.execPath, [path.join(dir, 'node_modules', 'opencode-ai', 'bin', 'opencode'), 'run']]);
  assert.deepEqual(command('claude', ['-p'], env, 'win32'), [path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), ['-p']]);
  // Not on PATH, a path, a .js file, or another system: as before.
  assert.deepEqual(command('hermes', ['chat'], env, 'win32'), ['hermes', ['chat']]);
  assert.deepEqual(command('/usr/bin/opencode', ['run'], env, 'linux'), ['/usr/bin/opencode', ['run']]);
  assert.deepEqual(command('opencode', ['run'], env, 'linux'), ['opencode', ['run']]);
  assert.deepEqual(command(path.join(dir, 'x.js'), ['run'], env, 'linux'), [process.execPath, [path.join(dir, 'x.js'), 'run']]);
});
