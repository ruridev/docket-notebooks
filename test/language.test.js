// The language check: which words count as slips, and the passages a unit's answer is made of.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strayWords, passagesOf } from '../server/language.js';

test('Chinese and Japanese words in Korean notes are slips', () => {
  assert.deepEqual(strayWords('공정하게 대하는 것이留下来的 팀의 신뢰를 지킴', 'ko'), ['留下来的']);
  assert.deepEqual(strayWords('그ためには whole product가 필요함', 'ko'), ['ためには']);
  assert.deepEqual(strayWords('한국어로만 쓴 노트임. Working Backwards도 그대로임.', 'ko'), []);
});

test('quoted words are left, and words in parentheses only when the book has them', () => {
  assert.deepEqual(strayWords('『改善』이라는 책을 인용함', 'ko'), []);
  assert.deepEqual(strayWords('비대칭(不对称)이 핵심임', 'ko'), ['不对称']);
  assert.deepEqual(strayWords('개선(改善)이 핵심임', 'ko', '改善とは何か'), []);
  assert.deepEqual(strayWords('개선 改善이 핵심임', 'ko', '改善とは何か'), ['改善']);
});

test('each language has its own slips; languages not listed are not checked', () => {
  assert.deepEqual(strayWords('戦略の核心は診断である', 'ja'), []);
  assert.deepEqual(strayWords('戦略の核心は진단である', 'ja'), ['진단']);
  assert.deepEqual(strayWords('The core is 诊断', 'en'), ['诊断']);
  assert.deepEqual(strayWords('核心是诊断', 'zh'), []);
  assert.deepEqual(strayWords('Il nucleo è 诊断', 'it'), []);
});

test('passages cover every string of the notes and the title, and writing one changes it in place', () => {
  const note = { title: '제1장', data: { lead: ['a'], sections: [{ heading: 'h', points: [{ text: 'p', details: ['d'] }] }], terms: [{ term: 't', text: 'x' }], limits: [], closing: 'c' } };
  const ps = passagesOf('notes', note);
  assert.deepEqual(ps.map((p) => p.text), ['a', 'h', 'p', 'd', 't', 'x', 'c', '제1장']);
  ps[3].put('D'); ps[7].put('제2장');
  assert.equal(note.data.sections[0].points[0].details[0], 'D');
  assert.equal(note.title, '제2장');
  const md = { title: null, data: { body: 'one\n\ntwo' } };
  const mp = passagesOf('markdown', md);
  assert.deepEqual(mp.map((p) => p.text), ['one', 'two']);
  mp[1].put('TWO');
  assert.equal(md.data.body, 'one\n\nTWO');
});
