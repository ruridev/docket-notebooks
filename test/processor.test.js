// The processor: one unit at a time in order, failures sorted (transient, infra, permanent), restarts,
// pauses and waiting before a unit starts. Steps are run by hand with a clock the test moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Books } from '../server/books.js';
import { Work } from '../server/work.js';
import { Skills } from '../server/skills.js';
import { Processor, MAX_TRIES } from '../server/processor.js';
import { Runs } from '../server/runs.js';
import { ProviderError } from '../server/providers/error.js';
import { createFake } from '../server/providers/fake.js';
import { ROOT } from './helpers.js';
import { makePdf, words } from './pdf.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));
const quiet = { error() {}, warn() {}, log() {} };
const METHOD = { id: 'm', name: 'Test', description: '', connection: { kind: 'test' }, model: '', effort: '', skill: 'study-notes', language: 'en', contextTokens: 8192, maxOutputTokens: 1024, timeoutSec: 60 };

/** A library with one two-chapter book started; provider is what the processor calls. */
async function setup({ provider = createFake(), waitCheck, pages } = {}) {
  const lib = tmp('lib');
  const dataDir = path.join(tmp('data'), 'books');
  const file = path.join(lib, 'book.pdf');
  fs.writeFileSync(file, makePdf(pages || {
    pages: [{ lines: ['One', words(60, 1)] }, { lines: ['Two', words(60, 2)] }],
    outline: [{ title: 'One', page: 0 }, { title: 'Two', page: 1 }],
  }));
  const books = new Books(dataDir, { roots: [lib] });
  const { book } = await books.add(file);
  const clock = { t: Date.parse('2026-12-01T00:00:00Z') };
  const make = () => {
    const work = new Work(dataDir);
    const skills = new Skills([{ dir: path.join(ROOT, 'skills'), source: 'app' }]);
    const processor = new Processor({ books, work, skills, providerFor: () => provider, waitCheck, now: () => clock.t, rand: () => 0.5, log: quiet });
    const runs = new Runs({ books, work, skills, processor, methods: () => [METHOD] });
    return { work, processor, runs };
  };
  const app = make();
  assert.equal(app.runs.start(book.id, 'm').status, 200);
  return { ...app, books, id: book.id, clock, make, dataDir };
}

const units = (app) => app.work.plan(app.id).units;
const runAll = async (app, max = 50) => { for (let i = 0; i < max; i++) { const r = await app.processor.step(); if (!r.worked) return r; } throw new Error('did not settle'); };

test('every unit runs once, inputs before the parts made from them, and the book ends done', async () => {
  const seen = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { seen.push(c.user); return fake.call(c); } };
  const app = await setup({ provider });
  await runAll(app);
  assert.deepEqual(units(app).map((u) => [u.kind, u.status]), [['section', 'done'], ['section', 'done'], ['book', 'done']]);
  await app.processor.step();
  assert.equal(app.books.get(app.id).status, 'done');
  assert.equal(seen.length, 3);
  assert.match(seen[0], /<source>\nOne\n/);
  assert.match(seen[2], /Summary of One:\n<source>/);
  const r = app.work.result(app.id, units(app)[0].id);
  assert.deepEqual([r.method, r.connection, r.skill, r.skillVersion, r.language, r.rev], ['Test', 'test', 'study-notes', 1, 'en', 1]);
  assert.equal(app.work.attempts(app.id, units(app)[0].id)[0].ok, true);
  assert.deepEqual(app.runs.nodeStates(app.work.plan(app.id)), { n1: 'done', n2: 'done', book: 'done' });
});

test('never more than one call at a time, even when steps are asked for at once', async () => {
  let open = 0;
  let most = 0;
  const provider = { ...createFake(), async call() {
    open++; most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 5));
    open--;
    return { json: { lead: ['x'], sections: [], terms: [], limits: [], closing: '' }, raw: '{}', model: 'm', usage: {} };
  } };
  const app = await setup({ provider });
  app.processor.start();
  await Promise.all([app.processor.step(), app.processor.step()]).catch(() => {});
  for (let i = 0; i < 100 && app.books.get(app.id).status !== 'done'; i++) await new Promise((r) => setTimeout(r, 10));
  app.processor.stop();
  assert.equal(app.books.get(app.id).status, 'done');
  assert.equal(most, 1);
});

test('a transient failure is tried again later; after the last try the part fails and its parent waits', async () => {
  const provider = createFake({ fail: () => ({ kind: 'transient', code: 'timeout' }) });
  const app = await setup({ provider });
  await app.processor.step();
  let u = units(app)[0];
  assert.deepEqual([u.status, u.tries, u.fail, u.retryAt], ['pending', 1, 'timeout', '2026-12-01T00:02:00.000Z']);
  // Before its time the next unit goes first.
  await app.processor.step();
  assert.equal(units(app)[1].tries, 1);
  app.clock.t += 3 * 60_000;
  await app.processor.step();
  assert.equal(units(app)[0].tries, 2);
  app.clock.t += 11 * 60_000;
  await app.processor.step();
  await app.processor.step();
  await app.processor.step();
  u = units(app)[0];
  assert.deepEqual([u.status, u.tries], ['failed', MAX_TRIES]);
  assert.equal(units(app)[2].status, 'pending');
  assert.equal(app.runs.state(app.books.get(app.id)), 'has_failures');
  assert.equal(app.work.attempts(app.id, u.id).length, MAX_TRIES);
  // Try again puts it back with its tries reset.
  assert.equal(app.runs.retry(app.id, 'n1').status, 200);
  assert.deepEqual([units(app)[0].status, units(app)[0].tries], ['pending', 0]);
});

test('an answer in the wrong shape counts as a transient failure, and the raw answer is kept', async () => {
  const provider = { ...createFake(), async call() { return { json: { lead: [], sections: [] }, raw: 'nonsense', model: 'm' }; } };
  const app = await setup({ provider });
  await app.processor.step();
  const u = units(app)[0];
  assert.deepEqual([u.status, u.fail, u.tries], ['pending', 'bad_output', 1]);
  assert.equal(app.work.attempts(app.id, u.id)[0].raw, 'nonsense');
});

test('when the server is down nothing is counted, and the wait doubles up to its limit', async () => {
  let down = true;
  const fake = createFake();
  const provider = { ...fake, async check() { if (down) throw new ProviderError('infra', 'unavailable'); } };
  const app = await setup({ provider });
  await app.processor.step();
  assert.deepEqual([units(app)[0].status, units(app)[0].tries], ['pending', 0]);
  const r = await app.processor.step();
  assert.equal(r.sleep, 60_000);
  assert.equal(app.runs.state(app.books.get(app.id)), 'server_wait');
  assert.equal(app.processor.waits.get(app.id).kind, 'server');
  app.clock.t += 60_000;
  await app.processor.step();
  assert.equal(app.processor.breaker.wait, 120_000);
  down = false;
  app.clock.t += 120_000;
  await app.processor.step();
  assert.equal(units(app)[0].status, 'done');
  assert.equal(app.processor.breaker, null);
});

test('a unit is not started while waitCheck says to wait', async () => {
  let wait = { kind: 'memory', free: 3.1, need: 6, recheckMs: 30_000 };
  let calls = 0;
  const fake = createFake();
  const provider = { ...fake, async call(c) { calls++; return fake.call(c); } };
  const app = await setup({ provider, waitCheck: async () => wait });
  const r = await app.processor.step();
  assert.equal(r.sleep, 30_000);
  assert.equal(calls, 0);
  assert.equal(app.runs.state(app.books.get(app.id)), 'memory_wait');
  assert.deepEqual(app.runs.details(app.books.get(app.id)).wait, wait);
  wait = null;
  await app.processor.step();
  assert.equal(calls, 1);
  assert.equal(app.runs.state(app.books.get(app.id)), 'running');
});

test('a paused book is left alone, and resuming picks it up again', async () => {
  const app = await setup();
  assert.equal(app.runs.setPaused(app.id, true).status, 200);
  assert.equal((await app.processor.step()).worked, undefined);
  assert.ok(units(app).every((u) => u.status === 'pending'));
  assert.equal(app.runs.setPaused(app.id, false).status, 200);
  assert.equal((await app.processor.step()).worked, true);
});

test('after a restart, a unit that was running goes back to waiting and done units are not done again', async () => {
  const app = await setup();
  await app.processor.step();
  units(app)[1].status = 'running';
  app.work.savePlan(app.id);
  const again = app.make();
  const plan = again.work.plan(app.id).units;
  assert.deepEqual(plan.map((u) => u.status), ['done', 'pending', 'pending']);
  assert.equal(plan[1].tries, 0);
});

test('starting needs a known method and a book that has not started', async () => {
  const app = await setup();
  assert.equal(app.runs.start(app.id, 'm').status, 409);
  assert.equal(app.runs.start('0123456789ab', 'm').status, 404);
});

test('notes in another language than the one asked for are tried again', async () => {
  const fake = createFake();
  const provider = { ...fake, async call(c) { return fake.call(c); } };
  const app = await setup({ provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await app.processor.step();
  const u = units(app)[0];
  assert.deepEqual([u.status, u.fail, u.tries], ['pending', 'wrong_language', 1]);
});
