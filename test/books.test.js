// Registering books: which paths are accepted, what is saved, and the same file twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Books } from '../server/books.js';
import { makePdf, words } from './pdf.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));
const library = tmp('library');
const outside = tmp('outside');
const pdf = (dir, name, opts) => { const f = path.join(dir, name); fs.writeFileSync(f, makePdf(opts)); return f; };
const book = { pages: [{ lines: ['Chapter One', words(40)], heading: 1 }, { lines: ['Chapter Two', words(40, 2)] }], outline: [{ title: 'Chapter One', page: 0 }, { title: 'Chapter Two', page: 1 }] };

test('only an absolute path to a PDF, TXT or Markdown file inside the allowed folders is accepted', () => {
  const books = new Books(tmp('data'), { roots: [library] });
  fs.writeFileSync(path.join(library, 'cover.png'), 'x');
  assert.equal(books.checkPath('book.pdf').error, 'path');
  assert.equal(books.checkPath(path.join(library, 'nope.pdf')).error, 'missing');
  assert.equal(books.checkPath(library).error, 'missing');
  assert.equal(books.checkPath(path.join(library, 'cover.png')).error, 'type');
  assert.equal(books.checkPath(pdf(outside, 'away.pdf', book)).error, 'outside');
  assert.equal(books.checkPath(path.join(library, '..', path.basename(outside), 'away.pdf')).error, 'outside');
  const ok = books.checkPath(`"${pdf(library, 'quoted.pdf', book)}"`);
  assert.equal(ok.file, fs.realpathSync(path.join(library, 'quoted.pdf')));
});

test('adding a book saves its text and contents once, and the same file again gives the same book', async () => {
  const dataDir = tmp('data');
  const books = new Books(dataDir, { roots: [library] });
  const file = pdf(library, 'two-chapters.pdf', book);
  const r = await books.add(file);
  assert.equal(r.book.title, 'two-chapters');
  assert.equal(r.book.status, 'draft');
  const saved = books.get(r.book.id);
  assert.equal(saved.file.path, fs.realpathSync(file));
  assert.match(saved.file.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(saved.toc.nodes.map((n) => n.title), ['Chapter One', 'Chapter Two']);
  const pages = JSON.parse(fs.readFileSync(path.join(dataDir, r.book.id, 'text', 'pages.json'), 'utf8'));
  assert.equal(pages[1][0].text, 'Chapter Two');

  const copy = path.join(library, 'copy.pdf');
  fs.copyFileSync(file, copy);
  const again = await books.add(copy);
  assert.equal(again.existing, true);
  assert.equal(again.book.id, r.book.id);
  assert.equal(books.list().length, 1);
  // The page never gets the file's path.
  assert.equal(books.view(r.book.id).file, undefined);
});

test('a scan is kept but marked as unreadable, with no contents', async () => {
  const books = new Books(tmp('data'), { roots: [library] });
  const r = await books.add(pdf(library, 'scan.pdf', { pages: [{ blank: true }, { blank: true }] }));
  assert.equal(r.book.status, 'unreadable');
  assert.equal(books.view(r.book.id).toc, null);
});

test('a book id that is not one of ours reads nothing', () => {
  const books = new Books(tmp('data'), { roots: [library] });
  assert.equal(books.get('../auth'), null);
  assert.equal(books.view('0123456789ab'), null);
});
