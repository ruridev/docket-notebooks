// Settings as the page sends them, the memory check, and the settings API with a stand-in Hermes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, DEFAULTS } from '../server/settings.js';
import { memoryWait } from '../server/memory.js';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tmpDir, ROOT } from './helpers.js';

const conn = { id: 'c1', kind: 'hermes', name: 'Hermes' };
const method = { id: 'm1', name: 'Study', connection: 'c1', model: '', skill: 'docket-notebooks-study-notes' };
const FAKE_HERMES = path.join(ROOT, 'test', 'fake-hermes.js');

test('settings are checked field by field', () => {
  const ok = checkSettings({ connections: [conn], methods: [method] }, { skillNames: ['docket-notebooks-study-notes'] }).settings;
  assert.deepEqual(ok.connections[0], { ...conn, bin: 'hermes' });
  assert.deepEqual(ok.methods[0], { ...method, description: '', effort: '', language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 });
  assert.deepEqual(ok.memory, DEFAULTS.memory);
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, skill: 'nope' }] }, { skillNames: ['docket-notebooks-study-notes'] }).error, 'method_skill');
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, connection: 'zz' }] }, { skillNames: ['docket-notebooks-study-notes'] }).error, 'method_connection');
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'cloud' }] }).error, 'connection');
  const odd = checkSettings({ connections: [conn], methods: [{ ...method, effort: 'max', contextTokens: -5, extra: 1 }] }, { skillNames: ['docket-notebooks-study-notes'] }).settings.methods[0];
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
  assert.deepEqual(checkSettings({ connections: [{ ...old, kind: 'hermes' }] }, { localIds: ['c9'] }).settings.connections[0], { id: 'c9', kind: 'hermes', name: 'Local LLM', bin: 'hermes' });
});

let s;
before(async () => { s = await startServer(); });
after(() => s.stop());

test('saved summary methods are offered for starting, and a connection can be checked', async () => {
  const settings = { connections: [{ ...conn, bin: FAKE_HERMES }], methods: [method] };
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
  assert.deepEqual(check.models, []);
  assert.equal((await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...conn, bin: path.join(tmpDir('none'), 'hermes') } } })).data.error, 'cli_missing');
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings: { connections: [{ ...conn, kind: 'local' }] } } })).status, 400);
});

test('where skills are read from is one of the app, Claude Code and Hermes', () => {
  assert.equal(checkSettings({ skillsFrom: 'hermes' }).settings.skillsFrom, 'hermes');
  assert.equal(checkSettings({ skillsFrom: '../x' }).settings.skillsFrom, 'app');
  assert.equal(checkSettings({}).settings.skillsFrom, 'app');
});

test('a skill can be read from the settings page, and only a skill by its name', async () => {
  const { skill } = (await s.call('/api/skills/docket-notebooks-study-notes')).data;
  assert.deepEqual([skill.dir, skill.problem, skill.canUpdate], [null, null, false]);
  assert.ok(skill.register.ko);
  assert.deepEqual(Object.keys(skill.prompts), ['section', 'chunk', 'combine', 'book']);
  assert.equal((await s.call('/api/skills/nope')).status, 404);
  assert.equal((await s.call('/api/skills/..%2Fsettings')).status, 404);
});

test('a Claude Code connection is kept with its command', () => {
  const r = checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'Claude' }], methods: [{ id: 'm2', name: 'Detailed', connection: 'c2', model: 'opus', effort: 'high', skill: 'docket-notebooks-study-notes' }] }, { skillNames: ['docket-notebooks-study-notes'] }).settings;
  assert.deepEqual(r.connections[0], { id: 'c2', kind: 'claude', name: 'Claude', bin: 'claude' });
  assert.equal(r.methods[0].effort, 'high');
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C' }], methods: [{ id: 'm', name: 'M', connection: 'c2', effort: 'on', skill: 'docket-notebooks-study-notes' }] }, { skillNames: ['docket-notebooks-study-notes'] }).settings.methods[0].effort, '');
});

test('a Hermes connection may name its run records folder, as a full path or under ~/', () => {
  const runsOf = (runsDir) => checkSettings({ connections: [{ ...conn, runsDir }] });
  assert.equal(runsOf('').settings.connections[0].runsDir, undefined);
  assert.equal(runsOf('~/hermes-runs').settings.connections[0].runsDir, '~/hermes-runs');
  assert.equal(runsOf(path.resolve('/tmp/hermes-runs')).settings.connections[0].runsDir, path.resolve('/tmp/hermes-runs'));
  assert.deepEqual(runsOf('hermes-runs'), { error: 'runs_dir', at: 0 });
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C', runsDir: '/tmp/x' }] }).settings.connections[0].runsDir, undefined);
});

test('the settings page puts the skills into Claude Code only when asked, and reads them from there', async () => {
  const claude = tmpDir('claude');
  const app = await startServer({ env: { DOCKET_NOTEBOOKS_CLAUDE_DIR: claude } });
  try {
    const places = (await app.call('/api/settings')).data.skillPlaces;
    assert.equal(places.where, 'app');
    assert.deepEqual([places.places.claude.available, places.places.claude.missing.length, places.places.hermes.available], [true, 4, false]);
    assert.ok(!fs.existsSync(path.join(claude, 'skills')));
    assert.equal((await app.call('/api/skills/place', { method: 'PUT', body: { place: 'hermes' } })).status, 400);
    const put = (await app.call('/api/skills/install', { method: 'POST', body: { place: 'claude' } })).data;
    assert.deepEqual([put.installed.length, put.kept, put.skillPlaces.where, put.skillPlaces.places.claude.missing], [4, [], 'claude', []]);
    const { skill } = (await app.call('/api/skills/docket-notebooks-study-notes')).data;
    assert.match(skill.dir, /skills\/docket-notebooks-study-notes$/);
    assert.equal((await app.call('/api/settings')).data.settings.skillsFrom, 'claude');
    assert.equal((await app.call('/api/skills/docket-notebooks-study-notes/update', { method: 'POST', body: {} })).status, 409);
  } finally { app.stop(); }
});
