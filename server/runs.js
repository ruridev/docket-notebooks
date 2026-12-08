// Starting, pausing and resuming a book's summary, trying failed parts again, and where each book
// and each part of its contents stands.
import { buildPlan, inputBudget } from './plan.js';
import { estimateTokens } from './tokens.js';
import { detectLanguage } from './methods.js';
import { LEVELS } from './skills.js';

const MIN_BUDGET = 500;

export class Runs {
  /** books, work, skills, processor: the app's; methods(): the summary methods. */
  constructor({ books, work, skills, processor, methods }) {
    Object.assign(this, { books, work, skills, processor, methods });
  }

  /** Where a book stands, in one word: draft, unreadable, queued, running, memory_wait, server_wait, paused, has_failures, done. */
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

  /** Each part's state: done, running, failed, partial (some of its units done) or pending. */
  nodeStates(plan) {
    if (!plan) return {};
    const byNode = new Map();
    for (const u of plan.units) if (u.node) (byNode.get(u.node) || byNode.set(u.node, []).get(u.node)).push(u);
    const out = {};
    for (const [node, units] of byNode) {
      const fin = units.find((u) => u.id === plan.final[node]);
      out[node] = fin?.status === 'done' ? 'done'
        : units.some((u) => u.status === 'failed') ? 'failed'
          : units.some((u) => u.status === 'running') ? 'running'
            : units.some((u) => u.status === 'done') ? 'partial' : 'pending';
    }
    if (plan.bookUnit) out.book = plan.units.find((u) => u.id === plan.bookUnit).status === 'done' ? 'done' : 'pending';
    return out;
  }

  /** The list row and the book page get these on top of the book's own fields. */
  describe(book) {
    const plan = this.work.plan(book.id);
    return { state: this.state(book, plan), progress: this.progress(plan) };
  }

  /** The book page also gets each part's state and, while the next unit waits, why. */
  details(book) {
    const plan = this.work.plan(book.id);
    return { nodes: this.nodeStates(plan), wait: this.processor.waits.get(book.id) || null };
  }

  start(id, methodId) {
    const book = this.books.get(id);
    if (!book) return { status: 404, body: { error: 'not_found' } };
    if (book.status !== 'draft') return { status: 409, body: { error: 'started' } };
    const method = this.methods().find((m) => m.id === methodId);
    if (!method) return { status: 400, body: { error: 'method' } };
    const skill = this.skills.get(method.skill);
    if (!skill) return { status: 400, body: { error: 'skill' } };
    const pages = this.work.pages(id);
    const promptTokens = estimateTokens(skill.system) + Math.max(...LEVELS.map((l) => estimateTokens(skill.prompts[l]))) + 200;
    const answerTokens = Math.min(method.maxOutputTokens, skill.maxOutputTokens || Infinity);
    const budget = inputBudget({ contextTokens: method.contextTokens, maxOutputTokens: answerTokens, promptTokens });
    if (budget < MIN_BUDGET) return { status: 400, body: { error: 'context_small' } };
    const plan = buildPlan(book, pages, { budget, answerTokens });
    if (!plan.bookUnit) return { status: 400, body: { error: 'empty' } };
    const snapshot = {
      id: method.id, name: method.name, connection: method.connection, model: method.model, effort: method.effort,
      skill: skill.name, skillVersion: skill.version,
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
    const plan = this.work.plan(id);
    if (!plan) return { status: 404, body: { error: 'not_found' } };
    const units = plan.units.filter((u) => u.status === 'failed' && (node === 'book' ? u.node === null : u.node === node));
    if (!units.length) return { status: 409, body: { error: 'nothing' } };
    for (const u of units) { u.status = 'pending'; u.tries = 0; delete u.fail; delete u.retryAt; }
    this.work.savePlan(id);
    this.processor.wake();
    return { status: 200, body: { ok: true } };
  }

  async route(req, pathname, body) {
    if (pathname === '/api/methods' && req.method === 'GET') {
      return { status: 200, body: { methods: this.methods().map(({ id, name, description }) => ({ id, name, description })) } };
    }
    const m = pathname.match(/^\/api\/books\/([^/]+)\/(start|pause|resume)$/);
    if (m && req.method === 'POST') {
      if (m[2] === 'start') return this.start(m[1], (await body())?.method);
      return this.setPaused(m[1], m[2] === 'pause');
    }
    const r = pathname.match(/^\/api\/books\/([^/]+)\/nodes\/([\w]+)\/retry$/);
    if (r && req.method === 'POST') return this.retry(r[1], r[2]);
    return null;
  }
}
