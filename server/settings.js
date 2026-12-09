// The settings page's data, in data/settings.json:
//   connections  where summaries are written: { id, kind: 'local', name, baseUrl, checkLoaded, jsonSchema }
//                or { id, kind: 'claude', name, bin } (the Claude Code command, 'claude' when on PATH)
//   methods      summary methods: { id, name, description, connection, model, effort, skill, language,
//                contextTokens, maxOutputTokens, timeoutSec }
//   memory       { enabled, minAvailableGB, maxUsedPercent, checkIntervalSec }
//   tocReader    the model that reads a PDF's contents page when it has no bookmarks: { connection, model },
//                connection '' for none (headings only)
//   registers    register texts changed on this page: { name: { language or 'default': text } }; they
//                win over skills/registers.json for that language, and removing one brings the file's back
// Nothing secret is kept here. Everything the page sends is checked field by field; anything else is dropped.
import crypto from 'node:crypto';
import { readJson, writeJson } from './store.js';
import { localBase } from './providers/local.js';
import { CLAUDE_EFFORTS } from './providers/claude.js';

export const DEFAULTS = {
  connections: [],
  methods: [],
  memory: { enabled: true, minAvailableGB: 2, maxUsedPercent: 90, checkIntervalSec: 30 },
  registers: {},
  tocReader: { connection: '', model: '' },
};
const REGISTER = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REG_LANG = /^([a-z]{2}|default)$/;
const KINDS = ['local', 'claude'];
const EFFORTS = { local: ['off', 'on'], claude: CLAUDE_EFFORTS };
export const LANGUAGES = ['auto', 'ko', 'ja', 'en', 'zh', 'de', 'fr', 'es'];

const ID = /^[a-z0-9]{1,16}$/;
const newId = () => crypto.randomBytes(4).toString('hex');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, min, max, dflt) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : dflt; };
const num = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : dflt; };

/** Checks what the page sent: { settings } or { error, at }. */
export function checkSettings(input, { skillNames = [] } = {}) {
  const out = { connections: [], methods: [], memory: { ...DEFAULTS.memory }, registers: {}, tocReader: { connection: '', model: '' } };
  const conns = Array.isArray(input?.connections) ? input.connections.slice(0, 20) : [];
  for (const [i, c] of conns.entries()) {
    const kind = KINDS.includes(c?.kind) ? c.kind : null;
    const name = str(c?.name, 80);
    if (!kind || !name) return { error: 'connection', at: i };
    const conn = { id: ID.test(c.id) ? c.id : newId(), kind, name };
    if (kind === 'local') {
      if (!localBase(c.baseUrl)) return { error: 'address', at: i };
      Object.assign(conn, { baseUrl: str(c.baseUrl, 300), checkLoaded: c.checkLoaded !== false, jsonSchema: c.jsonSchema !== false });
    }
    if (kind === 'claude') conn.bin = str(c.bin, 500) || 'claude';
    out.connections.push(conn);
  }
  const ids = new Set(out.connections.map((c) => c.id));
  const meths = Array.isArray(input?.methods) ? input.methods.slice(0, 50) : [];
  for (const [i, m] of meths.entries()) {
    const name = str(m?.name, 80);
    if (!name) return { error: 'method_name', at: i };
    if (!ids.has(m?.connection)) return { error: 'method_connection', at: i };
    if (!skillNames.includes(m?.skill)) return { error: 'method_skill', at: i };
    const kind = out.connections.find((c) => c.id === m.connection).kind;
    out.methods.push({
      id: ID.test(m.id) ? m.id : newId(),
      name,
      description: str(m.description, 200),
      connection: m.connection,
      model: str(m.model, 200),
      effort: EFFORTS[kind].includes(m.effort) ? m.effort : EFFORTS[kind][0],
      skill: m.skill,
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
  const regs = input?.registers && typeof input.registers === 'object' ? Object.entries(input.registers).slice(0, 20) : [];
  for (const [name, langs] of regs) {
    if (!REGISTER.test(name) || !langs || typeof langs !== 'object') return { error: 'register' };
    const kept = {};
    for (const [lang, text] of Object.entries(langs).slice(0, 40)) {
      if (!REG_LANG.test(lang)) return { error: 'register_language' };
      const t = str(text, 2000);
      if (t) kept[lang] = t;
    }
    if (Object.keys(kept).length) out.registers[name] = kept;
  }
  return { settings: out };
}

export class Settings {
  constructor(file) {
    this.file = file;
    const saved = readJson(file, null);
    this.value = saved ? { ...structuredClone(DEFAULTS), ...saved, memory: { ...DEFAULTS.memory, ...saved.memory } } : structuredClone(DEFAULTS);
  }

  get() { return this.value; }

  save(value) { this.value = value; writeJson(this.file, value); }

  /** The summary methods with their connection filled in, ready to start a book with. */
  methods() {
    return this.value.methods.map((m) => ({ ...m, connection: this.value.connections.find((c) => c.id === m.connection) })).filter((m) => m.connection);
  }
}

/**
 * GET /api/settings, PUT /api/settings, POST /api/connections/check (the models a connection's server has).
 * skills: server/skills.js; memoryNow: server/memory.js; makeConnection(connection): a provider for it.
 */
export function settingsRoutes(settings, { skills, memoryNow, makeConnection }) {
  return async (req, pathname, body) => {
    if (pathname === '/api/settings' && req.method === 'GET') {
      return { status: 200, body: {
        settings: settings.get(),
        skills: skills.list().map(({ name, title, version, description, output, source }) => ({ name, title, version, description, output, source })),
        // The registers as the files have them, to show next to the changes and to go back to.
        registerFiles: skills.fileRegisters(),
        memory: await memoryNow(),
      } };
    }
    if (pathname === '/api/settings' && req.method === 'PUT') {
      const r = checkSettings((await body())?.settings, { skillNames: skills.list().map((s) => s.name) });
      if (r.error) return { status: 400, body: r };
      settings.save(r.settings);
      return { status: 200, body: { settings: r.settings } };
    }
    // One skill's files, to read on the settings page.
    const k = pathname.match(/^\/api\/skills\/([a-z0-9-]{1,64})$/);
    if (k && req.method === 'GET') {
      const skill = skills.get(k[1]);
      if (!skill) return { status: 404, body: { error: 'not_found' } };
      return { status: 200, body: { skill: { name: skill.name, title: skill.title, version: skill.version, output: skill.output, source: skill.source, system: skill.system, prompts: skill.prompts } } };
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
