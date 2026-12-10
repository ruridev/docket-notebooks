// What the agents that reach local models (Hermes Agent, OpenCode) share. Agents only read skills:
//   - Every call runs in a fresh run folder of its own (a new home for the agent, an empty working folder),
//     with a copy of the skill it needs in the agent's skills folder there, made read-only. The user's own
//     skills and agent settings are never handed to the agent, so nothing it does changes them; the folder
//     is removed when the call ends. With no settings of its own, the agent is told the model server.
//   - Where this PC has an OS sandbox (macOS, Linux with a working bubblewrap) the agent always runs in jail.js's:
//     it writes only its run folder, can't write the skill, can't read the user's keys or the app's data, and
//     reaches only the model server: its port on loopback, or a server elsewhere through a proxy of the run's own
//     that connects to that host and port alone (hostproxy.js). Where it has none (Windows, Linux where bubblewrap
//     can't start) the agent runs without one, as the user: the run folder alone keeps the user's skills as they
//     are, and the page says so ("No sandbox"). There is no mode to choose.
//   - Every call keeps a record: one JSONL file per run in the agent's records folder, written as it goes. The
//     first line is the one every docket app writes (runHeader), so a reader needs to know only the agent; the
//     lines after it are the agent's own events, as it printed them. The app never removes them.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './error.js';
import { filesAs } from '../skills.js';
import { agentHomes, DATA_DIR } from '../paths.js';
import * as jail from '../jail.js';
import { startHostProxy } from '../hostproxy.js';

/**
 * How to start an agent's command, as [cmd, args]: a .js file with node (the tests' stand-in, and it works the same
 * on Windows). On Windows a name is looked up on PATH with the extensions that run, and npm's .cmd launcher (which
 * can't be started without a shell) is started by the program it launches.
 */
export function command(bin, args, env = process.env, platform = process.platform) {
  const file = platform === 'win32' && !/[\\/]/.test(bin) ? onPath(bin, env, platform) || bin : bin;
  const [cmd, pre] = launcher(file);
  return [cmd, [...pre, ...args]];
}

/** A command name looked up on PATH (on Windows with PATHEXT's extensions, unless it has one), or null. */
export function onPath(name, env = process.env, platform = process.platform) {
  const exts = platform !== 'win32' || path.extname(name) ? [''] : String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean);
  for (const dir of String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
    }
  }
  return null;
}

/** How to start a file, as [cmd, args before its own]: .js with node, npm's .cmd launcher by its program, else as it is. */
export function launcher(file) {
  if (/\.js$/i.test(file)) return [process.execPath, [file]];
  if (/\.(cmd|bat)$/i.test(file)) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* unreadable: started as it is, and fails as such */ }
    const target = /"%~?dp0%?\\([^"%]+)"\s*%\*/.exec(text)?.[1];
    if (target) {
      const program = path.join(path.dirname(file), target);
      return /\.exe$/i.test(program) ? [program, []] : [process.execPath, [program]];
    }
  }
  return [file, []];
}

/** A records folder: the one in the settings (a leading ~ is the home folder), or the agent's default. */
export function recordsDir(set, fallback) {
  const s = String(set || '').trim();
  if (!s) return fallback;
  return path.resolve(/^~(?=$|[\\/])/.test(s) ? path.join(os.homedir(), s.slice(1)) : s);
}

/**
 * The first line of a run record, the same in every docket app: { type: 'docket-run', v: 1, app, agent, skills,
 * model, prompt, startedAt }, with anything only this app records in meta. skill: the step skill the run calls
 * ({ name, uses }), listed first, then the skills it uses.
 */
export const runHeader = ({ agent, skill, model, prompt, meta, now = new Date() }) => ({
  type: 'docket-run', v: 1, app: 'docket-notebooks', agent, skills: skill ? [skill.name, ...(skill.uses || []).map((u) => u.name)] : [], model, prompt, startedAt: now.toISOString(),
  ...(meta && { meta }),
});

/** A new record's file name: when it started, then a few random characters. */
export const recordName = (now = new Date()) => `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}.jsonl`;

/** The model server's { host, port } (host lower-cased, without brackets), or null for an address that isn't one. */
export function serverOf(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return { host: u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
  } catch { return null; }
}

/** The model server's port when it is on this PC's loopback (what the sandbox may reach), else null. */
export function loopbackPort(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
    return Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  } catch { return null; }
}

/** The models an OpenAI-compatible server lists at <baseUrl>/models (it loads nothing). */
export async function listModels(baseUrl, timeoutMs = 10_000) {
  let res;
  try {
    res = await fetch(`${String(baseUrl).replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ProviderError('infra', 'server_unreachable', 'the model server did not answer');
  }
  if (!res.ok) throw new ProviderError('infra', 'server_unreachable', `the model server answered ${res.status}`);
  const body = await res.json().catch(() => null);
  return (Array.isArray(body?.data) ? body.data : []).filter((m) => typeof m?.id === 'string').map((m) => ({ id: m.id, aliases: [], loaded: true, context: null }));
}

/** Whether a base URL is one the settings take: http(s) and nothing else. */
export const isServerUrl = (v) => { try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; } };

/**
 * A fresh run folder: { root, home, work, skillDir }, with the step skill's files (named as the skill is named
 * in the app) in <home>/<skillsPath>/<name>, and those of the skills it uses (skill.uses) next to it, all
 * read-only. remove() takes it all away.
 */
export function makeRun(kind, skill, skillsPath) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${kind}-`));
  const home = path.join(root, 'home');
  const work = path.join(root, 'work');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(work, { mode: 0o700 });
  let skillDir = null;
  const dirs = [];
  for (const s of skill ? [skill, ...(skill.uses || [])] : []) {
    const dir = path.join(home, skillsPath, s.name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [f, text] of Object.entries(filesAs(s.dir, s.name, null, { app: s.from === 'app' }))) fs.writeFileSync(path.join(dir, f), text, { mode: 0o444 });
    if (process.platform !== 'win32') fs.chmodSync(dir, 0o555);
    dirs.push(dir);
  }
  skillDir = dirs[0] || null;
  const closers = [];
  // Never throws: a folder something still holds is tried again a little later, and else left in the temp folder.
  const remove = () => {
    for (const close of closers.splice(0)) Promise.resolve().then(close).catch(() => {});
    stopGateway(home);
    if (process.platform !== 'win32') for (const d of dirs) { try { fs.chmodSync(d, 0o755); } catch { /* gone */ } }
    const rm = () => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); return true; } catch { return false; } };
    if (!rm()) setTimeout(rm, 10_000).unref();
  };
  return { root, home, work, skillDir, skillDirs: dirs, remove, onRemove: (close) => closers.push(close) };
}

/**
 * Hermes starts its gateway in the background in a home that has none running, and the run's fresh home never
 * has one. It is stopped when the run ends: only the one whose pid file says it belongs to this home.
 */
function stopGateway(home) {
  let g;
  try { g = JSON.parse(fs.readFileSync(path.join(home, 'gateway.pid'), 'utf8')); } catch { return; }
  const same = (a, b) => path.resolve(String(a)).toLowerCase() === path.resolve(b).toLowerCase();
  if (!Number.isInteger(g?.pid) || g.pid <= 0 || !g.hermes_home || !same(g.hermes_home, home)) return;
  try { process.kill(g.pid); } catch { /* already gone */ }
}

/** What the sandbox keeps the agent from reading: keys, the agents' own settings and records, the app's data. */
function unreadable() {
  const homes = agentHomes();
  const h = os.homedir();
  return [
    path.join(h, '.ssh'), path.join(h, '.aws'), path.join(h, '.gnupg'), path.join(h, '.config', 'gh'), path.join(h, '.netrc'),
    homes.claude, homes.opencode, homes.opencodeData,
    // Hermes' install may live in its home, so only what is the user's: keys, settings, history and records.
    ...['.env', 'auth.json', 'config.yaml', 'state.db', 'sessions', 'memories', 'runs', 'skills'].map((f) => path.join(homes.hermes, f)),
    DATA_DIR,
  ];
}

/** Whether this PC has the OS sandbox agents run in (sandbox-exec on macOS, a working bubblewrap on Linux). */
export const sandboxHere = () => jail.available();

const LOOPBACK = '127.0.0.1,localhost,::1';

/**
 * How to start the agent: { cmd, args, env, jailed }; env is what to add to the agent's environment. Where this PC
 * has the sandbox the agent always runs in it: a model server on loopback is reached at its port, one elsewhere only
 * through a proxy of the run's own that connects to that host and port alone, closed when the run is removed. With
 * no sandbox it runs as it is.
 */
export async function fenced(cmd, args, run, baseUrl, { sandbox = sandboxHere() } = {}) {
  if (!sandbox) return { cmd, args, env: {}, jailed: false };
  const port = loopbackPort(baseUrl);
  const server = port === null ? serverOf(baseUrl) : null;
  let env = {};
  let ports = port === null ? [] : [port];
  if (server) {
    const proxy = await startHostProxy([server]);
    run.onRemove(proxy.close);
    const url = `http://127.0.0.1:${proxy.port}`;
    env = { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: LOOPBACK, no_proxy: LOOPBACK, ALL_PROXY: '', all_proxy: '' };
    ports = [proxy.port];
  }
  const [c, a] = jail.wrap(cmd, args, { allowWrite: [run.root, os.tmpdir()], denyWrite: run.skillDirs || (run.skillDir ? [run.skillDir] : []), denyRead: unreadable(), ports });
  return { cmd: c, args: a, env, jailed: true };
}

/**
 * Runs the agent once and keeps its record: header (runHeader's line) and then everything it prints, in a new
 * file in dir. Resolves { code, out, err } when the process is gone; a timeout or a stop rejects (transient),
 * a missing command or a record that can't be written rejects as infra.
 */
export function runRecorded({ cmd, args, env, cwd, stdin, dir, header, timeoutMs, signal, onEnd = () => {} }) {
  let record;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, recordName());
    fs.writeFileSync(file, JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600 });
    record = fs.createWriteStream(file, { flags: 'a' });
  } catch (e) {
    onEnd();
    return Promise.reject(new ProviderError('infra', 'no_record', e.code || 'unwritable'));
  }
  record.on('error', () => {}); // a record that stops being written does not stop the summary
  return new Promise((resolve, reject) => {
    const out = [];
    const err = [];
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(v);
    };
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const stop = (why) => { child.kill(); finish(reject, new ProviderError('transient', 'timeout', why)); };
    const onAbort = () => stop('stopped');
    const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
    child.stdout.on('data', (c) => { out.push(c); record.write(c); });
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      record.end();
      if (child.pid === undefined) onEnd();
      finish(reject, new ProviderError('infra', 'cli_missing', e.code || e.message));
    });
    // The record is closed only when the process is gone, so a run stopped early keeps all it wrote.
    child.on('close', (code) => {
      record.end();
      onEnd();
      finish(resolve, { code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') });
    });
  });
}

/**
 * The first JSON object in a text: the whole text, a fenced block, or the span from the first { to the last }.
 * A model whose server doesn't keep its thinking apart writes it before the answer, up to </think>: only what
 * follows the last one is read, as a draft of the answer in the thinking would spoil the span.
 */
export function jsonIn(text) {
  const all = String(text || '');
  const end = all.lastIndexOf('</think>');
  const t = end < 0 ? all : all.slice(end + '</think>'.length);
  const tries = [t, /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1], t.includes('{') ? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1) : null];
  for (const s of tries) {
    if (!s) continue;
    try {
      const v = JSON.parse(s.trim());
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* next */ }
  }
  return null;
}

/** What the agent is asked for besides the skill: the request, and the answer's schema (neither agent holds to one). */
export const askFor = (user, schema) => `${user}\n\nAnswer with one JSON object and nothing else. It must follow this JSON schema:\n${JSON.stringify(schema)}`;

/** Checks that a command runs (--version), once a minute at most. */
export function versionCheck(bin, name) {
  let checked = 0;
  return async function check() {
    if (Date.now() - checked < 60_000) return;
    await new Promise((resolve, reject) => {
      const [cmd, args] = command(bin, ['--version']);
      spawn(cmd, args, { stdio: 'ignore', windowsHide: true, timeout: 30_000 })
        .on('error', (e) => reject(new ProviderError('infra', 'cli_missing', e.code === 'ENOENT' ? `${name} was not found` : String(e.message).slice(0, 300))))
        .on('close', (code) => (code === 0 ? resolve() : reject(new ProviderError('infra', 'cli_missing', `${name} --version exited with ${code}`))));
    });
    checked = Date.now();
  };
}
