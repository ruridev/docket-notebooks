// Reading files: PDFs in a child process (text, outline, scans, broken files), Markdown and plain text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { extractFile } from '../server/extract.js';
import { buildToc, looksScanned } from '../server/toc.js';
import { makePdf, words } from './pdf.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-extract-'));
const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };

test('a PDF with an outline: the text of every page and the outline with pages and heights', async () => {
  const file = write('outline.pdf', makePdf({
    pages: [
      { lines: ['Chapter One', words(20, 1), words(20, 2)], heading: 1 },
      { lines: [words(20, 3), 'Chapter Two (and more)', words(20, 4)] },
    ],
    outline: [
      { title: 'Chapter One', page: 0, children: [{ title: 'A part', page: 0, y: 734 }] },
      { title: 'Chapter Two (and more)', page: 1, y: 743 },
    ],
  }));
  const doc = await extractFile(file);
  assert.equal(doc.ok, true);
  assert.equal(doc.kind, 'pdf');
  assert.equal(doc.pages.length, 2);
  assert.equal(doc.pages[0][0].text, 'Chapter One');
  assert.equal(doc.pages[0][0].size, 20);
  assert.equal(doc.pages[1][1].text, 'Chapter Two (and more)');
  assert.deepEqual(doc.outline.map((o) => [o.title, o.page, o.y]), [['Chapter One', 0, 842], ['Chapter Two (and more)', 1, 743]]);
  assert.equal(doc.outline[0].children[0].title, 'A part');

  const toc = buildToc(doc);
  assert.deepEqual(toc.nodes[1].start, { page: 1, line: 1 });
  assert.deepEqual(toc.nodes[0].children[0].start, { page: 0, line: 1 });
});

test('a PDF without an outline gets page groups', async () => {
  const pages = Array.from({ length: 25 }, (_, i) => ({ lines: [words(30, i)] }));
  const doc = await extractFile(write('plain.pdf', makePdf({ pages })));
  assert.equal(doc.outline.length, 0);
  assert.equal(buildToc(doc).nodes.length, 2);
});

test('a PDF of pictures only is a scan', async () => {
  const doc = await extractFile(write('scan.pdf', makePdf({ pages: [{ blank: true }, { blank: true }, { blank: true }] })));
  assert.equal(doc.ok, true);
  assert.ok(looksScanned(doc.pages));
});

test('a file that is not a PDF is refused, and so is one that takes too long', async () => {
  assert.deepEqual(await extractFile(write('broken.pdf', 'not a pdf at all')), { ok: false, error: 'invalid' });
  const big = write('slow.pdf', makePdf({ pages: Array.from({ length: 40 }, (_, i) => ({ lines: [words(40, i)] })) }));
  assert.deepEqual(await extractFile(big, { timeoutMs: 1 }), { ok: false, error: 'timeout' });
});

test('Markdown headings become the outline; one heading over everything is the title', async () => {
  const doc = await extractFile(write('notes.md', [
    '# My Notes', '', '## Part One', 'text one', '', '### Detail', 'more', '', '```', '# not a heading', '```', '', '## Part Two', 'text two',
  ].join('\r\n')));
  assert.equal(doc.kind, 'md');
  assert.equal(doc.title, 'My Notes');
  assert.deepEqual(doc.outline.map((o) => o.title), ['Part One', 'Part Two']);
  assert.deepEqual(doc.outline[0].children.map((o) => o.title), ['Detail']);
  const toc = buildToc(doc);
  assert.equal(toc.source, 'markdown');
  assert.equal(toc.nodes[0].children[0].title, 'Detail');
});

test('plain text is cut into pages at blank lines', async () => {
  const paras = Array.from({ length: 30 }, (_, i) => words(80, i));
  const doc = await extractFile(write('book.txt', '﻿' + paras.join('\n\n')));
  assert.equal(doc.kind, 'txt');
  assert.ok(doc.pages.length > 3);
  assert.equal(doc.pages.flat().length, 30);
  assert.equal(buildToc(doc).source, 'pages');
});
