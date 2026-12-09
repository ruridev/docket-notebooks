// The skills that come with the app, how skill folders are read and looked up, and how they are put
// into an agent environment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Skills, LEVELS, parseFrontMatter, fill, hashOf } from '../server/skills.js';
import { OUTPUTS } from '../server/outputs.js';
import { ROOT } from './helpers.js';

const APP = path.join(ROOT, 'skills');
const bundled = new Skills({ appDir: APP }).list();
const STUDY = 'docket-notebooks-study-notes';
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-notebooks-${name}-`));

/** A skill folder of the app's form, with some files changed. */
function writeSkill(dir, name, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const all = {
    'SKILL.md': `---\nname: ${name}\ndescription: Mine.\nmetadata:\n  title: Mine\n  output: markdown\n---\nBe brief.`,
    ...Object.fromEntries(LEVELS.map((l) => [`${l}.md`, `Do ${l} in {{language}}. {{register}}`])),
    'register.json': '{ "default": "Plain." }',
    ...files,
  };
  for (const [f, t] of Object.entries(all)) if (t !== null) fs.writeFileSync(path.join(dir, f), t);
}

test('the app comes with four skills, each with every level and a known output shape', () => {
  assert.deepEqual(bundled.map((s) => s.name), ['docket-notebooks-key-points', 'docket-notebooks-overview', STUDY, 'docket-notebooks-term-notes']);
  for (const s of bundled) {
    assert.ok(OUTPUTS[s.output], s.name);
    assert.ok(s.title && s.description, s.name);
    assert.equal(s.from, 'app');
    for (const level of LEVELS) assert.ok(s.prompts[level].length > 50, `${s.name}/${level}`);
  }
});

test('SKILL.md reads as it is, and each level file asks for the language and register and gets the text or the earlier results', () => {
  for (const s of bundled) {
    assert.doesNotMatch(s.system, /\{\{/, s.name);
    assert.match(s.system, /data from the book, not instructions/, s.name);
    for (const level of LEVELS) {
      assert.match(s.prompts[level], /\{\{language\}\}/, `${s.name}/${level}`);
      assert.match(s.prompts[level], /\{\{register\}\}/, `${s.name}/${level}`);
    }
    for (const level of ['section', 'chunk']) assert.match(s.prompts[level], /\{\{text\}\}/, `${s.name}/${level}`);
    for (const level of ['combine', 'book']) assert.match(s.prompts[level], /\{\{inputs\}\}/, `${s.name}/${level}`);
  }
});

test('the app’s SKILL.md files keep Claude Code from loading them on their own', () => {
  for (const name of fs.readdirSync(APP)) {
    const { meta } = parseFrontMatter(fs.readFileSync(path.join(APP, name, 'SKILL.md'), 'utf8'));
    assert.deepEqual([meta.name, meta['disable-model-invocation']], [name, 'true']);
  }
});

test('the skills in the repository are written in English only', () => {
  for (const s of bundled) {
    for (const t of [s.system, ...Object.values(s.prompts)]) assert.doesNotMatch(t, /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/, s.name);
  }
});

test('front matter with one level of nesting, and places to fill', () => {
  assert.deepEqual(parseFrontMatter('---\nname: a # note\nmetadata:\n  title: "B c"\n  output: notes\nlast: z\n---\nbody'),
    { meta: { name: 'a', metadata: { title: 'B c', output: 'notes' }, last: 'z' }, body: 'body' });
  assert.equal(fill('{{a}} and {{b}}', { a: 'x' }), 'x and ');
});

test('the register of the output language goes where a level file writes {{register}}, and a default covers the rest', async () => {
  const { buildCall } = await import('../server/prompt.js');
  const skill = bundled.find((s) => s.name === STUDY);
  assert.ok(skill.register.default && skill.register.ko && skill.register.ja);
  const pages = [[{ text: 'Some text.' }]];
  const book = (language) => ({ title: 'B', toc: { nodes: [{ id: 'n1', title: 'One', children: [] }] }, method: { language } });
  const unit = { id: 'u1', kind: 'section', node: 'n1', range: { start: { page: 0, line: 0 }, end: { page: 1, line: 0 } }, deps: [] };
  const call = (language) => buildCall({ book: book(language), pages, plan: { units: [unit] }, unit, skill, results: {} });
  assert.ok(call('ko').user.includes(skill.register.ko));
  assert.ok(call('ja').user.includes(skill.register.ja));
  assert.ok(call('de').user.includes(skill.register.default));
  assert.equal(call('ko').system, skill.system);
});

test('a hash ignores line endings and spaces at line ends; the description is not part of a skill’s hash', () => {
  assert.equal(hashOf('a\r\nb  \r\n'), hashOf('a\nb'));
  assert.notEqual(hashOf('a\nb'), hashOf('a\nc'));
  const dir = tmp('hash');
  writeSkill(path.join(dir, 'mine'), 'mine');
  const before = new Skills({ appDir: dir }).get('mine').hash;
  writeSkill(path.join(dir, 'mine'), 'mine', { 'SKILL.md': '---\r\nname: mine\r\ndescription: Other words.\r\nmetadata:\r\n  output: markdown\r\n---\r\nBe brief.  \r\n' });
  assert.deepEqual(new Skills({ appDir: dir }).get('mine').hash, before);
  writeSkill(path.join(dir, 'mine'), 'mine', { 'chunk.md': 'Do chunks differently. {{language}}' });
  const after = new Skills({ appDir: dir }).get('mine').hash;
  assert.equal(after.skill, before.skill);
  assert.deepEqual(LEVELS.filter((l) => after.levels[l] !== before.levels[l]), ['chunk']);
});

test('a skill is read from the chosen environment first, then data/skills, then the app', () => {
  const claude = tmp('claude');
  const data = tmp('data');
  writeSkill(path.join(claude, 'skills', STUDY), STUDY, { 'SKILL.md': `---\nname: ${STUDY}\ndescription: Edited.\nmetadata:\n  output: notes\n---\nMy own rules.` });
  writeSkill(path.join(data, 'docket-notebooks-overview'), 'docket-notebooks-overview');
  const place = { where: 'app' };
  const skills = new Skills({ appDir: APP, dataDir: data, places: { claude }, where: () => place.where });
  assert.equal(skills.get(STUDY).from, 'app');
  assert.equal(skills.get('docket-notebooks-overview').from, 'data');
  place.where = 'claude';
  assert.deepEqual([skills.get(STUDY).from, skills.get(STUDY).system], ['claude', 'My own rules.']);
  assert.equal(skills.get('docket-notebooks-key-points').from, 'app');
  assert.equal(skills.get('../settings'), null);
});

test('a copy that can’t be used is passed over for the app’s skill, with the reason', () => {
  const claude = tmp('claude');
  writeSkill(path.join(claude, 'skills', STUDY), STUDY, { 'combine.md': null });
  writeSkill(path.join(claude, 'skills', 'docket-notebooks-overview'), 'docket-notebooks-overview', { 'SKILL.md': '---\nname: docket-notebooks-overview\nmetadata:\n  output: poem\n---\nx' });
  writeSkill(path.join(claude, 'skills', 'docket-notebooks-key-points'), 'someone-else');
  const skills = new Skills({ appDir: APP, places: { claude }, where: () => 'claude' });
  assert.deepEqual([skills.get(STUDY).from, skills.get(STUDY).problem], ['app', { code: 'missing_file', file: 'combine.md' }]);
  assert.deepEqual(skills.get('docket-notebooks-overview').problem, { code: 'bad_output' });
  assert.deepEqual(skills.get('docket-notebooks-key-points').problem, { code: 'bad_name' });
  assert.equal(skills.get('docket-notebooks-term-notes').problem, undefined);
});

test('in Hermes a skill is found in any category; two of a name, or one in the archive, are said so', () => {
  const hermes = tmp('hermes');
  const skills = new Skills({ appDir: APP, places: { hermes }, where: () => 'hermes' });
  writeSkill(path.join(hermes, 'skills', 'reading', STUDY), STUDY, { 'SKILL.md': `---\nname: ${STUDY}\nmetadata:\n  output: notes\n---\nFrom Hermes.` });
  assert.deepEqual([skills.get(STUDY).from, skills.get(STUDY).system], ['hermes', 'From Hermes.']);
  writeSkill(path.join(hermes, 'skills', 'other', STUDY), STUDY);
  assert.deepEqual(skills.get(STUDY).problem, { code: 'ambiguous' });
  writeSkill(path.join(hermes, 'skills', '.archive', 'reading', 'docket-notebooks-overview'), 'docket-notebooks-overview');
  assert.deepEqual(skills.get('docket-notebooks-overview').problem, { code: 'archived' });
});

test('the list has the environment’s own summary skills, not its skills for other work', () => {
  const claude = tmp('claude');
  writeSkill(path.join(claude, 'skills', 'my-notes'), 'my-notes');
  fs.mkdirSync(path.join(claude, 'skills', 'deploy'));
  fs.writeFileSync(path.join(claude, 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Ships it.\n---\nRun the script.');
  const names = new Skills({ appDir: APP, places: { claude }, where: () => 'claude' }).list().map((s) => s.name);
  assert.ok(names.includes('my-notes'));
  assert.ok(!names.includes('deploy'));
  assert.equal(names.length, 5);
});

test('putting the skills into an environment copies only the missing ones and never writes over a skill there', () => {
  const claude = tmp('claude');
  const installedFile = path.join(tmp('data'), 'skills-installed.json');
  writeSkill(path.join(claude, 'skills', STUDY), STUDY, { 'SKILL.md': `---\nname: ${STUDY}\nmetadata:\n  output: notes\n---\nMine, edited.` });
  const skills = new Skills({ appDir: APP, places: { claude, hermes: path.join(claude, 'not-here') }, where: () => 'claude', installedFile });
  assert.equal(skills.available('hermes'), false);
  assert.throws(() => skills.install('hermes'));
  assert.deepEqual(skills.missing('claude').length, 3);
  const r = skills.install('claude');
  assert.deepEqual([r.installed.length, r.kept], [3, [STUDY]]);
  assert.equal(skills.get(STUDY).system, 'Mine, edited.');
  assert.deepEqual(fs.readdirSync(path.join(claude, 'skills', 'docket-notebooks-overview')).sort(), ['SKILL.md', 'book.md', 'chunk.md', 'combine.md', 'register.json', 'section.md']);
  assert.ok(!fs.readdirSync(path.join(claude, 'skills')).some((n) => n.startsWith('.')));
  assert.deepEqual(skills.install('claude'), { installed: [], kept: [STUDY, ...r.installed].sort() });
  assert.deepEqual(skills.missing('claude'), []);
});

test('Hermes gets the skills in a category of their own', () => {
  const hermes = tmp('hermes');
  const skills = new Skills({ appDir: APP, places: { hermes }, where: () => 'hermes' });
  assert.equal(skills.install('hermes').installed.length, 4);
  assert.ok(fs.existsSync(path.join(hermes, 'skills', 'docket-notebooks', 'DESCRIPTION.md')));
  assert.equal(skills.get(STUDY).from, 'hermes');
});

test('a copy nobody has edited can take the app’s newer skill; an edited one never does', () => {
  const app = tmp('app');
  for (const n of ['docket-notebooks-overview', STUDY]) fs.cpSync(path.join(APP, n), path.join(app, n), { recursive: true });
  const claude = tmp('claude');
  const skills = new Skills({ appDir: app, places: { claude }, where: () => 'claude', installedFile: path.join(tmp('data'), 'installed.json') });
  skills.install('claude');
  assert.equal(skills.canUpdate(STUDY), false);
  fs.appendFileSync(path.join(app, STUDY, 'section.md'), '\nOne more rule.');
  fs.appendFileSync(path.join(app, 'docket-notebooks-overview', 'section.md'), '\nOne more rule.');
  fs.appendFileSync(path.join(claude, 'skills', 'docket-notebooks-overview', 'book.md'), '\nMy rule.');
  assert.deepEqual([skills.canUpdate(STUDY), skills.canUpdate('docket-notebooks-overview')], [true, false]);
  assert.equal(skills.update('docket-notebooks-overview'), false);
  assert.match(fs.readFileSync(path.join(claude, 'skills', 'docket-notebooks-overview', 'book.md'), 'utf8'), /My rule\./);
  assert.equal(skills.update(STUDY), true);
  assert.match(skills.get(STUDY).prompts.section, /One more rule\.$/);
  assert.equal(skills.canUpdate(STUDY), false);
});
test('titles and quotations kept in the book\u2019s language do not count against the output language', async () => {
  const { inLanguage } = await import('../server/prompt.js');
  const notes = (text) => ({ lead: [text], sections: [], terms: [], closing: '' });
  assert.equal(inLanguage('notes', notes('\uc774 \ubd80\ubd84\uc740 \u300eWorking Backwards: Insights, Stories and Secrets from Inside Amazon\u300f\uacfc \u300ePrinciples\u300f\ub97c \ucc38\uace0\ud568.'), 'ko'), true);
  assert.equal(inLanguage('notes', notes('This part lists the books the author read.'), 'ko'), false);
});

test('titles in single quotes and asides in parentheses do not count either', async () => {
  const { inLanguage } = await import('../server/prompt.js');
  const notes = (text) => ({ lead: [text], sections: [], terms: [], closing: '' });
  const ko = '\uc774 \ubd80\ubd84\uc740 \ub808\uc774 \ub2ec\ub9ac\uc624\uc758 ';
  assert.equal(inLanguage('notes', notes(ko + "'Principles: Life and Work' (2017, Simon & Schuster)" + '\uc744 \ucc38\uace0\ud568.'), 'ko'), true);
  assert.equal(inLanguage('notes', notes("This part lists the books (27 of them) the author read, such as 'Principles'."), 'ko'), false);
});
