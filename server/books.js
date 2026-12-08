// The registered books, in data/books/<id>/:
//   book.json         what the file was (path, size, sha256), its title, table of contents and status
//   text/pages.json   the text read from the file once; everything later works from this copy
// The book file itself is never copied or changed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { extractFile, KINDS } from './extract.js';
import { buildToc, looksScanned } from './toc.js';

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
      const book = {
        id,
        title: doc.title || path.basename(file, path.extname(file)),
        file: { path: file, size, sha256: hash, mtime },
        kind: doc.kind,
        pages: doc.pages.length,
        addedAt: new Date().toISOString(),
        status: scanned ? 'unreadable' : 'draft',
        toc: scanned ? null : buildToc(doc),
      };
      writeJson(this.file(id, 'text', 'pages.json'), doc.pages);
      writeJson(this.file(id, 'book.json'), book);
      return { book: summary(book) };
    } finally {
      this.adding.delete(hash);
    }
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
