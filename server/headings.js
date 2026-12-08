// A table of contents for a PDF without bookmarks, from two clues:
//   A. headings: lines in larger type than the body text (no model needed)
//   B. the book's own contents page, read by a model (server/tocreader.js), matched to the headings
// B tells which heading size is the chapter level and keeps the book's own titles in order; A tells
// where each one starts. Either alone works too. When neither finds at least two parts, the caller falls
// back to groups of pages.

const LEVELS = 2; // chapters and one level below
const TOC_WORDS = /\b(contents?|table of contents|content list|inhalt|sommaire|table des mati[eè]res|[ií]ndice)\b|\u76ee\u6b21|\ubaa9\ucc28|\ucc28\ub840/i;
const FRONT_PAGES = 30;
const BACK_PAGES = 10;
const MAX_TOC_PAGES = 6;

const norm = (s) => String(s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s) => new Set(norm(s).split(' ').filter(Boolean));

/** The size of the body text: the one most characters are set in. */
export function bodySize(pages) {
  const chars = new Map();
  for (const p of pages) for (const l of p) if (l.size) chars.set(l.size, (chars.get(l.size) || 0) + l.text.length);
  let best = null;
  for (const [size, n] of chars) if (!best || n > best[1]) best = [size, n];
  return best?.[0] ?? null;
}

/**
 * Lines set larger than the body (by a quarter or more), short and not just numbers. A title that
 * wraps over several lines of the same size is joined into one.
 */
export function headingLines(pages, skipPages = new Set()) {
  const body = bodySize(pages);
  if (!body) return [];
  const out = [];
  pages.forEach((lines, page) => {
    if (skipPages.has(page)) return;
    let cur = null;
    lines.forEach((l, line) => {
      const big = l.size && l.size >= body * 1.25 && l.text.length <= 160 && /\p{L}/u.test(l.text);
      if (big && cur && cur.size === l.size && line === cur.lastLine + 1 && cur.text.length < 200) {
        cur.text += ' ' + l.text;
        cur.lastLine = line;
        return;
      }
      if (cur) { out.push(cur); cur = null; }
      if (big) cur = { page, line, size: l.size, text: l.text, lastLine: line };
    });
    if (cur) out.push(cur);
  });
  return out.map(({ lastLine, ...h }) => h);
}

/** How much a page looks like a contents page: a title word near the top, or many lines ending in a page number. */
function tocScore(lines) {
  if (!lines.length) return 0;
  const titled = lines.slice(0, 3).some((l) => TOC_WORDS.test(l.text));
  const numbered = lines.filter((l) => /\S\s*(\.{2,}|\s)\s*\d{1,4}$/.test(l.text)).length;
  if (titled) return 2;
  return numbered >= 5 && numbered >= lines.length * 0.4 ? 1 : 0;
}

/**
 * The pages of the book's contents: searched in the first FRONT_PAGES pages (a third of a short book);
 * when none are there, a titled contents page among the last BACK_PAGES (some books put it at the end).
 * An index at the back looks like contents too, which is why the back needs the title word.
 * Returns page numbers (0-based), consecutive, at most MAX_TOC_PAGES.
 */
export function findTocPages(pages) {
  const front = Math.min(FRONT_PAGES, Math.max(1, Math.ceil(pages.length / 3)));
  const run = (from, ok) => {
    const out = [from];
    for (let p = from + 1; p < pages.length && out.length < MAX_TOC_PAGES && ok(p); p++) out.push(p);
    return out;
  };
  // Pages after the first continue it while they still read as a list of numbered entries.
  for (let p = 0; p < front; p++) {
    if (tocScore(pages[p])) return run(p, (q) => tocScore(pages[q]) === 1);
  }
  for (let p = Math.max(front, pages.length - BACK_PAGES); p < pages.length; p++) {
    if (tocScore(pages[p]) === 2) return run(p, (q) => tocScore(pages[q]) === 1);
  }
  return [];
}

/** How well a contents entry matches a heading: the share of the entry's words found in the heading. */
function overlap(entry, heading) {
  const e = words(entry);
  if (!e.size) return 0;
  const h = words(heading);
  let n = 0;
  for (const w of e) if (h.has(w)) n++;
  return n / e.size;
}

const tree = (items) => {
  // items: [{ title, page, line, level }] in reading order -> nested outline items
  const roots = [];
  const stack = [];
  for (const it of items) {
    const node = { title: it.title, page: it.page, line: it.line, children: [] };
    while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
    (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
    stack.push({ level: it.level, node });
  }
  return roots;
};

/**
 * An outline from headings, with the contents entries when there are any.
 * entries: [{ title, level }] read from the contents page, or null.
 * Returns { outline, source: 'contents' | 'headings' } or null when it finds fewer than two parts.
 */
export function outlineFromHeadings(pages, entries) {
  const tocPages = new Set(findTocPages(pages));
  const heads = headingLines(pages, tocPages);
  const sizes = [...new Set(heads.map((h) => h.size))].sort((a, b) => b - a);

  if (entries?.length) {
    // Match entries to headings in reading order.
    const matched = [];
    let from = 0;
    for (const e of entries) {
      for (let i = from; i < heads.length; i++) {
        if (overlap(e.title, heads[i].text) >= 0.6) { matched.push({ entry: e, head: heads[i] }); from = i + 1; break; }
      }
    }
    if (matched.length >= 2) {
      // The chapter level is the size most top-level entries landed on; the next size down is the level below.
      const tally = new Map();
      for (const m of matched) if ((m.entry.level || 1) === 1) tally.set(m.head.size, (tally.get(m.head.size) || 0) + 1);
      const top = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? matched[0].head.size;
      const below = sizes.filter((s) => s < top)[0];
      const useBelow = below !== undefined && matched.some((m) => (m.entry.level || 1) > 1 && m.head.size === below);
      // Headings before the first entry (a cover, a title page) are not part of the contents.
      const first = heads.indexOf(matched[0].head);
      const items = heads.slice(first).filter((h) => h.size >= top || (useBelow && h.size === below))
        .map((h) => ({ title: h.text, page: h.page, line: h.line, level: h.size >= top ? 1 : 2 }));
      if (items.length >= 2) return { outline: tree(items), source: 'contents' };
    }
  }
  // Headings alone: the largest size that occurs at least twice is the chapter level.
  const counts = new Map();
  for (const h of heads) counts.set(h.size, (counts.get(h.size) || 0) + 1);
  const levels = sizes.filter((s) => counts.get(s) >= 2).slice(0, LEVELS);
  if (!levels.length) return null;
  const items = heads.filter((h) => levels.includes(h.size)).map((h) => ({ title: h.text, page: h.page, line: h.line, level: levels.indexOf(h.size) + 1 }));
  return items.length >= 2 ? { outline: tree(items), source: 'headings' } : null;
}

/** The text of the contents pages, for the model. */
export function tocText(pages, tocPages) {
  return tocPages.map((p) => pages[p].map((l) => l.text).join('\n')).join('\n');
}
