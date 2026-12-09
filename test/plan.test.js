// The work plan: units from the bottom of the contents up, pieces for long parts, groups when too many.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, inputBudget, splitRange } from '../server/plan.js';
import { buildToc, textBetween } from '../server/toc.js';
import { estimateTokens } from '../server/tokens.js';
import { words } from './pdf.js';

const line = (text) => ({ text, y: 700, size: 11 });
const doc = (pages, outline) => ({ kind: 'pdf', pages: pages.map((p) => p.map(line)), outline });
const planFor = (d, budget = 2000, answerTokens = 300) => buildPlan({ toc: buildToc(d) }, d.pages, { budget, answerTokens });
const byId = (plan) => new Map(plan.units.map((u) => [u.id, u]));

test('short parts are one call each; a chapter joins its sections and its opening; the book joins the chapters', () => {
  const d = doc([[words(40, 1)], [words(80, 2)], [words(80, 3)], [words(80, 4)]], [
    { title: 'One', page: 0, children: [{ title: 'One A', page: 1, children: [] }, { title: 'One B', page: 2, children: [] }] },
    { title: 'Two', page: 3, children: [] },
  ]);
  const plan = planFor(d);
  const u = byId(plan);
  assert.deepEqual(plan.units.map((x) => x.kind), ['section', 'section', 'combine', 'section', 'book']);
  const one = u.get(plan.final.n1);
  assert.deepEqual(one.deps, [plan.final.n2, plan.final.n3]);
  assert.ok(one.own, 'the chapter opening goes in with its sections');
  assert.deepEqual(u.get(plan.bookUnit).deps, [plan.final.n1, plan.final.n4]);
  assert.ok(plan.units.every((x) => x.status === 'pending' && x.tries === 0));
});

test('a part too long for one call is read in pieces that cover its text once, then joined', () => {
  const pages = Array.from({ length: 12 }, (_, i) => [words(120, i), words(120, i + 50)]);
  const d = doc(pages, [{ title: 'Long', page: 0, children: [] }]);
  const plan = planFor(d, 1500);
  const pieces = plan.units.filter((x) => x.kind === 'chunk');
  assert.ok(pieces.length > 2);
  assert.deepEqual(pieces.map((p) => p.part), pieces.map((_, i) => [i + 1, pieces.length]));
  const joined = pieces.map((p) => textBetween(d.pages, p.range.start, p.range.end)).join('\n');
  assert.equal(joined, textBetween(d.pages, { page: 0, line: 0 }, { page: pages.length, line: 0 }));
  for (const p of pieces) assert.ok(estimateTokens(textBetween(d.pages, p.range.start, p.range.end)) <= 1500 * 0.8 + 400);
  // Every piece feeds the part's summary, at most four to a call (more are joined in groups first).
  const u = byId(plan);
  const leaves = (id) => (u.get(id).kind === 'chunk' ? [id] : u.get(id).deps.flatMap(leaves));
  assert.deepEqual(leaves(plan.final.n1), pieces.map((p) => p.id));
  for (const x of plan.units) assert.ok(x.deps.length <= 4);
});

test('skipped parts and parts without text get no units', () => {
  const d = doc([[words(60, 1)], ['3'], [words(60, 2)]], [
    { title: 'Chapter', page: 0, children: [] },
    { title: 'Blank', page: 1, children: [] },
    { title: 'Index', page: 2, children: [] },
  ]);
  const plan = planFor(d);
  assert.deepEqual(Object.keys(plan.final), ['n1']);
  assert.deepEqual(byId(plan).get(plan.bookUnit).deps, [plan.final.n1]);
});

test('when the summaries of the parts would not fit in one call, they are joined in groups first', () => {
  const pages = Array.from({ length: 9 }, (_, i) => [words(60, i)]);
  const d = doc(pages, pages.map((_, i) => ({ title: `Ch ${i + 1}`, page: i, children: [] })));
  const plan = planFor(d, 1000, 300); // three summaries fit in one call
  const book = byId(plan).get(plan.bookUnit);
  assert.equal(book.deps.length, 3);
  for (const g of book.deps.map((id) => byId(plan).get(id))) {
    assert.equal(g.kind, 'combine');
    assert.equal(g.group, true);
    assert.equal(g.deps.length, 3);
  }
});

test('the input budget leaves room for the answer, the prompt and a margin', () => {
  assert.equal(inputBudget({ contextTokens: 32768, maxOutputTokens: 8192, promptTokens: 1576 }), 21850);
});

test('splitRange keeps whole lines and never returns an empty piece', () => {
  const pages = [[line('a b c'), line(words(30))], [line(words(30))]];
  const r = splitRange(pages, { page: 0, line: 1 }, { page: 2, line: 0 }, 30);
  assert.deepEqual(r.map((x) => x.start), [{ page: 0, line: 1 }, { page: 1, line: 0 }]);
  assert.deepEqual(r[1].end, { page: 2, line: 0 });
});

test('the plan always ends, even when only one summary fits in a call next to a chapter opening', () => {
  const pages = [[words(300, 1)], ...Array.from({ length: 6 }, (_, i) => [words(60, i + 2)])];
  const d = doc(pages, [{ title: 'Chapter', page: 0, children: pages.slice(1).map((_, i) => ({ title: `S${i}`, page: i + 1, children: [] })) }]);
  for (const answerTokens of [300, 700, 1200, 5000]) {
    const plan = planFor(d, 1500, answerTokens);
    const u = byId(plan);
    // Every unit takes at least two inputs, apart from the pieces and sections that read text.
    for (const x of plan.units) if (x.kind === 'combine' && x.group) assert.ok(x.deps.length >= 2);
    assert.ok(u.get(plan.bookUnit));
    assert.ok(plan.units.length < 40);
  }
});

test('no call joins more than four summaries, even when the context could take more', () => {
  const pages = Array.from({ length: 10 }, (_, i) => [words(40, i)]);
  const d = doc(pages, pages.map((_, i) => ({ title: `Ch ${i + 1}`, page: i, children: [] })));
  const plan = planFor(d, 50_000, 300);
  for (const x of plan.units) assert.ok(x.deps.length <= 4, `${x.id} joins ${x.deps.length}`);
  assert.ok(plan.units.some((x) => x.group));
});
