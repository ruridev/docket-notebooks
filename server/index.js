// docket-notebooks: summarize the books on this PC chapter by chapter, and read the notes.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, ROOT, WEB_DIR, agentHomes, allowedRoots, portFromArgs } from './paths.js';
import { createAuth } from './auth.js';
import { Books } from './books.js';
import { Work } from './work.js';
import { Skills } from './skills.js';
import { renameSkills } from './legacy.js';
import { Processor, newTurns } from './processor.js';
import { Runs } from './runs.js';
import { listMethods } from './methods.js';
import { makeProvider } from './providers/index.js';
import { AppSettings, Settings, settingsRoutes } from './settings.js';
import * as workspaces from './workspaces.js';
import { memoryNow, memoryWait } from './memory.js';
import { makeTocReader } from './tocreader.js';

const PORT = portFromArgs();
const auth = createAuth({ file: path.join(DATA_DIR, 'auth.json'), cookie: 'docket_notebooks_session', header: 'x-docket-notebooks' });

if (process.argv.includes('--reset-password')) {
  console.log(auth.reset() ? 'Removed the account. Open docket-notebooks and create it again with setup code ' + auth.setupCode() + '.' : 'There is no account.');
  process.exit(0);
}

// File modes do nothing on Windows: give the folder an ACL for this user only (its files inherit it).
function windowsOwnerOnly(dir) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  try {
    execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { stdio: 'ignore', windowsHide: true });
  } catch {
    console.warn(`Could not limit ${path.basename(dir)}/ to this user with icacls`);
  }
}

// data/ holds your account and the text of your books: only this user may read it.
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DATA_DIR, 0o700);
windowsOwnerOnly(DATA_DIR);

// ---------- HTTP plumbing ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json' };
// No other page may show this app in a frame (frame-ancestors 'self').
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer' };

function send(res, status, body) {
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    // Raw pieces, decoded once at the end: a letter can be split between two pieces.
    const pieces = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) { reject(new Error('too large')); req.destroy(); return; }
      pieces.push(c);
    });
    req.on('end', () => {
      const data = Buffer.concat(pieces).toString('utf8');
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    res.writeHead(400, BASE_HEADERS);
    return res.end('Bad request');
  }
  // Signed out, the app page is the sign-in page (its files are public; the API is not).
  if (rel === 'index.html' && !auth.user(req)) rel = 'login.html';
  const file = path.resolve(WEB_DIR, rel);
  if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, BASE_HEADERS);
    return res.end('Not found');
  }
  res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------- workspaces ----------
// Each workspace (workspaces.js) is a world of its own: bookshelf, settings, skills, records and a processor.
// The account, the memory check and the turns of model calls are the PC's.
workspaces.migrate(DATA_DIR);
const app = new AppSettings(workspaces.appFile(DATA_DIR));
const turns = newTurns();
const worlds = new Map(); // id -> world

function openWorld({ id, name }) {
  const dir = workspaces.dataOf(DATA_DIR, id);
  const runsDir = path.join(dir, 'runs');
  const books = new Books(path.join(dir, 'books'), { roots: allowedRoots() });
  const work = new Work(path.join(dir, 'books'));
  const settings = new Settings(path.join(dir, 'settings.json'), app);
  const skills = new Skills({
    appDir: path.join(ROOT, 'skills'), dataDir: path.join(dir, 'skills'), places: agentHomes(),
    where: () => settings.get().skillsFrom, installedFile: path.join(DATA_DIR, 'skills-installed.json'),
  });
  renameSkills(settings, books);
  // A local LLM connection with no records folder of its own keeps them in the workspace's runs/.
  const withRuns = (c) => (c ? { ...c, defaultRunsDir: runsDir } : c);
  // A book keeps a copy of its method; its connection is the one in the settings now, when it is still
  // there, so a connection switched to another kind applies to the books that use it.
  const providerFor = (method) => makeProvider({ ...method, connection: withRuns(settings.get().connections.find((c) => c.id === method?.connection?.id) || method?.connection) });
  const processor = new Processor({ books, work, skills, providerFor, turns, waitCheck: (book, provider) => memoryWait(settings.get().memory, provider) });
  const runs = new Runs({ books, work, skills, processor, methods: () => listMethods(process.env, settings.methods()) });
  const settingsRoute = settingsRoutes(settings, { skills, memoryNow, runsDir, makeConnection: (connection) => makeProvider({ connection: withRuns(connection), model: '' }) });
  books.describe = (b) => runs.describe(b);
  books.readToc = makeTocReader(() => {
    const t = settings.get().tocReader;
    return t?.connection ? { connection: withRuns(settings.get().connections.find((c) => c.id === t.connection)) || null, model: t.model } : null;
  }, makeProvider);
  books.details = (b) => runs.details(b);
  const world = { id, name, books, runs, settingsRoute, processor };
  worlds.set(id, world);
  return world;
}

for (const w of workspaces.list(DATA_DIR)) openWorld(w);

/**
 * GET /api/workspaces: the one the page shows and the list; POST: a new one ({ name, copyFrom }), started at once;
 * PUT: a new name ({ id, name }).
 */
async function workspaceRoute(req, world, body) {
  const list = () => workspaces.list(DATA_DIR);
  if (req.method === 'GET') return { status: 200, body: { workspace: { id: world.id, name: world.name }, workspaces: list() } };
  try {
    const b = (await body()) || {};
    if (req.method === 'POST') {
      const item = workspaces.create(DATA_DIR, { name: b.name, copyFrom: workspaces.validId(b.copyFrom) ? b.copyFrom : '' });
      openWorld(item).processor.start();
      return { status: 200, body: { workspace: item, workspaces: list() } };
    }
    if (req.method === 'PUT') {
      if (!worlds.has(b.id)) return { status: 404, body: { error: 'not_found' } };
      worlds.get(b.id).name = workspaces.rename(DATA_DIR, b.id, b.name);
      return { status: 200, body: { workspaces: list() } };
    }
  } catch (e) {
    if (e.message === 'invalid name') return { status: 400, body: { error: 'workspace_name' } };
    throw e;
  }
  return { status: 405, body: { error: 'method' } };
}

const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));

async function handleApi(req, res, url) {
  // Only this page may call the API. A custom header forces a CORS preflight that this server
  // never approves, and a sent Origin must be ours.
  const origin = req.headers.origin;
  if (!req.headers['x-docket-notebooks'] || (origin && !allowedOrigins.has(origin))) return send(res, 403, { error: 'forbidden' });
  const signIn = await auth.route(req, res, url.pathname, () => readBody(req));
  if (signIn) return send(res, signIn.status, signIn.body);
  if (!auth.apiUser(req)) return send(res, 401, { error: 'signin' });
  const body = () => readBody(req);
  // Every call is for the workspace the page shows (it sends the id); an unknown one gets the first.
  const w = worlds.get(String(req.headers['x-docket-workspace'] || '')) || worlds.values().next().value;
  const r = url.pathname === '/api/workspaces' ? await workspaceRoute(req, w, body)
    : await w.books.route(req, url.pathname, body) || await w.runs.route(req, url.pathname, body) || await w.settingsRoute(req, url.pathname, body);
  return r ? send(res, r.status, r.body) : send(res, 404, { error: 'not_found' });
}

const server = http.createServer(async (req, res) => {
  if (!allowedHosts.has(req.headers.host || '')) { res.writeHead(403); return res.end('Forbidden host'); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, BASE_HEADERS); return res.end(); }
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    // Details (paths, stack) stay in the server log.
    if (!res.headersSent) send(res, 500, { error: 'internal' });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is in use. Set DOCKET_NOTEBOOKS_PORT or pass --port=<n>.`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  // Make the setup code before announcing the server, so it exists once the address is printed
  const code = !auth.hasAccount() && auth.setupCode();
  for (const w of worlds.values()) w.processor.start();
  console.log(`docket-notebooks: http://127.0.0.1:${PORT}`);
  if (code) console.log(`Create the account: http://127.0.0.1:${PORT}/?setup=${code}`);
});
