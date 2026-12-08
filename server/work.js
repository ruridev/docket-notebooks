// What a book's summarizing has made so far, next to book.json in data/books/<id>/:
//   plan.json                the units and where each one stands
//   results/<unit>.json      the latest result of a unit; earlier ones are kept as <unit>.<rev>.json
//   attempts/<unit>.jsonl    every try: when, what came back (the raw answer too) or what went wrong
// Plans are kept in memory once read, so the processor and the API change the same objects.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.js';

const MAX_RAW = 200_000; // characters of a raw answer kept in the attempt log

export class Work {
  constructor(dir) {
    this.dir = dir;
    this.plans = new Map();
    this.pagesCache = { id: null, pages: null };
  }

  file(id, ...rest) { return path.join(this.dir, id, ...rest); }

  plan(id) {
    if (!this.plans.has(id)) {
      const p = readJson(this.file(id, 'plan.json'), null);
      if (!p) return null;
      this.plans.set(id, p);
    }
    return this.plans.get(id);
  }

  setPlan(id, plan) { this.plans.set(id, plan); this.savePlan(id); }

  savePlan(id) { writeJson(this.file(id, 'plan.json'), this.plans.get(id)); }

  dropPlan(id) {
    this.plans.delete(id);
    for (const f of ['plan.json', 'results', 'attempts']) fs.rmSync(this.file(id, f), { recursive: true, force: true });
  }

  pages(id) {
    if (this.pagesCache.id !== id) this.pagesCache = { id, pages: readJson(this.file(id, 'text', 'pages.json'), []) };
    return this.pagesCache.pages;
  }

  result(id, unit) { return readJson(this.file(id, 'results', `${unit}.json`), null); }

  results(id, unitIds) { return Object.fromEntries(unitIds.map((u) => [u, this.result(id, u)])); }

  saveResult(id, unit, result) {
    const file = this.file(id, 'results', `${unit}.json`);
    const old = readJson(file, null);
    if (old) writeJson(this.file(id, 'results', `${unit}.${old.rev}.json`), old);
    const saved = { ...result, rev: (old?.rev || 0) + 1 };
    writeJson(file, saved);
    return saved;
  }

  addAttempt(id, unit, entry) {
    const dir = this.file(id, 'attempts');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const e = { ...entry, ...(typeof entry.raw === 'string' && { raw: entry.raw.slice(0, MAX_RAW) }) };
    fs.appendFileSync(path.join(dir, `${unit}.jsonl`), JSON.stringify(e) + '\n', { mode: 0o600 });
  }

  attempts(id, unit) {
    try {
      return fs.readFileSync(this.file(id, 'attempts', `${unit}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  /** After a restart, units that were being worked on go back to waiting, with their tries unchanged. */
  recover(ids) {
    for (const id of ids) {
      const plan = this.plan(id);
      if (!plan) continue;
      let changed = false;
      for (const u of plan.units) if (u.status === 'running') { u.status = 'pending'; changed = true; }
      if (changed) this.savePlan(id);
    }
  }
}
