// The work plan of a book: one unit per model call, from the bottom of the contents up.
//   chunk    a piece of a part too long for one call (notes, joined later)
//   section  a part read in one call
//   combine  a part made from its pieces' notes, or from its sub-parts' summaries (and its own opening)
//   book     the whole book from its top parts
// Each unit lists the units it needs (deps). A part whose inputs would not fit in one call is joined in
// groups first, which adds a combine level. Sizes are estimates here; see design notes for the numbers.
import { estimateTokens } from './tokens.js';
import { textBetween } from './toc.js';

export const CHUNK_SHARE = 0.8; // a piece fills this much of the input budget
// At most this many summaries are joined in one call: more makes an answer that runs past its limit.
export const MAX_JOIN = 4;
const MIN_TOKENS = 20; // a part with less text than this has nothing to summarize
const MARGIN = 0.05;

/** How much text one call may take: the context minus the answer, the prompt and a margin. */
export function inputBudget({ contextTokens, maxOutputTokens, promptTokens }) {
  return Math.floor((contextTokens - maxOutputTokens - promptTokens) * (1 - MARGIN));
}

/** Splits the lines between start and end into ranges of at most `size` tokens, at line ends. */
export function splitRange(pages, start, end, size) {
  const ranges = [];
  let from = start;
  let used = 0;
  let p = start.page;
  let l = start.line;
  const atEnd = () => p > end.page || (p === end.page && l >= end.line) || p >= pages.length;
  while (!atEnd()) {
    if (l >= pages[p].length) { p++; l = 0; continue; }
    const t = estimateTokens(pages[p][l].text) + 1;
    if (used > 0 && used + t > size) { ranges.push({ start: from, end: { page: p, line: l } }); from = { page: p, line: l }; used = 0; }
    used += t;
    l++;
  }
  if (used > 0) ranges.push({ start: from, end });
  return ranges;
}

/**
 * book: { toc: { nodes } }, pages: the text, opts: { budget, answerTokens }.
 * answerTokens: how long one summary may be, used to see how many summaries fit in one call.
 * Returns { units, final: { nodeId: unitId }, bookUnit }.
 */
export function buildPlan(book, pages, { budget, answerTokens }) {
  const units = [];
  const final = {};
  const add = (u) => { const id = `u${String(units.length + 1).padStart(4, '0')}`; units.push({ id, ...u, status: 'pending', tries: 0 }); return id; };
  const chunks = (node, start, end) => {
    const ranges = splitRange(pages, start, end, Math.max(200, Math.floor(budget * CHUNK_SHARE)));
    return ranges.map((r, i) => add({ kind: 'chunk', node, part: [i + 1, ranges.length], range: r, deps: [] }));
  };
  // Joins summaries in groups of at least two until no more than `fit` are left. Each pass leaves fewer,
  // so it always ends; with summaries longer than half a call a group may run over the estimate.
  const perGroup = Math.min(MAX_JOIN, Math.max(2, Math.floor(budget / answerTokens)));
  const reduce = (node, list, fit) => {
    while (list.length > Math.max(1, fit)) {
      const next = [];
      for (let i = 0; i < list.length; i += perGroup) {
        const group = list.slice(i, i + perGroup);
        next.push(group.length === 1 ? group[0] : add({ kind: 'combine', node, group: true, deps: group }));
      }
      list = next;
    }
    return list;
  };
  // Joins inputs (unit ids, plus an optional own text range) into one combine. When the own text leaves no
  // room for two summaries next to it, it is read in pieces and joined like the rest.
  const join = (node, inputs, own) => {
    const ownTokens = own ? estimateTokens(textBetween(pages, own.start, own.end)) : 0;
    let fit = Math.floor((budget - ownTokens) / answerTokens);
    if (own && inputs.length > 1 && fit < 2) {
      inputs = [...chunks(node, own.start, own.end), ...inputs];
      own = null;
      fit = perGroup;
    }
    return add({ kind: 'combine', node, deps: reduce(node, inputs, Math.min(fit, MAX_JOIN)), ...(own && { own }) });
  };

  const visit = (node) => {
    if (node.skip) return null;
    const kids = node.children.map(visit).filter(Boolean);
    const ownEnd = node.children.length ? node.children[0].start : node.end;
    const own = { start: node.start, end: ownEnd };
    const ownTokens = node.children.length ? node.ownTokens : node.tokens;
    const hasOwn = ownTokens >= MIN_TOKENS;
    let id;
    if (!kids.length) {
      if (!hasOwn) return null;
      if (ownTokens <= budget) id = add({ kind: 'section', node: node.id, range: own, deps: [] });
      else id = join(node.id, chunks(node.id, own.start, own.end));
    } else if (hasOwn && ownTokens > budget / 2) {
      // A long opening is read in pieces like any long text, then joined with the sub-parts.
      id = join(node.id, [...chunks(node.id, own.start, own.end), ...kids]);
    } else {
      id = join(node.id, kids, hasOwn ? own : null);
    }
    final[node.id] = id;
    return id;
  };
  const tops = book.toc.nodes.map(visit).filter(Boolean);
  const bookUnit = tops.length ? joinBook(tops) : null;

  function joinBook(inputs) {
    return add({ kind: 'book', node: null, deps: reduce(null, inputs, perGroup) });
  }

  return { units, final, bookUnit };
}
