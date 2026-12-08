// A provider that writes placeholder notes without any model, for trying the app and for tests.
// It is offered only when DOCKET_NOTEBOOKS_FAKE_LLM is set. delayMs makes each call take that long.
import { ProviderError } from './error.js';

export function createFake({ delayMs = 0, fail = null } = {}) {
  let calls = 0;
  return {
    kind: 'fake',
    usesLocalMemory: false,
    async check() {},
    async countTokens() { return null; },
    async call({ user, signal }) {
      calls++;
      if (delayMs) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          signal?.addEventListener('abort', () => { clearTimeout(t); reject(new ProviderError('transient', 'timeout')); });
        });
      }
      const f = typeof fail === 'function' ? fail(calls, user) : null;
      if (f) throw new ProviderError(f.kind, f.code);
      const first = (/<source>\n?([^\n]*)/.exec(user)?.[1] || '').slice(0, 80);
      const json = {
        lead: [`Placeholder notes (${calls}).`],
        sections: [{ heading: first || 'Notes', points: [{ text: `This text has ${user.length} characters.`, details: [] }] }],
        terms: [], limits: [], closing: '',
        points: [], body: `Placeholder notes (${calls}).`,
      };
      return { json, raw: JSON.stringify(json), model: 'fake', usage: { input: Math.ceil(user.length / 4), output: 40 } };
    },
  };
}
