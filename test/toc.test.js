// The table of contents: outline or headings as they are, page groups when there are none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildToc, isSkipTitle, looksScanned, textBetween, PAGE_GROUP } from '../server/toc.js';
import { words } from './pdf.js';

const line = (text, y) => ({ text, y, size: 11 });
const page = (...texts) => texts.map((t, i) => line(t, 760 - i * 17));

test('outline items cover the text up to the next item, and a chapter keeps its opening as its own text', () => {
  const pages = [
    page('Chapter 1', 'opening of one'),
    page('Section 1.1', 'body a'),
    page('more a', 'Section 1.2', 'body b'),
    page('Chapter 2', 'body two'),
  ];
  const outline = [
    { title: 'Chapter 1', page: 0, y: 842, children: [
      { title: 'Section 1.1', page: 1, y: 842, children: [] },
      { title: 'Section 1.2', page: 2, y: 743, children: [] },
    ] },
    { title: 'Chapter 2', page: 3, y: 842, children: [] },
  ];
  const toc = buildToc({ kind: 'pdf', pages, outline });
  assert.equal(toc.source, 'outline');
  const [ch1, ch2] = toc.nodes;
  assert.deepEqual(ch1.children.map((n) => n.title), ['Section 1.1', 'Section 1.2']);
  // Section 1.2 starts at the second line of page 3 (its y), so "more a" belongs to 1.1.
  assert.deepEqual(ch1.children[1].start, { page: 2, line: 1 });
  assert.equal(textBetween(pages, ch1.children[0].start, ch1.children[0].end), 'Section 1.1\nbody a\nmore a');
  assert.deepEqual(ch1.end, ch2.start);
  assert.ok(ch1.ownTokens < ch1.tokens);
  assert.equal(ch2.end.page, pages.length);
  assert.deepEqual([ch1.id, ch1.children[0].id, ch1.children[1].id, ch2.id], ['n1', 'n2', 'n3', 'n4']);
});

test('contents, index and bibliography are not summarized, and neither are their children', () => {
  const pages = [page('Contents'), page('Intro'), page('Index', 'a'), page('b')];
  const outline = [
    { title: 'Contents', page: 0, children: [] },
    { title: 'Introduction', page: 1, children: [] },
    { title: 'Index', page: 2, children: [{ title: 'A–M', page: 3, children: [] }] },
  ];
  const nodes = buildToc({ kind: 'pdf', pages, outline }).nodes;
  assert.deepEqual(nodes.map((n) => n.skip), [true, false, true]);
  assert.equal(nodes[2].children[0].skip, true);
  for (const t of ['Bibliography', '12. References', '찾아보기', '参考文献', 'Acknowledgments']) assert.ok(isSkipTitle(t), t);
  for (const t of ['Indexing the web', 'Contents of the soul', 'Introduction']) assert.ok(!isSkipTitle(t), t);
  // The last part of a numbered title counts too.
  for (const t of ['Chapter 7 Summary : Bibliography', 'Part 9 — About the Author', 'Appendix - Index']) assert.ok(isSkipTitle(t), t);
  for (const t of ['Chapter 6 Summary : Conclusion—You', 'Notes on Leadership: Hiring']) assert.ok(!isSkipTitle(t), t);
});

test('an outline item that points before the one above it starts where that one starts', () => {
  const pages = [page('a'), page('b'), page('c')];
  const outline = [{ title: 'One', page: 1, children: [] }, { title: 'Two', page: 0, children: [] }, { title: 'Three', page: 2, children: [] }];
  const nodes = buildToc({ kind: 'pdf', pages, outline }).nodes;
  assert.deepEqual(nodes[1].start, nodes[0].start);
});

test('items with no page are left out and their children move up', () => {
  const pages = [page('a'), page('b')];
  const outline = [{ title: 'Part', page: null, children: [{ title: 'One', page: 0, children: [] }, { title: 'Two', page: 1, children: [] }] }];
  assert.deepEqual(buildToc({ kind: 'pdf', pages, outline }).nodes.map((n) => n.title), ['One', 'Two']);
});

test('long text before the first item becomes front matter; a short cover does not', () => {
  const long = [page(words(800)), page('Chapter', 'x')];
  assert.equal(buildToc({ kind: 'pdf', pages: long, outline: [{ title: 'Chapter', page: 1, children: [] }] }).nodes[0].label.kind, 'front');
  const short = [page('My Book'), page('Chapter', 'x')];
  assert.equal(buildToc({ kind: 'pdf', pages: short, outline: [{ title: 'Chapter', page: 1, children: [] }] }).nodes[0].title, 'Chapter');
});

test('with no outline, the pages are grouped', () => {
  const pages = Array.from({ length: PAGE_GROUP * 2 + 3 }, (_, i) => page(`p${i}`));
  const toc = buildToc({ kind: 'pdf', pages, outline: [] });
  assert.equal(toc.source, 'pages');
  assert.deepEqual(toc.nodes.map((n) => [n.label.from, n.label.to]), [[1, 20], [21, 40], [41, 43]]);
  assert.equal(toc.nodes.every((n) => !n.skip && !n.children.length), true);
});

test('a page with almost no text everywhere is a scan', () => {
  assert.ok(looksScanned([[], [], [line('12')]]));
  assert.ok(!looksScanned([page(words(60)), page(words(60)), []]));
});

test('a bookmarked paper keeps its abstract and leaves out a references list its bookmarks do not name', () => {
  const pages = [
    page('A Paper', 'Abstract', 'what it found'),
    page('Introduction', 'why'),
    page('Conclusion', 'so', 'References', '[1] Bob'),
    page('Appendix A', 'more'),
  ];
  const outline = [
    { title: 'Introduction', page: 1, y: 842, children: [] },
    { title: 'Conclusion', page: 2, y: 842, children: [] },
    { title: 'Appendix A', page: 3, y: 842, children: [] },
  ];
  const nodes = buildToc({ kind: 'pdf', pages, outline }).nodes;
  assert.deepEqual(nodes.map((n) => [n.title, n.skip]), [['Abstract', false], ['Introduction', false], ['Conclusion', false], ['References', true], ['Appendix A', false]]);
  assert.equal(textBetween(pages, nodes[2].start, nodes[2].end), 'Conclusion\nso');
});
