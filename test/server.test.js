// The HTTP guards (Host, Origin, the API header, the session) and the book API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer, tmpDir } from './helpers.js';
import { makePdf, words } from './pdf.js';
import * as jail from '../server/jail.js';

let s;
before(async () => { s = await startServer(); });
after(() => s.stop());

test('signed out, the page is the sign-in page and the API answers 401', async () => {
  const page = await (await fetch(s.base + '/')).text();
  assert.match(page, /authForm/);
  const r = await fetch(s.base + '/api/books', { headers: { 'X-Docket-Notebooks': '1' } });
  assert.equal(r.status, 401);
});

test('the API needs its header, and a foreign Origin is refused', async () => {
  assert.equal((await s.call('/api/books', { headers: { 'X-Docket-Notebooks': '' } })).status, 403);
  assert.equal((await s.call('/api/books', { headers: { Origin: 'http://evil.example' } })).status, 403);
});

test('a request for another host name is refused (DNS rebinding)', async () => {
  const status = await new Promise((resolve, reject) => {
    http.get(s.base + '/', { headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('signed in, the page is the app and static files stay inside web/', async () => {
  const page = await (await fetch(s.base + '/', { headers: { Cookie: s.cookie } })).text();
  assert.match(page, /id="main"/);
  assert.equal((await fetch(s.base + '/..%2Fpackage.json')).status, 404);
  assert.equal((await s.call('/api/unknown')).status, 404);
});

test('signed in, the page learns whether agents run in an OS sandbox on this PC', async () => {
  const r = await s.call('/api/run');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { sandbox: process.platform !== 'win32' && jail.available() });
  assert.equal((await fetch(s.base + '/api/run', { headers: { 'X-Docket-Notebooks': '1' } })).status, 401);
});

test('a book is added by its path, listed, and opened with its contents but not its path', async () => {
  const file = path.join(tmpDir('books'), 'Short Book.pdf');
  fs.writeFileSync(file, makePdf({ pages: [{ lines: ['Index', words(30)] }, { lines: ['Part One', words(40)] }], outline: [{ title: 'Index', page: 0 }, { title: 'Part One', page: 1 }] }));
  const added = await s.call('/api/books', { method: 'POST', body: { path: file } });
  assert.equal(added.status, 201);
  const { id } = added.data.book;
  assert.deepEqual((await s.call('/api/books')).data.books.map((b) => [b.title, b.status]), [['Short Book', 'draft']]);
  const { book } = (await s.call(`/api/books/${id}`)).data;
  assert.deepEqual(book.toc.nodes.map((n) => [n.title, n.skip]), [['Index', true], ['Part One', false]]);
  assert.ok(!JSON.stringify(book).includes(path.basename(path.dirname(file))));
  assert.equal((await s.call('/api/books', { method: 'POST', body: { path: file } })).status, 200);
  assert.equal((await s.call('/api/books', { method: 'POST', body: { path: 'relative.pdf' } })).data.error, 'path');
  assert.equal((await s.call('/api/books/zzz')).status, 404);
});

const frameAncestors = async (base) => /frame-ancestors([^;]*)/.exec((await fetch(`${base}/`)).headers.get('content-security-policy'))[1].trim();

test('no other page may show it in a frame, whatever the environment says', async () => {
  assert.equal(await frameAncestors(s.base), "'self'");
  const other = await startServer({ env: { DOCKET_FRAME_ANCESTORS: "'self' http://127.0.0.1:8000" } });
  try {
    assert.equal(await frameAncestors(other.base), "'self'");
  } finally {
    other.stop();
  }
});
