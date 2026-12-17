// Starting, pausing and resuming a book's summary, trying failed parts again, and where each book
// and each part of its contents stands.
import { buildPlan, inputBudget } from './plan.js';
import { estimateTokens } from './tokens.js';
import { detectLanguage } from './methods.js';
import { registerHashOf } from './processor.js';
import { hashesFromVersions } from './legacy.js';
import { SLOTS, SLOT_NAMES, stepsOf } from './layers.js';
import { usesText } from './prompt.js';
import { bookTextOf, findStray } from './language.js';

const MIN_BUDGET = 500;

export class Runs {
  /** books, work, skills, processor: the app's; methods(): the summary methods. */
  constructor({ books, work, skills, processor, methods }) {
    Object.assign(this, { books, work, skills, processor, methods });
  }

  /** Where a book stands, in one word: draft, unreadable, queued, running, memory_wait, server_wait, paused, has_failures, done, canceled. */
  state(book, plan = this.work.plan(book.id)) {
    if (book.status !== 'running') return book.status;
    const wait = this.processor.waits.get(book.id);
    if (wait) return wait.kind === 'memory' ? 'memory_wait' : 'server_wait';
    if (plan?.units.some((u) => u.status === 'failed')) return 'has_failures';
    const first = this.processor.activeBooks().find((b) => this.work.plan(b.id)?.units.some((u) => u.status === 'pending' || u.status === 'running'));
    return first?.id === book.id ? 'running' : 'queued';
  }

  progress(plan) {
    return plan ? { done: plan.units.filter((u) => u.status === 'done').length, total: plan.units.length } : null;
  }

  /** The units of a part ('book' for the whole book: the units with no part). */
  unitsOf(plan, node) {
    return plan.units.filter((u) => (node === 'book' ? u.node === null : u.node === node));
  }

  /** The unit whose result is the part's summary. */
  finalUnit(plan, node) {
    const id = node === 'book' ? plan.bookUnit : plan.final[node];
    return plan.units.find((u) => u.id === id) || null;
  }

  /**
   * The hashes of the skill a done unit was written with, read from its result when the unit doesn't
   * keep them yet. Notes from numbered skill versions get theirs from server/legacy.js.
   */
  hashesOf(book, unit) {
    if (unit.skillHash === undefined || unit.levelHash === undefined || unit.registerHash === undefined || unit.stepHash === undefined) {
      const r = this.work.result(book.id, unit.id);
      const legacy = r && r.skillHash === undefined ? hashesFromVersions(book.method?.skill, unit.kind, r.skillVersion, r.levelVersion) : {};
      unit.skillHash = r?.skillHash ?? legacy.skillHash ?? null;
      unit.levelHash = r?.levelHash ?? legacy.levelHash ?? null;
      unit.registerHash = r?.registerHash ?? null;
      unit.stepHash = r?.stepHash ?? null;
      delete unit.skillVersion;
      delete unit.levelVersion;
    }
    return unit;
  }

  /**
   * What a unit is compared with, for each kind of unit: the hashes of its step skill now (skills.js compose)
   * and the register text it would get now; null for a kind whose step skill can't be used now.
   */
  currentOf(book) {
    if (!book.method) return {};
    const steps = stepsOf(book.method);
    return Object.fromEntries(SLOT_NAMES.map((slot) => {
      const r = this.skills.compose(steps[slot], slot).recipe;
      return [SLOTS[slot].level, r ? { ...r.hash, register: registerHashOf(r.register ? r.register[book.method.language] || r.register.default || '' : '') } : null];
    }));
  }

  /**
   * Written with other instructions than its step skill has now: what the skills it uses say, the step's
   * prompt.md (the level file, for a skill from before the layers), the step's own SKILL.md, or the register
   * text. Notes written before the step's SKILL.md or the register text was kept count by the rest only.
   */
  isOld(book, unit, current = this.currentOf(book)) {
    const c = current[unit.kind];
    if (!c) return false;
    const h = this.hashesOf(book, unit);
    if (h.skillHash === null) return false;
    return h.skillHash !== c.skill || h.levelHash !== c.level
      || (h.registerHash != null && h.registerHash !== c.register)
      || (h.stepHash != null && c.step != null && h.stepHash !== c.step);
  }

  /**
   * Each part's state: done, old (done with an earlier version of the skill), running, failed, partial
   * (some of its units done) or pending. A part being written again keeps its summary until the new one is in.
   */
  nodeStates(book, plan = this.work.plan(book.id)) {
    if (!plan) return {};
    const current = this.currentOf(book);
    const out = {};
    const nodes = new Set([...plan.units.map((u) => u.node).filter(Boolean), ...(plan.bookUnit ? ['book'] : [])]);
    for (const node of nodes) {
      const units = this.unitsOf(plan, node);
      const fin = this.finalUnit(plan, node);
      out[node] = units.some((u) => u.status === 'failed') ? 'failed'
        : units.some((u) => u.status === 'running') ? 'running'
          : fin?.status === 'done' ? (this.isOld(book, fin, current) ? 'old' : 'done')
            : units.some((u) => u.status === 'canceled') ? 'canceled'
              : units.some((u) => u.status === 'done') ? 'partial' : 'pending';
    }
    return out;
  }

  /**
   * For each part that can't finish because something it is made from failed: the parts that failed
   * ('book' for a failed unit of the book summary). Parts that failed themselves are not listed.
   */
  blockedBy(plan) {
    const byId = new Map(plan.units.map((u) => [u.id, u]));
    const failedBelow = new Map(); // unit id -> Set of failed part ids under it
    const below = (u) => {
      if (failedBelow.has(u.id)) return failedBelow.get(u.id);
      const set = new Set();
      failedBelow.set(u.id, set);
      for (const d of u.deps) {
        const dep = byId.get(d);
        if (!dep) continue;
        if (dep.status === 'failed') set.add(dep.node || 'book');
        for (const x of below(dep)) set.add(x);
      }
      return set;
    };
    const out = {};
    const nodes = new Set([...plan.units.map((u) => u.node).filter(Boolean), ...(plan.bookUnit ? ['book'] : [])]);
    for (const node of nodes) {
      const units = this.unitsOf(plan, node);
      if (units.some((u) => u.status === 'failed')) continue;
      const set = new Set();
      for (const u of units) if (u.status !== 'done') for (const x of below(u)) if (x !== node) set.add(x);
      if (set.size) out[node] = [...set];
    }
    return out;
  }

  /** The parts' titles in the output language, from their summaries, where there are any. */
  titles(book, plan) {
    const out = {};
    for (const [node, id] of Object.entries(plan.final)) {
      const u = plan.units.find((x) => x.id === id);
      if (u?.status !== 'done' && !u?.title) continue;
      if (u.title === undefined) u.title = this.work.result(book.id, id)?.title ?? null;
      if (u.title) out[node] = u.title;
    }
    return out;
  }

  /** A part's summary for the reading page: the latest result, whether the skill has changed since, and whether it is being written again. */
  node(id, node) {
    const book = this.books.get(id);
    const plan = this.work.plan(id);
    if (!book || !plan) return { status: 404, body: { error: 'not_found' } };
    const fin = this.finalUnit(plan, node);
    if (!fin) return { status: 404, body: { error: 'not_found' } };
    const r = this.work.result(id, fin.id);
    const writing = this.unitsOf(plan, node).some((u) => u.status !== 'done');
    return { status: 200, body: {
      result: r && { title: r.title || null, kind: r.kind, output: r.output, data: r.data, method: r.method, model: r.model, effort: r.effort, skill: r.skill,
        language: r.language, at: r.at, ms: r.ms, inputTokens: r.inputTokens, outputTokens: r.outputTokens, rev: r.rev, hint: r.hint },
      old: fin.status === 'done' && this.isOld(book, fin),
      writing,
    } };
  }

  /** Every try of a part's units, newest first, raw answers included. */
  attempts(id, node) {
    const plan = this.work.plan(id);
    if (!plan) return { status: 404, body: { error: 'not_found' } };
    const units = this.unitsOf(plan, node);
    if (!units.length) return { status: 404, body: { error: 'not_found' } };
    return { status: 200, body: { units: units.map((u) => ({ id: u.id, kind: u.kind, part: u.part || null, group: Boolean(u.group), status: u.status, attempts: this.work.attempts(id, u.id).reverse() })) } };
  }

  /**
   * Writes a part again from the book's text with the same summary method: every unit of the part, the
   * reason going in as a hint. The summary on show stays until the new one is in; the parts above it are
   * not written again.
   */
  resummarize(id, node, reason) {
    const book = this.books.get(id);
    const plan = this.work.plan(id);
    if (!book || !plan) return { status: 404, body: { error: 'not_found' } };
    const units = this.unitsOf(plan, node);
    if (!units.length) return { status: 404, body: { error: 'not_found' } };
    if (units.some((u) => u.status === 'running')) return { status: 409, body: { error: 'running' } };
    const hint = typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
    for (const u of units) {
      u.status = 'pending';
      u.tries = 0;
      delete u.fail;
      delete u.retryAt;
      if (hint && u.kind !== 'chunk') u.hint = hint; else delete u.hint;
      delete u.fixLanguage;
    }
    this.work.savePlan(id);
    if (book.status === 'done' || book.status === 'canceled') this.books.update(id, (b) => { b.status = 'running'; delete b.doneAt; });
    this.processor.wake();
    return { status: 200, body: { ok: true } };
  }

  /** The list row and the book page get these on top of the book's own fields. */
  describe(summary) {
    // The list passes a book's summary fields; the method needed to compare versions is in book.json.
    const book = summary.method ? summary : this.books.get(summary.id) || summary;
    const plan = this.work.plan(book.id);
    return {
      state: this.state(book, plan),
      progress: this.progress(plan),
      // Some part was written with an earlier skill version and can be summarized again.
      hasOld: Boolean(plan && book.method && this.oldUnits(book, plan).length),
      // The book's title in the summary's language, from the book summary, when it differs from the original.
      localTitle: plan ? this.bookTitle(book, plan) : null,
    };
  }

  bookTitle(book, plan) {
    const u = this.finalUnit(plan, 'book');
    if (!u || (u.status !== 'done' && !u.title)) return null;
    if (u.title === undefined) u.title = this.work.result(book.id, u.id)?.title ?? null;
    return u.title && u.title !== book.title ? u.title : null;
  }

  /** The book page also gets each part's state and, while the next unit waits, why. */
  details(book) {
    const plan = this.work.plan(book.id);
    return {
      nodes: this.nodeStates(book, plan),
      titles: plan ? this.titles(book, plan) : {},
      blockedBy: plan ? this.blockedBy(plan) : {},
      wait: this.processor.waits.get(book.id) || null,
      // How many failed units "try all failed parts again" would put back; 0 hides it.
      failedUnits: plan ? plan.units.filter((u) => u.status === 'failed').length : 0,
      // How many units "write the old parts again" would run; 0 hides it.
      oldUnits: plan && book.method ? this.oldUnits(book, plan).length : 0,
      // How many units "fix words in other languages" would check again; 0 hides it.
      mixedUnits: plan && book.method ? this.mixedUnits(book, plan).length : 0,
    };
  }

  start(id, methodId) {
    const book = this.books.get(id);
    if (!book) return { status: 404, body: { error: 'not_found' } };
    if (book.status !== 'draft') return { status: 409, body: { error: 'started' } };
    const method = this.methods().find((m) => m.id === methodId);
    if (!method) return { status: 400, body: { error: 'method' } };
    const steps = stepsOf(method);
    const recipes = [];
    for (const slot of SLOT_NAMES) {
      const r = this.skills.compose(steps[slot], slot);
      if (r.problem) return { status: 400, body: { error: 'skill', step: slot, problem: r.problem } };
      recipes.push(r.recipe);
    }
    const pages = this.work.pages(id);
    const promptTokens = Math.max(...recipes.map((r) => estimateTokens(r.system) + estimateTokens(usesText(r.uses)) + estimateTokens(r.prompt))) + 200;
    const answerTokens = Math.min(method.maxOutputTokens, ...recipes.map((r) => r.maxOutputTokens || Infinity));
    const budget = inputBudget({ contextTokens: method.contextTokens, maxOutputTokens: answerTokens, promptTokens });
    if (budget < MIN_BUDGET) return { status: 400, body: { error: 'context_small' } };
    const plan = buildPlan(book, pages, { budget, answerTokens });
    if (!plan.bookUnit) return { status: 400, body: { error: 'empty' } };
    const snapshot = {
      id: method.id, name: method.name, connection: method.connection, model: method.model, effort: method.effort,
      steps,
      language: method.language === 'auto' ? detectLanguage(pages) : method.language,
      contextTokens: method.contextTokens, maxOutputTokens: answerTokens, timeoutSec: method.timeoutSec,
    };
    this.work.setPlan(id, { createdAt: new Date().toISOString(), budget, answerTokens, ...plan });
    this.books.update(id, (b) => { b.method = snapshot; b.status = 'running'; b.startedAt = new Date().toISOString(); });
    this.processor.wake();
    return { status: 200, body: { ok: true } };
  }

  setPaused(id, paused) {
    const book = this.books.get(id);
    if (!book) return { status: 404, body: { error: 'not_found' } };
    if (book.status !== (paused ? 'running' : 'paused')) return { status: 409, body: { error: 'state' } };
    this.books.update(id, (b) => { b.status = paused ? 'paused' : 'running'; });
    if (paused) this.processor.waits.delete(id);
    else this.processor.wake();
    return { status: 200, body: { ok: true } };
  }

  /** Puts a part's failed units back in line, with their tries reset. */
  retry(id, node) {
    return this.requeueFailed(id, (u) => (node === 'book' ? u.node === null : u.node === node));
  }

  /** Puts every failed unit of a book back in line at once; count says how many. */
  retryFailed(id) {
    return this.requeueFailed(id, () => true);
  }

  requeueFailed(id, pick) {
    const plan = this.work.plan(id);
    if (!plan) return { status: 404, body: { error: 'not_found' } };
    const units = plan.units.filter((u) => u.status === 'failed' && pick(u));
    if (!units.length) return { status: 409, body: { error: 'nothing' } };
    for (const u of units) { u.status = 'pending'; u.tries = 0; delete u.fail; delete u.retryAt; }
    this.work.savePlan(id);
    this.processor.wake();
    return { status: 200, body: { ok: true, count: units.length } };
  }

  /**
   * The units to write again so that no summary is left from an earlier skill version: every done unit
   * written with an older version, and every unit that reads from one of those (the parts above, up to the
   * book summary). Running them in their usual order writes the parts first and the book summary last.
   */
  oldUnits(book, plan) {
    const current = this.currentOf(book);
    if (!current) return [];
    const again = new Set(plan.units.filter((u) => u.status === 'done' && this.isOld(book, u, current)).map((u) => u.id));
    let grew = again.size > 0;
    while (grew) {
      grew = false;
      for (const u of plan.units) if (!again.has(u.id) && u.deps.some((d) => again.has(d))) { again.add(u.id); grew = true; }
    }
    return plan.units.filter((u) => again.has(u.id));
  }

  /**
   * Done units whose notes have words in a script their language doesn't use (language.js). Counted once
   * for each result and kept on the unit as mixed (the processor sets it for the notes it writes).
   */
  mixedUnits(book, plan) {
    let bookText = null;
    let changed = false;
    for (const u of plan.units) {
      if (u.status !== 'done' || u.mixed !== undefined) continue;
      const r = this.work.result(book.id, u.id);
      u.mixed = r ? findStray(r.output, { data: r.data, title: r.title ?? null }, r.language || book.method.language, () => (bookText ??= bookTextOf(this.work.pages(book.id)))).length : 0;
      changed = true;
    }
    if (changed) this.work.savePlan(book.id);
    return plan.units.filter((u) => u.status === 'done' && u.mixed > 0);
  }

  /**
   * Puts every unit with words in other languages through the language check again (see mixedUnits): only
   * those passages are written again; the notes are not summarized again and the parts above are left.
   */
  fixLanguage(id) {
    const book = this.books.get(id);
    const plan = this.work.plan(id);
    if (!book || !plan) return { status: 404, body: { error: 'not_found' } };
    const units = this.mixedUnits(book, plan);
    if (!units.length) return { status: 409, body: { error: 'nothing' } };
    for (const u of units) { u.status = 'pending'; u.fixLanguage = true; u.tries = 0; delete u.fail; delete u.retryAt; }
    this.work.savePlan(id);
    if (book.status === 'done' || book.status === 'canceled') this.books.update(id, (b) => { b.status = 'running'; delete b.doneAt; });
    this.processor.wake();
    return { status: 200, body: { units: units.length } };
  }

  /** Writes again every part made with an earlier skill version, bottom up (see oldUnits). */
  resummarizeOld(id) {
    const book = this.books.get(id);
    const plan = this.work.plan(id);
    if (!book || !plan) return { status: 404, body: { error: 'not_found' } };
    const units = this.oldUnits(book, plan);
    if (!units.length) return { status: 409, body: { error: 'nothing' } };
    if (units.some((u) => u.status === 'running')) return { status: 409, body: { error: 'running' } };
    for (const u of units) { u.status = 'pending'; u.tries = 0; delete u.fail; delete u.retryAt; delete u.hint; delete u.fixLanguage; }
    this.work.savePlan(id);
    if (book.status === 'done' || book.status === 'canceled') this.books.update(id, (b) => { b.status = 'running'; delete b.doneAt; });
    this.processor.wake();
    return { status: 200, body: { units: units.length } };
  }

  /**
   * Cancels a book's summary for good: the running call is stopped, every part that had a summary keeps
   * it, and units that never ran are left canceled. There is no resuming; writing a part again still works.
   */
  cancel(id) {
    const book = this.books.get(id);
    const plan = this.work.plan(id);
    if (!book || !plan) return { status: 404, body: { error: 'not_found' } };
    if (!['running', 'paused'].includes(book.status)) return { status: 409, body: { error: 'state' } };
    for (const u of plan.units) {
      if (u.status !== 'pending' && u.status !== 'running' && u.status !== 'failed') continue;
      const had = this.work.result(id, u.id);
      u.status = had ? 'done' : 'canceled';
      // Its hashes are read again from the result it keeps.
      if (had) { delete u.skillHash; delete u.levelHash; delete u.registerHash; delete u.stepHash; }
      delete u.retryAt; delete u.fail; delete u.hint; delete u.fixLanguage;
    }
    this.work.savePlan(id);
    this.processor.cancel(id);
    this.processor.waits.delete(id);
    const left = plan.units.some((u) => u.status === 'canceled');
    this.books.update(id, (b) => { b.status = left ? 'canceled' : 'done'; b.doneAt = new Date().toISOString(); });
    return { status: 200, body: { ok: true } };
  }

  /**
   * Makes the contents again. A book already started goes back to before the start first: the running
   * call is stopped and its plan, summaries and attempts are thrown away.
   */
  async remakeContents(id) {
    const book = this.books.get(id);
    if (!book || book.status === 'unreadable') return { status: 404, body: { error: 'not_found' } };
    if (book.status !== 'draft') {
      this.books.update(id, (b) => { b.status = 'draft'; delete b.method; delete b.startedAt; delete b.doneAt; });
      this.processor.cancel(id);
      this.processor.waits.delete(id);
      this.work.dropPlan(id);
    }
    const r = await this.books.rebuildContents(id);
    if (r.error) return { status: 404, body: r };
    return { status: 200, body: { ok: true, same: r.same } };
  }

  /** Deletes a book: its running call is stopped, and its text, contents and summaries are removed. */
  remove(id) {
    if (!this.books.get(id)) return { status: 404, body: { error: 'not_found' } };
    this.processor.cancel(id);
    this.processor.waits.delete(id);
    this.work.dropPlan(id);
    this.books.remove(id);
    return { status: 200, body: { ok: true } };
  }

  async route(req, pathname, body) {
    const d = pathname.match(/^\/api\/books\/([^/]+)$/);
    if (d && req.method === 'DELETE') return this.remove(d[1]);
    const t = pathname.match(/^\/api\/books\/([^/]+)\/contents$/);
    if (t && req.method === 'POST') return this.remakeContents(t[1]);
    const c = pathname.match(/^\/api\/books\/([^/]+)\/cancel$/);
    if (c && req.method === 'POST') return this.cancel(c[1]);
    const f = pathname.match(/^\/api\/books\/([^/]+)\/retry-failed$/);
    if (f && req.method === 'POST') return this.retryFailed(f[1]);
    const x = pathname.match(/^\/api\/books\/([^/]+)\/fix-language$/);
    if (x && req.method === 'POST') return this.fixLanguage(x[1]);
    const o = pathname.match(/^\/api\/books\/([^/]+)\/resummarize-old$/);
    if (o && req.method === 'POST') return this.resummarizeOld(o[1]);
    if (pathname === '/api/methods' && req.method === 'GET') {
      return { status: 200, body: { methods: this.methods().map(({ id, name, description }) => ({ id, name, description })) } };
    }
    const m = pathname.match(/^\/api\/books\/([^/]+)\/(start|pause|resume)$/);
    if (m && req.method === 'POST') {
      if (m[2] === 'start') return this.start(m[1], (await body())?.method);
      return this.setPaused(m[1], m[2] === 'pause');
    }
    const r = pathname.match(/^\/api\/books\/([^/]+)\/nodes\/(\w+)(?:\/(retry|resummarize|attempts))?$/);
    if (r && !r[3] && req.method === 'GET') return this.node(r[1], r[2]);
    if (r?.[3] === 'attempts' && req.method === 'GET') return this.attempts(r[1], r[2]);
    if (r?.[3] === 'retry' && req.method === 'POST') return this.retry(r[1], r[2]);
    if (r?.[3] === 'resummarize' && req.method === 'POST') return this.resummarize(r[1], r[2], (await body())?.reason);
    return null;
  }
}
