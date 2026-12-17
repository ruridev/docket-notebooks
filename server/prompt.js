// The call for one unit, from its step skill (skills.js compose): the step's own instructions as the system
// message; as the user message, the instructions of the skills the step uses, each between <skill> markers,
// then the step's prompt.md with the book's text or the earlier results; and the output schema.
// Book text and earlier results go between <source> markers, as data.
import { OUTPUTS } from './outputs.js';
import { fill } from './skills.js';
import { textBetween } from './toc.js';

const LANGUAGES = { ko: 'Korean', ja: 'Japanese', en: 'English', zh: 'Chinese', de: 'German', fr: 'French', es: 'Spanish' };
export const languageName = (code) => LANGUAGES[code] || 'the language of the book';

const source = (s) => `<source>\n${s.replace(/<\/?source>/gi, '')}\n</source>`;

/** The skills a step uses, as the run gets them: each one's instructions between <skill> markers, in order. */
export const usesText = (uses) => uses.map((u) => `<skill name="${u.name}" layer="${u.layer}">\n${u.body.replace(/<\/?skill\b[^>]*>/gi, '')}\n</skill>`).join('\n\n');

/** Notes (any output shape) as plain text, to pass on to the next level. */
export function outputText(output, d) {
  if (output === 'markdown') return d.body;
  if (output === 'outline') return [...d.lead, ...d.points.map((p) => `- ${p}`)].join('\n');
  const out = [...d.lead];
  for (const s of d.sections) {
    if (s.heading) out.push(`## ${s.heading}`);
    for (const p of s.points) { out.push(`- ${p.text}`); for (const x of p.details) out.push(`  - ${x}`); }
  }
  if (d.terms?.length) out.push('## Terms', ...d.terms.map((t) => `- ${t.term}: ${t.text}`));
  if (d.limits?.length) out.push('## Limits', ...d.limits.map((l) => `- ${l}`));
  if (d.closing) out.push(d.closing);
  return out.join('\n');
}

/** A part's name; page groups and front matter have none of their own. */
export const nodeName = (n) => n.title || (n.label?.kind === 'front' ? 'Front matter'
  : `${n.label?.kind === 'pages' ? 'Pages' : 'Part'} ${n.label?.from}–${n.label?.to}`);

const SCRIPTS = { ko: /[\uac00-\ud7af]/g, ja: /[\u3040-\u30ff\u4e00-\u9fff]/g, zh: /[\u4e00-\u9fff]/g };

/**
 * Whether notes are written in the language asked for. Checked for languages with their own script:
 * at least half the letters must be in it (names and terms from the book may stay in theirs).
 */
export function inLanguage(output, data, language) {
  const re = SCRIPTS[language];
  if (!re) return true;
  // Titles, quotations and asides kept in the book's language ('Working Backwards' (2021, St. Martin's Press)
  // in a bibliography) don't count: text in title marks, quotation marks or parentheses is left out.
  const text = outputText(output, data).replace(/『[^』]*』|「[^」]*」|《[^》]*》|“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]{2,}'|\([^)\n]*\)/g, '');
  const letters = (text.match(/\p{L}/gu) || []).length;
  return letters === 0 || (text.match(re) || []).length >= letters * 0.5;
}

/** "Chapter › Section" for a node id, from the contents. */
export function nodePath(toc, id, label = nodeName) {
  const walk = (nodes, trail) => {
    for (const n of nodes) {
      const t = [...trail, label(n)];
      if (n.id === id) return t;
      const r = walk(n.children, t);
      if (r) return r;
    }
    return null;
  };
  return (walk(toc.nodes, []) || []).join(' › ');
}

/**
 * book: the book (toc, method, title), pages: its text, plan, unit, skill: the recipe of the unit's step
 * (skills.js compose), results: unitId -> result.
 * Returns { system, user, schema, output }.
 */
export function buildCall({ book, pages, plan, unit, skill, results, hint = '', label }) {
  const output = skill.output;
  const language = languageName(book.method.language);
  const vars = {
    book_title: book.title,
    path: unit.node ? nodePath(book.toc, unit.node, label) : book.title,
    part: unit.part ? `${unit.part[0]} of ${unit.part[1]}` : '',
    language,
    register: skill.register ? String(skill.register[book.method.language] || skill.register.default || '') : '',
    hint: hint ? `Reason for writing this part again, as a hint (the text decides when they disagree): ${hint}\n` : '',
    text: unit.range ? source(textBetween(pages, unit.range.start, unit.range.end)) : '',
    inputs: '',
  };
  if (unit.deps.length || unit.own) {
    const byId = new Map(plan.units.map((u) => [u.id, u]));
    const parts = [];
    if (unit.own) parts.push(`Opening text of this part:\n${source(textBetween(pages, unit.own.start, unit.own.end))}`);
    for (const id of unit.deps) {
      const dep = byId.get(id);
      const r = results[id];
      const name = dep.kind === 'chunk' ? `Notes on piece ${dep.part[0]} of ${dep.part[1]}`
        : dep.group || !dep.node ? 'Summary of several parts' : `Summary of ${nodePath(book.toc, dep.node, label)}`;
      parts.push(`${name}:\n${source(outputText(r.output, r.data))}`);
    }
    vars.inputs = parts.join('\n\n');
  }
  // A part's own summary also gives the part's title in the output language, for the contents, and the
  // book's summary gives the book's title, shown next to the original.
  const node = unit.node && (unit.kind === 'section' || (unit.kind === 'combine' && !unit.group)) ? findNode(book.toc.nodes, unit.node) : null;
  const named = node ? `the title of this part, ${JSON.stringify((label || nodeName)(node))}` : unit.kind === 'book' ? `the title of this book, ${JSON.stringify(book.title)}` : null;
  const schema = named ? withTitle(OUTPUTS[output].schema) : OUTPUTS[output].schema;
  const titleAsk = named ? `

Also give title: ${named}, in ${language}: translated when it is in another language, unchanged when it is already in ${language}. Keep numbering such as "Chapter 1" in the translated form.` : '';
  return {
    system: fill(skill.system, vars),
    user: (skill.uses.length ? `${usesText(skill.uses)}\n\n` : '') + fill(skill.prompt, vars) + titleAsk + (unit.group ? GROUP_ASK : ''),
    schema,
    output,
    titled: Boolean(named),
    register: vars.register,
  };
}

// A group joins several parts' summaries only so that the part above can read them in one call; nobody
// reads it on its own. Without this it tends to keep every detail of every part and run past the answer
// limit.
const GROUP_ASK = '\n\nThese notes are an intermediate step: the part above will read them together with others, and each part listed here keeps its own full notes. For each part, give only its main claims and what it concludes, in a few points; leave out examples, numbers and other details unless a claim rests on them.';

const withTitle = (schema) => ({ ...schema, required: ['title', ...schema.required], properties: { title: { type: 'string' }, ...schema.properties } });

function findNode(nodes, id) {
  for (const n of nodes) {
    if (n.id === id) return n;
    const f = findNode(n.children, id);
    if (f) return f;
  }
  return null;
}
