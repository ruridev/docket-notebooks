// The registered books, in data/books/<id>/:
//   book.json         what the file was (path, size, sha256), its title, table of contents and status
//   text/pages.json   the text read from the file once; everything later works from this copy
//   text/marks.json   the file's own outline (PDF bookmarks, Markdown headings), to make the contents again
// The book file itself is never copied or changed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { extractFile, KINDS } from './extract.js';
import { buildToc, looksScanned } from './toc.js';
import { outlineFromHeadings } from './headings.js';

const ID = /^[0-9a-f]{12}$/;

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

const inside = (file, root) => file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** What the book list and the book page show; the text stays on disk. */
const summary = (b) => ({ id: b.id, title: b.title, status: b.status, addedAt: b.addedAt });

export class Books {
  /** dir: data/books. roots: folders a book file may be in. extract: options for server/extract.js. */
  constructor(dir, { roots, extract = {} } = {}) {
    this.dir = dir;
    this.roots = roots.map((r) => { try { return fs.realpathSync(r); } catch { return path.resolve(r); } });
    this.extractOpts = extract;
    this.adding = new Set();
    // Set by the app: reads a PDF's contents page with the chosen model (server/tocreader.js).
    this.readToc = async () => null;
    // Set by the app: what the list and the book page show about the summary (server/runs.js).
    this.describe = () => ({});
    this.details = () => ({});
  }

  file(id, ...rest) { return path.join(this.dir, id, ...rest); }

  get(id) {
    if (!ID.test(String(id))) return null;
    return readJson(this.file(id, 'book.json'), null);
  }

  list() {
    let ids = [];
    try { ids = fs.readdirSync(this.dir).filter((d) => ID.test(d)); } catch { /* none yet */ }
    return ids.map((id) => this.get(id)).filter(Boolean).sort((a, b) => a.addedAt.localeCompare(b.addedAt)).map(summary);
  }

  /** Changes a book with fn(book) and saves it. Returns the book, or null when there is none. */
  update(id, fn) {
    const b = this.get(id);
    if (!b) return null;
    fn(b);
    writeJson(this.file(id, 'book.json'), b);
    return b;
  }

  /** Checks a path typed by the user: { file } (the real path) or { error }. */
  checkPath(input) {
    const raw = String(input ?? '').trim().replace(/^"(.*)"$/, '$1');
    if (!raw || raw.length > 4096 || !path.isAbsolute(raw)) return { error: 'path' };
    let real;
    try { real = fs.realpathSync(raw); } catch { return { error: 'missing' }; }
    let st;
    try { st = fs.statSync(real); } catch { return { error: 'missing' }; }
    if (!st.isFile()) return { error: 'missing' };
    if (!KINDS[path.extname(real).toLowerCase()]) return { error: 'type' };
    if (!this.roots.some((r) => inside(real, r))) return { error: 'outside' };
    return { file: real, size: st.size, mtime: st.mtime.toISOString() };
  }

  /** Registers a file: reads its text once and makes the table of contents. { book } or { error }. */
  async add(input) {
    const checked = this.checkPath(input);
    if (checked.error) return checked;
    const { file, size, mtime } = checked;
    const hash = await sha256(file);
    const found = this.list().map((b) => this.get(b.id)).find((b) => b.file.sha256 === hash);
    if (found) return { book: summary(found), existing: true };
    if (this.adding.has(hash)) return { error: 'busy' };
    this.adding.add(hash);
    try {
      const doc = await extractFile(file, this.extractOpts);
      if (!doc.ok) return { error: doc.error };
      const id = crypto.randomBytes(6).toString('hex');
      const scanned = looksScanned(doc.pages);
      const marks = { kind: doc.kind, outline: doc.outline };
      const book = {
        id,
        title: doc.title || path.basename(file, path.extname(file)),
        file: { path: file, size, sha256: hash, mtime },
        kind: doc.kind,
        pages: doc.pages.length,
        addedAt: new Date().toISOString(),
        status: scanned ? 'unreadable' : 'draft',
        toc: scanned ? null : await this.contents(marks, doc.pages),
      };
      writeJson(this.file(id, 'text', 'pages.json'), doc.pages);
      writeJson(this.file(id, 'text', 'marks.json'), marks);
      writeJson(this.file(id, 'book.json'), book);
      return { book: summary(book) };
    } finally {
      this.adding.delete(hash);
    }
  }

  /**
   * The contents from the file's own outline; for a PDF without bookmarks, from its contents page and
   * headings (server/headings.js) before falling back to groups of pages.
   */
  async contents(marks, pages) {
    const doc = { kind: marks.kind, pages, outline: marks.outline || [] };
    if (doc.kind === 'pdf' && !doc.outline.length) {
      const found = outlineFromHeadings(pages, await this.readToc(pages));
      if (found) { doc.outline = found.outline; doc.outlineSource = found.source; }
    }
    return buildToc(doc);
  }

  /**
   * Makes a book's contents again from its saved text, with the current rules and the model chosen for
   * contents reading. The file's own outline comes from text/marks.json, or, for books added before it
   * was kept, from the file when it is still there unchanged. same: whether they came out as before.
   */
  async rebuildContents(id) {
    const b = this.get(id);
    if (!b || b.status === 'unreadable') return { error: 'not_found' };
    let marks = readJson(this.file(id, 'text', 'marks.json'), null);
    if (!marks) {
      marks = { kind: b.kind, outline: [] };
      const ok = fs.existsSync(b.file.path) && (await sha256(b.file.path).catch(() => null)) === b.file.sha256;
      if (ok) {
        const doc = await extractFile(b.file.path, this.extractOpts);
        if (doc.ok) marks = { kind: doc.kind, outline: doc.outline };
      }
      writeJson(this.file(id, 'text', 'marks.json'), marks);
    }
    const toc = await this.contents(marks, readJson(this.file(id, 'text', 'pages.json'), []));
    const same = JSON.stringify(toc) === JSON.stringify(b.toc);
    this.update(id, (x) => { x.toc = toc; });
    return { toc, same };
  }

  /** The book for its page: everything but the file path and the text. */
  view(id) {
    const b = this.get(id);
    if (!b) return null;
    return { ...summary(b), kind: b.kind, pages: b.pages, toc: b.toc, ...this.describe(b), ...this.details(b) };
  }

  async route(req, pathname, body) {
    if (pathname === '/api/books' && req.method === 'GET') {
      return { status: 200, body: { books: this.list().map((b) => ({ ...b, ...this.describe(b) })) } };
    }
    if (pathname === '/api/books' && req.method === 'POST') {
      const r = await this.add((await body())?.path);
      if (r.error) return { status: r.error === 'busy' ? 409 : 400, body: { error: r.error } };
      return { status: r.existing ? 200 : 201, body: r };
    }
    const m = pathname.match(/^\/api\/books\/([^/]+)$/);
    if (m && req.method === 'GET') {
      const book = this.view(m[1]);
      return book ? { status: 200, body: { book } } : { status: 404, body: { error: 'not_found' } };
    }
    return null;
  }
}
