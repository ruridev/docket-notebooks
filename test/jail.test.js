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
import net from 'node:net';
import { fenced, loopbackPort, makeRun, sandboxHere, serverOf } from '../server/providers/agent-run.js';
import { startHostProxy } from '../server/hostproxy.js';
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

test('an agent is fenced wherever this PC has a sandbox, and runs as it is where it has none', async (t) => {
  const run = makeRun('test', SKILL, 'skills');
  t.after(run.remove);
  assert.deepEqual([loopbackPort('http://127.0.0.1:8080/v1'), loopbackPort('http://localhost/v1'), loopbackPort('https://models.example.com/v1'), loopbackPort('nope')], [8080, 80, null, null]);
  assert.deepEqual([serverOf('https://Models.example.com/v1'), serverOf('http://[2001:db8::1]:8080/v1'), serverOf('ftp://x'), serverOf('nope')],
    [{ host: 'models.example.com', port: 443 }, { host: '2001:db8::1', port: 8080 }, null, null]);
  assert.equal(sandboxHere(), process.platform !== 'win32' && jail.available());
  for (const url of ['http://127.0.0.1:8080/v1', 'https://models.example.com/v1']) {
    const f = await fenced('agent', ['x'], run, url);
    if (!sandboxHere()) assert.deepEqual(f, { cmd: 'agent', args: ['x'], env: {}, jailed: false });
    else {
      assert.equal(f.jailed, true, url);
      assert.ok(f.args.join(' ').includes('agent'));
    }
  }
});

test('a model server off this PC is reached, in the sandbox, only through the run\'s own proxy to that host and port', { skip: process.platform === 'darwin' && 'the port is in the macOS profile' }, async (t) => {
  const run = makeRun('test', SKILL, 'skills');
  t.after(run.remove);
  const f = await fenced('agent', ['x'], run, 'https://models.example.com/v1', { sandbox: true });
  assert.equal(f.jailed, true);
  const proxyPort = Number(new URL(f.env.HTTPS_PROXY).port);
  assert.equal(f.env.HTTP_PROXY, f.env.HTTPS_PROXY);
  assert.equal(f.env.NO_PROXY, '127.0.0.1,localhost,::1');
  assert.deepEqual(JSON.parse(f.args[2]).ports, [proxyPort]);
  const status = (target) => new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    s.once('data', (d) => { s.destroy(); resolve(Number(String(d).split(' ')[1])); });
    s.on('error', reject);
  });
  assert.equal(await status('evil.example.com:443'), 403);
  assert.equal(await status('models.example.com:80'), 403);
  run.remove();
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(status('models.example.com:443'), { code: 'ECONNREFUSED' });
});

test('startHostProxy: only the allowed host:port, as a tunnel or forwarded', async (t) => {
  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const echo = net.createServer((s) => s.pipe(s));
  const web = http.createServer((q, s) => s.end(`hello ${q.url}`));
  const [echoPort, webPort] = [await listen(echo), await listen(web)];
  const proxy = await startHostProxy([{ host: '127.0.0.1', port: echoPort }, { host: '127.0.0.1', port: webPort }]);
  t.after(async () => { await proxy.close(); echo.close(); web.close(); });
  const tunnel = await new Promise((resolve, reject) => {
    const s = net.connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\n\r\n`));
    s.once('data', (d) => resolve({ status: Number(String(d).split(' ')[1]), s }));
    s.on('error', reject);
  });
  assert.equal(tunnel.status, 200);
  const back = new Promise((r) => tunnel.s.once('data', (d) => r(String(d))));
  tunnel.s.write('ping');
  assert.equal(await back, 'ping');
  tunnel.s.destroy();
  const get = (url) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: proxy.port, path: url }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }));
  assert.deepEqual(await get(`http://127.0.0.1:${webPort}/v1/models`), { status: 200, body: 'hello /v1/models' });
  assert.equal((await get('http://evil.example.com/x')).status, 403);
  assert.equal((await get(`http://localhost:${webPort}/x`)).status, 403);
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
  const f = await fenced(process.execPath, ['-e', probe], run, `http://127.0.0.1:${modelPort}/v1`);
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
