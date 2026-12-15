// Workspaces: the move of a data folder from before them, the list, and what each one keeps apart through the API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as workspaces from '../server/workspaces.js';
import { readJson } from '../server/store.js';
import { startServer, tmpDir } from './helpers.js';

test('a data folder from before workspaces moves into the default workspace, with memory kept for every workspace', () => {
  const data = tmpDir('ws-migrate');
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ connections: [{ id: 'c1', kind: 'claude', name: 'C' }], memory: { enabled: false } }));
  fs.mkdirSync(path.join(data, 'books', 'b1'), { recursive: true });
  fs.mkdirSync(path.join(data, 'skills', 'mine'), { recursive: true });
  fs.writeFileSync(path.join(data, 'auth.json'), '{}');
  assert.equal(workspaces.migrate(data), true);
  const dir = workspaces.dataOf(data, 'default');
  assert.ok(fs.existsSync(path.join(dir, 'books', 'b1')));
  assert.ok(fs.existsSync(path.join(dir, 'skills', 'mine')));
  assert.ok(fs.existsSync(path.join(data, 'auth.json')));
  assert.deepEqual(readJson(path.join(dir, 'settings.json')), { connections: [{ id: 'c1', kind: 'claude', name: 'C' }] });
  assert.deepEqual(readJson(workspaces.appFile(data)), { memory: { enabled: false } });
  assert.deepEqual(workspaces.list(data), [{ id: 'default', name: 'Default' }]);
  // Once moved, nothing moves again.
  assert.equal(workspaces.migrate(data), false);
});

test('a workspace is made with a name, may start with another one’s settings, and can be renamed', () => {
  const data = tmpDir('ws-list');
  workspaces.migrate(data);
  fs.writeFileSync(path.join(workspaces.dataOf(data, 'default'), 'settings.json'), JSON.stringify({ connections: [{ id: 'c1', kind: 'claude', name: 'C' }], memory: { enabled: false } }));
  assert.throws(() => workspaces.create(data, { name: '  ' }), /invalid name/);
  assert.throws(() => workspaces.create(data, { name: 'x'.repeat(41) }), /invalid name/);
  const copy = workspaces.create(data, { name: ' Work\n', copyFrom: 'default' });
  assert.match(copy.id, /^w[0-9a-f]{6}$/);
  assert.equal(copy.name, 'Work');
  assert.deepEqual(readJson(path.join(workspaces.dataOf(data, copy.id), 'settings.json')), { connections: [{ id: 'c1', kind: 'claude', name: 'C' }] });
  const empty = workspaces.create(data, { name: 'Home' });
  assert.equal(fs.existsSync(path.join(workspaces.dataOf(data, empty.id), 'settings.json')), false);
  assert.equal(workspaces.rename(data, empty.id, 'Personal'), 'Personal');
  assert.deepEqual(workspaces.list(data).map((w) => w.name), ['Default', 'Work', 'Personal']);
  assert.throws(() => workspaces.rename(data, 'nope', 'X'), /not found/);
});

let s;
before(async () => { s = await startServer({ env: { DOCKET_NOTEBOOKS_FAKE_LLM: '1' } }); });
after(() => s.stop());

test('each workspace has its own bookshelf and settings; memory is the same in all of them', async () => {
  const first = (await s.call('/api/workspaces')).data;
  assert.deepEqual(first, { workspace: { id: 'default', name: 'Default' }, workspaces: [{ id: 'default', name: 'Default' }] });
  assert.equal((await s.call('/api/workspaces', { method: 'POST', body: { name: '' } })).data.error, 'workspace_name');
  const { workspace } = (await s.call('/api/workspaces', { method: 'POST', body: { name: 'Work' } })).data;
  const inW = (headers = {}) => ({ headers: { 'X-Docket-Workspace': workspace.id, ...headers } });
  assert.deepEqual((await s.call('/api/workspaces', inW())).data.workspace, workspace);
  // A book added in the default workspace is not on the other one's shelf.
  const file = path.join(tmpDir('ws-book'), 'book.md');
  fs.writeFileSync(file, '# One\n\nSome text.\n');
  assert.equal((await s.call('/api/books', { method: 'POST', body: { path: file } })).status, 201);
  assert.equal((await s.call('/api/books')).data.books.length, 1);
  assert.equal((await s.call('/api/books', inW())).data.books.length, 0);
  // Connections are the workspace's; memory is the PC's.
  const conn = { id: 'c1', kind: 'claude', name: 'Claude' };
  const put = (settings, opts = {}) => s.call('/api/settings', { method: 'PUT', body: { settings }, ...opts });
  assert.equal((await put({ connections: [conn], memory: { enabled: true, minAvailableGB: 7, maxUsedPercent: 80, checkIntervalSec: 30 } }, inW())).status, 200);
  const other = (await s.call('/api/settings')).data.settings;
  assert.deepEqual(other.connections, []);
  assert.equal(other.memory.minAvailableGB, 7);
  // Renamed, and an unknown workspace in the header is the first one.
  assert.equal((await s.call('/api/workspaces', { method: 'PUT', body: { id: workspace.id, name: 'Office' } })).status, 200);
  assert.deepEqual((await s.call('/api/workspaces', { headers: { 'X-Docket-Workspace': 'nope' } })).data.workspaces.map((w) => w.name), ['Default', 'Office']);
  assert.equal((await s.call('/api/workspaces', { headers: { 'X-Docket-Workspace': 'nope' } })).data.workspace.id, 'default');
  assert.equal((await s.call('/api/workspaces', { method: 'PUT', body: { id: 'nope', name: 'X' } })).status, 404);
});
