// Summary skills: how to write the notes, as Agent Skills folders. A skill is a folder with
//   SKILL.md       front matter (name, description, metadata: title, output, max-output-tokens) and the
//                  instructions every call gets, as they are
//   section.md     one part of the book, from its text
//   chunk.md       one piece of a part too long to read at once, from its text (notes for later)
//   combine.md     one part, from the notes of its pieces or the summaries of its sub-parts
//   book.md        the whole book, from the summaries of its top parts
//   register.json  how sentences end, per output language with a default; put where a level file writes {{register}}
//
// The app's own skills are in skills/, the single source of the docket-notebooks Claude Code plugin: a folder
// there is named without the app's prefix (key-points), as the plugin calls it (docket-notebooks:key-points),
// and the app knows it as docket-notebooks-key-points, the name its copies get in other agents.
//
// A skill is looked up in the agent environment chosen in the settings (Claude Code or Hermes Agent),
// then in data/skills, then in the app's skills/. A copy in the environment that can't be used is
// passed over with the reason kept, so the settings page can say why; so is a copy the app installed
// there earlier that nobody has edited since, so it never stands in for a newer skill of the app's.
//
// The app never writes into an agent's skills folder on its own. On a button it copies a skill under a
// new name to change it ("copy to customise"), or installs its skills into OpenCode or Hermes Agent for the
// user's own use there; a copy the user has changed is never written over.
//
// A skill's version is a hash of what it says: SKILL.md's instructions and output shape for every call,
// and each level file for its own calls. Skills edited in Claude Code or by Hermes get no version
// numbers, so the notes they wrote are compared by content.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OUTPUTS } from './outputs.js';
import { readJson, writeJson } from './store.js';

export const LEVELS = ['section', 'chunk', 'combine', 'book'];
export const PLACES = ['app', 'claude', 'hermes'];
// Agents the app's skills can be installed into, for the user's own use there.
export const TARGETS = ['opencode', 'hermes'];
/** The prefix of the app's skills' names outside the plugin. */
export const APP_PREFIX = 'docket-notebooks-';
const FILES = ['SKILL.md', ...LEVELS.map((l) => `${l}.md`), 'register.json'];
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_FILE = 256 * 1024;
// Hermes keeps skills in category folders; the app's go in one of its own.
const HERMES_CATEGORY = 'docket-notebooks';

const unquote = (v) => v.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

/** Front matter (key: value lines between --- lines, one level of nesting) and the text after it. */
export function parseFrontMatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  if (!m) return { meta: {}, body: src.trim() };
  const meta = {};
  let parent = null;
  for (const line of m[1].split(/\r?\n/)) {
    const nested = parent && /^\s+([\w-]+):\s*(.*?)\s*(#.*)?$/.exec(line);
    if (nested) { meta[parent][nested[1]] = unquote(nested[2]); continue; }
    const kv = /^([\w-]+):\s*(.*?)\s*(#.*)?$/.exec(line);
    parent = null;
    if (!kv) continue;
    if (kv[2] === '') { meta[kv[1]] = {}; parent = kv[1]; } else meta[kv[1]] = unquote(kv[2]);
  }
  return { meta, body: m[2].trim() };
}

/** A hash of text that ignores line endings and spaces at line ends, so saving a file on another system changes nothing. */
export function hashOf(...parts) {
  const norm = (t) => String(t ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();
  return crypto.createHash('sha256').update(parts.map(norm).join('\n\u0000\n')).digest('hex').slice(0, 12);
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch { return []; } };

function readFile(dir, file) {
  const p = path.join(dir, file);
  const st = fs.statSync(p);
  if (!st.isFile() || st.size > MAX_FILE) throw new Error('size');
  return fs.readFileSync(p, 'utf8');
}

/** A whole skill folder's files as one hash: tells an untouched copy from an edited one. */
export function folderHash(dir) {
  try { return hashOf(...FILES.map((f) => readFile(dir, f))); } catch { return null; }
}

/** SKILL.md with another name (and, when given, another title): agents want the name to be the folder's. */
export function renamed(text, name, title = null) {
  let t = String(text).replace(/^(---\r?\n[\s\S]*?^)name:[^\r\n]*/m, `$1name: ${name}`);
  if (title) t = t.replace(/^(---\r?\n[\s\S]*?^\s+)title:[^\r\n]*/m, `$1title: ${title}`);
  return t;
}

/** A skill folder's files, its SKILL.md named name: { file: text }. A missing file other than register.json throws. */
export function filesAs(dir, name, title = null) {
  const out = {};
  for (const f of FILES) {
    try { out[f] = readFile(dir, f); } catch (e) { if (f !== 'register.json') throw e; }
  }
  out['SKILL.md'] = renamed(out['SKILL.md'], name, title);
  return out;
}

const filesHash = (files) => hashOf(...FILES.map((f) => files[f]));

/**
 * Writes a skill's files into a new folder dest: into a temp folder first, renamed into place, so a
 * half-written skill is never seen. dest must not be there.
 */
export function writeSkill(files, dest, { mode } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.tmp-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(tmp);
  try {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, f), text, mode ? { mode } : undefined);
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** { skill } or { problem: { code, file? } }. name: the skill's name in the app, the folder's unless given. */
export function readSkill(dir, from, name = path.basename(dir)) {
  let main;
  try { main = parseFrontMatter(readFile(dir, 'SKILL.md')); } catch { return { problem: { code: 'missing_file', file: 'SKILL.md' } }; }
  const { meta, body } = main;
  const extra = meta.metadata && typeof meta.metadata === 'object' ? meta.metadata : {};
  const output = extra.output || 'notes';
  if (meta.name !== path.basename(dir)) return { problem: { code: 'bad_name' } };
  if (!OUTPUTS[output]) return { problem: { code: 'bad_output' } };
  const prompts = {};
  for (const level of LEVELS) {
    try { prompts[level] = readFile(dir, `${level}.md`).trim(); } catch { return { problem: { code: 'missing_file', file: `${level}.md` } }; }
  }
  let register = null;
  try { register = JSON.parse(readFile(dir, 'register.json')); } catch { /* none: {{register}} stays empty */ }
  if (!register || typeof register !== 'object' || Array.isArray(register)) register = null;
  const maxOut = Number(extra['max-output-tokens']);
  return { skill: {
    name, from, dir,
    // The app's skills are the plugin's too: the name the plugin gives it.
    ...(from === 'app' && { plugin: path.basename(dir) }),
    title: extra.title || name,
    description: meta.description || '',
    output,
    ...(Number.isInteger(maxOut) && maxOut > 0 && { maxOutputTokens: maxOut }),
    system: body,
    prompts,
    register,
    hash: { skill: hashOf(body, output, extra['max-output-tokens']), levels: Object.fromEntries(LEVELS.map((l) => [l, hashOf(prompts[l])])) },
  } };
}

export class Skills {
  /**
   * appDir: the app's skills/, dataDir: data/skills, places: { claude, hermes, opencode } with each agent's
   * home folder (~/.claude, the Hermes home, OpenCode's config folder), where(): the place chosen in the
   * settings, installedFile: what the app put into each agent, to know an untouched copy.
   */
  constructor({ appDir, dataDir, places = {}, where = () => 'app', installedFile = null }) {
    Object.assign(this, { appDir, dataDir, places, where, installedFile });
  }

  /** The folder skills live in, in an agent. */
  root(place) {
    return this.places[place] ? path.join(this.places[place], 'skills') : null;
  }

  /** Whether an agent is on this PC (its home folder is there). */
  available(place) { return Boolean(this.places[place]) && isDir(this.places[place]); }

  /** The folder the app's skills are installed into, in an agent. */
  installRoot(target) {
    const root = this.root(target);
    return root && target === 'hermes' ? path.join(root, HERMES_CATEGORY) : root;
  }

  /** A skill's folder in an agent: { dir }, { problem } or null when it has none by that name. */
  find(place, name) {
    const root = this.root(place);
    if (!root) return null;
    if (place !== 'hermes') return isDir(path.join(root, name)) ? { dir: path.join(root, name) } : null;
    // Hermes: <skills>/<name> or <skills>/<category>/<name>; two of them is a name Hermes refuses too.
    const found = [path.join(root, name), ...subdirs(root).map((c) => path.join(root, c, name))].filter((d) => exists(path.join(d, 'SKILL.md')));
    if (found.length > 1) return { problem: { code: 'ambiguous' } };
    if (found.length) return { dir: found[0] };
    const archive = path.join(root, '.archive');
    if (isDir(path.join(archive, name)) || subdirs(archive).some((c) => isDir(path.join(archive, c, name)))) return { problem: { code: 'archived' } };
    return null;
  }

  /** The app's skill folder for a name the app knows it by (docket-notebooks-<folder>), or null. */
  appDirOf(name) {
    if (!name.startsWith(APP_PREFIX)) return null;
    const dir = path.join(this.appDir, name.slice(APP_PREFIX.length));
    return isDir(dir) ? dir : null;
  }

  /** Whether a copy in an agent is one the app installed and nobody has edited since. */
  untouched(place, name, dir) {
    const was = this.installed()[place]?.[name];
    return Boolean(was) && folderHash(dir) === was;
  }

  /** The skill to use by its name, with { problem } when the environment's copy was passed over. */
  get(name) {
    if (!NAME.test(String(name))) return null;
    const place = this.where();
    let problem = null;
    if (place !== 'app') {
      const f = this.find(place, name);
      if (f?.dir && this.appDirOf(name) && this.untouched(place, name, f.dir)) {
        // The app's own skill as it was installed: the app's skill as it is now is used instead.
      } else {
        const r = f?.dir ? readSkill(f.dir, place) : null;
        if (r?.skill) return r.skill;
        problem = r?.problem || f?.problem || null;
      }
    }
    const data = this.dataDir && isDir(path.join(this.dataDir, name)) ? readSkill(path.join(this.dataDir, name), 'data') : null;
    if (data?.skill) return problem ? { ...data.skill, problem } : data.skill;
    const app = this.appDirOf(name);
    const r = app ? readSkill(app, 'app', name) : null;
    if (r?.skill) return problem ? { ...r.skill, problem } : r.skill;
    return null;
  }

  /** Every skill that can be used: the app's, data/skills and the chosen environment's own summary skills. */
  list() {
    const names = new Set([...this.appSkills().map((s) => s.name), ...(this.dataDir ? subdirs(this.dataDir) : [])]);
    const place = this.where();
    const root = place !== 'app' && this.root(place);
    if (root) {
      const dirs = place === 'claude' ? subdirs(root).map((n) => path.join(root, n))
        : [...subdirs(root).map((n) => path.join(root, n)), ...subdirs(root).flatMap((c) => subdirs(path.join(root, c)).map((n) => path.join(root, c, n)))];
      // Only folders written as summary skills (an output shape in the metadata); others are for other work.
      for (const d of dirs) {
        try { if (parseFrontMatter(readFile(d, 'SKILL.md')).meta.metadata?.output) names.add(path.basename(d)); } catch { /* not a skill */ }
      }
    }
    return [...names].sort().map((n) => this.get(n)).filter(Boolean);
  }

  /** The app's own skills: { name (docket-notebooks-<folder>), dir }. */
  appSkills() {
    return subdirs(this.appDir).filter((n) => NAME.test(APP_PREFIX + n))
      .map((n) => ({ name: APP_PREFIX + n, dir: path.join(this.appDir, n) }))
      .filter((s) => readSkill(s.dir, 'app', s.name).skill);
  }

  installed() { return this.installedFile ? readJson(this.installedFile, {}) : {}; }

  record(target, name, hash) {
    if (!this.installedFile) return;
    const all = this.installed();
    (all[target] ||= {})[name] = hash;
    writeJson(this.installedFile, all);
  }

  /**
   * Where each of the app's skills stands in an agent it can be installed into:
   *   missing      not there
   *   current      there as the app would install it now
   *   new_version  there as the app installed it, and the app's skill has changed since
   *   edited       there, changed by someone (or not put there by the app): never written over
   */
  installState(target) {
    const record = this.installed()[target] || {};
    return this.appSkills().map(({ name, dir }) => {
      const now = filesHash(filesAs(dir, name));
      const f = this.find(target, name);
      if (!f) return { name, state: 'missing' };
      const own = f.dir && path.dirname(f.dir) === this.installRoot(target);
      const has = own ? folderHash(f.dir) : null;
      const state = has === now ? 'current' : has && has === record[name] ? 'new_version' : 'edited';
      return { name, state };
    });
  }

  /**
   * Installs the app's skills into OpenCode or Hermes, for the user's own use there: the missing ones,
   * and new versions of copies nobody has edited. An edited copy is kept. Returns { installed, updated, kept }.
   */
  install(target) {
    if (!TARGETS.includes(target) || !this.available(target)) throw new Error('target');
    const into = this.installRoot(target);
    fs.mkdirSync(into, { recursive: true });
    if (target === 'hermes' && !exists(path.join(into, 'DESCRIPTION.md'))) {
      fs.writeFileSync(path.join(into, 'DESCRIPTION.md'), '---\ndescription: Summary skills of docket-notebooks, to write notes of a book part by part.\n---\n');
    }
    const out = { installed: [], updated: [], kept: [] };
    const dirs = Object.fromEntries(this.appSkills().map((s) => [s.name, s.dir]));
    for (const { name, state } of this.installState(target)) {
      if (state === 'current') continue;
      if (state === 'edited') { out.kept.push(name); continue; }
      const files = filesAs(dirs[name], name);
      const dest = path.join(into, name);
      if (state === 'new_version') {
        const old = path.join(into, `.${name}.old-${crypto.randomBytes(4).toString('hex')}`);
        fs.renameSync(dest, old);
        try { writeSkill(files, dest); } catch (e) { fs.renameSync(old, dest); throw e; }
        fs.rmSync(old, { recursive: true, force: true });
        out.updated.push(name);
      } else {
        writeSkill(files, dest);
        out.installed.push(name);
      }
      this.record(target, name, folderHash(dest));
    }
    return out;
  }

  /** Installs one of the app's skills under a new name (<name>-2, -3, ...) next to a copy someone edited. Returns the name. */
  installAs(target, name) {
    if (!TARGETS.includes(target) || !this.available(target)) throw new Error('target');
    const dir = this.appDirOf(name);
    if (!dir) throw new Error('name');
    const into = this.installRoot(target);
    let n = 2;
    while (this.find(target, `${name}-${n}`) || exists(path.join(into, `${name}-${n}`))) n += 1;
    const as = `${name}-${n}`;
    writeSkill(filesAs(dir, as), path.join(into, as));
    this.record(target, as, folderHash(path.join(into, as)));
    return as;
  }

  /** The folder the user's own skills go to: the chosen agent's skills folder, or data/skills. */
  ownRoot() {
    const place = this.where();
    if (place === 'app' || !this.available(place)) return this.dataDir;
    return place === 'hermes' ? this.installRoot('hermes') : this.root(place);
  }

  /**
   * Copy to customise: writes a skill under a new name into the user's own skills folder, to be changed
   * there and picked for a summary method. The app's names (docket-notebooks-...) are not taken.
   * Returns { name, dir } or { error }.
   */
  copy(name, as) {
    const skill = this.get(name);
    if (!skill) return { error: 'not_found' };
    if (!NAME.test(String(as)) || as.startsWith(APP_PREFIX)) return { error: 'name' };
    const into = this.ownRoot();
    const dest = path.join(into, as);
    if (this.get(as) || exists(dest)) return { error: 'taken' };
    writeSkill(filesAs(skill.dir, as, `${skill.title} (${as})`), dest);
    return { name: as, dir: dest };
  }
}

/** Fills {{name}} places in a prompt; unknown names are left empty. */
export const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
