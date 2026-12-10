// Skills in three layers: a function skill does one thing, a module uses function skills together, a step
// skill writes one step of the flow with them. Each layer is tested by what it does in a summary: which
// instructions a run gets, which skills can take a step, and what happens when one does not fit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Books } from '../server/books.js';
import { Work } from '../server/work.js';
import { Skills } from '../server/skills.js';
import { Processor } from '../server/processor.js';
import { Runs } from '../server/runs.js';
import { Settings } from '../server/settings.js';
import { SLOT_NAMES, stepsOf, migrateMethod } from '../server/layers.js';
import { buildCall } from '../server/prompt.js';
import { makeRun } from '../server/providers/agent-run.js';
import { createFake } from '../server/providers/fake.js';
import { ROOT } from './helpers.js';
import { makePdf, words } from './pdf.js';

const APP = path.join(ROOT, 'skills');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));
const quiet = { error() {}, warn() {}, log() {} };
const STUDY = 'docket-notebooks-study-notes';
const studySteps = stepsOf({ skill: STUDY });

/** Writes a skill folder: SKILL.md from its parts, and any other files. */
function writeSkill(dir, name, { layer, input = 'material', output = 'notes', uses = '', body = 'Do it.', files = {} }) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  const meta = [`  title: ${name}`, `  docket-notebooks-layer: ${layer}`, `  docket-notebooks-input: ${input}`, `  docket-notebooks-output: ${output}`, ...(uses ? [`  docket-notebooks-uses: ${uses}`] : [])];
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}.\nmetadata:\n${meta.join('\n')}\n---\n${body}`);
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, name, f), t);
}

/** A part of a book and its call, as the processor makes it with a recipe. */
function callFor(skill) {
  const pages = [[{ text: 'Some text.' }]];
  const book = { title: 'B', toc: { nodes: [{ id: 'n1', title: 'One', children: [] }] }, method: { language: 'en' } };
  const unit = { id: 'u1', kind: 'section', node: 'n1', range: { start: { page: 0, line: 0 }, end: { page: 1, line: 0 } }, deps: [] };
  return buildCall({ book, pages, plan: { units: [unit] }, unit, skill, results: {} });
}

test('function layer: a step gives the run the instructions of the function skill it uses, then its own request', () => {
  const skills = new Skills({ appDir: APP });
  const { recipe } = skills.compose(`${STUDY}-part`, 'part');
  const call = callFor(recipe);
  const fn = skills.get(STUDY);
  assert.ok(call.user.startsWith(`<skill name="${STUDY}" layer="function">\n${fn.system}\n</skill>\n\nWrite the notes for this part of the book.`));
  assert.match(call.user, /<source>\nSome text\.\n<\/source>/);
  // The run's own instructions are the step's: what to do with the skills it is given.
  assert.equal(call.system, skills.get(`${STUDY}-part`).system);
});

test('function layer: a function skill of the user’s, with the same input and output, takes the place of the app’s in a copied step', () => {
  const data = tmp('data');
  const skills = new Skills({ appDir: APP, dataDir: data });
  skills.copy(STUDY, 'my-style');
  skills.copy(`${STUDY}-part`, 'my-part');
  const file = path.join(data, 'my-style', 'SKILL.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n---\n[\s\S]*$/, '\n---\nWrite in short lines.'));
  const step = path.join(data, 'my-part', 'SKILL.md');
  fs.writeFileSync(step, fs.readFileSync(step, 'utf8').replace(`docket-notebooks-uses: ${STUDY}`, 'docket-notebooks-uses: my-style'));
  const { recipe } = skills.compose('my-part', 'part');
  assert.deepEqual(recipe.uses.map((u) => [u.name, u.from, u.body]), [['my-style', 'data', 'Write in short lines.']]);
  assert.match(callFor(recipe).user, /^<skill name="my-style" layer="function">\nWrite in short lines\.\n<\/skill>/);
  // Another version than the app's step: its notes are told apart.
  assert.notEqual(recipe.hash.skill, skills.compose(`${STUDY}-part`, 'part').recipe.hash.skill);
});

test('module layer: a module comes with the function skills it uses, in its order, and a module or step can’t be used by one', () => {
  const skills = new Skills({ appDir: APP });
  const { recipe } = skills.compose('docket-notebooks-term-notes-part', 'part');
  assert.deepEqual(recipe.uses.map((u) => [u.name, u.layer]), [['docket-notebooks-term-notes', 'module'], [STUDY, 'function'], ['docket-notebooks-explain-terms', 'function']]);
  const user = callFor(recipe).user;
  assert.ok(user.indexOf('layer="module"') < user.indexOf(`name="${STUDY}"`) && user.indexOf(`name="${STUDY}"`) < user.indexOf('name="docket-notebooks-explain-terms"'));

  const data = tmp('data');
  const mine = new Skills({ appDir: APP, dataDir: data });
  writeSkill(data, 'nested', { layer: 'module', uses: 'docket-notebooks-term-notes' });
  writeSkill(data, 'nested-part', { layer: 'step', input: 'part-text', uses: 'nested', files: { 'prompt.md': '{{text}}' } });
  assert.deepEqual(mine.compose('nested-part', 'part').problem, { code: 'uses_layer', use: 'docket-notebooks-term-notes', layer: 'module', skill: 'nested-part' });
  writeSkill(data, 'step-in-step', { layer: 'step', input: 'part-text', uses: `${STUDY}-book`, files: { 'prompt.md': '{{text}}' } });
  assert.equal(mine.compose('step-in-step', 'part').problem.code, 'uses_layer');
  writeSkill(data, 'gone-part', { layer: 'step', input: 'part-text', uses: 'not-there', files: { 'prompt.md': '{{text}}' } });
  assert.deepEqual(mine.compose('gone-part', 'part').problem, { code: 'uses_missing', use: 'not-there', skill: 'gone-part' });
  // A function does one thing on its own: one that names skills to use is not read as a skill.
  writeSkill(data, 'busy', { layer: 'function', uses: STUDY });
  assert.equal(mine.get('busy'), null);
  writeSkill(data, 'lonely', { layer: 'module' });
  assert.equal(mine.get('lonely'), null);
});

test('step layer: only a step skill with the step’s input and an output it allows can take the step', () => {
  const data = tmp('data');
  const skills = new Skills({ appDir: APP, dataDir: data });
  for (const slot of SLOT_NAMES) assert.ok(skills.compose(studySteps[slot], slot).recipe, slot);
  assert.deepEqual(skills.compose(`${STUDY}-part`, 'join').problem, { code: 'bad_input', input: 'part-text', want: 'part-inputs', skill: `${STUDY}-part` });
  assert.deepEqual(skills.compose(STUDY, 'part').problem, { code: 'not_step', layer: 'function', skill: STUDY });
  assert.equal(skills.compose('docket-notebooks-term-notes', 'part').problem.code, 'not_step');
  // A piece is always notes, for the step that joins the pieces.
  writeSkill(data, 'short-piece', { layer: 'step', input: 'piece-text', output: 'outline', uses: STUDY, files: { 'prompt.md': '{{text}}' } });
  assert.deepEqual(skills.compose('short-piece', 'piece').problem, { code: 'bad_output', output: 'outline', want: 'notes', skill: 'short-piece' });
  assert.equal(skills.compose('docket-notebooks-overview-part', 'part').recipe.output, 'outline');
  assert.equal(skills.compose('docket-notebooks-overview-piece', 'piece').recipe.output, 'notes');
  assert.equal(skills.compose('nope', 'part').problem.code, 'not_found');
});

test('a step skill that stops fitting while a book is summarized makes the book wait with the reason, and it goes on once fixed', async () => {
  const lib = tmp('lib');
  const data = tmp('data');
  const file = path.join(lib, 'book.pdf');
  fs.writeFileSync(file, makePdf({ pages: [{ lines: ['One', words(60, 1)] }, { lines: ['Two', words(60, 2)] }], outline: [{ title: 'One', page: 0 }, { title: 'Two', page: 1 }] }));
  const books = new Books(path.join(data, 'books'), { roots: [lib] });
  const { book } = await books.add(file);
  const work = new Work(path.join(data, 'books'));
  const skills = new Skills({ appDir: APP, dataDir: path.join(data, 'skills') });
  skills.copy(`${STUDY}-part`, 'my-part');
  const seen = [];
  const fake = createFake();
  const provider = { ...fake, async call(c) { seen.push(c.skill.name); return fake.call(c); } };
  const processor = new Processor({ books, work, skills, providerFor: () => provider, log: quiet });
  const method = { id: 'm', name: 'Mine', connection: { kind: 'test' }, steps: { ...studySteps, part: 'my-part' }, language: 'en', contextTokens: 8192, maxOutputTokens: 1024, timeoutSec: 60 };
  const runs = new Runs({ books, work, skills, processor, methods: () => [method] });
  const mine = path.join(data, 'skills', 'my-part', 'SKILL.md');
  const good = fs.readFileSync(mine, 'utf8');
  fs.writeFileSync(mine, good.replace('docket-notebooks-input: part-text', 'docket-notebooks-input: book-inputs'));
  // Starting is refused while a step skill does not fit.
  assert.deepEqual(runs.start(book.id, 'm').body, { error: 'skill', step: 'part', problem: { code: 'bad_input', input: 'book-inputs', want: 'part-text', skill: 'my-part' } });
  fs.writeFileSync(mine, good);
  assert.equal(runs.start(book.id, 'm').status, 200);
  fs.writeFileSync(mine, good.replace('docket-notebooks-input: part-text', 'docket-notebooks-input: book-inputs'));
  assert.equal((await processor.step()).worked, undefined);
  assert.deepEqual(processor.waits.get(book.id), { kind: 'skill', skill: 'my-part', step: 'part', problem: { code: 'bad_input', input: 'book-inputs', want: 'part-text' } });
  assert.ok(work.plan(book.id).units.every((u) => u.status === 'pending' && !u.fail));
  fs.writeFileSync(mine, good);
  for (let i = 0; i < 10 && (await processor.step()).worked; i++);
  assert.deepEqual(seen, ['my-part', 'my-part', `${STUDY}-book`]);
  assert.ok(work.plan(book.id).units.every((u) => u.status === 'done'));
});

test('a method saved with one skill gets a step skill for each step; the user’s own skill of before stays in every step', () => {
  assert.deepEqual(stepsOf({ skill: 'docket-notebooks-overview' }), { part: 'docket-notebooks-overview-part', piece: 'docket-notebooks-overview-piece', join: 'docket-notebooks-overview-join', book: 'docket-notebooks-overview-book' });
  // The short names skills had before they were Agent Skills folders.
  assert.deepEqual(stepsOf({ skill: 'key-points' }).piece, 'docket-notebooks-key-points-piece');
  assert.deepEqual(stepsOf({ skill: 'my-notes' }), { part: 'my-notes', piece: 'my-notes', join: 'my-notes', book: 'my-notes' });
  assert.deepEqual(stepsOf({ steps: studySteps, skill: 'my-notes' }), studySteps);
  const m = migrateMethod({ id: 'm', name: 'M', skill: 'my-notes' });
  assert.deepEqual([m.skill, m.steps.join], [undefined, 'my-notes']);
  const file = path.join(tmp('data'), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ methods: [{ id: 'a', name: 'A', skill: STUDY }, { id: 'b', name: 'B', skill: 'my-notes' }] }));
  assert.deepEqual(new Settings(file).get().methods.map((x) => [x.steps.part, x.skill]), [[`${STUDY}-part`, undefined], ['my-notes', undefined]]);
});

test('a skill of the user’s from before the layers writes every step as before, with the prompt of each kind of unit', () => {
  const data = tmp('data');
  fs.mkdirSync(path.join(data, 'my-notes'));
  fs.writeFileSync(path.join(data, 'my-notes', 'SKILL.md'), '---\nname: my-notes\ndescription: Mine.\nmetadata:\n  output: outline\n---\nBe brief.');
  for (const l of ['section', 'chunk', 'combine', 'book']) fs.writeFileSync(path.join(data, 'my-notes', `${l}.md`), `Do ${l}. {{text}}`);
  const skills = new Skills({ appDir: APP, dataDir: data });
  const part = skills.compose('my-notes', 'part').recipe;
  assert.deepEqual([part.layer, part.output, part.uses, part.prompt, part.system], ['legacy', 'outline', [], 'Do section. {{text}}', 'Be brief.']);
  assert.deepEqual([skills.compose('my-notes', 'piece').recipe.output, skills.compose('my-notes', 'piece').recipe.prompt], ['notes', 'Do chunk. {{text}}']);
  assert.ok(callFor(part).user.startsWith('Do section. <source>\nSome text.\n</source>'));
});

test('an agent’s run folder has the step skill and every skill it uses, read-only, named as the app names them', () => {
  const skills = new Skills({ appDir: APP });
  const { recipe } = skills.compose('docket-notebooks-term-notes-join', 'join');
  const run = makeRun('test', recipe, 'skills');
  try {
    assert.deepEqual(fs.readdirSync(path.join(run.home, 'skills')).sort(), ['docket-notebooks-explain-terms', STUDY, 'docket-notebooks-term-notes', 'docket-notebooks-term-notes-join']);
    const step = fs.readFileSync(path.join(run.home, 'skills', 'docket-notebooks-term-notes-join', 'SKILL.md'), 'utf8');
    assert.match(step, /docket-notebooks-uses: docket-notebooks-term-notes\n/);
    assert.ok(fs.existsSync(path.join(run.home, 'skills', 'docket-notebooks-term-notes-join', 'prompt.md')));
  } finally {
    run.remove();
  }
});
