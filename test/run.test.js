// A book summarized through the API with the fake method, from start to done.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, tmpDir } from './helpers.js';
import { makePdf, words } from './pdf.js';

let s;
before(async () => { s = await startServer({ env: { DOCKET_NOTEBOOKS_FAKE_LLM: '1', DOCKET_NOTEBOOKS_FAKE_LLM_DELAY: '1' } }); });
after(() => s.stop());

test('a started book runs to done with every part done; pausing before the start is refused', async () => {
  const file = path.join(tmpDir('run'), 'book.pdf');
  fs.writeFileSync(file, makePdf({ pages: [{ lines: ['One', words(60, 1)] }, { lines: ['Two', words(60, 2)] }], outline: [{ title: 'One', page: 0 }, { title: 'Two', page: 1 }] }));
  const { id } = (await s.upload(file)).data.book;
  assert.deepEqual((await s.call('/api/methods')).data.methods.map((m) => m.id), ['fake']);
  assert.equal((await s.call(`/api/books/${id}/start`, { method: 'POST', body: { method: 'nope' } })).data.error, 'method');
  assert.equal((await s.call(`/api/books/${id}/pause`, { method: 'POST' })).status, 409);
  assert.equal((await s.call(`/api/books/${id}/start`, { method: 'POST', body: { method: 'fake' } })).status, 200);
  let book;
  for (let i = 0; i < 100; i++) {
    book = (await s.call(`/api/books/${id}`)).data.book;
    if (book.status === 'done') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(book.state, 'done');
  assert.deepEqual(book.progress, { done: 3, total: 3 });
  assert.deepEqual(book.nodes, { n1: 'done', n2: 'done', book: 'done' });
  assert.equal((await s.call('/api/books')).data.books[0].state, 'done');
  assert.equal((await s.call(`/api/books/${id}/nodes/n1/retry`, { method: 'POST' })).status, 409);
  assert.equal(book.failedUnits, 0);
  assert.equal((await s.call(`/api/books/${id}/retry-failed`, { method: 'POST' })).status, 409);
});


test('a book deleted while its summary runs is gone for good: the running call stops and nothing comes back', async () => {
  const slow = await startServer({ env: { DOCKET_NOTEBOOKS_FAKE_LLM: '1', DOCKET_NOTEBOOKS_FAKE_LLM_DELAY: '400' } });
  try {
    const file = path.join(tmpDir('run-del'), 'book.pdf');
    fs.writeFileSync(file, makePdf({ pages: [{ lines: ['One', words(60, 1)] }, { lines: ['Two', words(60, 2)] }], outline: [{ title: 'One', page: 0 }, { title: 'Two', page: 1 }] }));
    const { id } = (await slow.upload(file)).data.book;
    assert.equal((await slow.call(`/api/books/${id}/start`, { method: 'POST', body: { method: 'fake' } })).status, 200);
    for (let i = 0; i < 40 && (await slow.call(`/api/books/${id}`)).data.book.state !== 'running'; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal((await slow.call(`/api/books/${id}`, { method: 'DELETE' })).status, 200);
    await new Promise((r) => setTimeout(r, 1200));
    assert.ok(!fs.existsSync(path.join(slow.dataDir, 'workspaces', 'default', 'books', id)));
    assert.deepEqual((await slow.call('/api/books')).data.books, []);
  } finally {
    slow.stop();
  }
});
