// Summary skills: how to write the notes, as Agent Skills folders. A skill is a folder with
//   SKILL.md       front matter (name, description, metadata: title, output, max-output-tokens) and the
//                  instructions every call gets, as they are
//   section.md     one part of the book, from its text
//   chunk.md       one piece of a part too long to read at once, from its text (notes for later)
//   combine.md     one part, from the notes of its pieces or the summaries of its sub-parts
//   book.md        the whole book, from the summaries of its top parts
//   register.json  how sentences end, per output language with a default; put where a level file writes {{register}}
//
// A skill is looked up in the agent environment chosen in the settings (Claude Code or Hermes Agent),
// then in data/skills, then in the app's skills/. A copy in the environment that can't be used is
// passed over with the reason kept, so the settings page can say why.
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

/** { skill } or { problem: { code, file? } }. */
export function readSkill(dir, from) {
  const name = path.basename(dir);
  let main;
  try { main = parseFrontMatter(readFile(dir, 'SKILL.md')); } catch { return { problem: { code: 'missing_file', file: 'SKILL.md' } }; }
  const { meta, body } = main;
  const extra = meta.metadata && typeof meta.metadata === 'object' ? meta.metadata : {};
  const output = extra.output || 'notes';
  if (meta.name !== name) return { problem: { code: 'bad_name' } };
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
   * appDir: the app's skills/, dataDir: data/skills, places: { claude, hermes } with each environment's
   * home folder (~/.claude, the Hermes home), where(): the place chosen in the settings,
   * installedFile: what the app put into each environment, to know an untouched copy.
   */
  constructor({ appDir, dataDir, places = {}, where = () => 'app', installedFile = null }) {
    Object.assign(this, { appDir, dataDir, places, where, installedFile });
  }

  /** The folder skills live in, in an environment. */
  root(place) {
    return this.places[place] ? path.join(this.places[place], 'skills') : null;
  }

  /** Whether an environment is on this PC (its home folder is there). */
  available(place) { return Boolean(this.places[place]) && isDir(this.places[place]); }

  /** A skill's folder in an environment: { dir }, { problem } or null when it has none by that name. */
  find(place, name) {
    const root = this.root(place);
    if (!root) return null;
    if (place === 'claude') return isDir(path.join(root, name)) ? { dir: path.join(root, name) } : null;
    // Hermes: <skills>/<name> or <skills>/<category>/<name>; two of them is a name Hermes refuses too.
    const found = [path.join(root, name), ...subdirs(root).map((c) => path.join(root, c, name))].filter((d) => exists(path.join(d, 'SKILL.md')));
    if (found.length > 1) return { problem: { code: 'ambiguous' } };
    if (found.length) return { dir: found[0] };
    const archive = path.join(root, '.archive');
    if (isDir(path.join(archive, name)) || subdirs(archive).some((c) => isDir(path.join(archive, c, name)))) return { problem: { code: 'archived' } };
    return null;
  }

  /** The skill to use by its name, with { problem } when the environment's copy was passed over. */
  get(name) {
    if (!NAME.test(String(name))) return null;
    const place = this.where();
    let problem = null;
    if (place !== 'app') {
      const f = this.find(place, name);
      const r = f?.dir ? readSkill(f.dir, place) : null;
      if (r?.skill) return r.skill;
      problem = r?.problem || f?.problem || null;
    }
    for (const [dir, from] of [[this.dataDir, 'data'], [this.appDir, 'app']]) {
      if (!dir || !isDir(path.join(dir, name))) continue;
      const r = readSkill(path.join(dir, name), from);
      if (r.skill) return problem ? { ...r.skill, problem } : r.skill;
    }
    return null;
  }

  /** Every skill that can be used: the app's, data/skills and the chosen environment's own summary skills. */
  list() {
    const names = new Set([...subdirs(this.appDir), ...(this.dataDir ? subdirs(this.dataDir) : [])]);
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

  /** The app's own skills, as folders. */
  appSkills() { return subdirs(this.appDir).filter((n) => readSkill(path.join(this.appDir, n), 'app').skill); }

  installed() { return this.installedFile ? readJson(this.installedFile, {}) : {}; }

  /** The app's skills that an environment has no copy of. */
  missing(place) { return this.appSkills().filter((n) => !this.find(place, n)); }

  /**
   * Copies the app's skills into an environment, only those it has none of: a skill there by the same
   * name, edited or not, is never written over. Each is written into a temp folder and renamed into place.
   * Returns { installed, kept } (names).
   */
  install(place) {
    if (place === 'app' || !this.available(place)) throw new Error('place');
    const target = place === 'claude' ? this.root(place) : path.join(this.root(place), HERMES_CATEGORY);
    fs.mkdirSync(target, { recursive: true });
    if (place === 'hermes' && !exists(path.join(target, 'DESCRIPTION.md'))) {
      fs.writeFileSync(path.join(target, 'DESCRIPTION.md'), '---\ndescription: Summary skills used by docket-notebooks to write notes of a book, part by part.\n---\n');
    }
    const record = this.installed();
    const mine = (record[place] ||= {});
    const out = { installed: [], kept: [] };
    for (const name of this.appSkills()) {
      if (this.find(place, name)) { out.kept.push(name); continue; }
      const dest = path.join(target, name);
      if (exists(dest)) { out.kept.push(name); continue; }
      this.copyInto(path.join(this.appDir, name), dest);
      mine[name] = folderHash(dest);
      out.installed.push(name);
    }
    if (this.installedFile) writeJson(this.installedFile, record);
    return out;
  }

  copyInto(from, dest) {
    const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.tmp-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(tmp);
    try {
      for (const f of FILES) fs.copyFileSync(path.join(from, f), path.join(tmp, f));
      fs.renameSync(tmp, dest);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
  }

  /** Whether the environment's copy is just as the app put it and the app's skill has changed since. */
  canUpdate(name) {
    const place = this.where();
    if (place === 'app') return false;
    const f = this.find(place, name);
    const was = this.installed()[place]?.[name];
    if (!f?.dir || !was || folderHash(f.dir) !== was) return false;
    const now = folderHash(path.join(this.appDir, name));
    return Boolean(now) && now !== was;
  }

  /** Puts the app's newer skill in place of a copy nobody has edited (see canUpdate). */
  update(name) {
    if (!this.canUpdate(name)) return false;
    const place = this.where();
    const dir = this.find(place, name).dir;
    const old = path.join(path.dirname(dir), `.${name}.old-${crypto.randomBytes(4).toString('hex')}`);
    fs.renameSync(dir, old);
    try {
      this.copyInto(path.join(this.appDir, name), dir);
    } catch (e) {
      fs.renameSync(old, dir);
      throw e;
    }
    fs.rmSync(old, { recursive: true, force: true });
    const record = this.installed();
    (record[place] ||= {})[name] = folderHash(dir);
    if (this.installedFile) writeJson(this.installedFile, record);
    return true;
  }
}

/** Fills {{name}} places in a prompt; unknown names are left empty. */
export const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
