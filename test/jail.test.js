// The sandbox the agents run in on macOS and Linux (server/jail.js, copied from docket-gits), and how a run of
// Hermes or OpenCode is put in it. The sandboxes themselves can only be tried on those systems: on Windows the
// tests that need one are skipped, and only the profile and the decision to fence are checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as jail from '../server/jail.js';
import { fenced, loopbackPort, makeRun } from '../server/providers/agent-run.js';
import { DATA_DIR } from '../server/paths.js';
import { ROOT } from './helpers.js';

const SKILL = { name: 'docket-notebooks-study-notes', dir: path.join(ROOT, 'skills', 'study-notes') };
const linuxOnly = { skip: (process.platform !== 'linux' || !jail.available()) && 'Linux with bubblewrap only' };

test('profile: real paths, quoted; ~ is the home folder; only the listed ports', { skip: process.platform === 'win32' && 'POSIX paths' }, () => {
  const p = jail.profile({ denyRead: ['~/.ssh', '/tmp/a "b"\\c'], allowWrite: ['/tmp/w'], ports: [8080], home: '/Users/u' });
  assert.match(p, /\(deny file-read\* \(subpath "[^"]*\/Users\/u\/\.ssh"\)/);
  assert.match(p, /\(subpath "[^"]*\/a \\"b\\"\\\\c"\)/);
  assert.match(p, /\(allow network-outbound \(remote ip "localhost:8080"\)\)/);
  assert.doesNotMatch(jail.profile({}), /allow network-outbound/);
});

test('wrap: on Linux ~ is the home of the process that wraps, not the HOME the command gets', { skip: process.platform === 'darwin' && 'macOS writes the profile here' }, () => {
  const [, args] = jail.wrap('/bin/true', [], { denyRead: ['~/.ssh'], ports: [] });
  assert.equal(JSON.parse(args[2]).fence.home, os.homedir());
  assert.equal(JSON.parse(jail.wrap('/bin/true', [], { home: '/srv/u' })[1][2]).fence.home, '/srv/u');
});

test('bwrapArgs: writable paths, read-only exceptions in them, then unreadable paths over both', { skip: process.platform === 'win32' && 'POSIX paths' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = path.join(dir, 'w');
  fs.mkdirSync(path.join(w, 'secret'), { recursive: true });
  fs.writeFileSync(path.join(w, 'ro'), 'r');
  const a = jail.bwrapArgs({ allowWrite: [w], denyWrite: [path.join(w, 'ro')], denyRead: [path.join(w, 'secret'), path.join(dir, 'gone')] });
  const s = a.join(' ');
  assert.ok(s.startsWith('--unshare-all --die-with-parent --new-session --ro-bind / / --dev /dev --proc /proc'));
  assert.ok(s.includes(`--ro-bind ${path.join(w, 'ro')} ${path.join(w, 'ro')}`));
  assert.ok(s.includes(`--tmpfs ${path.join(w, 'secret')} --remount-ro ${path.join(w, 'secret')}`));
  assert.ok(!s.includes('gone'));
});

test('an agent is fenced only where a sandbox exists and the model server is on loopback', (t) => {
  const run = makeRun('test', SKILL, 'skills');
  t.after(run.remove);
  assert.deepEqual([loopbackPort('http://127.0.0.1:8080/v1'), loopbackPort('http://localhost/v1'), loopbackPort('https://models.example.com/v1'), loopbackPort('nope')], [8080, 80, null, null]);
  assert.equal(fenced('agent', ['x'], run, 'https://models.example.com/v1').jailed, false);
  const f = fenced('agent', ['x'], run, 'http://127.0.0.1:8080/v1');
  if (process.platform === 'win32' || !jail.available()) {
    assert.deepEqual(f, { cmd: 'agent', args: ['x'], jailed: false });
  } else {
    assert.equal(f.jailed, true);
    assert.ok(f.args.join(' ').includes('agent'));
  }
});

test('the Linux sandbox: the agent writes its run folder, not its skill; it can’t read the app’s data; it reaches only the model port', linuxOnly, async (t) => {
  const run = makeRun('test', SKILL, 'skills');
  t.after(run.remove);
  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const model = http.createServer((q, s) => s.end('model'));
  const other = http.createServer((q, s) => s.end('other'));
  const [modelPort, otherPort] = [await listen(model), await listen(other)];
  t.after(() => { model.close(); other.close(); });
  const skillFile = path.join(run.skillDir, 'SKILL.md');
  const probe = `
const fs = require('fs'), http = require('http');
const r = {};
const tryIt = (k, f) => { try { f(); r[k] = 'ok'; } catch (e) { r[k] = e.code; } };
tryIt('writeSkill', () => fs.appendFileSync(${JSON.stringify(skillFile)}, 'x'));
tryIt('writeWork', () => fs.writeFileSync(${JSON.stringify(path.join(run.work, 'out.txt'))}, 'x'));
tryIt('readData', () => fs.readdirSync(${JSON.stringify(DATA_DIR)}).length || (() => { throw Object.assign(new Error(), { code: 'EMPTY' }); })());
const get = (port) => new Promise((res) => http.get({ host: '127.0.0.1', port, timeout: 3000 }, (x) => { let b = ''; x.on('data', (d) => b += d); x.on('end', () => res(b)); }).on('error', (e) => res(e.code)));
(async () => { r.model = await get(${modelPort}); r.other = await get(${otherPort}); console.log(JSON.stringify(r)); })();`;
  const f = fenced(process.execPath, ['-e', probe], run, `http://127.0.0.1:${modelPort}/v1`);
  assert.equal(f.jailed, true);
  const out = await new Promise((resolve) => {
    const child = spawn(f.cmd, f.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('close', () => resolve(stdout));
  });
  const r = JSON.parse(out.trim().split('\n').pop());
  assert.notEqual(r.writeSkill, 'ok');
  assert.equal(r.writeWork, 'ok');
  assert.notEqual(r.readData, 'ok');
  assert.deepEqual([r.model, r.other], ['model', 'ECONNREFUSED']);
});
