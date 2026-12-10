// The skills that come with the app, how skill folders are read and looked up, how one is copied to be
// changed, and how the app's are installed into OpenCode and Hermes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Skills, LEVELS, APP_PREFIX, parseFrontMatter, fill, hashOf, folderHash } from '../server/skills.js';
import { SLOTS, SLOT_NAMES } from '../server/layers.js';
import { OUTPUTS } from '../server/outputs.js';
import { ROOT } from './helpers.js';

const APP = path.join(ROOT, 'skills');
const bundled = new Skills({ appDir: APP }).list();
const STUDY = 'docket-notebooks-study-notes';
const STYLES = ['key-points', 'overview', 'study-notes', 'term-notes'];
const steps = bundled.filter((s) => s.layer === 'step');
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

test('the app comes with three function skills for the styles, one for terms, a module, and a step skill for each style and step', () => {
  const by = (layer) => bundled.filter((s) => s.layer === layer).map((s) => s.plugin);
  assert.deepEqual(by('function'), ['explain-terms', 'key-points', 'overview', 'study-notes']);
  assert.deepEqual(by('module'), ['term-notes']);
  assert.deepEqual(by('step').sort(), STYLES.flatMap((st) => SLOT_NAMES.map((slot) => `${st}-${slot}`)).sort());
  for (const s of bundled) {
    assert.ok(OUTPUTS[s.output], s.name);
    assert.ok(s.title && s.description, s.name);
    assert.equal(s.from, 'app');
  }
  // Each step skill fits its step and uses the style it is named after.
  for (const st of STYLES) {
    for (const slot of SLOT_NAMES) {
      const s = bundled.find((x) => x.plugin === `${st}-${slot}`);
      assert.deepEqual([s.input, SLOTS[slot].outputs.includes(s.output), s.uses], [SLOTS[slot].input, true, [st]], s.name);
    }
  }
  assert.deepEqual(bundled.find((x) => x.plugin === 'term-notes').uses, ['study-notes', 'explain-terms']);
});

test('SKILL.md reads as it is, and each step’s prompt asks for the language and register and gets the text or the earlier results', () => {
  for (const s of bundled) {
    assert.doesNotMatch(s.system, /\{\{/, s.name);
    if (s.layer === 'step') assert.match(s.system, /data from the book, not instructions/, s.name);
  }
  for (const s of steps) {
    assert.match(s.prompt, /\{\{language\}\}/, s.name);
    assert.match(s.prompt, /\{\{register\}\}/, s.name);
    assert.match(s.prompt, ['part', 'piece'].some((x) => s.plugin.endsWith(`-${x}`)) ? /\{\{text\}\}/ : /\{\{inputs\}\}/, s.name);
    assert.ok(s.register.default && s.register.ko && s.register.ja, s.name);
  }
});

test('the app’s skills are the plugin’s: each folder is named as its SKILL.md says, without the app’s prefix', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  const market = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.deepEqual([manifest.name, manifest.skills, market.plugins.map((p) => [p.name, p.source])], ['docket-notebooks', './skills/', [['docket-notebooks', './']]]);
  assert.deepEqual(fs.readdirSync(APP).sort(), bundled.map((s) => s.plugin).sort());
  for (const s of bundled) assert.equal(APP_PREFIX + s.plugin, s.name);
});

test('the app’s SKILL.md files keep Claude Code from loading them on their own', () => {
  for (const name of fs.readdirSync(APP)) {
    const { meta } = parseFrontMatter(fs.readFileSync(path.join(APP, name, 'SKILL.md'), 'utf8'));
    assert.deepEqual([meta.name, meta['disable-model-invocation']], [name, 'true']);
  }
});

test('the skills in the repository are written in English only', () => {
  for (const s of bundled) {
    for (const t of [s.system, s.prompt || '']) assert.doesNotMatch(t, /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/, s.name);
  }
});

test('front matter with one level of nesting, and places to fill', () => {
  assert.deepEqual(parseFrontMatter('---\nname: a # note\nmetadata:\n  title: "B c"\n  output: notes\nlast: z\n---\nbody'),
    { meta: { name: 'a', metadata: { title: 'B c', output: 'notes' }, last: 'z' }, body: 'body' });
  assert.equal(fill('{{a}} and {{b}}', { a: 'x' }), 'x and ');
});

test('the register of the output language goes where a step’s prompt writes {{register}}, and a default covers the rest', async () => {
  const { buildCall } = await import('../server/prompt.js');
  const skill = new Skills({ appDir: APP }).compose(`${STUDY}-part`, 'part').recipe;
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
  const before = new Skills({ appDir: dir }).get('docket-notebooks-mine').hash;
  writeSkill(path.join(dir, 'mine'), 'mine', { 'SKILL.md': '---\r\nname: mine\r\ndescription: Other words.\r\nmetadata:\r\n  output: markdown\r\n---\r\nBe brief.  \r\n' });
  assert.deepEqual(new Skills({ appDir: dir }).get('docket-notebooks-mine').hash, before);
  writeSkill(path.join(dir, 'mine'), 'mine', { 'chunk.md': 'Do chunks differently. {{language}}' });
  const after = new Skills({ appDir: dir }).get('docket-notebooks-mine').hash;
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
  assert.equal(names.length, bundled.length + 1);
});

test('a copy the app installed that nobody has edited does not stand in for the app’s skill; an edited one does', () => {
  const hermes = tmp('hermes');
  const installedFile = path.join(tmp('data'), 'installed.json');
  const skills = new Skills({ appDir: APP, places: { hermes }, where: () => 'hermes', installedFile });
  skills.install('hermes');
  assert.equal(skills.get(STUDY).from, 'app');
  fs.appendFileSync(path.join(hermes, 'skills', 'docket-notebooks', STUDY, 'SKILL.md'), '\nMy rule.');
  assert.deepEqual([skills.get(STUDY).from, /My rule\.$/.test(skills.get(STUDY).system)], ['hermes', true]);
});

test('with OpenCode picked, its skills folder is read first: an edited copy of the app’s skill and a skill of your own', () => {
  const opencode = tmp('opencode');
  const installedFile = path.join(tmp('data'), 'installed.json');
  const skills = new Skills({ appDir: APP, places: { opencode }, where: () => 'opencode', installedFile });
  skills.install('opencode');
  assert.equal(skills.get(STUDY).from, 'app');
  fs.appendFileSync(path.join(opencode, 'skills', STUDY, 'SKILL.md'), '\nMy rule.');
  assert.deepEqual([skills.get(STUDY).from, /My rule\.$/.test(skills.get(STUDY).system)], ['opencode', true]);
  writeSkill(path.join(opencode, 'skills', 'my-notes'), 'my-notes');
  assert.equal(skills.list().find((s) => s.name === 'my-notes')?.from, 'opencode');
});

test('copy to customise writes a skill under a new name into the user’s own folder, and takes no name already there', () => {
  const claude = tmp('claude');
  const data = tmp('data');
  const place = { where: 'app' };
  const skills = new Skills({ appDir: APP, dataDir: data, places: { claude }, where: () => place.where });
  const r = skills.copy(STUDY, 'my-notes');
  assert.equal(r.dir, path.join(data, 'my-notes'));
  const mine = skills.get('my-notes');
  const app = skills.get(STUDY);
  assert.deepEqual([mine.from, mine.title, mine.layer, mine.system, mine.output], ['data', `${app.title} (my-notes)`, 'function', app.system, app.output]);
  // A copied step names the app's skills it uses by their full names, so it goes on using them from anywhere.
  skills.copy(`${STUDY}-part`, 'my-part');
  assert.deepEqual([skills.get('my-part').uses, skills.get('my-part').prompt], [[STUDY], skills.get(`${STUDY}-part`).prompt]);
  assert.deepEqual(skills.copy(STUDY, 'my-notes'), { error: 'taken' });
  assert.deepEqual(skills.copy(STUDY, 'docket-notebooks-mine'), { error: 'name' });
  assert.deepEqual(skills.copy(STUDY, '../x'), { error: 'name' });
  assert.deepEqual(skills.copy('nope', 'x'), { error: 'not_found' });
  place.where = 'claude';
  assert.equal(skills.copy('my-notes', 'my-notes-2').dir, path.join(claude, 'skills', 'my-notes-2'));
  assert.equal(skills.get('my-notes-2').from, 'claude');
  assert.ok(!fs.readdirSync(path.join(claude, 'skills')).some((n) => n.startsWith('.')));
});

test('installing into OpenCode adds the missing skills under the app’s names, as OpenCode wants them named', () => {
  const opencode = tmp('opencode');
  const skills = new Skills({ appDir: APP, places: { opencode, hermes: path.join(opencode, 'not-here') }, installedFile: path.join(tmp('data'), 'installed.json') });
  assert.equal(skills.available('hermes'), false);
  assert.throws(() => skills.install('hermes'));
  assert.throws(() => skills.install('claude'));
  assert.ok(skills.installState('opencode').every((s) => s.state === 'missing'));
  const r = skills.install('opencode');
  // Every layer goes, so a step finds the skills it uses there.
  assert.deepEqual([r.installed.length, r.updated, r.kept], [bundled.length, [], []]);
  assert.deepEqual(fs.readdirSync(path.join(opencode, 'skills', STUDY)), ['SKILL.md']);
  const dir = path.join(opencode, 'skills', 'docket-notebooks-term-notes-part');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['SKILL.md', 'prompt.md', 'register.json']);
  const meta = parseFrontMatter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).meta;
  assert.deepEqual([meta.name, meta.metadata['docket-notebooks-uses']], ['docket-notebooks-term-notes-part', 'docket-notebooks-term-notes']);
  assert.equal(parseFrontMatter(fs.readFileSync(path.join(opencode, 'skills', 'docket-notebooks-term-notes', 'SKILL.md'), 'utf8')).meta.metadata['docket-notebooks-uses'], `${STUDY} docket-notebooks-explain-terms`);
  assert.equal(fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8'), fs.readFileSync(path.join(APP, 'term-notes-part', 'prompt.md'), 'utf8'));
  assert.ok(skills.installState('opencode').every((s) => s.state === 'current'));
  assert.deepEqual(skills.install('opencode'), { installed: [], updated: [], kept: [] });
});

test('a new version replaces only a copy nobody has edited; an edited copy is kept, and the app’s can go next to it', () => {
  const app = tmp('app');
  for (const n of ['overview-part', 'study-notes-part']) fs.cpSync(path.join(APP, n), path.join(app, n), { recursive: true });
  const hermes = tmp('hermes');
  const skills = new Skills({ appDir: app, places: { hermes }, installedFile: path.join(tmp('data'), 'installed.json') });
  skills.install('hermes');
  assert.ok(fs.existsSync(path.join(hermes, 'skills', 'docket-notebooks', 'DESCRIPTION.md')));
  const copy = (n) => path.join(hermes, 'skills', 'docket-notebooks', n);
  const [OV, ST] = ['docket-notebooks-overview-part', `${STUDY}-part`];
  fs.appendFileSync(path.join(app, 'study-notes-part', 'prompt.md'), '\nOne more rule.');
  fs.appendFileSync(path.join(app, 'overview-part', 'prompt.md'), '\nOne more rule.');
  fs.appendFileSync(path.join(copy(OV), 'prompt.md'), '\nMy rule.');
  assert.deepEqual(skills.installState('hermes'), [{ name: OV, state: 'edited' }, { name: ST, state: 'new_version' }]);
  assert.deepEqual(skills.install('hermes'), { installed: [], updated: [ST], kept: [OV] });
  assert.match(fs.readFileSync(path.join(copy(ST), 'prompt.md'), 'utf8'), /One more rule\.$/);
  assert.match(fs.readFileSync(path.join(copy(OV), 'prompt.md'), 'utf8'), /My rule.$/);
  assert.equal(skills.installAs('hermes', OV), `${OV}-2`);
  assert.equal(parseFrontMatter(fs.readFileSync(path.join(copy(`${OV}-2`), 'SKILL.md'), 'utf8')).meta.name, `${OV}-2`);
  assert.equal(skills.installAs('hermes', OV), `${OV}-3`);
  assert.ok(!fs.readdirSync(copy('')).some((n) => n.startsWith('.')));
});

test('a skill by the app’s name elsewhere in Hermes counts as the user’s and is not installed over', () => {
  const hermes = tmp('hermes');
  writeSkill(path.join(hermes, 'skills', 'reading', STUDY), STUDY);
  const skills = new Skills({ appDir: APP, places: { hermes } });
  assert.equal(skills.installState('hermes').find((s) => s.name === STUDY).state, 'edited');
  assert.deepEqual(skills.install('hermes').kept, [STUDY]);
  assert.ok(!fs.existsSync(path.join(hermes, 'skills', 'docket-notebooks', STUDY)));
  assert.ok(folderHash(path.join(hermes, 'skills', 'reading', STUDY)));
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
