// The processor: works through the plans one unit (one model call) at a time, for every book being
// summarized, oldest start first. Each workspace has its own; they share one queue of turns (turns), so
// the PC never makes more than one call at a time, whichever workspace it is for.
//
// Before each unit: the server breaker, then waitCheck (the memory check; it only delays the start of
// a unit, a call that is running is never stopped), then the provider's own check.
// After a failure:
//   infra      the unit goes back to waiting with its tries unchanged, and the breaker opens: no calls
//              for 1 minute, doubling up to 30 minutes while it keeps failing
//   transient  tries + 1; tried again after RETRY_DELAYS (±20%); failed for good after MAX_TRIES
//   permanent  failed at once
// A failed unit waits for "try again"; the parts above it wait for it.
// A book whose next unit's step skill is not there (renamed, removed, in a folder not picked), or no longer
// fits its step (another layer, input or output, or a skill it uses missing), waits, as for a missing command,
// with the reason kept, and goes on once the skill is back or fixed; other books go on meanwhile.
import crypto from 'node:crypto';
import { OUTPUTS } from './outputs.js';
import { slotOf, stepsOf } from './layers.js';
import { buildCall, inLanguage } from './prompt.js';
import { ProviderError } from './providers/error.js';
import { estimateTokens } from './tokens.js';
import { bookTextOf, findStray, fixCall } from './language.js';

export const MAX_TRIES = 3;

/** The queue the processors of every workspace take turns in: one step at a time on the whole PC. */
export const newTurns = () => ({ tail: Promise.resolve() });
/** Calls the language check may make for one unit before the unit is written again from the start. */
export const FIX_ROUNDS = 2;

/** A short fingerprint of the register text a unit was written with, to tell when it has been changed since. */
export const registerHashOf = (text) => crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 12);
export const RETRY_DELAYS = [2 * 60_000, 10 * 60_000];
const BREAKER_FIRST = 60_000;
const BREAKER_MAX = 30 * 60_000;
const IDLE_MS = 2000;
const JITTER = 0.2;

export class Processor {
  /**
   * books: server/books.js, work: server/work.js, skills: server/skills.js,
   * providerFor(method) -> provider, waitCheck(book, provider) -> null | { kind, ... } (why to wait),
   * turns: { tail } shared by the processors of every workspace (newTurns()).
   */
  constructor({ books, work, skills, providerFor, waitCheck = async () => null, turns = newTurns(), now = () => Date.now(), rand = Math.random, log = console }) {
    Object.assign(this, { books, work, skills, providerFor, waitCheck, turns, now, rand, log });
    this.breaker = null; // { since, until, wait, code }
    this.waits = new Map(); // book id -> why its next unit has not started
    this.current = null; // { book, unit, ctrl, canceled } while a call runs
    this.running = false;
    this.wakeUp = null;
    work.recover(books.list().map((b) => b.id));
    this.requeueMissingSkill();
  }

  /** Units an earlier version failed for good because the skill was missing go back to waiting, tries reset. */
  requeueMissingSkill() {
    for (const { id } of this.books.list()) {
      const plan = this.work.plan(id);
      const units = plan?.units.filter((u) => u.status === 'failed' && u.fail === 'no_skill') || [];
      if (!units.length) continue;
      for (const u of units) { u.status = 'pending'; u.tries = 0; delete u.fail; delete u.retryAt; }
      this.work.savePlan(id);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() { this.running = false; this.wake(); }

  /** Ends a pause between steps at once (a book was started, resumed or retried). */
  wake() { const w = this.wakeUp; this.wakeUp = null; w?.(); }

  async loop() {
    while (this.running) {
      let r;
      try { r = await this.step(); } catch (e) { this.log.error(e); r = { sleep: IDLE_MS }; }
      if (r.worked) continue;
      await new Promise((resolve) => {
        const t = setTimeout(resolve, Math.max(50, r.sleep ?? IDLE_MS));
        this.wakeUp = () => { clearTimeout(t); resolve(); };
      });
    }
  }

  /** Books being summarized, oldest start first. */
  activeBooks() {
    return this.books.list().filter((b) => b.status === 'running').map((b) => this.books.get(b.id)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  /** The next unit of a plan that can run now: waiting, its inputs done, its retry time passed. */
  nextUnit(plan, now) {
    const done = new Set(plan.units.filter((u) => u.status === 'done').map((u) => u.id));
    let soonest = null;
    for (const u of plan.units) {
      if (u.status !== 'pending' || !u.deps.every((d) => done.has(d))) continue;
      if (u.retryAt && Date.parse(u.retryAt) > now) { soonest = Math.min(soonest ?? Infinity, Date.parse(u.retryAt)); continue; }
      return { unit: u };
    }
    return { soonest };
  }

  /** One unit, or the reason for not starting one: { worked } or { sleep }. Steps of every processor never overlap. */
  step() {
    const next = this.turns.tail.then(() => this.stepOnce());
    this.turns.tail = next.catch(() => {});
    return next;
  }

  async stepOnce() {
    const now = this.now();
    if (this.breaker && now < this.breaker.until) {
      for (const b of this.activeBooks()) this.waits.set(b.id, { kind: 'server', code: this.breaker.code, until: new Date(this.breaker.until).toISOString() });
      return { sleep: this.breaker.until - now };
    }
    let soonest = null;
    for (const book of this.activeBooks()) {
      const plan = this.work.plan(book.id);
      if (!plan) continue;
      // Finished when nothing is left to run: done, or canceled when some parts were left unwritten.
      // Failed units keep the book open (they can be tried again).
      if (plan.units.every((u) => u.status === 'done' || u.status === 'canceled')) { this.finishBook(book, plan); continue; }
      const next = this.nextUnit(plan, now);
      if (!next.unit) { if (next.soonest) soonest = Math.min(soonest ?? Infinity, next.soonest); this.waits.delete(book.id); continue; }
      // A unit whose notes only go through the language check again needs no step skill.
      const composed = next.unit.fixLanguage ? {} : this.recipe(book, next.unit);
      if (composed.problem) {
        const { code, skill, ...why } = composed.problem;
        this.waits.set(book.id, { kind: 'skill', skill, step: slotOf(next.unit.kind), ...(code !== 'not_found' && { problem: { code, ...why } }) });
        continue;
      }
      const provider = this.providerFor(book.method);
      if (!provider) { this.fail(book, plan, next.unit, 'permanent', 'no_provider'); return { worked: true }; }
      const wait = await this.waitCheck(book, provider);
      if (wait) {
        this.waits.set(book.id, wait);
        return { sleep: wait.recheckMs ?? 30_000 };
      }
      this.waits.delete(book.id);
      await this.run(book, plan, next.unit, provider);
      return { worked: true };
    }
    return { sleep: soonest ? Math.min(IDLE_MS * 15, soonest - now) : IDLE_MS };
  }

  finishBook(book, plan) {
    const canceled = plan.units.some((u) => u.status === 'canceled');
    this.books.update(book.id, (b) => { b.status = canceled ? 'canceled' : 'done'; b.doneAt = new Date(this.now()).toISOString(); });
    this.waits.delete(book.id);
  }

  /** Stops the call running for a book, if any. Its unit is left as the caller set it. */
  cancel(bookId) {
    if (this.current?.book !== bookId) return;
    this.current.canceled = true;
    this.current.ctrl.abort();
  }

  /** The step skill a unit is written with, and what it uses: skills.js compose. */
  recipe(book, unit) {
    const slot = slotOf(unit.kind);
    return this.skills.compose(stepsOf(book.method)[slot], slot);
  }

  async run(book, plan, unit, provider) {
    const started = this.now();
    // Nothing kept to check (its notes were thrown away since): the unit is written instead.
    if (unit.fixLanguage && !this.work.result(book.id, unit.id)) delete unit.fixLanguage;
    const skill = unit.fixLanguage ? null : this.recipe(book, unit).recipe;
    // Gone since the step looked: the unit waits; the next step says why.
    if (!skill && !unit.fixLanguage) { unit.status = 'pending'; return; }
    try {
      await provider.check();
    } catch (e) {
      return this.failure(book, plan, unit, e, started);
    }
    // Thrown away while the check ran: the book was deleted, or its contents are being made again.
    if (this.work.plan(book.id) !== plan) return;
    unit.status = 'running';
    this.work.savePlan(book.id);
    const ctrl = new AbortController();
    const cur = { book: book.id, unit: unit.id, ctrl, canceled: false };
    this.current = cur;
    const timer = setTimeout(() => ctrl.abort(), (book.method.timeoutSec || 600) * 1000);
    try {
      if (unit.fixLanguage) await this.fixUnit(book, unit, provider, ctrl.signal);
      else await this.writeUnit(book, plan, unit, skill, provider, ctrl.signal, started);
      delete unit.retryAt;
      delete unit.fail;
      delete unit.hint;
      delete unit.fixLanguage;
      unit.status = 'done';
      this.work.savePlan(book.id);
      this.breaker = null;
    } catch (e) {
      // Canceled: the try is kept in the log; the unit stays as the cancel left it.
      // (Not when the book's plan is gone: its contents are being made again.)
      if (cur.canceled) { if (this.work.plan(book.id)) this.work.addAttempt(book.id, unit.id, { at: new Date(started).toISOString(), ok: false, kind: 'canceled', code: 'canceled', ms: this.now() - started }); }
      else this.failure(book, plan, unit, ctrl.signal.aborted && !(e instanceof ProviderError) ? new ProviderError('transient', 'timeout') : e, started);
    } finally {
      clearTimeout(timer);
      this.current = null;
    }
  }

  /** Writes a unit's notes with its step skill, then the language check; slips left after it fail the unit. */
  async writeUnit(book, plan, unit, skill, provider, signal, started) {
    const results = this.work.results(book.id, unit.deps);
    const call = buildCall({ book, pages: this.work.pages(book.id), plan, unit, skill, results, hint: unit.hint || '' });
    const base = Math.min(book.method.maxOutputTokens, skill.maxOutputTokens || Infinity);
    // Units that join summaries may take up to twice the answer limit when the context has room, so a
    // long one finishes instead of being cut off and written again from the start.
    const room = book.method.contextTokens - estimateTokens(call.system + call.user) - 512;
    const maxTokens = unit.kind === 'combine' || unit.kind === 'book' ? Math.max(base, Math.min(base * 2, room)) : base;
    const answer = await provider.call({ system: call.system, user: call.user, schema: call.schema, skill: { name: skill.name, from: skill.from, dir: skill.dir, plugin: skill.plugin, uses: skill.uses.map(({ name, from, dir }) => ({ name, from, dir })) }, maxTokens, timeoutMs: (book.method.timeoutSec || 600) * 1000, signal });
    const data = OUTPUTS[call.output].check(answer.json);
    if (!data) throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: answer.raw, model: answer.model });
    if (!inLanguage(call.output, data, book.method.language)) throw Object.assign(new ProviderError('transient', 'wrong_language'), { raw: answer.raw, model: answer.model });
    this.work.addAttempt(book.id, unit.id, { at: new Date(started).toISOString(), ok: true, model: answer.model || '', ms: this.now() - started, tokens: answer.usage || null, raw: answer.raw });
    const note = { data, title: call.titled && typeof answer.json?.title === 'string' ? answer.json.title.trim().slice(0, 300) || null : null };
    const { words, left } = await this.checkLanguage(book, unit, call.output, note, book.method.language, provider, signal);
    if (left.length) throw new ProviderError('transient', 'mixed_language', left.join(', '));
    const ms = this.now() - started;
    const { title } = note;
    const registerHash = registerHashOf(call.register);
    this.work.saveResult(book.id, unit.id, {
      title, registerHash,
      unit: unit.id, node: unit.node, kind: unit.kind, output: call.output, data, ...(words.length && { languageFixed: words }),
      method: book.method.name, connection: book.method.connection.kind, model: answer.model || book.method.model || '',
      effort: book.method.effort || '', skill: skill.name, skillFrom: skill.from, uses: skill.uses.map((u) => u.name),
      skillHash: skill.hash.skill, levelHash: skill.hash.level, stepHash: skill.hash.step, language: book.method.language,
      inputTokens: answer.usage?.input ?? null, outputTokens: answer.usage?.output ?? null, ms, at: new Date(this.now()).toISOString(), hint: unit.hint || null,
    });
    unit.skillHash = skill.hash.skill;
    unit.levelHash = skill.hash.level;
    unit.stepHash = skill.hash.step;
    unit.registerHash = registerHash;
    unit.title = title;
    unit.mixed = 0;
  }

  /**
   * Puts a done unit's notes through the language check again, as a new version of them that keeps
   * everything else of the result. Slips still left are counted on the unit (mixed), so the book page
   * offers the check again; the notes are not written again from the start for them.
   */
  async fixUnit(book, unit, provider, signal) {
    const old = this.work.result(book.id, unit.id);
    const note = { data: structuredClone(old.data), title: old.title ?? null };
    const { words, left } = await this.checkLanguage(book, unit, old.output, note, old.language || book.method.language, provider, signal);
    if (words.length) {
      this.work.saveResult(book.id, unit.id, { ...old, data: note.data, title: note.title, languageFixed: [...new Set([...(old.languageFixed || []), ...words])], at: new Date(this.now()).toISOString() });
      unit.title = note.title;
    }
    unit.mixed = left.length;
  }

  /**
   * The language check (language.js) on a unit's notes, note: { data, title }. Passages with words in a
   * script the language doesn't use are written again in place, up to FIX_ROUNDS calls, each kept in the
   * attempt log as step 'language'. Returns the words put into the language, and the passages still left.
   */
  async checkLanguage(book, unit, output, note, language, provider, signal) {
    let bookText = null;
    const find = () => findStray(output, note, language, () => (bookText ??= bookTextOf(this.work.pages(book.id))));
    const seen = new Set();
    for (let round = 0; ; round++) {
      const found = find();
      const left = [...new Set(found.flatMap((f) => f.words))];
      // The words put into the language: those found on the way and no longer there.
      if (!found.length || round === FIX_ROUNDS) return { words: [...seen].filter((w) => !left.includes(w)), left };
      left.forEach((w) => seen.add(w));
      const started = this.now();
      const call = fixCall(found, language);
      const size = found.reduce((n, f) => n + estimateTokens(f.passage.text), 0);
      const answer = await provider.call({ ...call, skill: null, maxTokens: Math.min(book.method.maxOutputTokens, size * 2 + 256), timeoutMs: (book.method.timeoutSec || 600) * 1000, signal });
      const items = Array.isArray(answer.json?.items) && answer.json.items.length === found.length ? answer.json.items : null;
      const log = { at: new Date(started).toISOString(), step: 'language', model: answer.model || '', ms: this.now() - started, tokens: answer.usage || null, raw: answer.raw };
      if (!items) { this.work.addAttempt(book.id, unit.id, { ...log, ok: false, kind: 'transient', code: 'bad_output' }); continue; }
      found.forEach((f, i) => {
        const v = typeof items[i] === 'string' ? items[i].trim() : '';
        // An answer much shorter than the passage has dropped some of it: the passage stays for the next round.
        if (v.length < f.passage.text.length * 0.5) return;
        f.passage.put(v);
      });
      this.work.addAttempt(book.id, unit.id, { ...log, ok: true, message: left.join(', ') });
    }
  }

  failure(book, plan, unit, e, started) {
    const err = e instanceof ProviderError ? e : new ProviderError('transient', 'error', e?.message || String(e));
    if (!(e instanceof ProviderError)) this.log.error(e);
    this.work.addAttempt(book.id, unit.id, {
      at: new Date(started).toISOString(), ok: false, kind: err.kind, code: err.code, message: String(err.message).slice(0, 500),
      ...(e?.model && { model: e.model }), ...(e?.raw && { raw: e.raw }), ms: this.now() - started,
    });
    if (err.kind === 'infra') {
      unit.status = 'pending';
      this.work.savePlan(book.id);
      return this.trip(err.code);
    }
    return this.fail(book, plan, unit, err.kind, err.code);
  }

  fail(book, plan, unit, kind, code) {
    if (kind === 'transient' && unit.tries + 1 < MAX_TRIES) {
      unit.tries += 1;
      unit.status = 'pending';
      const delay = RETRY_DELAYS[unit.tries - 1] * (1 + JITTER * (2 * this.rand() - 1));
      unit.retryAt = new Date(this.now() + delay).toISOString();
      unit.fail = code;
    } else {
      if (kind === 'transient') unit.tries += 1;
      unit.status = 'failed';
      unit.fail = code;
      delete unit.retryAt;
    }
    this.work.savePlan(book.id);
  }

  trip(code) {
    const now = this.now();
    const wait = this.breaker ? Math.min(this.breaker.wait * 2, BREAKER_MAX) : BREAKER_FIRST;
    this.breaker = { since: this.breaker?.since ?? now, until: now + wait, wait, code };
    this.log.warn(`The model is not available (${code}); next try in ${Math.round(wait / 1000)} s`);
  }
}
