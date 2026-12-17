// The settings page's data, in the workspace's settings.json (workspaces.js), but for memory, which is the PC's (app.json):
//   connections  where summaries are written: { id, kind: 'local', name, baseUrl, runsDir } (a local LLM: an
//                OpenAI-compatible server at baseUrl, such as http://127.0.0.1:8080/v1; runsDir: where each call's
//                record goes, '' for <data>/runs) or { id, kind: 'claude', name, bin } (Claude Code; the command,
//                found on PATH when left out). Connections saved as OpenCode or Hermes Agent ones, or as the first
//                'local' kind, are read as local LLMs at the same server.
//   methods      summary methods: { id, name, description, connection, model, effort, steps, language,
//                contextTokens, maxOutputTokens, timeoutSec }; steps: the step skill of each step of the flow,
//                { part, piece, join, book } (layers.js). A method saved before the layers named one skill
//                (skill); it is read as its step skills (layers.js stepsOf) and saved with them next time.
//   memory       { enabled, minAvailableGB, maxUsedPercent, checkIntervalSec }
//   tocReader    the model that reads a PDF's contents page when it has no bookmarks: { connection, model },
//                connection '' for none (headings only)
//   skillsFrom   where skills are read from first: 'app', 'claude' (Claude Code) or 'agents' (the Agent Skills folder,
//                ~/.agents/skills); saved 'opencode' or 'hermes' read as 'app'
// Nothing secret is kept here. Everything the page sends is checked field by field; anything else is dropped.
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { CLAUDE_EFFORTS } from './providers/claude.js';
import { PLACES, TARGETS } from './skills.js';
import { claudePlugin, forgetPlugin, sameSkill } from './plugin.js';
import { CLAUDE_WORK_DIR, recordFolderOf } from './providers/claude.js';
import { isServerUrl, localRunsDir } from './providers/local.js';
import { agentHomes, ROOT } from './paths.js';
import { SLOT_NAMES, migrateMethod } from './layers.js';

export const DEFAULTS = {
  connections: [],
  methods: [],
  memory: { enabled: true, minAvailableGB: 2, maxUsedPercent: 90, checkIntervalSec: 30 },
  skillsFrom: 'app',
  tocReader: { connection: '', model: '' },
};
const KINDS = ['local', 'claude'];
const EFFORTS = { claude: CLAUDE_EFFORTS, local: [''] };
export const LANGUAGES = ['auto', 'ko', 'ja', 'en', 'zh', 'de', 'fr', 'es'];

const ID = /^[a-z0-9]{1,16}$/;
const newId = () => crypto.randomBytes(4).toString('hex');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, min, max, dflt) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : dflt; };
const num = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : dflt; };

/**
 * Checks what the page sent: { settings } or { error, at, step?, problem? }. stepProblem(step, name, methodId):
 * why a skill can't be a method's skill for a step, or null (the server's checks the layer, input and output).
 */
export function checkSettings(input, { stepProblem = () => ({ code: 'not_found' }) } = {}) {
  const out = { connections: [], methods: [], memory: { ...DEFAULTS.memory }, skillsFrom: PLACES.includes(input?.skillsFrom) ? input.skillsFrom : 'app', tocReader: { connection: '', model: '' } };
  const conns = Array.isArray(input?.connections) ? input.connections.slice(0, 20) : [];
  for (const [i, c] of conns.entries()) {
    const kind = KINDS.includes(c?.kind) ? c.kind : null;
    const name = str(c?.name, 80);
    if (!kind || !name) return { error: 'connection', at: i };
    const conn = { id: ID.test(c.id) ? c.id : newId(), kind, name };
    if (kind === 'claude') conn.bin = str(c.bin, 500) || kind;
    if (kind === 'local') {
      const baseUrl = str(c.baseUrl, 300);
      if (baseUrl && !isServerUrl(baseUrl)) return { error: 'base_url', at: i };
      conn.baseUrl = baseUrl;
    }
    const runsDir = kind === 'local' ? str(c.runsDir, 500) : '';
    if (runsDir) {
      if (!path.isAbsolute(runsDir) && !/^~(?=$|[\\/])/.test(runsDir)) return { error: 'runs_dir', at: i };
      conn.runsDir = runsDir;
    }
    out.connections.push(conn);
  }
  const ids = new Set(out.connections.map((c) => c.id));
  const meths = Array.isArray(input?.methods) ? input.methods.slice(0, 50) : [];
  for (const [i, m] of meths.entries()) {
    const name = str(m?.name, 80);
    if (!name) return { error: 'method_name', at: i };
    if (!ids.has(m?.connection)) return { error: 'method_connection', at: i };
    const steps = {};
    for (const step of SLOT_NAMES) {
      const name = typeof m?.steps?.[step] === 'string' ? m.steps[step] : '';
      const problem = stepProblem(step, name, m?.id);
      if (problem) return { error: 'method_skill', at: i, step, problem };
      steps[step] = name;
    }
    const kind = out.connections.find((c) => c.id === m.connection).kind;
    if (kind === 'local' && !str(m.model, 200)) return { error: 'method_model', at: i };
    out.methods.push({
      id: ID.test(m.id) ? m.id : newId(),
      name,
      description: str(m.description, 200),
      connection: m.connection,
      model: str(m.model, 200),
      effort: EFFORTS[kind].includes(m.effort) ? m.effort : EFFORTS[kind][0],
      steps,
      language: LANGUAGES.includes(m.language) ? m.language : 'auto',
      contextTokens: int(m.contextTokens, 2048, 2_000_000, 32768),
      maxOutputTokens: int(m.maxOutputTokens, 256, 200_000, 8192),
      timeoutSec: int(m.timeoutSec, 30, 24 * 3600, 1200),
    });
  }
  const mem = input?.memory || {};
  out.memory = {
    enabled: mem.enabled !== false,
    minAvailableGB: num(mem.minAvailableGB, 0, 4096, DEFAULTS.memory.minAvailableGB),
    maxUsedPercent: int(mem.maxUsedPercent, 1, 100, DEFAULTS.memory.maxUsedPercent),
    checkIntervalSec: int(mem.checkIntervalSec, 5, 3600, DEFAULTS.memory.checkIntervalSec),
  };
  const tr = input?.tocReader || {};
  if (tr.connection) {
    if (!ids.has(tr.connection)) return { error: 'toc_connection' };
    out.tocReader = { connection: tr.connection, model: str(tr.model, 200) };
  }
  return { settings: out };
}

/** The settings every workspace shares (workspaces.js APP_KEYS): { memory }, in data/app.json. */
export class AppSettings {
  constructor(file) {
    this.file = file;
    const saved = readJson(file, null);
    this.value = { memory: { ...DEFAULTS.memory, ...saved?.memory } };
  }

  save(patch) { this.value = { ...this.value, ...patch }; writeJson(this.file, this.value); }
}

/** A workspace's settings; app: the AppSettings every workspace shares, whose memory it shows and saves. */
export class Settings {
  constructor(file, app = null) {
    this.file = file;
    this.app = app;
    const saved = readJson(file, null);
    this.value = saved ? { ...structuredClone(DEFAULTS), ...saved, memory: { ...DEFAULTS.memory, ...saved.memory } } : structuredClone(DEFAULTS);
    if (app) delete this.value.memory;
    // Register texts were once changed on the settings page; they are now edited in each skill's register.json.
    delete this.value.registers;
    // Methods saved before the layers name one skill: read as step skills, saved with them next time.
    this.value.methods = this.value.methods.map(migrateMethod);
    this.value.connections = this.value.connections.map(migrateConnection);
    // Skills read from OpenCode or Hermes Agent, which no connection runs any more: from the app's and the workspace's
    if (!PLACES.includes(this.value.skillsFrom)) this.value.skillsFrom = 'app';
    // Reasoning levels belonged to Hermes; a local LLM takes none.
    const local = new Set(this.value.connections.filter((c) => c.kind === 'local').map((c) => c.id));
    this.value.methods = this.value.methods.map((m) => (local.has(m.connection) && m.effort ? { ...m, effort: '' } : m));
  }

  get() { return this.app ? { ...this.value, memory: this.app.value.memory } : this.value; }

  save(value) {
    if (!this.app) { this.value = value; writeJson(this.file, value); return; }
    const { memory, ...own } = value;
    if (memory) this.app.save({ memory });
    this.value = own;
    writeJson(this.file, own);
  }

  /** The summary methods with their connection filled in, ready to start a book with. */
  methods() {
    return this.value.methods.map((m) => ({ ...m, connection: this.value.connections.find((c) => c.id === m.connection) })).filter((m) => m.connection);
  }
}

/**
 * A connection saved as OpenCode or Hermes Agent (which reached a local model at baseUrl), or as the first 'local'
 * kind (whose address had no /v1), as a local LLM at the same server. Others as they are.
 */
export function migrateConnection(c) {
  if (!['opencode', 'hermes', 'local'].includes(c?.kind)) return c;
  let baseUrl = String(c.baseUrl || '');
  if (c.kind === 'local' && isServerUrl(baseUrl) && ['', '/'].includes(new URL(baseUrl).pathname)) baseUrl = `${baseUrl.replace(/\/+$/, '')}/v1`;
  return { id: c.id, kind: 'local', name: c.name, baseUrl, ...(c.runsDir && { runsDir: c.runsDir }) };
}

/** A folder as the settings page shows it: under the home folder as ~/... */
export function shownPath(p, home = os.homedir()) {
  const rel = path.relative(home, p);
  return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel}` : p).split(path.sep).join('/');
}

/**
 * checkSettings' stepProblem: why a skill can't be a method's skill for a step. It is not there, does not fit
 * (layers.js), or uses a skill that is missing or of the wrong layer. A skill from before the layers stays only
 * where the saved method (saved(): the methods as saved) had it; a new pick needs a step skill.
 */
export function stepProblemFor(skills, saved) {
  return (step, name, methodId) => {
    const r = skills.compose(name, step);
    if (r.problem) { const { skill, ...problem } = r.problem; return problem; }
    const was = saved().find((m) => m.id === methodId);
    return r.recipe.layer === 'legacy' && was?.steps?.[step] !== name ? { code: 'legacy' } : null;
  };
}

/** Where skills are read from, whether each agent is here, and the folder a copy to customise goes to. */
function skillPlaces(skills, where) {
  const places = {};
  for (const place of PLACES.filter((p) => p !== 'app')) places[place] = { available: skills.available(place) };
  const own = skills.ownRoot();
  return { where, places, own: own ? shownPath(own) : '' };
}

/** Where the app's skills can be installed (the Agent Skills folder): the folder, and where each of them stands. */
function installs(skills) {
  return Object.fromEntries(TARGETS.map((target) => [target, { dir: shownPath(skills.root(target)), skills: skills.installState(target) }]));
}

/**
 * Whether the docket-notebooks plugin is installed in Claude Code (the CLI of the first Claude Code connection):
 * state none, off (installed, turned off), old (its skills are not the app's as they are now) or on; and
 * this folder, to add as a marketplace.
 */
async function pluginState(settings, skills) {
  const bin = settings.get().connections.find((c) => c.kind === 'claude')?.bin || 'claude';
  const p = await claudePlugin(bin);
  const state = !p ? 'none' : !p.enabled ? 'off'
    : skills.appSkills().every((s) => p.dir && sameSkill(p.dir, { dir: s.dir, plugin: path.basename(s.dir) })) ? 'on' : 'old';
  return { state, version: p?.version || '', marketplace: shownPath(ROOT) };
}

/** Where each kind of connection keeps its run records, as the settings page shows them. */
function recordPlaces(runsDir) {
  return { claude: shownPath(path.join(agentHomes().claude, 'projects', recordFolderOf(CLAUDE_WORK_DIR))), local: shownPath(runsDir) };
}

// Where model servers listen by default on this PC: LM Studio, Ollama, llama-server. Only these fixed addresses are tried.
export const SETUP_SERVERS = ['http://127.0.0.1:1234/v1', 'http://127.0.0.1:11434/v1', 'http://127.0.0.1:8080/v1'];

/**
 * What the first-run setup can offer: whether the Claude Code command is here, and which of the usual local model
 * servers answer, each with its models. Nothing is saved; the page saves what the user picks with PUT /api/settings.
 */
async function detect(makeConnection, servers) {
  const models = (connection) => makeConnection(connection).models().catch(() => null);
  const [claude, ...local] = await Promise.all([models({ kind: 'claude', name: 'Claude Code', bin: 'claude' }),
    ...servers.map((baseUrl) => models({ kind: 'local', name: 'Local LLM', baseUrl }))]);
  return {
    claude: claude ? { models: claude } : null,
    local: servers.map((baseUrl, i) => ({ baseUrl, models: local[i] })).filter((s) => s.models?.length),
  };
}

/**
 * GET /api/settings, PUT /api/settings, POST /api/setup/detect (first-run setup), POST /api/connections/check (the models a connection's server has),
 * the skills: GET /api/skills/<name>, PUT /api/skills/place, POST /api/skills/<name>/copy, POST /api/skills/install,
 * POST /api/skills/install-as, GET /api/skills/plugin.
 * skills: server/skills.js; memoryNow: server/memory.js; makeConnection(connection): a provider for it;
 * runsDir: where a local LLM connection with no folder of its own keeps its records.
 */
export function settingsRoutes(settings, { skills, memoryNow, makeConnection, runsDir = localRunsDir(''), setupServers = SETUP_SERVERS }) {
  const setPlace = (place) => settings.save({ ...settings.get(), skillsFrom: place });
  // Each skill with its layer, input, output and the skills it uses, so the page offers each step only the step
  // skills that fit it.
  const skillList = () => skills.list().map(({ name, title, titles, description, descriptions, layer, input, output, uses, from }) => ({ name, title, titles, description, descriptions, layer, input, output, uses, from }));
  const stepProblem = stepProblemFor(skills, () => settings.get().methods);
  return async (req, pathname, body) => {
    if (pathname === '/api/settings' && req.method === 'GET') {
      return { status: 200, body: {
        settings: settings.get(),
        skills: skillList(),
        skillPlaces: skillPlaces(skills, settings.get().skillsFrom),
        installs: installs(skills),
        records: recordPlaces(runsDir),
        memory: await memoryNow(),
      } };
    }
    if (pathname === '/api/skills/place' && req.method === 'PUT') {
      const place = (await body())?.place;
      if (!PLACES.includes(place) || (place !== 'app' && !skills.available(place))) return { status: 400, body: { error: 'place' } };
      setPlace(place);
      return { status: 200, body: { skills: skillList(), skillPlaces: skillPlaces(skills, place) } };
    }
    // Asked apart from the rest of the page: it runs the Claude Code CLI. fresh: ask again now.
    if (pathname === '/api/skills/plugin' && req.method === 'POST') {
      if ((await body())?.fresh) forgetPlugin();
      return { status: 200, body: { plugin: await pluginState(settings, skills) } };
    }
    // Installs the app's skills into the Agent Skills folder: the missing ones, and new versions of untouched copies.
    if (pathname === '/api/skills/install' && req.method === 'POST') {
      const target = (await body())?.target;
      if (!skills.canInstall(target)) return { status: 400, body: { error: 'target' } };
      return { status: 200, body: { ...skills.install(target), installs: installs(skills), skillPlaces: skillPlaces(skills, settings.get().skillsFrom) } };
    }
    // One of the app's skills, under a new name next to a copy the user changed.
    if (pathname === '/api/skills/install-as' && req.method === 'POST') {
      const { target, name } = (await body()) || {};
      if (!skills.canInstall(target)) return { status: 400, body: { error: 'target' } };
      if (!skills.installState(target).some((s) => s.name === name && s.state === 'edited')) return { status: 409, body: { error: 'nothing' } };
      return { status: 200, body: { as: skills.installAs(target, name), installs: installs(skills) } };
    }
    // Copy to customise: the skill under a new name in the user's own skills folder.
    const cp = pathname.match(/^\/api\/skills\/([a-z0-9-]{1,64})\/copy$/);
    if (cp && req.method === 'POST') {
      const r = skills.copy(cp[1], (await body())?.as);
      if (r.error) return { status: r.error === 'not_found' ? 404 : 400, body: { error: r.error } };
      return { status: 200, body: { name: r.name, dir: shownPath(r.dir), skills: skillList() } };
    }
    if (pathname === '/api/settings' && req.method === 'PUT') {
      const r = checkSettings((await body())?.settings, { stepProblem });
      if (r.error) return { status: 400, body: r };
      settings.save(r.settings);
      return { status: 200, body: { settings: r.settings } };
    }
    // One skill's files, to read on the settings page.
    const k = pathname.match(/^\/api\/skills\/([a-z0-9-]{1,64})$/);
    if (k && req.method === 'GET') {
      const skill = skills.get(k[1]);
      if (!skill) return { status: 404, body: { error: 'not_found' } };
      return { status: 200, body: { skill: {
        name: skill.name, title: skill.title, titles: skill.titles, layer: skill.layer, input: skill.input, output: skill.output, uses: skill.uses,
        system: skill.system, prompt: skill.prompt ?? null, prompts: skill.prompts ?? null, register: skill.register,
        // The folder only when it is outside the app; why the environment's copy was passed over, when it was.
        dir: skill.from === 'app' ? null : shownPath(skill.dir), problem: skill.problem || null,
      } } };
    }
    if (pathname === '/api/setup/detect' && req.method === 'POST') {
      return { status: 200, body: await detect(makeConnection, setupServers) };
    }
    if (pathname === '/api/connections/check' && req.method === 'POST') {
      const c = (await body())?.connection;
      const r = checkSettings({ connections: [c] });
      if (r.error) return { status: 400, body: { error: r.error } };
      const provider = makeConnection(r.settings.connections[0]);
      try {
        return { status: 200, body: { models: await provider.models() } };
      } catch (e) {
        return { status: 200, body: { error: e.code || 'unavailable' } };
      }
    }
    return null;
  };
}
