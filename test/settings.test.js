// Settings as the page sends them, the memory check, and the settings API with a stand-in model server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, DEFAULTS } from '../server/settings.js';
import { memoryWait } from '../server/memory.js';
import { startServer } from './helpers.js';
import { startLlmServer } from './llm-server.js';

const conn = { id: 'c1', kind: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:8080' };
const method = { id: 'm1', name: 'Study', connection: 'c1', model: 'small', skill: 'study-notes' };

test('settings are checked field by field, and a server off this PC is refused', () => {
  const ok = checkSettings({ connections: [conn], methods: [method] }, { skillNames: ['study-notes'] }).settings;
  assert.deepEqual(ok.connections[0], { ...conn, checkLoaded: true, jsonSchema: true });
  assert.deepEqual(ok.methods[0], { ...method, description: '', effort: 'off', language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 });
  assert.deepEqual(ok.memory, DEFAULTS.memory);
  assert.deepEqual(checkSettings({ connections: [{ ...conn, baseUrl: 'http://10.0.0.2:8080' }] }), { error: 'address', at: 0 });
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, skill: 'nope' }] }, { skillNames: ['study-notes'] }).error, 'method_skill');
  assert.equal(checkSettings({ connections: [conn], methods: [{ ...method, connection: 'zz' }] }, { skillNames: ['study-notes'] }).error, 'method_connection');
  assert.equal(checkSettings({ connections: [{ ...conn, kind: 'cloud' }] }).error, 'connection');
  const odd = checkSettings({ connections: [conn], methods: [{ ...method, effort: 'max', contextTokens: -5, extra: 1 }] }, { skillNames: ['study-notes'] }).settings.methods[0];
  assert.equal(odd.effort, 'off');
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

let s;
let llm;
before(async () => {
  llm = await startLlmServer({ models: [{ id: 'small', status: 'loaded' }] });
  s = await startServer();
});
after(async () => { s.stop(); await llm.stop(); });

test('saved summary methods are offered for starting, and a connection can be checked', async () => {
  const settings = { connections: [{ ...conn, baseUrl: llm.url }], methods: [method] };
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings } })).status, 200);
  const got = (await s.call('/api/settings')).data;
  assert.equal(got.settings.methods[0].name, 'Study');
  assert.ok(got.skills.some((k) => k.name === 'study-notes'));
  assert.ok(got.memory.totalGB > 0);
  assert.deepEqual((await s.call('/api/methods')).data.methods, [{ id: 'm1', name: 'Study', description: '' }]);
  const check = (await s.call('/api/connections/check', { method: 'POST', body: { connection: settings.connections[0] } })).data;
  assert.deepEqual(check.models.map((m) => [m.id, m.loaded]), [['small', true]]);
  assert.equal((await s.call('/api/connections/check', { method: 'POST', body: { connection: { ...conn, baseUrl: 'http://example.com' } } })).data.error, 'address');
  assert.equal((await s.call('/api/settings', { method: 'PUT', body: { settings: { connections: [{ ...conn, baseUrl: 'http://example.com' }] } } })).status, 400);
});

test('register changes are checked: names, languages, empty texts dropped', () => {
  const ok = checkSettings({ registers: { notes: { ko: ' Mine ', ja: '', default: 'D' } } }).settings.registers;
  assert.deepEqual(ok, { notes: { ko: 'Mine', default: 'D' } });
  assert.equal(checkSettings({ registers: { 'Bad Name': { ko: 'x' } } }).error, 'register');
  assert.equal(checkSettings({ registers: { notes: { korean: 'x' } } }).error, 'register_language');
});

test('a skill can be read from the settings page, and only a skill by its name', async () => {
  const { skill } = (await s.call('/api/skills/study-notes')).data;
  assert.equal(skill.source, 'app');
  assert.match(skill.system, /\{\{register\}\}/);
  assert.deepEqual(Object.keys(skill.prompts), ['section', 'chunk', 'combine', 'book']);
  assert.equal((await s.call('/api/skills/nope')).status, 404);
  assert.equal((await s.call('/api/skills/..%2Fsettings')).status, 404);
});

test('a Claude Code connection is kept with its command', () => {
  const r = checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'Claude' }], methods: [{ id: 'm2', name: 'Detailed', connection: 'c2', model: 'opus', effort: 'high', skill: 'study-notes' }] }, { skillNames: ['study-notes'] }).settings;
  assert.deepEqual(r.connections[0], { id: 'c2', kind: 'claude', name: 'Claude', bin: 'claude' });
  assert.equal(r.methods[0].effort, 'high');
  assert.equal(checkSettings({ connections: [{ id: 'c2', kind: 'claude', name: 'C' }], methods: [{ id: 'm', name: 'M', connection: 'c2', effort: 'on', skill: 'study-notes' }] }, { skillNames: ['study-notes'] }).settings.methods[0].effort, '');
});
