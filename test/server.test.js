// The HTTP guards (Host, Origin, the API header, the session) and the book API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer, tmpDir } from './helpers.js';
import { makePdf, words } from './pdf.js';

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

test('a picked file is added, listed, opened with its contents, and deleted with everything made from it', async () => {
  const file = path.join(tmpDir('books'), 'Short Book.pdf');
  fs.writeFileSync(file, makePdf({ pages: [{ lines: ['Index', words(30)] }, { lines: ['Part One', words(40)] }], outline: [{ title: 'Index', page: 0 }, { title: 'Part One', page: 1 }] }));
  const added = await s.upload(file);
  assert.equal(added.status, 201);
  const { id } = added.data.book;
  assert.deepEqual((await s.call('/api/books')).data.books.map((b) => [b.title, b.status]), [['Short Book', 'draft']]);
  const { book } = (await s.call(`/api/books/${id}`)).data;
  assert.deepEqual(book.toc.nodes.map((n) => [n.title, n.skip]), [['Index', true], ['Part One', false]]);
  // The same file again, under any name, is the same book.
  const again = await s.upload(file, { name: 'renamed.pdf' });
  assert.equal(again.status, 200);
  assert.equal(again.data.book.id, id);
  assert.equal((await s.upload(file, { name: 'cover.png' })).data.error, 'type');
  assert.equal((await s.upload(file, { name: '../../x' })).data.error, 'type');
  assert.equal((await s.call('/api/books/zzz')).status, 404);
  // Nothing of the sent file is left besides the book's own data.
  const shelf = path.join(s.dataDir, 'workspaces', 'default', 'books');
  assert.deepEqual(fs.readdirSync(path.join(shelf, '.incoming')), []);

  assert.equal((await s.call(`/api/books/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await s.call(`/api/books/${id}`)).status, 404);
  assert.deepEqual((await s.call('/api/books')).data.books, []);
  assert.ok(!fs.existsSync(path.join(shelf, id)));
  assert.ok(fs.existsSync(file));
  assert.equal((await s.call(`/api/books/${id}`, { method: 'DELETE' })).status, 404);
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
