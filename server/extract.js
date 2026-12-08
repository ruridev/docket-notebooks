// Turns a book file into a document: pages of text lines, a title, and the marks that can become the
// table of contents (a PDF's outline, or a Markdown file's headings).
//   { ok: true, kind: 'pdf' | 'md' | 'txt', title, pages: [[{ text, y?, size? }]], outline: [{ title, page, y, children }] }
//   { ok: false, error: 'encrypted' | 'invalid' | 'timeout' | 'too_large' }
// PDFs are read by server/extract-worker.js in a child process with a memory cap and a time limit.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

export const KINDS = { '.pdf': 'pdf', '.md': 'md', '.markdown': 'md', '.txt': 'txt' };
const MAX_TEXT_BYTES = 64 * 1024 * 1024;
const PAGE_CHARS = 3000; // a plain text file is cut into pages of about this many characters

export async function extractFile(file, { timeoutMs = 10 * 60_000, memoryMb = 2048 } = {}) {
  const kind = KINDS[path.extname(file).toLowerCase()];
  if (kind === 'pdf') return extractPdf(file, timeoutMs, memoryMb);
  if (fs.statSync(file).size > MAX_TEXT_BYTES) return { ok: false, error: 'too_large' };
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  return kind === 'md' ? markdown(text) : plain(text);
}

function extractPdf(file, timeoutMs, memoryMb) {
  return new Promise((resolve) => {
    execFile(process.execPath, [`--max-old-space-size=${memoryMb}`, path.join(ROOT, 'server', 'extract-worker.js'), file],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err?.killed) return resolve({ ok: false, error: 'timeout' });
        try {
          const out = JSON.parse(stdout);
          resolve(out.ok ? { ...out, kind: 'pdf' } : out);
        } catch {
          // Out of memory or crashed: the worker printed nothing whole.
          resolve({ ok: false, error: err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'too_large' : 'invalid' });
        }
      });
  });
}

/** Lines cut into pages of about PAGE_CHARS characters, at blank lines where possible. */
function paginate(lines) {
  const pages = [[]];
  let size = 0;
  for (const text of lines) {
    if (size >= PAGE_CHARS && (!text.trim() || size >= PAGE_CHARS * 2)) { pages.push([]); size = 0; }
    if (!text.trim()) continue;
    pages[pages.length - 1].push({ text });
    size += text.length + 1;
  }
  return pages.filter((p, i) => p.length || i === 0);
}

function plain(text) {
  return { ok: true, kind: 'txt', title: '', pages: paginate(text.split('\n')), outline: [] };
}

/** Markdown: headings (outside code fences) become the outline, nested by level. */
function markdown(text) {
  const pages = paginate(text.split('\n'));
  const root = { level: 0, children: [] };
  const stack = [root];
  let fence = false;
  pages.forEach((lines, page) => lines.forEach((l, line) => {
    if (/^\s*(```|~~~)/.test(l.text)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l.text);
    if (!m) return;
    const node = { title: m[2].trim(), level: m[1].length, page, line, children: [] };
    while (stack[stack.length - 1].level >= node.level) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }));
  const strip = (nodes) => nodes.map(({ title, page, line, children }) => ({ title, page, line, children: strip(children) }));
  let outline = strip(root.children);
  // One top heading over everything is the book's title, not a chapter.
  let title = '';
  if (outline.length === 1 && outline[0].children.length) { title = outline[0].title; outline = outline[0].children; }
  return { ok: true, kind: 'md', title, pages, outline };
}
