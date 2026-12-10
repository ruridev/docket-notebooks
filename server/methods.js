// Summary methods: a name, what it is for, a connection, a model, a step skill for each step and a language. They are
// made on the settings page (server/settings.js). The fake method is added when DOCKET_NOTEBOOKS_FAKE_LLM
// is set, for trying the app without a model.
import { stepsOf } from './layers.js';

export function listMethods(env = process.env, saved = []) {
  if (!env.DOCKET_NOTEBOOKS_FAKE_LLM) return saved;
  return [...saved, {
    id: 'fake',
    name: 'Fake',
    description: 'Placeholder notes, no model',
    connection: { kind: 'fake', delayMs: Number(env.DOCKET_NOTEBOOKS_FAKE_LLM_DELAY) || 1500 },
    model: '', effort: '', steps: stepsOf({ skill: 'docket-notebooks-study-notes' }), language: 'auto',
    contextTokens: Number(env.DOCKET_NOTEBOOKS_FAKE_LLM_CONTEXT) || 8192, maxOutputTokens: 2048, timeoutSec: 60,
  }];
}

/** The book's language from its text: Korean or Japanese letters, or else English. */
export function detectLanguage(pages) {
  const sample = pages.slice(0, 40).flat().map((l) => l.text).join(' ').slice(0, 20_000);
  const count = (re) => (sample.match(re) || []).length;
  const ko = count(/[\uac00-\ud7af]/g);
  const ja = count(/[\u3040-\u30ff]/g);
  const zh = count(/[\u4e00-\u9fff]/g);
  if (ko > 50 && ko >= ja) return 'ko';
  if (ja > 50) return 'ja';
  if (zh > 100) return 'zh';
  return 'en';
}
