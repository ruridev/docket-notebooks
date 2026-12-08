// Summary skills: how to write the notes, as files. A skill is a folder with
//   skill.md     front matter (name, title, version, description, output, ...) and the instructions
//                every level shares
//   section.md   one part of the book, from its text
//   chunk.md     one piece of a part too long to read at once, from its text (notes for later)
//   combine.md   one part, from the notes of its pieces or the summaries of its sub-parts
//   book.md      the whole book, from the summaries of its top parts
// The skills that come with the app are in skills/; your own go in data/skills/.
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

function load(dir, source) {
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
  return {
    name, version, source,
    title: meta.title || name,
    description: meta.description || '',
    output: meta.output || 'notes',
    ...(Number.isInteger(maxOut) && maxOut > 0 && { maxOutputTokens: maxOut }),
    system: body,
    prompts,
  };
}

export class Skills {
  /** dirs: [{ dir, source: 'app' | 'user' }], the app's first; a user skill with an app skill's name is left out. */
  constructor(dirs) { this.dirs = dirs; }

  list() {
    const out = new Map();
    for (const { dir, source } of this.dirs) {
      let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no folder */ }
      for (const n of names.sort()) {
        const s = load(path.join(dir, n), source);
        if (s && !out.has(s.name)) out.set(s.name, s);
      }
    }
    return [...out.values()];
  }

  get(name) { return this.list().find((s) => s.name === name) || null; }
}

/** Fills {{name}} places in a prompt; unknown names are left empty. */
export const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] ?? ''));
