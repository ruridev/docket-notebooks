// Settings as the page sends them, the memory check, and the settings API with a stand-in Hermes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, DEFAULTS, Settings, stepProblemFor } from '../server/settings.js';
import { Skills } from '../server/skills.js';
import { memoryWait } from '../server/memory.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, tmpDir, ROOT } from './helpers.js';
import { modelServer } from './model-server.js';

const conn = { id: 'c1', kind: 'hermes', name: 'Hermes', baseUrl: 'http://127.0.0.1:8080/v1' };
const STEPS = { part: 'docket-notebooks-study-notes-part', piece: 'docket-notebooks-study-notes-piece', join: 'docket-notebooks-study-notes-join', book: 'docket-notebooks-study-notes-book' };
const method = { id: 'm1', name: 'Study', connection: 'c1', model: 'local-model', steps: STEPS };
// Every step skill fits but those not named after study notes.
const CHECK = { stepProblem: (step, name) => (name === STEPS[step] ? null : { code: 'not_found' }) };
const FAKE_HERMES = path.join(ROOT, 'test', 'fake-hermes.js');
const FAKE_OPENCODE = path.join(ROOT, 'test', 'fake-opencode.js');

test('settings are checked field by field', () => {
  const ok = checkSettings({ connections: [conn], methods: [method] }, CHECK).settings;
  assert.deepEqual(ok.connections[0], { ...conn, bin: 'hermes' });
  assert.deepEqual(ok.methods[0], { ...method, description: '', effort: '', language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 });
  assert.deepEqual(ok.memory, DEFAULTS.memory);
  assert.deepEqual(checkSettings({ connections: [conn], methods: [{ ...method, steps: { ...STEPS, join: 'nope' } }] }, CHECK), { error: 'method_skill', at: 0, step: 'join', problem: { code: 'not_found' } });
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, connection: 'zz' }] }, CHECK).error, 'method_connection');
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'cloud' }] }).error, 'connection');
  // A model server is given as an http(s) address; OpenCode needs a model for each method.
  assert.deepEqual(checkSettings({ connections: [{ ...conn, baseUrl: 'file:///etc/passwd' }] }), { error: 'base_url', at: 0 });
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'opencode' }] }).settings.connections[0].baseUrl, conn.baseUrl);
  assert.deepEqual(checkSettings({ connections: [{ ...conn, kind: 'opencode' }], methods: [{ ...method, model: '' }] }, CHECK), { error: 'method_model', at: 0 });
  // Hermes falls back on the model in its own settings.
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, model: '' }] }, CHECK).settings.methods[0].model, '');
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C', baseUrl: 'http://x' }] }).settings.connections[0].baseUrl, undefined);
  const odd = checkSettings({ connections: [conn], methods: [{ ...method, effort: 'max', contextTokens: -5, extra: 1 }] }, CHECK).settings.methods[0];
  assert.equal(odd.effort, '');
  assert.equal(odd.contextTokens, 32768);
  assert.equal(odd.extra, undefined);
});

test('the memory check holds back only providers on this PC, by free memory and by use', async () => {
  const rules = { enabled: true, minAvailableGB: 6, maxUsedPercent: 90, checkIntervalSec: 30 };
  const local = { usesLocalMemory: true };
  const at = (freeGB, usedPercent) => async () => ({ freeGB, totalGB: 64, usedPercent });
  assert.deepEqual(await memoryWait(rules, local, at(3.1, 95)), { kind: 'memory', free: 3.1, need: 6, recheckMs: 30_000 });
  assert.deepEqual(await memoryWait(rules, local, at(8, 95)), { kind: 'memory', used: 95, max: 90, recheckMs: 30_000 });
  assert.equal(await memoryWait(rules, local, at(8, 50)), null);
  assert.equal(await memoryWait(rules, { usesLocalMemory: false }, at(1, 99)), null);
  assert.equal(await memoryWait({ ...rules, enabled: false }, local, at(1, 99)), null);
});

test('a direct local connection is kept as it was until it is switched, and no new one can be made', () => {
  const old = { id: 'c9', kind: 'local', name: 'Local LLM', baseUrl: 'http://127.0.0.1:8080', checkLoaded: true, jsonSchema: true };
  assert.deepEqual(checkSettings({ connections: [old] }, { localIds: ['c9'] }).settings.connections[0], old);
  assert.equal(checkSettings({ connections: [old] }).error, 'connection');
  assert.deepEqual(checkSettings({ connections: [{ ...old, kind: 'hermes' }] }, { localIds: ['c9'] }).settings.connections[0], { id: 'c9', kind: 'hermes', name: 'Local LLM', bin: 'hermes', baseUrl: 'http://127.0.0.1:8080' });
});

let s;
let models;
before(async () => { s = await startServer(); models = await modelServer(['local-model']); });
after(() => { s.stop(); models.close(); });

test('saved summary methods are offered for starting, and a connection can be checked', async () => {
  const settings = { connections: [{ ...conn, bin: FAKE_HERMES, baseUrl: models.url }], methods: [method] };
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings } })).status, 200);
  const got = (await s.call('/api/settings')).data;
  assert.equal(got.settings.methods[0].name, 'Study');
  assert.ok(got.skills.some((k) => k.name === 'docket-notebooks-study-notes'));
  assert.ok(got.memory.totalGB > 0);
  // Where each kind of connection keeps its run records: here, the tests' own homes.
  assert.ok(got.records.hermes.endsWith('no-hermes/runs/docket-notebooks'));
  assert.match(got.records.claude, /\/projects\/[^/]*-claude-cwd$/);
  assert.deepEqual((await s.call('/api/methods')).data.methods, [{ id: 'm1', name: 'Study', description: '' }]);
  const check = (await s.call('/api/connections/check', { method: 'POST', body: { connection: settings.connections[0] } })).data;
  assert.deepEqual(check.models.map((m) => m.id), ['local-model']);
  assert.ok(got.records.opencode.endsWith('no-opencode-data/runs/docket-notebooks'));
  assert.equal((await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...conn, bin: path.join(tmpDir('none'), 'hermes') } } })).data.error, 'cli_missing');
  // OpenCode: its version and whether it was checked; one that lacks what a run needs says what to do.
  const opencode = { id: 'c2', kind: 'opencode', name: 'OpenCode', bin: FAKE_OPENCODE, baseUrl: models.url };
  assert.deepEqual((await s.call('/api/connections/check', { method: 'POST', body: { connection: opencode } })).data.cli, { version: '1.19.6', checked: ['1.19.6', '2.5.1'], verified: true });
  const old = path.join(tmpDir('old-opencode'), 'opencode.js');
  fs.writeFileSync(old, `process.env.FAKE_OPENCODE_VERSION = '0.9.0';\nawait import(${JSON.stringify(pathToFileURL(FAKE_OPENCODE).href)});\n`);
  const refused = (await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...opencode, bin: old } } })).data;
  assert.equal(refused.error, 'cli_unsupported');
  assert.match(refused.message, /lacks `opencode run --format json`/);
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings: { connections: [{ ...conn, kind: 'local' }] } } })).status, 400);
});

test('where skills are read from is one of the app, Claude Code, OpenCode and Hermes', () => {
  assert.equal(checkSettings({ skillsFrom: 'hermes' }).settings.skillsFrom, 'hermes');
  assert.equal(checkSettings({ skillsFrom: 'opencode' }).settings.skillsFrom, 'opencode');
  assert.equal(checkSettings({ skillsFrom: '../x' }).settings.skillsFrom, 'app');
  assert.equal(checkSettings({}).settings.skillsFrom, 'app');
});

test('a skill can be read from the settings page, and only a skill by its name', async () => {
  const { skill } = (await s.call('/api/skills/docket-notebooks-study-notes-part')).data;
  assert.deepEqual([skill.dir, skill.problem, skill.layer, skill.input, skill.output, skill.uses, skill.prompts], [null, null, 'step', 'part-text', 'notes', ['study-notes'], null]);
  assert.ok(skill.register.ko);
  assert.match(skill.prompt, /{{text}}/);
  const fn = (await s.call('/api/skills/docket-notebooks-study-notes')).data.skill;
  assert.deepEqual([fn.layer, fn.input, fn.prompt], ['function', 'material', null]);
  assert.equal((await s.call('/api/skills/nope')).status, 404);
  assert.equal((await s.call('/api/skills/..%2Fsettings')).status, 404);
});

test('a method takes for each step only a step skill that fits it, and keeps a skill from before the layers only where it had one', async () => {
  const put = (steps) => s.call('/api/settings', { method: 'PUT', body: { settings: { connections: [conn], methods: [{ ...method, steps }] } } });
  assert.deepEqual((await put({ ...STEPS, part: 'docket-notebooks-study-notes' })).data, { error: 'method_skill', at: 0, step: 'part', problem: { code: 'not_step', layer: 'function' } });
  assert.deepEqual((await put({ ...STEPS, join: STEPS.part })).data.problem, { code: 'bad_input', input: 'part-text', want: 'part-inputs' });
  assert.equal((await put({ ...STEPS, book: 'docket-notebooks-overview-book' })).status, 200);
  // A skill written the old way, in data/skills: kept in a method saved with it, refused as a new pick.
  const old = path.join(s.dataDir, 'skills', 'my-notes');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'SKILL.md'), '---\nname: my-notes\ndescription: Mine.\nmetadata:\n  output: notes\n---\nBe brief.');
  for (const l of ['section', 'chunk', 'combine', 'book']) fs.writeFileSync(path.join(old, `${l}.md`), `Do ${l}.`);
  assert.deepEqual((await put({ ...STEPS, part: 'my-notes' })).data.problem, { code: 'legacy' });
  assert.equal((await s.call('/api/settings')).data.skills.find((k) => k.name === 'my-notes').layer, 'legacy');
  // A method saved before the layers with that skill, as the settings file has it: read with it in every step.
  const skills = new Skills({ appDir: path.join(ROOT, 'skills'), dataDir: path.join(s.dataDir, 'skills') });
  const file = path.join(tmpDir('settings'), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ connections: [conn], methods: [{ ...method, steps: undefined, skill: 'my-notes' }] }));
  const saved = new Settings(file);
  const stepProblem = stepProblemFor(skills, () => saved.get().methods);
  assert.equal(checkSettings(saved.get(), { stepProblem }).settings.methods[0].steps.join, 'my-notes');
  assert.equal(checkSettings({ ...saved.get(), methods: [{ ...saved.get().methods[0], id: 'other' }] }, { stepProblem }).error, 'method_skill');
});

test('a Claude Code connection is kept with its command', () => {
  const r = checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'Claude' }], methods: [{ id: 'm2', name: 'Detailed', connection: 'c2', model: 'opus', effort: 'high', steps: STEPS }] }, CHECK).settings;
  assert.deepEqual(r.connections[0], { id: 'c2', kind: 'claude', name: 'Claude', bin: 'claude' });
  assert.equal(r.methods[0].effort, 'high');
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C' }], methods: [{ id: 'm', name: 'M', connection: 'c2', effort: 'on', steps: STEPS }] }, CHECK).settings.methods[0].effort, '');
});

test('a Hermes connection may name its run records folder, as a full path or under ~/', () => {
  const runsOf = (runsDir) => checkSettings({ connections: [{ ...conn, runsDir }] });
  assert.equal(runsOf('').settings.connections[0].runsDir, undefined);
  assert.equal(runsOf('~/hermes-runs').settings.connections[0].runsDir, '~/hermes-runs');
  assert.equal(runsOf(path.resolve('/tmp/hermes-runs')).settings.connections[0].runsDir, path.resolve('/tmp/hermes-runs'));
  assert.deepEqual(runsOf('hermes-runs'), { error: 'runs_dir', at: 0 });
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C', runsDir: '/tmp/x' }] }).settings.connections[0].runsDir, undefined);
});

test('the settings page copies a skill to customise, and installs into OpenCode only when asked', async () => {
  const claude = tmpDir('claude');
  const opencode = tmpDir('opencode');
  const app = await startServer({ env: { DOCKET_NOTEBOOKS_CLAUDE_DIR: claude, DOCKET_NOTEBOOKS_OPENCODE_CONFIG: opencode } });
  try {
    const got = (await app.call('/api/settings')).data;
    assert.equal(got.skillPlaces.where, 'app');
    assert.deepEqual([got.skillPlaces.places.claude.available, got.skillPlaces.places.hermes.available], [true, false]);
    const all = got.skills.length;
    assert.deepEqual([got.installs.opencode.available, got.installs.opencode.skills.length, got.installs.opencode.skills.every((s) => s.state === 'missing'), got.installs.hermes.available], [true, all, true, false]);
    assert.ok(!fs.existsSync(path.join(opencode, 'skills')));
    assert.ok(!fs.existsSync(path.join(claude, 'skills')));
    assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place: 'hermes' } })).status, 400);
    assert.equal((await app.call('/api/skills/install', { method: 'POST', body: { target: 'hermes' } })).status, 400);
    assert.equal((await app.call('/api/skills/install', { method: 'POST', body: { target: 'claude' } })).status, 400);
    const put = (await app.call('/api/skills/install', { method: 'POST', body: { target: 'opencode' } })).data;
    assert.deepEqual([put.installed.length, put.installs.opencode.skills.every((s) => s.state === 'current')], [all, true]);
    assert.ok(fs.existsSync(path.join(opencode, 'skills', 'docket-notebooks-study-notes', 'SKILL.md')));
    assert.equal((await app.call('/api/skills/install-as', { method: 'POST', body: { target: 'opencode', name: 'docket-notebooks-study-notes' } })).status, 409);

    // OpenCode as the place skills are read from: the installed copy, once edited, is the one summaries use.
    assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place: 'opencode' } })).data.skillPlaces.where, 'opencode');
    assert.equal((await app.call('/api/skills/docket-notebooks-study-notes')).data.skill.dir, null);
    fs.appendFileSync(path.join(opencode, 'skills', 'docket-notebooks-study-notes', 'SKILL.md'), '\nMy rule.');
    assert.match((await app.call('/api/skills/docket-notebooks-study-notes')).data.skill.dir, /skills\/docket-notebooks-study-notes$/);

    assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place: 'claude' } })).data.skillPlaces.own.endsWith(`${path.basename(claude)}/skills`), true);
    const copied = (await app.call('/api/skills/docket-notebooks-study-notes/copy', { method: 'POST', body: { as: 'my-notes' } })).data;
    assert.equal(copied.name, 'my-notes');
    assert.ok(copied.skills.some((k) => k.name === 'my-notes'));
    const { skill } = (await app.call('/api/skills/my-notes')).data;
    assert.match(skill.dir, /skills\/my-notes$/);
    assert.equal((await app.call('/api/skills/docket-notebooks-study-notes/copy', { method: 'POST', body: { as: 'my-notes' } })).data.error, 'taken');
    assert.equal((await app.call('/api/skills/docket-notebooks-study-notes/copy', { method: 'POST', body: { as: 'Bad Name' } })).data.error, 'name');
    assert.equal((await app.call('/api/skills/nope/copy', { method: 'POST', body: { as: 'x' } })).status, 404);
  } finally { app.stop(); }
});

test('the settings page says whether Claude Code has the plugin, and asks again when told to', async () => {
  const plugin = tmpDir('plugin');
  fs.cpSync(path.join(ROOT, 'skills'), path.join(plugin, 'skills'), { recursive: true });
  const env = { FAKE_CLAUDE_PLUGIN: plugin };
  const app = await startServer({ env });
  try {
    const conns = { connections: [{ id: 'c1', kind: 'claude', name: 'Claude', bin: path.join(ROOT, 'test', 'fake-claude.js') }] };
    await app.call('/api/settings', { method: 'PUT', body: { settings: conns } });
    const first = (await app.call('/api/skills/plugin', { method: 'POST', body: {} })).data.plugin;
    assert.deepEqual([first.state, first.version], ['on', '0.1.0']);
    assert.equal(first.marketplace, ROOT.split(path.sep).join('/').replace(os.homedir().split(path.sep).join('/'), '~'));
    fs.appendFileSync(path.join(plugin, 'skills', 'overview', 'SKILL.md'), '\nOlder words.');
    assert.equal((await app.call('/api/skills/plugin', { method: 'POST', body: { fresh: true } })).data.plugin.state, 'old');
  } finally { app.stop(); }
});
