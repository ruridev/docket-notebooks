// The processor: one unit at a time in order, failures sorted (transient, infra, permanent), restarts,
// pauses and waiting before a unit starts. Steps are run by hand with a clock the test moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Books } from '../server/books.js';
import { Work } from '../server/work.js';
import { Skills, filesAs } from '../server/skills.js';
import { Processor, MAX_TRIES, newTurns } from '../server/processor.js';
import { Runs } from '../server/runs.js';
import { ProviderError } from '../server/providers/error.js';
import { createFake } from '../server/providers/fake.js';
import { ROOT } from './helpers.js';
import { makePdf, words } from './pdf.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));
const quiet = { error() {}, warn() {}, log() {} };
const METHOD = { id: 'm', name: 'Test', description: '', connection: { kind: 'test' }, model: '', effort: '', skill: 'docket-notebooks-study-notes', language: 'en', contextTokens: 8192, maxOutputTokens: 1024, timeoutSec: 60 };

/** A library with one two-chapter book started; provider is what the processor calls. */
async function setup({ provider = createFake(), waitCheck, pages, skillsOpts = {} } = {}) {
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
    const skills = new Skills({ appDir: path.join(ROOT, 'skills'), ...skillsOpts });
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
  const { hash } = new Skills({ appDir: path.join(ROOT, 'skills') }).compose('docket-notebooks-study-notes-part', 'part').recipe;
  assert.deepEqual([r.method, r.connection, r.skill, r.skillFrom, r.uses, r.skillHash, r.levelHash, r.stepHash, r.language, r.rev],
    ['Test', 'test', 'docket-notebooks-study-notes-part', 'app', ['docket-notebooks-study-notes'], hash.skill, hash.level, hash.step, 'en', 1]);
  // The step's request carries the instructions of the skill it uses.
  assert.match(seen[0], /^<skill name="docket-notebooks-study-notes" layer="function">\nYou write study notes/);
  assert.equal(app.work.attempts(app.id, units(app)[0].id)[0].ok, true);
  assert.deepEqual(app.runs.nodeStates(app.books.get(app.id)), { n1: 'done', n2: 'done', book: 'done' });
});

test('never more than one call at a time, even when steps are asked for at once', async () => {
  let open = 0;
  let most = 0;
  const provider = { ...createFake(), async call() {
    open++; most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 5));
    open--;
    return { json: { lead: ['x'], sections: [], terms: [], closing: '' }, raw: '{}', model: 'm', usage: {} };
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
  assert.equal(app.runs.details(app.books.get(app.id)).failedUnits, 1);
  // Try again puts it back with its tries reset.
  assert.equal(app.runs.retry(app.id, 'n1').status, 200);
  assert.deepEqual([units(app)[0].status, units(app)[0].tries], ['pending', 0]);
  assert.equal(app.runs.details(app.books.get(app.id)).failedUnits, 0);
  // Trying all failed parts again does the same for every failed unit, and says how many.
  for (const x of units(app).slice(0, 2)) Object.assign(x, { status: 'failed', tries: MAX_TRIES, fail: 'bad_output' });
  const all = app.runs.retryFailed(app.id);
  assert.deepEqual([all.status, all.body.count], [200, 2]);
  assert.deepEqual(units(app).slice(0, 2).map((x) => [x.status, x.tries, x.fail]), [['pending', 0, undefined], ['pending', 0, undefined]]);
  assert.equal(app.runs.retryFailed(app.id).status, 409);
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

/** A provider that answers in Korean: notes with lead, and language-check calls with fix(items). */
const korean = ({ lead, fix }) => {
  const calls = [];
  return { calls, provider: { ...createFake(), async call(c) {
    calls.push(c);
    const json = c.schema.required.includes('items')
      ? { items: fix(c.user) }
      : { title: '제목', lead: [lead], sections: [{ heading: '요점', points: [{ text: '한국어로 쓴 요점임', details: [] }] }], terms: [], closing: '' };
    return { json, raw: JSON.stringify(json), model: 'm', usage: {} };
  } } };
};

test('words in another script are written again by the language check, and the notes keep the rest', async () => {
  const k = korean({ lead: '팀의 신뢰를留下来的 사람들이 지킴', fix: () => ['팀의 신뢰를 남은 사람들이 지킴'] });
  const app = await setup({ provider: k.provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await app.processor.step();
  const u = units(app)[0];
  assert.equal(u.status, 'done');
  assert.equal(k.calls.length, 2);
  assert.equal(k.calls[1].skill, null);
  assert.match(k.calls[1].user, /<source>\n팀의 신뢰를留下来的 사람들이 지킴\n<\/source>\nWords to put into Korean: 留下来的/);
  const r = app.work.result(app.id, u.id);
  assert.deepEqual(r.data.lead, ['팀의 신뢰를 남은 사람들이 지킴']);
  assert.equal(r.data.sections[0].points[0].text, '한국어로 쓴 요점임');
  assert.deepEqual(r.languageFixed, ['留下来的']);
  assert.deepEqual(app.work.attempts(app.id, u.id).map((a) => [a.step || 'write', a.ok]), [['write', true], ['language', true]]);
});

test('words the language check can not fix make the part be written again from the start', async () => {
  const k = korean({ lead: '팀의 신뢰를留下来的 사람들이 지킴', fix: (user) => [/<source>\n([^\n]*)/.exec(user)[1]] });
  const app = await setup({ provider: k.provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await app.processor.step();
  const u = units(app)[0];
  assert.deepEqual([u.status, u.fail, u.tries], ['pending', 'mixed_language', 1]);
  assert.equal(k.calls.length, 3);
  assert.equal(app.work.result(app.id, u.id), null);
});

test('a short answer from the language check is not taken: the passage would lose content', async () => {
  const k = korean({ lead: '팀의 신뢰를留下来的 사람들이 지킴', fix: () => ['팀'] });
  const app = await setup({ provider: k.provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await app.processor.step();
  assert.equal(units(app)[0].fail, 'mixed_language');
});

test('notes kept from before the language check have only their slips fixed, as a new version', async () => {
  const k = korean({ lead: '팀의 신뢰를 남은 사람들이 지킴', fix: () => ['팀의 신뢰를 남은 사람들이 지킴'] });
  const app = await setup({ provider: k.provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await runAll(app);
  await app.processor.step();
  assert.equal(app.books.get(app.id).status, 'done');
  // Notes written before the check: a slip in the saved result, the unit not yet counted.
  const u = units(app)[0];
  const saved = app.work.result(app.id, u.id);
  app.work.saveResult(app.id, u.id, { ...saved, data: { ...saved.data, lead: ['팀의 신뢰를留下来的 사람들이 지킴'] } });
  delete u.mixed;
  const book = app.books.get(app.id);
  assert.equal(app.runs.details(book).mixedUnits, 1);
  assert.deepEqual(app.runs.fixLanguage(app.id).body, { units: 1 });
  assert.equal(app.books.get(app.id).status, 'running');
  const before = k.calls.length;
  await runAll(app);
  await app.processor.step();
  assert.equal(k.calls.length, before + 1);
  assert.equal(k.calls.at(-1).skill, null);
  const r = app.work.result(app.id, u.id);
  assert.deepEqual([r.rev, r.data.lead, r.languageFixed, r.skill, r.title], [3, ['팀의 신뢰를 남은 사람들이 지킴'], ['留下来的'], saved.skill, saved.title]);
  assert.deepEqual([u.status, u.mixed, u.fixLanguage], ['done', 0, undefined]);
  assert.equal(app.books.get(app.id).status, 'done');
  assert.equal(app.runs.details(app.books.get(app.id)).mixedUnits, 0);
  assert.equal(app.runs.fixLanguage(app.id).status, 409);
});

test('slips the check can not fix in kept notes stay counted, and the notes are not written again', async () => {
  const k = korean({ lead: '팀의 신뢰를 남은 사람들이 지킴', fix: (user) => [/<source>\n([^\n]*)/.exec(user)[1]] });
  const app = await setup({ provider: k.provider });
  app.books.update(app.id, (b) => { b.method.language = 'ko'; });
  await runAll(app);
  await app.processor.step();
  const u = units(app)[0];
  const saved = app.work.result(app.id, u.id);
  app.work.saveResult(app.id, u.id, { ...saved, data: { ...saved.data, lead: ['팀의 신뢰를留下来的 사람들이 지킴'] } });
  delete u.mixed;
  app.runs.fixLanguage(app.id);
  const before = k.calls.length;
  await runAll(app);
  assert.equal(k.calls.length, before + 2);
  assert.ok(k.calls.slice(before).every((c) => c.schema.required.includes('items')));
  assert.deepEqual([u.status, u.mixed], ['done', 1]);
  assert.equal(app.work.result(app.id, u.id).rev, 2);
});

test('a done part shows its summary; writing it again keeps it on show, takes the reason as a hint and makes a new version', async () => {
  const seen = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { seen.push(c.user); return fake.call(c); } };
  const app = await setup({ provider });
  await runAll(app);
  await app.processor.step();
  assert.equal(app.books.get(app.id).status, 'done');
  const first = app.runs.node(app.id, 'n1').body;
  assert.equal(first.result.rev, 1);
  assert.equal(first.writing, false);
  assert.equal(app.runs.node(app.id, 'book').body.result.output, 'notes');

  assert.equal(app.runs.resummarize(app.id, 'n1', 'Too short').status, 200);
  assert.equal(app.books.get(app.id).status, 'running');
  const during = app.runs.node(app.id, 'n1').body;
  assert.equal(during.writing, true);
  assert.equal(during.result.rev, 1);
  await runAll(app);
  assert.match(seen.at(-1), /Reason for writing this part again.*Too short/);
  const after = app.runs.node(app.id, 'n1').body;
  assert.deepEqual([after.result.rev, after.result.hint, after.writing], [2, 'Too short', false]);
  // The part above is not written again.
  assert.equal(seen.length, 4);
  const log = app.runs.attempts(app.id, 'n1').body.units[0].attempts;
  assert.equal(log.length, 2);
  assert.ok(Date.parse(log[0].at) >= Date.parse(log[1].at));
});

test('a part written with other instructions than the skill has now is marked old', async () => {
  const app = await setup();
  await runAll(app);
  const plan = app.work.plan(app.id);
  plan.units[0].skillHash = 'edited-since';
  assert.equal(app.runs.nodeStates(app.books.get(app.id)).n1, 'old');
  assert.equal(app.runs.nodeStates(app.books.get(app.id)).n2, 'done');
});

test('writing the old parts again redoes them and everything above them, parts first and the book summary last', async () => {
  const order = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { order.push(/whole book/.test(c.user) ? 'book' : /Part: One/.test(c.user) ? 'n1' : 'n2'); return fake.call(c); } };
  const app = await setup({ provider });
  await runAll(app);
  await app.processor.step();
  const plan = app.work.plan(app.id);
  plan.units[0].skillHash = 'edited-since'; // n1 was written before the skill was edited
  assert.equal(app.runs.details(app.books.get(app.id)).oldUnits, 2);
  order.length = 0;
  assert.deepEqual(app.runs.resummarizeOld(app.id).body, { units: 2 });
  assert.equal(app.books.get(app.id).status, 'running');
  await runAll(app);
  assert.deepEqual(order, ['n1', 'book']);
  assert.equal(app.runs.details(app.books.get(app.id)).oldUnits, 0);
  assert.equal(app.runs.resummarizeOld(app.id).status, 409);
});

test('canceling stops the running call, keeps the notes that exist and leaves the rest unwritten for good', async () => {
  let started;
  const fake = createFake();
  const provider = { ...fake, async call(c) {
    if (/Part: Two/.test(c.user)) {
      started();
      await new Promise((resolve, reject) => c.signal.addEventListener('abort', () => reject(new ProviderError('transient', 'timeout'))));
    }
    return fake.call(c);
  } };
  const app = await setup({ provider });
  await app.processor.step(); // n1 done
  const running = new Promise((r) => { started = r; });
  const step = app.processor.step(); // n2 starts and hangs
  await running;
  assert.equal(app.runs.cancel(app.id).status, 200);
  await step;
  assert.deepEqual(units(app).map((u) => u.status), ['done', 'canceled', 'canceled']);
  assert.equal(app.books.get(app.id).status, 'canceled');
  assert.equal(app.runs.state(app.books.get(app.id)), 'canceled');
  assert.deepEqual(app.runs.nodeStates(app.books.get(app.id)), { n1: 'done', n2: 'canceled', book: 'canceled' });
  assert.equal(app.work.attempts(app.id, units(app)[1].id).at(-1).code, 'canceled');
  // Nothing runs any more, and it can't be canceled twice.
  assert.equal((await app.processor.step()).worked, undefined);
  assert.equal(app.runs.cancel(app.id).status, 409);
});

test('a part written again on a canceled book runs, and the book goes back to canceled', async () => {
  const app = await setup();
  await app.processor.step();
  app.runs.cancel(app.id);
  assert.equal(app.runs.resummarize(app.id, 'n1', '').status, 200);
  assert.equal(app.books.get(app.id).status, 'running');
  await runAll(app);
  await app.processor.step();
  assert.equal(app.books.get(app.id).status, 'canceled');
  assert.equal(app.work.result(app.id, units(app)[0].id).rev, 2);
});

test('canceling a part that is being written again brings back its old notes', async () => {
  const app = await setup();
  await runAll(app);
  await app.processor.step();
  app.runs.resummarize(app.id, 'n1', 'again');
  app.runs.cancel(app.id);
  assert.ok(units(app).every((u) => u.status === 'done'));
  assert.equal(app.books.get(app.id).status, 'done');
  assert.equal(units(app)[0].hint, undefined);
});

test('the book list says when a book has parts that can be summarized again', async () => {
  const app = await setup();
  await runAll(app);
  // The list hands over the summary fields of each book, as Books.list() gives them.
  const row = () => app.runs.describe(app.books.list().find((b) => b.id === app.id));
  assert.equal(row().hasOld, false);
  app.work.plan(app.id).units[0].skillHash = 'edited-since';
  assert.equal(row().hasOld, true);
});

test('making the contents again on a started book throws its summaries away and goes back to before the start', async () => {
  const app = await setup();
  await runAll(app);
  await app.processor.step();
  assert.equal(app.books.get(app.id).status, 'done');
  // A reader that now finds nothing new: the bookmarks give the same two chapters.
  const r = await app.runs.remakeContents(app.id);
  assert.deepEqual([r.status, r.body.same], [200, true]);
  const b = app.books.get(app.id);
  assert.deepEqual([b.status, b.method, b.startedAt], ['draft', undefined, undefined]);
  assert.equal(app.work.plan(app.id), null);
  assert.ok(!fs.existsSync(path.join(app.dataDir, app.id, 'results')));
  assert.deepEqual(b.toc.nodes.map((n) => n.title), ['One', 'Two']);
  // It can start again from scratch.
  assert.equal(app.runs.start(app.id, 'm').status, 200);
});

test('a part summary also gives its title in the output language, shown in the contents once it is done', async () => {
  const asks = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) {
    asks.push({ user: c.user, titled: 'title' in c.schema.properties });
    const r = await fake.call(c);
    return { ...r, json: { ...r.json, title: /"One"/.test(c.user) ? 'Uno' : 'Dos' } };
  } };
  const app = await setup({ provider });
  await runAll(app);
  assert.deepEqual(asks.map((a) => a.titled), [true, true, true]);
  assert.match(asks[2].user, /the title of this book/);
  assert.match(asks[0].user, /Also give title: the title of this part, "One", in English/);
  assert.deepEqual(app.runs.details(app.books.get(app.id)).titles, { n1: 'Uno', n2: 'Dos' });
  assert.equal(app.runs.node(app.id, 'n1').body.result.title, 'Uno');
});

test('notes written with register text changed since are old, and so are their parts above', async () => {
  const app = await setup();
  await runAll(app);
  await app.processor.step();
  const book = app.books.get(app.id);
  assert.equal(app.runs.oldUnits(book, app.work.plan(app.id)).length, 0);
  app.work.plan(app.id).units[0].registerHash = 'something-else';
  assert.equal(app.runs.nodeStates(book).n1, 'old');
  assert.equal(app.runs.oldUnits(book, app.work.plan(app.id)).length, 2);
  assert.equal(app.runs.node(app.id, 'n1').body.old, true);
});

test('a level file changed since marks only the notes that level wrote as old', async () => {
  const app = await setup();
  await runAll(app);
  await app.processor.step();
  const book = app.books.get(app.id);
  const units = app.work.plan(app.id).units;
  // The book summary was written with another book.md: only it is old.
  units[2].levelHash = 'edited-since';
  assert.deepEqual(app.runs.nodeStates(book), { n1: 'done', n2: 'done', book: 'old' });
  assert.deepEqual(app.runs.oldUnits(book, app.work.plan(app.id)).map((u) => u.kind), ['book']);
});

test('notes from numbered skill versions are current when written with the last numbers, and old otherwise', async () => {
  const app = await setup();
  await runAll(app);
  await app.processor.step();
  // As a book, its plan and its results were kept before: one skill for the method, numbers, no hashes.
  app.books.update(app.id, (b) => { b.method.skill = 'docket-notebooks-study-notes'; delete b.method.steps; });
  const book = app.books.get(app.id);
  const units = app.work.plan(app.id).units;
  const numbered = (u, skillVersion, levelVersion) => {
    const r = app.work.result(app.id, u.id);
    delete r.skillHash; delete r.levelHash;
    app.work.saveResult(app.id, u.id, { ...r, skillVersion, levelVersion });
    delete u.skillHash; delete u.levelHash; delete u.registerHash;
  };
  numbered(units[0], 4, 1);
  numbered(units[1], 3, 1);
  numbered(units[2], 4, 2);
  assert.deepEqual(app.runs.nodeStates(book), { n1: 'done', n2: 'old', book: 'done' });
});

test('a part that waits on a failed part says which one', async () => {
  const provider = { ...createFake(), async call(c) {
    if (/Part: Two/.test(c.user)) throw new ProviderError('permanent', 'refused');
    return createFake().call(c);
  } };
  const app = await setup({ provider });
  await runAll(app);
  const plan = app.work.plan(app.id);
  assert.deepEqual(plan.units.map((u) => u.status), ['done', 'failed', 'pending']);
  assert.deepEqual(app.runs.details(app.books.get(app.id)).blockedBy, { book: ['n2'] });
});

test('a group is asked for a short joint summary, and joining units get more room to answer', async () => {
  const seen = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { seen.push({ user: c.user, maxTokens: c.maxTokens }); return fake.call(c); } };
  const pages = { pages: Array.from({ length: 6 }, (_, i) => ({ lines: [`Ch ${i + 1}`, words(40, i)] })), outline: Array.from({ length: 6 }, (_, i) => ({ title: `Ch ${i + 1}`, page: i })) };
  const app = await setup({ provider, pages });
  await runAll(app);
  const plan = app.work.plan(app.id);
  const group = plan.units.findIndex((u) => u.group);
  assert.ok(group >= 0);
  assert.match(seen[group].user, /intermediate step/);
  assert.doesNotMatch(seen[0].user, /intermediate step/);
  assert.equal(seen[0].maxTokens, 1024);
  assert.equal(seen.at(-1).maxTokens, 2048);
});

test('the book summary also gives the book title in the summary language, shown next to the original', async () => {
  const fake = createFake();
  const seen = [];
  const provider = { ...fake, async call(c) {
    seen.push(c);
    const a = await fake.call(c);
    return c.schema.properties.title && /title of this book/.test(c.user) ? { ...a, json: { ...a.json, title: 'Local Book' } } : a;
  } };
  const app = await setup({ provider });
  await runAll(app);
  const book = app.books.get(app.id);
  assert.match(seen.at(-1).user, new RegExp(`title of this book, ${JSON.stringify(book.title)}`));
  assert.equal(app.runs.describe(book).localTitle, 'Local Book');
});

test('the provider is told which skill writes the notes and where it was read from', async () => {
  const skillsSeen = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { skillsSeen.push(`${c.skill.name}@${c.skill.from}:${fs.existsSync(path.join(c.skill.dir, 'SKILL.md'))}`); return fake.call(c); } };
  // Claude Code's skills folder with a copy of every app skill, picked as the place skills are read from
  const claude = tmp('claude');
  for (const name of fs.readdirSync(path.join(ROOT, 'skills'))) {
    const dest = path.join(claude, 'skills', `docket-notebooks-${name}`);
    fs.mkdirSync(dest, { recursive: true });
    for (const [f, t] of Object.entries(filesAs(path.join(ROOT, 'skills', name), `docket-notebooks-${name}`, null, { app: true }))) fs.writeFileSync(path.join(dest, f), t);
  }
  await runAll(await setup({ provider, skillsOpts: { places: { claude }, where: () => 'claude' } }));
  const seenSteps = ['docket-notebooks-study-notes-part', 'docket-notebooks-study-notes-book'];
  assert.deepEqual([...new Set(skillsSeen)], seenSteps.map((n) => `${n}@claude:true`));
  skillsSeen.length = 0;
  await runAll(await setup({ provider }));
  assert.deepEqual([...new Set(skillsSeen)], seenSteps.map((n) => `${n}@app:true`));
});

test('a book whose skill is not there waits, without failing, and goes on once the skill is back', async () => {
  const app = await setup();
  const steps = app.books.get(app.id).method.steps;
  app.books.update(app.id, (b) => { b.method.steps = { ...steps, part: 'docket-notebooks-gone' }; });
  const r = await runAll(app);
  assert.ok(!r.worked);
  assert.ok(units(app).every((u) => u.status === 'pending' && !u.fail && u.tries === 0));
  assert.deepEqual(app.processor.waits.get(app.id), { kind: 'skill', skill: 'docket-notebooks-gone', step: 'part' });
  assert.equal(app.runs.state(app.books.get(app.id)), 'server_wait');
  app.books.update(app.id, (b) => { b.method.steps = steps; });
  await runAll(app);
  assert.ok(units(app).every((u) => u.status === 'done'));
});

test('at start, units an earlier version failed for good for a missing skill wait again, tries reset; other failures stay', async () => {
  const app = await setup();
  const plan = app.work.plan(app.id);
  Object.assign(plan.units[0], { status: 'failed', fail: 'no_skill', tries: 2 });
  Object.assign(plan.units[1], { status: 'failed', fail: 'timeout', tries: 3 });
  app.work.savePlan(app.id);
  const again = app.make();
  const u = again.work.plan(app.id).units;
  assert.deepEqual([u[0].status, u[0].fail, u[0].tries], ['pending', undefined, 0]);
  assert.deepEqual([u[1].status, u[1].fail], ['failed', 'timeout']);
});

test('the processors of two workspaces take turns: never two steps at once', async () => {
  const turns = newTurns();
  let active = 0;
  let most = 0;
  const order = [];
  const proc = (name) => Object.assign(Object.create(Processor.prototype), {
    turns,
    async stepOnce() {
      active++;
      most = Math.max(most, active);
      order.push(name);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { worked: true };
    },
  });
  const [a, b] = [proc('a'), proc('b')];
  await Promise.all([a.step(), b.step(), a.step(), b.step()]);
  assert.equal(most, 1);
  assert.deepEqual(order, ['a', 'b', 'a', 'b']);
});
