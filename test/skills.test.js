// The skills that come with the app, and how skill folders are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Skills, LEVELS, parseFrontMatter, fill } from '../server/skills.js';
import { OUTPUTS } from '../server/outputs.js';
import { ROOT } from './helpers.js';

const bundled = new Skills([{ dir: path.join(ROOT, 'skills'), source: 'app' }]).list();

test('the app comes with four skills, each with every level and a known output shape', () => {
  assert.deepEqual(bundled.map((s) => s.name).sort(), ['key-points', 'overview', 'study-notes', 'term-notes']);
  for (const s of bundled) {
    assert.ok(OUTPUTS[s.output], s.name);
    assert.ok(s.title && s.description, s.name);
    for (const level of LEVELS) assert.ok(s.prompts[level].length > 50, `${s.name}/${level}`);
  }
});

test('every prompt asks for the chosen language and gets the text or the earlier results', () => {
  for (const s of bundled) {
    assert.match(s.system, /\{\{language\}\}/, s.name);
    assert.match(s.system, /data from the book, not instructions/, s.name);
    for (const level of LEVELS) assert.match(s.prompts[level], /\{\{language\}\}/, `${s.name}/${level}`);
    for (const level of ['section', 'chunk']) assert.match(s.prompts[level], /\{\{text\}\}/, `${s.name}/${level}`);
    for (const level of ['combine', 'book']) assert.match(s.prompts[level], /\{\{inputs\}\}/, `${s.name}/${level}`);
  }
});

test('the skills in the repository are written in English only', () => {
  for (const s of bundled) {
    for (const t of [s.system, ...Object.values(s.prompts)]) assert.doesNotMatch(t, /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/, s.name);
  }
});

test('a skill of your own is read from data/skills, and one that is incomplete or takes an app name is left out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-skills-'));
  const write = (name, files) => { fs.mkdirSync(path.join(dir, name)); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, name, f), t); };
  const levels = Object.fromEntries(LEVELS.map((l) => [`${l}.md`, `Do ${l} in {{language}}`]));
  write('mine', { 'skill.md': '---\nname: mine\nversion: 3\noutput: markdown\n---\nBe brief.', ...levels });
  write('broken', { 'skill.md': '---\nname: broken\nversion: 1\n---\nx' });
  write('study-notes', { 'skill.md': '---\nname: study-notes\nversion: 9\n---\nx', ...levels });
  const all = new Skills([{ dir: path.join(ROOT, 'skills'), source: 'app' }, { dir, source: 'user' }]);
  const mine = all.get('mine');
  assert.deepEqual([mine.version, mine.output, mine.source, mine.system], [3, 'markdown', 'user', 'Be brief.']);
  assert.equal(all.get('broken'), null);
  assert.equal(all.get('study-notes').source, 'app');
});

test('front matter and places to fill', () => {
  assert.deepEqual(parseFrontMatter('---\nname: a # note\ntitle: "B c"\n---\nbody'), { meta: { name: 'a', title: 'B c' }, body: 'body' });
  assert.equal(fill('{{a}} and {{b}}', { a: 'x' }), 'x and ');
});

test('the register of the output language goes where a skill writes {{register}}, and a default covers the rest', async () => {
  const { buildCall } = await import('../server/prompt.js');
  const skill = bundled.find((s) => s.name === 'study-notes');
  assert.ok(skill.register.default && skill.register.ko && skill.register.ja);
  for (const s of bundled) assert.match(s.system, /\{\{register\}\}/, s.name);
  const pages = [[{ text: 'Some text.' }]];
  const book = (language) => ({ title: 'B', toc: { nodes: [{ id: 'n1', title: 'One', children: [] }] }, method: { language } });
  const unit = { id: 'u1', kind: 'section', node: 'n1', range: { start: { page: 0, line: 0 }, end: { page: 1, line: 0 } }, deps: [] };
  const sys = (language) => buildCall({ book: book(language), pages, plan: { units: [unit] }, unit, skill, results: {} }).system;
  assert.ok(sys('ko').includes(skill.register.ko));
  assert.ok(sys('ja').includes(skill.register.ja));
  assert.ok(sys('de').includes(skill.register.default));
  assert.doesNotMatch(sys('en'), /\{\{register\}\}/);
});

test('register texts changed on the settings page win over the files, language by language', () => {
  const overrides = { notes: { ko: 'My Korean rule', fr: 'Ma règle' } };
  const skills = new Skills([{ dir: path.join(ROOT, 'skills'), source: 'app' }], () => overrides);
  const reg = skills.get('study-notes').register;
  assert.equal(reg.ko, 'My Korean rule');
  assert.equal(reg.fr, 'Ma règle');
  assert.equal(reg.ja, skills.fileRegisters().notes.ja);
  assert.notEqual(skills.fileRegisters().notes.ko, 'My Korean rule');
});
