// A rough token count for planning, used when the model server can't count for us: about one token
// per Chinese, Japanese or Korean character and one per four other characters, plus a tenth to be safe.
const WIDE = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;

export function estimateTokens(text) {
  const s = String(text || '');
  const wide = (s.match(WIDE) || []).length;
  return Math.ceil((wide + (s.length - wide) / 4) * 1.1);
}
