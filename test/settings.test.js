// Settings as the page sends them, the memory check, and the settings API with a stand-in model server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, DEFAULTS, Settings, migrateConnection, settingsRoutes, stepProblemFor } from '../server/settings.js';
import { makeProvider } from '../server/providers/index.js';
import { Skills } from '../server/skills.js';
import { memoryWait } from '../server/memory.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, tmpDir, ROOT } from './helpers.js';
import { modelServer } from './model-server.js';

const conn = { id: 'c1', kind: 'local', name: 'Local LLM', baseUrl: 'http://127.0.0.1:8080/v1' };
const STEPS = { part: 'docket-notebooks-study-notes-part', piece: 'docket-notebooks-study-notes-piece', join: 'docket-notebooks-study-notes-join', book: 'docket-notebooks-study-notes-book' };
const method = { id: 'm1', name: 'Study', connection: 'c1', model: 'local-model', steps: STEPS };
// Every step skill fits but those not named after study notes.
const CHECK = { stepProblem: (step, name) => (name === STEPS[step] ? null : { code: 'not_found' }) };

test('settings are checked field by field', () => {
  const ok = checkSettings({ connections: [conn], methods: [method] }, CHECK).settings;
  assert.deepEqual(ok.connections[0], conn);
  assert.deepEqual(ok.methods[0], { ...method, description: '', effort: '', language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 });
  assert.deepEqual(ok.memory, DEFAULTS.memory);
  assert.deepEqual(checkSettings({ connections: [conn], methods: [{ ...method, steps: { ...STEPS, join: 'nope' } }] }, CHECK), { error: 'method_skill', at: 0, step: 'join', problem: { code: 'not_found' } });
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, connection: 'zz' }] }, CHECK).error, 'method_connection');
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'cloud' }] }).error, 'connection');
  // A model server is given as an http(s) address, and a local LLM needs a model for each method.
  assert.deepEqual(checkSettings({ connections: [{ ...conn, baseUrl: 'file:///etc/passwd' }] }), { error: 'base_url', at: 0 });
  assert.deepEqual(checkSettings({ connections: [conn], methods: [{ ...method, model: '' }] }, CHECK), { error: 'method_model', at: 0 });
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'hermes' }] }).error, 'connection');
  assert.equal(checkSettings({ connections: [{ ...conn, bin: 'x' }] }).settings.connections[0].bin, undefined);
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

test('connections saved as OpenCode, Hermes Agent or the first local kind are read as local LLMs at the same server', () => {
  const file = path.join(tmpDir('old-settings'), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({
    connections: [
      { id: 'c1', kind: 'opencode', name: 'OpenCode', bin: 'opencode', baseUrl: 'http://127.0.0.1:8080/v1' },
      { id: 'c2', kind: 'hermes', name: 'Hermes', bin: 'hermes', baseUrl: '', runsDir: '~/runs' },
      { id: 'c3', kind: 'local', name: 'Direct', baseUrl: 'http://127.0.0.1:8080', checkLoaded: true, jsonSchema: true },
      { id: 'c4', kind: 'claude', name: 'Claude', bin: 'claude' },
    ],
    methods: [{ ...method, connection: 'c2', effort: 'high' }, { ...method, id: 'm2', connection: 'c4', effort: 'high' }],
  }));
  const saved = new Settings(file).get();
  assert.deepEqual(saved.connections, [
    { id: 'c1', kind: 'local', name: 'OpenCode', baseUrl: 'http://127.0.0.1:8080/v1' },
    { id: 'c2', kind: 'local', name: 'Hermes', baseUrl: '', runsDir: '~/runs' },
    { id: 'c3', kind: 'local', name: 'Direct', baseUrl: 'http://127.0.0.1:8080/v1' },
    { id: 'c4', kind: 'claude', name: 'Claude', bin: 'claude' },
  ]);
  assert.deepEqual(saved.methods.map((m) => m.effort), ['', 'high']);
  assert.deepEqual(migrateConnection({ id: 'c5', kind: 'local', name: 'L', baseUrl: 'http://127.0.0.1:8070/llm/v1' }).baseUrl, 'http://127.0.0.1:8070/llm/v1');
});

let s;
let models;
before(async () => { s = await startServer(); models = await modelServer(['local-model']); });
after(() => { s.stop(); models.close(); });

test('saved summary methods are offered for starting, and a connection can be checked', async () => {
  const settings = { connections: [{ ...conn, baseUrl: models.url }], methods: [method] };
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings } })).status, 200);
  const got = (await s.call('/api/settings')).data;
  assert.equal(got.settings.methods[0].name, 'Study');
  assert.ok(got.skills.some((k) => k.name === 'docket-notebooks-study-notes'));
  assert.ok(got.memory.totalGB > 0);
  // Where each kind of connection keeps its run records: a local LLM in the app's data, Claude Code in its own home.
  assert.equal(got.records.local, path.join(s.dataDir, 'workspaces', 'default', 'runs').split(path.sep).join('/').replace(os.homedir().split(path.sep).join('/'), '~'));
  assert.match(got.records.claude, /\/projects\/[^/]*-claude-cwd$/);
  assert.deepEqual((await s.call('/api/methods')).data.methods, [{ id: 'm1', name: 'Study', description: '' }]);
  const check = (await s.call('/api/connections/check', { method: 'POST', body: { connection: settings.connections[0] } })).data;
  assert.deepEqual(check.models.map((m) => m.id), ['local-model']);
  // A server that isn't there, and one not set.
  assert.equal((await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...conn, baseUrl: 'http://127.0.0.1:9/v1' } } })).data.error, 'server_unreachable');
  assert.equal((await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...conn, baseUrl: '' } } })).data.error, 'no_server');
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings: { connections: [{ ...conn, kind: 'opencode' }] } } })).status, 400);
});

test('first-run setup lists the usual local model servers that answer, with their models, and saves nothing', async () => {
  const dir = tmpDir();
  const settings = new Settings(path.join(dir, 'settings.json'));
  const route = settingsRoutes(settings, {
    skills: null, memoryNow: async () => ({}), makeConnection: (connection) => makeProvider({ connection, model: '' }),
    setupServers: [models.url, 'http://127.0.0.1:9/v1'],
  });
  const r = await route({ method: 'POST' }, '/api/setup/detect', async () => ({}));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.local, [{ baseUrl: models.url, models: [{ id: 'local-model' }] }]);
  // Claude Code is offered with its models when its command is on this PC, and left out when it is not.
  assert.ok(r.body.claude === null || r.body.claude.models.length > 0);
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false);
});

test('where skills are read from is the app or Claude Code; OpenCode or Hermes saved earlier is read as the app', () => {
  assert.equal(checkSettings({ skillsFrom: 'claude' }).settings.skillsFrom, 'claude');
  for (const old of ['hermes', 'opencode']) {
    assert.equal(checkSettings({ skillsFrom: old }).settings.skillsFrom, 'app');
    const file = path.join(tmpDir('old-place'), 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ skillsFrom: old }));
    assert.equal(new Settings(file).get().skillsFrom, 'app');
  }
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
  const old = path.join(s.dataDir, 'workspaces', 'default', 'skills', 'my-notes');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'SKILL.md'), '---\nname: my-notes\ndescription: Mine.\nmetadata:\n  output: notes\n---\nBe brief.');
  for (const l of ['section', 'chunk', 'combine', 'book']) fs.writeFileSync(path.join(old, `${l}.md`), `Do ${l}.`);
  assert.deepEqual((await put({ ...STEPS, part: 'my-notes' })).data.problem, { code: 'legacy' });
  assert.equal((await s.call('/api/settings')).data.skills.find((k) => k.name === 'my-notes').layer, 'legacy');
  // A method saved before the layers with that skill, as the settings file has it: read with it in every step.
  const skills = new Skills({ appDir: path.join(ROOT, 'skills'), dataDir: path.join(s.dataDir, 'workspaces', 'default', 'skills') });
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

test('a local LLM connection may name its run records folder, as a full path or under ~/', () => {
  const runsOf = (runsDir) => checkSettings({ connections: [{ ...conn, runsDir }] });
  assert.equal(runsOf('').settings.connections[0].runsDir, undefined);
  assert.equal(runsOf('~/llm-runs').settings.connections[0].runsDir, '~/llm-runs');
  assert.equal(runsOf(path.resolve('/tmp/llm-runs')).settings.connections[0].runsDir, path.resolve('/tmp/llm-runs'));
  assert.deepEqual(runsOf('llm-runs'), { error: 'runs_dir', at: 0 });
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C', runsDir: '/tmp/x' }] }).settings.connections[0].runsDir, undefined);
});

test('the settings page installs the app’s skills into the Agent Skills folder when asked, and copies a skill to customise', async () => {
  const claude = tmpDir('claude');
  const agents = path.join(tmpDir('home'), '.agents'); // not there yet: installing makes it
  const app = await startServer({ env: { DOCKET_NOTEBOOKS_CLAUDE_DIR: claude, DOCKET_NOTEBOOKS_AGENTS_DIR: agents } });
  try {
    const got = (await app.call('/api/settings')).data;
    assert.equal(got.skillPlaces.where, 'app');
    assert.deepEqual([got.skillPlaces.places.claude.available, got.skillPlaces.places.agents.available], [true, false]);
    const all = got.skills.length;
    assert.deepEqual([got.installs.agents.skills.length, got.installs.agents.skills.every((s) => s.state === 'missing')], [all, true]);
    assert.ok(!fs.existsSync(agents), 'nothing is written until asked');
    for (const place of ['hermes', 'opencode', 'agents']) assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place } })).status, 400, place);
    assert.equal((await app.call('/api/skills/install', { method: 'POST', body: { target: 'claude' } })).status, 400);
    const put = (await app.call('/api/skills/install', { method: 'POST', body: { target: 'agents' } })).data;
    assert.deepEqual([put.installed.length, put.installs.agents.skills.every((s) => s.state === 'current'), put.skillPlaces.places.agents.available], [all, true, true]);
    assert.ok(fs.existsSync(path.join(agents, 'skills', 'docket-notebooks-study-notes', 'SKILL.md')));
    assert.equal((await app.call('/api/skills/install-as', { method: 'POST', body: { target: 'agents', name: 'docket-notebooks-study-notes' } })).status, 409);

    // The Agent Skills folder as the place skills are read from: the installed copy, once edited, is the one summaries use.
    assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place: 'agents' } })).data.skillPlaces.where, 'agents');
    assert.equal((await app.call('/api/skills/docket-notebooks-study-notes')).data.skill.dir, null);
    fs.appendFileSync(path.join(agents, 'skills', 'docket-notebooks-study-notes', 'SKILL.md'), '\nMy rule.');
    assert.match((await app.call('/api/skills/docket-notebooks-study-notes')).data.skill.dir, /skills\/docket-notebooks-study-notes$/);
    assert.equal((await app.call('/api/settings')).data.skills.find((k) => k.name === 'docket-notebooks-study-notes').from, 'agents', 'the list says where it was read from');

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
