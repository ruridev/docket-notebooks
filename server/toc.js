// The table of contents of a document (server/extract.js), made without asking anyone:
//   - the PDF outline or the Markdown headings, as they are;
//   - otherwise the pages in groups of PAGE_GROUP.
// Every item covers the text from where it starts to where the next item starts. A parent's own text
// (a chapter's opening before its first section) is from its start to its first child's start.
// Items such as the contents page, the index or the bibliography are marked skip and are not summarized;
// the rule is the word list below. When it gets an item wrong, the list is what to fix.
import { estimateTokens } from './tokens.js';

export const PAGE_GROUP = 20;
const FRONT_MIN_TOKENS = 1500; // text before the first item shorter than this is a cover, not content

const SKIP_WORDS = [
  'contents', 'table of contents', 'index', 'bibliography', 'references', 'works cited', 'notes', 'endnotes',
  'acknowledgments', 'acknowledgements', 'copyright', 'about the author', 'about the authors', 'also by',
  '목차', '차례', '색인', '찾아보기', '참고 문헌', '참고문헌', '감사의 글', '저자 소개', '판권',
  '目次', '索引', '参考文献', '謝辞', '著者紹介', '奥付',
];
const norm = (s) => s.toLowerCase().replace(/^[\s\d.ivxlc]+[.:)\s]\s*/i, '').replace(/[\s:.]+$/g, '').replace(/\s+/g, ' ').trim();
// The whole title, or its last part after a colon, a dash or a bar ("Chapter 7 Summary : Bibliography").
export const isSkipTitle = (title) => {
  const t = String(title || '');
  const last = t.split(/\s*[:|—–]\s*|\s+-\s+/).filter((x) => x.trim()).pop() || '';
  return SKIP_WORDS.includes(norm(t)) || SKIP_WORDS.includes(norm(last));
};

const before = (a, b) => a.page < b.page || (a.page === b.page && a.line < b.line);

/** The first line on the page at or below height y (PDF y grows upward), or line 0. */
function lineAt(lines, y) {
  if (typeof y !== 'number') return 0;
  const i = lines.findIndex((l) => typeof l.y === 'number' && l.y <= y + 2);
  return i < 0 ? lines.length : i;
}

/** The text between two positions; end is exclusive ({ page: pages.length, line: 0 } is the end). */
export function textBetween(pages, start, end) {
  const out = [];
  for (let p = start.page; p < pages.length && p <= end.page; p++) {
    const from = p === start.page ? start.line : 0;
    const to = p === end.page ? end.line : pages[p].length;
    for (let l = from; l < to; l++) out.push(pages[p][l].text);
  }
  return out.join('\n');
}

const ABSTRACT = /^abstract(?:\s*[—–:.-]|$)/i; // "Abstract", "ABSTRACT", "Abstract—We ..."
const REFERENCES = /^(?:(?:\d{1,2}|[IVX]{1,5})\.?\s+)?(references|bibliography|works cited)$/i;

/**
 * Parts of a paper its bookmarks often leave out, added to the outline items (flat, in reading order):
 *   - the abstract before the first item (a line starting "Abstract"), which would otherwise be too
 *     short to count as front matter and go unread;
 *   - a references heading inside an item, so that the list is skipped instead of read with the
 *     conclusion. It goes in at the depth of the item it is in, so it ends only that item.
 */
function addPaperParts(pages, flat) {
  const lines = [];
  pages.forEach((ls, page) => ls.forEach((l, line) => lines.push({ text: l.text.trim(), at: { page, line } })));
  const abs = lines.find((l) => ABSTRACT.test(l.text) && before(l.at, flat[0].start));
  const titles = new Set(flat.map((f) => norm(f.title)));
  const inserts = [];
  if (abs && !titles.has('abstract')) inserts.push({ title: 'Abstract', depth: 0, start: abs.at });
  if (!flat.some((f) => isSkipTitle(f.title))) {
    const ref = lines.filter((l) => REFERENCES.test(l.text) && !before(l.at, flat[0].start)).pop();
    if (ref) {
      const inside = [...flat].reverse().find((f) => !before(ref.at, f.start));
      inserts.push({ title: ref.text, depth: inside.depth, start: ref.at });
    }
  }
  for (const it of inserts) {
    const i = flat.findIndex((f) => before(it.start, f.start));
    flat.splice(i < 0 ? flat.length : i, 0, it);
  }
}

export function buildToc(doc) {
  const { pages } = doc;
  const docEnd = { page: pages.length, line: 0 };
  // Where the contents come from: outline (PDF bookmarks), markdown (headings), contents (the book's contents
  // page with headings, server/headings.js), headings (large type), sections (a paper's section headings),
  // or pages (groups, when nothing else works).
  let source = doc.outlineSource || (doc.kind === 'pdf' ? 'outline' : 'markdown');
  // Outline items in reading order, with their depth; items without a place are left out
  // (their children move up to the item's parent).
  const flat = [];
  const walk = (items, depth) => {
    for (const it of items || []) {
      const ok = it.title && Number.isInteger(it.page) && it.page >= 0 && it.page < pages.length;
      if (ok) flat.push({ title: it.title, depth, start: { page: it.page, line: Number.isInteger(it.line) ? it.line : lineAt(pages[it.page], it.y) } });
      walk(it.children, ok ? depth + 1 : depth);
    }
  };
  walk(doc.outline, 0);
  // An item that points before the one above it starts where that one starts (outlines are not always in order).
  for (let i = 1; i < flat.length; i++) if (before(flat[i].start, flat[i - 1].start)) flat[i].start = { ...flat[i - 1].start };

  if (!flat.length) {
    source = 'pages';
    const group = doc.kind === 'pdf' ? PAGE_GROUP : PAGE_GROUP / 2;
    for (let p = 0; p < pages.length; p += group) flat.push({ title: '', label: { kind: doc.kind === 'pdf' ? 'pages' : 'part', from: p + 1, to: Math.min(p + group, pages.length) }, depth: 0, start: { page: p, line: 0 } });
  } else {
    if (doc.kind === 'pdf') addPaperParts(pages, flat);
    const front = textBetween(pages, { page: 0, line: 0 }, flat[0].start);
    if (estimateTokens(front) >= FRONT_MIN_TOKENS) flat.unshift({ title: '', label: { kind: 'front' }, depth: 0, start: { page: 0, line: 0 } });
  }

  // Each item ends where the next item at its depth or above starts; its own text ends at the next item.
  flat.forEach((n, i) => {
    const next = flat.slice(i + 1).find((m) => m.depth <= n.depth);
    n.end = next ? next.start : docEnd;
    n.ownEnd = flat[i + 1] ? flat[i + 1].start : docEnd;
  });

  const roots = [];
  const stack = [];
  let seq = 0;
  for (const n of flat) {
    const node = {
      id: `n${++seq}`,
      title: n.title,
      ...(n.label && { label: n.label }),
      start: n.start,
      end: n.end,
      ownTokens: estimateTokens(textBetween(pages, n.start, n.ownEnd)),
      tokens: estimateTokens(textBetween(pages, n.start, n.end)),
      skip: false,
      children: [],
    };
    while (stack.length && stack[stack.length - 1].depth >= n.depth) stack.pop();
    node.skip = isSkipTitle(n.title) || Boolean(stack.length && stack[stack.length - 1].node.skip);
    (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
    stack.push({ depth: n.depth, node });
  }
  return { source, nodes: roots };
}

/** Pages with fewer than this many characters count as having no text. */
const EMPTY_PAGE_CHARS = 50;

/** True when the document has no text layer worth reading (a scan). */
export function looksScanned(pages) {
  if (!pages.length) return true;
  const chars = pages.map((p) => p.reduce((n, l) => n + l.text.length, 0));
  const total = chars.reduce((a, b) => a + b, 0);
  return total < 200 || chars.filter((c) => c < EMPTY_PAGE_CHARS).length >= pages.length * 0.8;
}
