// Writes small PDF files for the tests: pages of text lines in Helvetica, an optional outline
// (bookmarks) and pages with no text at all, like a scan.

const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/**
 * pages: [{ lines: ['text', ...], size?: 11, heading?: 0 }] or [{ blank: true }].
 *   heading: how many of the first lines are drawn at 20 pt.
 * outline: [{ title, page (0-based), y?, children? }]
 */
export function makePdf({ pages, outline = [] }) {
  const objs = []; // index + 1 = object number
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pageNums = [];
  for (const p of pages) {
    let content = '';
    if (p.blank) {
      content = '0.5 g 72 72 451 698 re f';
    } else {
      let y = 760;
      p.lines.forEach((line, i) => {
        const size = i < (p.heading || 0) ? 20 : (p.size || 11);
        content += `BT /F1 ${size} Tf 72 ${y} Td (${esc(line)}) Tj ET\n`;
        y -= size + 6;
      });
    }
    const stream = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    pageNums.push(add({ stream }));
  }
  for (const n of pageNums) {
    const { stream } = objs[n - 1];
    objs[n - 1] = `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`;
  }
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageNums.length} >>`;

  let outlinesRef = '';
  if (outline.length) {
    const root = add(null);
    const build = (items, parent) => {
      const nums = items.map(() => add(null));
      items.forEach((it, i) => {
        const kids = it.children?.length ? build(it.children, nums[i]) : null;
        const dest = `[${pageNums[it.page]} 0 R /XYZ 0 ${it.y ?? 842} 0]`;
        objs[nums[i] - 1] = `<< /Title (${esc(it.title)}) /Parent ${parent} 0 R /Dest ${dest}`
          + (i > 0 ? ` /Prev ${nums[i - 1]} 0 R` : '') + (i < nums.length - 1 ? ` /Next ${nums[i + 1]} 0 R` : '')
          + (kids ? ` /First ${kids[0]} 0 R /Last ${kids[kids.length - 1]} 0 R /Count ${kids.length}` : '') + ' >>';
      });
      return nums;
    };
    const top = build(outline, root);
    objs[root - 1] = `<< /Type /Outlines /First ${top[0]} 0 R /Last ${top[top.length - 1]} 0 R /Count ${top.length} >>`;
    outlinesRef = ` /Outlines ${root} 0 R /PageMode /UseOutlines`;
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R${outlinesRef} >>`;

  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A paragraph of filler words, n words long, made from a seed so each one differs. */
export function words(n, seed = 1) {
  const pool = ['river', 'stone', 'garden', 'letter', 'window', 'harbor', 'lantern', 'meadow', 'signal', 'thread', 'orbit', 'pencil'];
  const out = [];
  for (let i = 0; i < n; i++) out.push(pool[(i * 7 + seed * 3) % pool.length]);
  return out.join(' ');
}
