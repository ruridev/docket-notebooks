// Runs docket-notebooks for real on a free port, with temporary data.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

export const tmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));

/** Starts the server; returns { base, call, stop, dataDir }. call() is signed in. */
export async function startServer({ dataDir = tmpDir('data'), env = {} } = {}) {
  const port = await freePort();
  const proc = spawn(process.execPath, ['server/index.js', `--port=${port}`], {
    cwd: ROOT,
    // Claude Code and Agent Skills folders that aren't there, unless a test makes them: never the real ones.
    env: { ...process.env, DOCKET_NOTEBOOKS_DATA: dataDir, DOCKET_NOTEBOOKS_CLAUDE_DIR: path.join(dataDir, 'no-claude'), DOCKET_NOTEBOOKS_AGENTS_DIR: path.join(dataDir, 'no-agents'), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (c) => { out += c; });
  proc.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !out.includes('docket-notebooks:'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(out.includes('docket-notebooks:'), out);

  const code = fs.readFileSync(path.join(dataDir, 'setup-code'), 'utf8').trim();
  const res = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'X-Docket-Notebooks': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'alice', password: 'correct horse', code }) });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const token = (await res.json()).token;

  // raw: bytes sent as they are, as the page sends a picked file.
  async function call(p, { method = 'GET', body, raw, headers = {} } = {}) {
    const r = await fetch(base + p, {
      method,
      headers: { 'X-Docket-Notebooks': token, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    let data = null;
    try { data = await r.json(); } catch { /* not json */ }
    return { status: r.status, data };
  }

  /** Sends a file as the page does when it is picked to be added. */
  const upload = (file, { name = path.basename(file), headers } = {}) =>
    call(`/api/books/file?name=${encodeURIComponent(name)}`, { method: 'POST', raw: fs.readFileSync(file), headers });

  return { base, call, upload, cookie, token, dataDir, output: () => out, stop: () => proc.kill() };
}
