// Summary skills: how to write the notes, as files. A skill is a folder with
//   skill.md     front matter (name, title, version, description, output, ...) and the instructions
//                every level shares. version is the version of those shared instructions; each level
//                file has its own (section-version, chunk-version, combine-version, book-version; 1
//                when left out), so changing one level marks only the notes that level wrote as old.
//   section.md   one part of the book, from its text
//   chunk.md     one piece of a part too long to read at once, from its text (notes for later)
//   combine.md   one part, from the notes of its pieces or the summaries of its sub-parts
//   book.md      the whole book, from the summaries of its top parts
// The skills that come with the app are in skills/; your own go in data/skills/.
//
// A skill may name a register in its front matter (register: notes). registers.json, next to the skill
// folders, holds each register's instruction per output language (and a default for the others); it is
// put where the skill writes {{register}}. The skills stay in English; registers.json is where the
// examples in other languages live, because some models need to see the endings to write them.
import fs from 'node:fs';
import path from 'node:path';
import { OUTPUTS } from './outputs.js';

export const LEVELS = ['section', 'chunk', 'combine', 'book'];
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Front matter (key: value lines between --- lines) and the text after it. */
export function parseFrontMatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(src);
  if (!m) return { meta: {}, body: src.trim() };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*?)\s*(#.*)?$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  return { meta, body: m[2].trim() };
}

function load(dir, source, registers) {
  let main;
  try { main = parseFrontMatter(fs.readFileSync(path.join(dir, 'skill.md'), 'utf8')); } catch { return null; }
  const { meta, body } = main;
  const name = meta.name || path.basename(dir);
  const version = Number(meta.version);
  if (!NAME.test(name) || !Number.isInteger(version) || version < 1 || !OUTPUTS[meta.output || 'notes']) return null;
  const prompts = {};
  for (const level of LEVELS) {
    try { prompts[level] = fs.readFileSync(path.join(dir, `${level}.md`), 'utf8').trim(); } catch { return null; }
  }
  const maxOut = Number(meta.maxOutputTokens);
  const levelVersions = {};
  for (const level of LEVELS) {
    const v = Number(meta[`${level}-version`] ?? 1);
    if (!Number.isInteger(v) || v < 1) return null;
    levelVersions[level] = v;
  }
  return {
    name, version, levelVersions, source,
    title: meta.title || name,
    description: meta.description || '',
    output: meta.output || 'notes',
    ...(Number.isInteger(maxOut) && maxOut > 0 && { maxOutputTokens: maxOut }),
    system: body,
    prompts,
    register: registers[meta.register] || null,
  };
}

export class Skills {
  /**
   * dirs: [{ dir, source: 'app' | 'user' }], the app's first; a user skill with an app skill's name is left out.
   * overrides(): register texts changed on the settings page, { name: { language: text } }; they win over the files.
   */
  constructor(dirs, overrides = () => ({})) { this.dirs = dirs; this.overrides = overrides; }

  /** The registers of the files: a name from the app's folder keeps the app's texts. */
  fileRegisters() {
    const out = {};
    for (const { dir } of this.dirs) {
      let r = {};
      try { r = JSON.parse(fs.readFileSync(path.join(dir, 'registers.json'), 'utf8')); } catch { /* none */ }
      for (const [name, langs] of Object.entries(r)) if (!out[name] && langs && typeof langs === 'object') out[name] = langs;
    }
    return out;
  }

  /** The registers in use: the files' texts with the settings page's changes on top, language by language. */
  registers() {
    const out = structuredClone(this.fileRegisters());
    for (const [name, langs] of Object.entries(this.overrides() || {})) out[name] = { ...(out[name] || {}), ...langs };
    return out;
  }

  list() {
    const out = new Map();
    const registers = this.registers();
    for (const { dir, source } of this.dirs) {
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no folder */ }
      for (const n of names.sort()) {
        const s = load(path.join(dir, n), source, registers);
        if (s && !out.has(s.name)) out.set(s.name, s);
      }
    }
    return [...out.values()];
  }

  get(name) { return this.list().find((s) => s.name === name) || null; }
}

/** Fills {{name}} places in a prompt; unknown names are left empty. */
export const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
