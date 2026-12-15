// Contents for PDFs without bookmarks: large-type headings, the contents page, and the two together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bodySize, headingLines, findTocPages, outlineFromHeadings } from '../server/headings.js';
import { Books } from '../server/books.js';
import { buildToc } from '../server/toc.js';
import { makeTocReader } from '../server/tocreader.js';
import { makePdf, words } from './pdf.js';

const L = (text, size = 11) => ({ text, y: 700, size });
const body = (n) => Array.from({ length: n }, (_, i) => L(words(14, i)));

/** A book: a cover heading, a contents page, chapters in 20 pt (one wrapping), sections in 15 pt, an index at the back. */
function book() {
  return [
    [L('My Book', 20), L('A cover line')],
    [L('Contents', 20), L('Chapter 1: Getting Started 3'), L('Chapter 2: Going On 5'), L('The Middle Part 6'), L('Chapter 3: Ending 7'), L('Index 9')],
    [L('Chapter 1:', 20), L('Getting Started', 20), ...body(8)],
    [L('First Steps', 15), ...body(8)],
    [L('Chapter 2: Going On', 20), ...body(8)],
    [L('The Middle Part', 15), ...body(8)],
    [L('Chapter 3: Ending', 20), ...body(8)],
    [...body(10)],
    [L('Index', 20), L('apples 3'), L('bananas 4'), L('cherries 5'), L('dates 6'), L('figs 7'), L('grapes 8')],
  ];
}

test('headings are the lines set larger than the body, with wrapped titles joined', () => {
  const pages = book();
  assert.equal(bodySize(pages), 11);
  const h = headingLines(pages);
  assert.ok(h.some((x) => x.text === 'Chapter 1: Getting Started' && x.page === 2 && x.line === 0));
  assert.ok(!h.some((x) => x.text === 'Getting Started'));
});

test('the contents page is found at the front; an index at the back is not taken for it', () => {
  assert.deepEqual(findTocPages(book()), [1]);
  const noFront = book();
  noFront[1] = body(6);
  assert.deepEqual(findTocPages(noFront), []);
  // At the back only with a contents title.
  const atBack = [...noFront.slice(0, -1), [L('Table des matières', 20), L('Un 3'), L('Deux 5')]];
  assert.deepEqual(findTocPages(atBack), [atBack.length - 1]);
});

test('with the contents entries, the chapter level comes from the matched headings and the cover is left out', () => {
  const entries = [
    { title: 'Chapter 1: Getting Started', level: 1 }, { title: 'Chapter 2: Going On', level: 1 },
    { title: 'The Middle Part', level: 2 }, { title: 'Chapter 3: Ending', level: 1 }, { title: 'Index', level: 1 },
  ];
  const r = outlineFromHeadings(book(), entries);
  assert.equal(r.source, 'contents');
  assert.deepEqual(r.outline.map((n) => n.title), ['Chapter 1: Getting Started', 'Chapter 2: Going On', 'Chapter 3: Ending', 'Index']);
  assert.deepEqual(r.outline[1].children.map((n) => n.title), ['The Middle Part']);
});

test('without entries, the two largest heading sizes become chapters and sections', () => {
  const r = outlineFromHeadings(book(), null);
  assert.equal(r.source, 'headings');
  const ch1 = r.outline.find((n) => n.title === 'Chapter 1: Getting Started');
  assert.deepEqual(ch1.children.map((n) => n.title), ['First Steps']);
  assert.equal(outlineFromHeadings([body(5), body(5)], null), null);
});

test('a book added without bookmarks gets its contents from the contents page, read by the chosen model', async () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-toc-'));
  const file = path.join(lib, 'nobookmarks.pdf');
  const pdfPages = [
    { lines: ['Contents', 'Chapter One 2', 'Chapter Two 3'], heading: 1 },
    { lines: ['Chapter One', words(60, 1)], heading: 1 },
    { lines: ['Chapter Two', words(60, 2)], heading: 1 },
  ];
  fs.writeFileSync(file, makePdf({ pages: pdfPages }));
  const seen = [];
  const provider = { async check() {}, async call(c) { seen.push(c.user); return { json: { entries: [{ title: 'Chapter One', level: 1 }, { title: 'Chapter Two', level: 1 }] } }; } };
  const books = new Books(path.join(lib, 'data'), { roots: [lib] });
  books.readToc = makeTocReader(() => ({ connection: { kind: 'test' }, model: 'm' }), () => provider);
  const { book: b } = await books.add(file);
  const toc = books.view(b.id).toc;
  assert.equal(toc.source, 'contents');
  assert.deepEqual(toc.nodes.map((n) => n.title), ['Chapter One', 'Chapter Two']);
  assert.match(seen[0], /<source>\nContents\nChapter One 2/);
});

test('when the model cannot be reached, the book is still added, with headings', async () => {
  const reader = makeTocReader(() => ({ connection: { kind: 'test' }, model: 'm' }), () => ({ async check() { throw new Error('down'); } }));
  assert.equal(await reader(book()), null);
  assert.equal(await makeTocReader(() => null, () => null)(book()), null);
  const doc = { kind: 'pdf', pages: book(), outline: [] };
  const found = outlineFromHeadings(doc.pages, null);
  assert.equal(buildToc({ ...doc, outline: found.outline, outlineSource: found.source }).source, 'headings');
});

test('the contents are made again from the saved text with the current reader, and the bookmarks are kept', async () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-remake-'));
  const plain = path.join(lib, 'plain.pdf');
  fs.writeFileSync(plain, makePdf({ pages: [
    { lines: ['Contents', 'Chapter One 2', 'Chapter Two 3'], heading: 1 },
    { lines: ['Chapter One', words(60, 1)], heading: 1 },
    { lines: ['Chapter Two', words(60, 2)], heading: 1 },
  ] }));
  const marked = path.join(lib, 'marked.pdf');
  fs.writeFileSync(marked, makePdf({ pages: [{ lines: ['A', words(60, 3)] }, { lines: ['B', words(60, 4)] }], outline: [{ title: 'Alpha', page: 0 }, { title: 'Beta', page: 1 }] }));
  const books = new Books(path.join(lib, 'data'), { roots: [lib] });
  const { book: p } = await books.add(plain);
  assert.equal(books.view(p.id).toc.source, 'headings');
  books.readToc = makeTocReader(() => ({ connection: { kind: 'test' }, model: 'm' }), () => ({
    async check() {}, async call() { return { json: { entries: [{ title: 'Chapter One', level: 1 }, { title: 'Chapter Two', level: 1 }] } }; },
  }));
  assert.equal((await books.rebuildContents(p.id)).same, false);
  assert.equal(books.view(p.id).toc.source, 'contents');
  // Bookmarks stay bookmarks, even with the file gone.
  const { book: m } = await books.add(marked);
  fs.rmSync(marked);
  assert.equal((await books.rebuildContents(m.id)).same, true);
  assert.deepEqual(books.view(m.id).toc.nodes.map((n) => n.title), ['Alpha', 'Beta']);
});

/** A paper: title and abstract, sections in the body size and in capitals, a references list. */
function paper() {
  return [
    [L('A Study of Things', 16), L('Alice Example'), L('ABSTRACT', 10), L(words(30, 1), 10)],
    [L('INTRODUCTION'), ...body(6), L('LITERATURE REVIEW'), ...body(6)],
    [L('A MODEL OF THINGS'), ...body(8)],
    [L('TABLE 1'), L('Some caption text that runs long.'), ...body(4), L('CONCLUSION'), ...body(4)],
    [L('REFERENCES'), L('[1] Bob. A book. 2020.'), L('[2] Carol. Another. 2021.')],
  ];
}

test('a paper with its section headings in the body size gets one part per section', () => {
  const r = outlineFromHeadings(paper(), null);
  assert.equal(r.source, 'sections');
  assert.deepEqual(r.outline.map((n) => n.title), ['INTRODUCTION', 'LITERATURE REVIEW', 'A MODEL OF THINGS', 'CONCLUSION', 'REFERENCES']);
  const toc = buildToc({ kind: 'pdf', pages: paper(), outline: r.outline, outlineSource: r.source });
  assert.equal(toc.nodes[0].title, 'Abstract');
  assert.equal(toc.nodes.at(-1).skip, true);
});

test('numbered paper sections count up, take their subsections and lettered appendices after the references', () => {
  const pages = [
    [L('Abstract'), ...body(3), L('1 Introduction'), ...body(4), L('1. Do this first'), L('2 Method'), ...body(2)],
    [L('2.1 Setup'), ...body(3), L('3 RESULTS'), ...body(3), L('7 Things counted in a list'), L('4 Conclusion'), ...body(2)],
    [L('References'), L('[1] Bob. A book.'), L('A Extra Details'), ...body(3)],
  ];
  const r = outlineFromHeadings(pages, null);
  assert.equal(r.source, 'sections');
  assert.deepEqual(r.outline.map((n) => n.title), ['1 Introduction', '2 Method', '3 RESULTS', '4 Conclusion', 'References', 'A Extra Details']);
  assert.deepEqual(r.outline[1].children.map((n) => n.title), ['2.1 Setup']);
});

test('a book is not read as a paper, and large-type headings still win over plain section names', () => {
  assert.equal(outlineFromHeadings(book(), null).source, 'headings');
  const plain = [[L('Introduction'), ...body(5)], [L('Middle', 20), ...body(5)], [L('Other', 20), ...body(5)], [L('Conclusion'), ...body(3)]];
  assert.equal(outlineFromHeadings(plain, null).source, 'headings');
});
