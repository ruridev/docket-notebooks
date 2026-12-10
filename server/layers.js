// Skills in three layers, each with a fixed input and output:
//   function  does one thing (write key points, explain the terms), its instructions alone
//   module    a set of function skills used together (study notes with the terms explained)
//   step      one step of the app's flow: uses function and module skills, takes that step's input and
//             gives its output; a summary method picks one step skill for each step
// A skill says its layer, input and output in SKILL.md, under metadata: docket-notebooks-layer,
// docket-notebooks-input, docket-notebooks-output, and for modules and steps docket-notebooks-uses (names,
// separated by spaces). The app makes every input and checks every output: the shapes are fixed here and in
// outputs.js, and any skill that says the same input and output can take another's place.
//
// The steps of the flow that a model writes, one per kind of unit (plan.js):
//   part   a part from its text                    part-text   -> notes | outline | markdown
//   piece  one piece of a part too long to read      piece-text  -> notes
//   join   a part from its pieces or sub-parts       part-inputs -> notes | outline | markdown
//   book   the whole book from its top parts          book-inputs -> notes | outline | markdown
// Function and module skills take material: whatever the step that uses them was given.
// Reading the book, making its contents and splitting it into units are the app's own steps, not skills.
import { OUTPUTS } from './outputs.js';
import { renamedSkill } from './legacy.js';

export const LAYERS = ['function', 'module', 'step'];

export const SLOTS = {
  part: { level: 'section', input: 'part-text', outputs: ['notes', 'outline', 'markdown'] },
  piece: { level: 'chunk', input: 'piece-text', outputs: ['notes'] },
  join: { level: 'combine', input: 'part-inputs', outputs: ['notes', 'outline', 'markdown'] },
  book: { level: 'book', input: 'book-inputs', outputs: ['notes', 'outline', 'markdown'] },
};
export const SLOT_NAMES = Object.keys(SLOTS);
export const INPUTS = ['material', ...SLOT_NAMES.map((s) => SLOTS[s].input)];
/** The step a kind of unit is written in. */
export const slotOf = (level) => SLOT_NAMES.find((s) => SLOTS[s].level === level);

/** The app's skills, by the name the app knows them by, whose steps the methods of before the layers move to. */
const APP_STYLES = ['key-points', 'overview', 'study-notes', 'term-notes'].map((s) => `docket-notebooks-${s}`);

/**
 * A summary method's step skills: { part, piece, join, book }. A method from before the layers names one skill:
 * one of the app's becomes its four step skills; any other (the user's own, written the old way, with a
 * prompt file for each kind of unit) stays the skill of every step.
 */
export function stepsOf(method) {
  const s = method?.steps;
  if (s && typeof s === 'object' && SLOT_NAMES.every((k) => typeof s[k] === 'string')) return { ...s };
  const name = renamedSkill(String(method?.skill || ''));
  return Object.fromEntries(SLOT_NAMES.map((k) => [k, APP_STYLES.includes(name) ? `${name}-${k}` : name]));
}

/** A method of before the layers with its step skills instead of its one skill. */
export function migrateMethod(m) {
  if (!m || typeof m !== 'object' || (m.steps && !m.skill)) return m;
  const { skill, ...rest } = m;
  return { ...rest, steps: stepsOf(m) };
}

/**
 * Why a skill can't be the step skill of a slot, or null. skill: from skills.js, with its layer, input, output.
 * A skill written before the layers (layer 'legacy') fits any step.
 */
export function slotProblem(slot, skill) {
  const want = SLOTS[slot];
  if (!want) return { code: 'slot' };
  if (!skill) return { code: 'not_found' };
  if (skill.layer === 'legacy') return null;
  if (skill.layer !== 'step') return { code: 'not_step', layer: skill.layer };
  if (skill.input !== want.input) return { code: 'bad_input', input: skill.input, want: want.input };
  if (!want.outputs.includes(skill.output)) return { code: 'bad_output', output: skill.output, want: want.outputs.join(' | ') };
  return null;
}

/** Whether a declared input and output are ones the app knows. */
export const knownShape = (input, output) => INPUTS.includes(input) && Boolean(OUTPUTS[output]);
