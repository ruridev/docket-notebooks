// Reads one PDF and prints its text and outline as JSON on stdout. Runs in its own process
// (server/extract.js) with a memory cap and a time limit, so a huge or broken file can't stall the
// server. The file is only read: no fonts, scripts or network.
//   stdout: { ok: true, title, pages: [[{ y, size, text }]], outline: [{ title, page, y, children }] }
//        or { ok: false, error: 'encrypted' | 'invalid' }
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.js';

const PDFJS = path.join(ROOT, 'node_modules', 'pdfjs-dist');
// pdf.js warns on load that it can't draw pages (no canvas package); this process never draws.
console.warn = () => {};
const pdfjs = await import(pathToFileURL(path.join(PDFJS, 'legacy', 'build', 'pdf.mjs')).href);

// Exits once the answer is written, whatever pdf.js still holds open.
const done = (value) => { process.stdout.write(JSON.stringify(value), () => process.exit(0)); };

/** The lines of one page, top to bottom: pieces of text joined until one ends a line. */
function pageLines(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    if (!cur) cur = { y: Math.round(it.transform[5] * 10) / 10, size: Math.round(Math.abs(it.height || it.transform[3]) * 10) / 10, text: '' };
    cur.text += it.str;
    if (it.hasEOL) {
      if (cur.text.trim()) lines.push({ ...cur, text: cur.text.replace(/\s+/g, ' ').trim() });
      cur = null;
    }
  }
  if (cur?.text.trim()) lines.push({ ...cur, text: cur.text.replace(/\s+/g, ' ').trim() });
  return lines;
}

async function outline(doc) {
  const walk = async (items) => {
    const out = [];
    for (const it of items || []) {
      let dest = it.dest;
      let page = null;
      let y = null;
      try {
        if (typeof dest === 'string') dest = await doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          page = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
          if (dest[1]?.name === 'XYZ' && typeof dest[3] === 'number') y = dest[3];
          if (['FitH', 'FitBH'].includes(dest[1]?.name) && typeof dest[2] === 'number') y = dest[2];
        }
      } catch { /* a broken destination: the item keeps no page */ }
      out.push({ title: String(it.title || '').replace(/\s+/g, ' ').trim(), page, y, children: await walk(it.items) });
    }
    return out;
  };
  return walk(await doc.getOutline());
}

try {
  const data = new Uint8Array(fs.readFileSync(process.argv[2]));
  const task = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
    // In Node, pdf.js reads these with fs: plain folder paths, ending in a slash.
    cMapUrl: path.join(PDFJS, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: path.join(PDFJS, 'standard_fonts') + '/',
  });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    pages.push(pageLines((await page.getTextContent()).items));
    page.cleanup();
  }
  const meta = await doc.getMetadata().catch(() => null);
  const title = String(meta?.info?.Title || '').trim();
  const result = { ok: true, title, pages, outline: await outline(doc) };
  await task.destroy().catch(() => {});
  done(result);
} catch (e) {
  done({ ok: false, error: e?.name === 'PasswordException' ? 'encrypted' : 'invalid' });
}
