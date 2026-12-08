// The shapes a summary can take. A skill picks one by name; each shape has the JSON schema the model
// must answer in (strict), a check that keeps only well-formed parts, and the blocks the page draws.
// The page only knows blocks (lead paragraphs, headings, points with details, terms, a closing
// paragraph), never the shapes, so a new shape is one more entry here.
const str = { type: 'string' };
const strs = { type: 'array', items: str };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

const MAX = 20_000; // characters in one string: a safety line, not a length target
const text = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX) : '');
const texts = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

export const OUTPUTS = {
  /**
   * Detailed notes: opening paragraphs, sections of points with their details, terms, closing.
   * Limits and objections go with the point they belong to, not in a list of their own; notes written
   * before that may still carry `limits`, which is kept and shown.
   */
  notes: {
    schema: obj({
      lead: strs,
      sections: { type: 'array', items: obj({ heading: str, points: { type: 'array', items: obj({ text: str, details: strs }) } }) },
      terms: { type: 'array', items: obj({ term: str, text: str }) },
      closing: str,
    }),
    check(d) {
      const out = {
        lead: texts(d?.lead),
        sections: (Array.isArray(d?.sections) ? d.sections : []).map((s) => ({
          heading: text(s?.heading),
          points: (Array.isArray(s?.points) ? s.points : []).map((p) => ({ text: text(p?.text), details: texts(p?.details) })).filter((p) => p.text),
        })).filter((s) => s.points.length),
        terms: (Array.isArray(d?.terms) ? d.terms : []).map((t) => ({ term: text(t?.term), text: text(t?.text) })).filter((t) => t.term && t.text),
        limits: texts(d?.limits),
        closing: text(d?.closing),
      };
      return out.lead.length || out.sections.length ? out : null;
    },
  },
  /** A short overview: a few paragraphs and the main points. */
  outline: {
    schema: obj({ lead: strs, points: strs }),
    check(d) {
      const out = { lead: texts(d?.lead), points: texts(d?.points) };
      return out.lead.length ? out : null;
    },
  },
  /** Free form for skills that need their own layout: headings, lists and paragraphs in Markdown. */
  markdown: {
    schema: obj({ body: str }),
    check(d) {
      const body = text(d?.body);
      return body ? { body } : null;
    },
  },
};

export const outputNames = () => Object.keys(OUTPUTS);
