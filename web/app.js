// docket-notebooks UI. Plain JS, no build step. Every value put into HTML goes through esc().
'use strict';

// ---------- language ----------
const LANGS = { ja: '日本語', ko: '한국어', en: 'English' };
const LANG_KEY = 'docket-notebooks-lang';
let lang = (() => {
  try { const saved = localStorage.getItem(LANG_KEY); if (LANGS[saved]) return saved; } catch { /* ignore */ }
  const nav = (navigator.language || 'en').slice(0, 2);
  return LANGS[nav] ? nav : 'en';
})();
document.documentElement.lang = lang;
const tr = (key, p = {}) => (I18N[lang][key] ?? I18N.en[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);

// ---------- API ----------
const HEADER = 'X-Docket-Notebooks';
// The API token from sign-in, kept in this origin's storage (cookies alone are shared with every localhost port)
const apiToken = () => { try { return localStorage.getItem('docket-token') || '1'; } catch { return '1'; } };
// Signed out, or the cookie is valid but this browser has no token: drop the cookie so the page shows the sign-in form
const signedOut = () => fetch('/api/auth/logout', { method: 'POST', headers: { [HEADER]: '1' } }).catch(() => {}).then(() => { location.reload(); return new Promise(() => {}); });

// The workspace this page shows. Kept per browser; the server answers for its first workspace if unknown.
const WS_KEY = 'docket-workspace';
let workspaceId = (() => { try { return localStorage.getItem(WS_KEY) || ''; } catch { return ''; } })();
let ws = null; // { workspace: { id, name }, workspaces: [{ id, name }] }

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { [HEADER]: apiToken(), ...(workspaceId && { 'X-Docket-Workspace': workspaceId }), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) return signedOut();
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, ok: res.ok, data };
}

function toast(text) {
  const box = $('#toastBox');
  box.innerHTML = `<div class="toast" role="status">${esc(text)}</div>`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { box.innerHTML = ''; }, 3500);
}

// ---------- state ----------
let user = '';
let books = null; // [{ id, title, status }]
let book = null; // the open book: { id, title, status, toc }
let modal = null; // { type: 'add', busy, files } and the other dialogs
let methods = null; // [{ id, name, description }]
const ui = { node: null, method: null, startError: '', loaded: null, summary: null };

const route = () => {
  const h = location.hash.replace(/^#/, '');
  const [view, arg] = h.split('/');
  if (view === 'book' && arg) return { view: 'book', id: arg };
  if (view === 'settings') return { view: 'settings', pane: arg || 'lang' };
  return { view: 'books' };
};

// The header's middle: the workspace switcher, then what is open in it
const setMid = (html = '') => { $('#hdrMid').innerHTML = html ? `<span class="crumb-sep">/</span>${html}` : ''; };

/** The switcher: this workspace, the others, and "Create workspace". Not rebuilt while open (that would lose the click). */
function renderWorkspaces() {
  const menu = $('#wsMenu');
  menu.hidden = !ws;
  if (!ws || menu.open) return;
  menu.querySelector('summary').innerHTML = `<span>${esc(ws.workspace.name)}</span>`;
  menu.querySelector('nav').innerHTML = ws.workspaces.map((w) => `<a data-ws="${esc(w.id)}" class="${w.id === ws.workspace.id ? 'on' : ''}">${esc(w.name)}</a>`).join('')
    + `<hr><a data-ws-create>${esc(tr('ws_create'))}</a>`;
}

async function loadWorkspaces() {
  const r = await api('/api/workspaces');
  if (!r?.ok) return;
  ws = r.data;
  if (ws.workspace.id !== workspaceId) {
    workspaceId = ws.workspace.id;
    try { localStorage.setItem(WS_KEY, workspaceId); } catch { /* ignore */ }
  }
  renderWorkspaces();
}

// Each workspace is its own page: switching opens the other one's bookshelf (a book of this one is not there).
function switchWorkspace(id) {
  try { localStorage.setItem(WS_KEY, id); } catch { /* ignore */ }
  location.hash = '';
  location.reload();
}

function renderWsDialog() {
  $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('ws_create'))}" id="wsForm">
    <div class="dlg-head"><h2>${esc(tr('ws_create'))}</h2></div>
    <div class="dlg-body">
      <p class="help">${esc(tr('ws_createHelp'))}</p>
      <label class="field">${esc(tr('ws_name'))}<input id="wsName" maxlength="40" autocomplete="off" value="${esc(modal.name || '')}" ${modal.busy ? 'disabled' : ''}></label>
      <label class="field">${esc(tr('ws_copyFrom'))}<select id="wsCopy" ${modal.busy ? 'disabled' : ''}>${opt('', tr('ws_copyNone'), modal.copyFrom || '')}${ws.workspaces.map((w) => opt(w.id, w.name, modal.copyFrom || '')).join('')}</select></label>
      ${modal.error ? `<p class="note err">${esc(modal.error)}</p>` : ''}
      <div class="dlg-foot"><button class="btn" type="button" data-act="close" ${modal.busy ? 'disabled' : ''}>${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(tr('ws_createBtn'))}</button></div>
    </div></form></div>`;
  if (!modal.busy) $('#wsName').focus();
}

async function submitWs() {
  modal = { ...modal, name: $('#wsName').value, copyFrom: $('#wsCopy').value, busy: true, error: '' };
  renderWsDialog();
  const r = await api('/api/workspaces', { method: 'POST', body: { name: modal.name, copyFrom: modal.copyFrom } });
  if (!r.ok) { modal = { ...modal, busy: false, error: tr(r.data?.error === 'workspace_name' ? 'err_workspace_name' : 'failed') }; return renderWsDialog(); }
  switchWorkspace(r.data.workspace.id);
}

// ---------- book list ----------
const bar = (p, done) => `<span class="bar${done ? ' done' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><i style="width:${p.total ? Math.round((p.done / p.total) * 100) : 0}%"></i></span>`;
function renderBooks() {
  setMid();
  $('#hdrTools').innerHTML = `<button class="btn btn-primary" type="button" data-act="add">+ ${esc(tr('addBook'))}</button>`;
  const main = $('#main');
  if (!books) { main.innerHTML = ''; return; }
  if (!books.length) { main.innerHTML = `<div class="page"><p class="empty">${esc(tr('noBooks'))}</p></div>`; return; }
  // A shelf: each book is a cover standing on a plank. The cover shows the title (in the summary's language
  // first, once there is one); a book still being summarized shows its state and progress on it.
  main.innerHTML = `<div class="page"><div class="shelf">${books.map((b) => {
    const color = [...b.id].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 8;
    const full = b.localTitle ? `${b.localTitle} / ${b.title}` : b.title;
    return `<a class="slot" href="#book/${esc(b.id)}" title="${esc(full)}"><span class="cover c${color}">
      ${b.hasOld ? `<span class="badge">${esc(tr('canRedo'))}</span>` : ''}
      <span class="ctitle">${esc(b.localTitle || b.title)}</span>
      ${b.localTitle ? `<span class="corig">${esc(b.title)}</span>` : ''}
      ${b.state === 'done' ? '' : `<span class="cstate st-${esc(b.state)}">${esc(tr(`st_${b.state}`))}</span>`}
      ${b.progress && b.state !== 'done' ? bar(b.progress, false) : ''}
    </span></a>`;
  }).join('')}</div></div>`;
}

// ---------- book ----------
const originalTitle = (n) => n.title || (n.label ? tr(`label_${n.label.kind}`, n.label) : '');
// The title in the output language once the part is summarized; the book's own title until then.
const nodeTitle = (n) => book?.titles?.[n.id] || originalTitle(n);
const findNode = (nodes, id) => { for (const n of nodes) { if (n.id === id) return n; const f = findNode(n.children, id); if (f) return f; } return null; };
const started = () => book && !['draft', 'unreadable'].includes(book.status);

function treeHtml(nodes) {
  return `<ul class="tree">${nodes.map((n) => {
    const st = n.skip ? 'skip' : started() ? book.nodes[n.id] || 'empty' : '';
    return `<li><button type="button" class="node${n.skip ? ' skip' : ''}${ui.node === n.id ? ' sel' : ''}" data-node="${esc(n.id)}"><span class="dot ${esc(st)}"></span><span class="t" title="${esc(originalTitle(n))}">${esc(nodeTitle(n))}</span></button>${n.children.length ? treeHtml(n.children) : ''}</li>`;
  }).join('')}</ul>`;
}

/** Why the book's next part has not started, in one sentence. */
function waitText(w) {
  if (!w) return '';
  if (w.kind === 'skill' && w.problem) return tr('w_skill_bad', { name: w.skill, step: tr(`step_${w.step}`), why: problemText(w.problem) });
  if (w.kind === 'skill') return tr('w_skill', { name: w.skill });
  if (w.kind === 'server') return tr('w_server', { time: new Date(w.until).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) });
  if (w.kind === 'memory' && w.need != null) return tr('w_memory', { free: w.free, need: w.need });
  if (w.kind === 'memory') return tr('w_memory_pct', { used: w.used, max: w.max });
  return '';
}

// ---------- reading a summary ----------
// Summaries are drawn from their parts as text (esc), never as HTML from the model.

/** A little Markdown, for skills with free-form notes: headings, lists (two levels) and paragraphs. */
function markdownHtml(src) {
  const out = [];
  let list = null; // 'ul' while inside a list
  const close = () => { if (list) { out.push('</li></ul>'); list = null; } };
  for (const raw of String(src).split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const li = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (h) { close(); out.push(`<h2>${esc(h[1])}</h2>`); continue; }
    if (li && li[1].length >= 2 && list) { out.push(`<ul class="sub"><li>${esc(li[2])}</li></ul>`); continue; }
    if (li) { if (list) out.push('</li><li>'); else { out.push('<ul class="pts"><li>'); list = 'ul'; } out.push(esc(li[2])); continue; }
    if (!line.trim()) { close(); continue; }
    close();
    out.push(`<p>${esc(line)}</p>`);
  }
  close();
  return out.join('');
}

function summaryHtml(output, d) {
  if (output === 'markdown') return markdownHtml(d.body);
  const lead = (d.lead || []).map((p) => `<p class="lead">${esc(p)}</p>`).join('');
  if (output === 'outline') return `${lead}${d.points?.length ? `<ul class="pts">${d.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}`;
  const sections = (d.sections || []).map((s) => `${s.heading ? `<h2>${esc(s.heading)}</h2>` : ''}<ul class="pts">${s.points.map((p) => `<li>${esc(p.text)}${p.details.length ? `<ul class="sub">${p.details.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`).join('');
  const terms = d.terms?.length ? `<h2>${esc(tr('termsTitle'))}</h2><dl class="terms">${d.terms.map((t) => `<dt>${esc(t.term)}</dt><dd>${esc(t.text)}</dd>`).join('')}</dl>` : '';
  const limits = d.limits?.length ? `<h2>${esc(tr('limitsTitle'))}</h2><ul class="pts">${d.limits.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
  return `${lead}${sections}${terms}${limits}${d.closing ? `<p class="closing">${esc(d.closing)}</p>` : ''}`;
}

/** The selected part's summary, read once per selection (reloading the page reads it again). */
async function loadNode() {
  const key = `${book.id}/${ui.node}`;
  if (ui.loaded === key) return;
  ui.loaded = key;
  ui.summary = null;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/nodes/${encodeURIComponent(ui.node)}`);
  if (ui.loaded !== key) return;
  ui.summary = r.ok ? r.data : { result: null };
  renderBook();
}

function nodePane() {
  const isBook = ui.node === 'book';
  const n = isBook ? null : findNode(book.toc.nodes, ui.node);
  const title = isBook ? tr('bookSummary') : nodeTitle(n);
  const st = isBook ? book.nodes.book : n.skip ? 'skip' : book.nodes[n.id] || 'empty';
  if (!['skip', 'empty'].includes(st)) loadNode();
  const s = ui.loaded === `${book.id}/${ui.node}` ? ui.summary : null;
  const result = s?.result;
  let line = tr(`n_${st === 'old' ? 'done' : st}`);
  if (st === 'pending' || st === 'partial') {
    if (book.status === 'paused') line = tr('n_paused');
    else if (book.wait) line = waitText(book.wait);
    else if (book.state === 'queued') line = tr('n_queued');
  }
  const tools = !['skip', 'empty'].includes(st) ? `<div class="foot2">
      ${st === 'failed' ? `<button class="btn btn-sm" type="button" data-act="retry">${esc(tr('retry'))}</button>` : ''}
      <button class="btn btn-sm" type="button" data-act="attempts">${esc(tr('attempts'))}</button>
      ${result && !s.writing ? `<button class="btn btn-sm" type="button" data-act="resum">${esc(tr('resummarize'))}</button>` : ''}</div>` : '';
  // Something this part is made from failed: say which, so it can be tried again from there.
  const blockers = (book.blockedBy?.[ui.node] || []).map((id) => (id === 'book' ? { id, t: tr('bookSummary') } : { id, t: nodeTitle(findNode(book.toc.nodes, id)) }));
  const blocked = blockers.length ? `<div class="blocked"><p>${esc(tr('blockedBy'))}</p><ul>${blockers.map((b) => `<li><button type="button" class="linkbtn" data-node="${esc(b.id)}">${esc(b.t)}</button></li>`).join('')}</ul></div>` : '';
  if (!result) {
    return `<div class="article"><h1>${esc(title)}</h1><p class="state-line${st === 'failed' ? ' err' : ''}">${esc(line)}</p>${blocked}${tools}</div>`;
  }
  // Said only when it matters: an older skill version, or a new summary on its way.
  const notes = [];
  if (s.writing) notes.push(`<p class="state-line${st === 'failed' ? ' err' : ''}">${esc(st === 'failed' ? tr('n_failed') : tr('rewriting'))}</p>`);
  else if (s.old) notes.push(`<p class="old-line">${esc(tr('oldVersion'))}</p>`);
  return `<div class="article"><h1>${esc(title)}</h1>${notes.join('')}${blocked}<div class="summary">${summaryHtml(result.output, result.data)}</div>${tools}</div>`;
}

/** Parts in the contents that will be summarized (skipped ones left out). */
const countParts = (nodes) => nodes.reduce((n, x) => n + (x.skip ? 0 : 1 + countParts(x.children)), 0);

function startPane() {
  const list = methods || [];
  // Step 1: the contents, made again when they look wrong. Step 2: the summary.
  return `<div class="start"><h2>${esc(tr('contentsTitle'))}</h2>
    <p class="muted">${esc(tr(`toc_src_${book.toc.source}`))}</p>
    <p>${esc(tr('partsCount', { n: countParts(book.toc.nodes) }))}</p>
    <p><button class="btn" type="button" data-act="remakeAsk">${esc(tr('remake'))}</button></p>
  </div>
  <div class="start"><h2>${esc(tr('startTitle'))}</h2>
    ${list.length ? `<div class="radios" role="radiogroup">${list.map((m) => `<button type="button" class="radio${ui.method === m.id ? ' on' : ''}" role="radio" aria-checked="${ui.method === m.id}" data-method="${esc(m.id)}"><span class="ring"></span><span><b>${esc(m.name)}</b>${m.description ? `<span class="desc">${esc(m.description)}</span>` : ''}</span></button>`).join('')}</div>`
    : setupCard()}
    ${ui.startError ? `<p class="note err">${esc(ui.startError)}</p>` : ''}
    ${list.length ? `<button class="btn btn-primary" type="button" data-act="start" ${ui.method ? '' : 'disabled'}>${esc(tr('start'))}</button>` : ''}</div>`;
}

function renderBook() {
  const main = $('#main');
  $('#hdrTools').innerHTML = '';
  if (!book) { setMid(); main.innerHTML = ''; return; }
  setMid(`<span class="cur-name">${bookName(book)}</span>`);
  const del = `<button class="btn" type="button" data-act="deleteAsk">${esc(tr('deleteBook'))}</button>`;
  $('#hdrTools').innerHTML = del;
  if (book.status === 'unreadable') {
    main.innerHTML = `<div class="page"><p class="empty">${esc(tr('unreadable'))}</p></div>`;
    return;
  }
  if (started()) {
    $('#hdrTools').innerHTML = `${book.progress ? bar(book.progress, book.status === 'done') : ''}
      ${book.status === 'running' ? `<button class="btn" type="button" data-act="pause">${esc(tr('pause'))}</button>` : ''}
      ${book.status === 'paused' ? `<button class="btn" type="button" data-act="resume">${esc(tr('resume'))}</button>` : ''}
      ${book.failedUnits ? `<button class="btn" type="button" data-act="retryFailed">${esc(tr('retryFailed'))}</button>` : ''}
      ${book.oldUnits ? `<button class="btn" type="button" data-act="resumOld">${esc(tr('resumOld'))}</button>` : ''}
      ${book.mixedUnits ? `<button class="btn" type="button" data-act="fixLanguage" title="${esc(tr('fixLanguageHelp'))}">${esc(tr('fixLanguage'))}</button>` : ''}
      ${['running', 'paused'].includes(book.status) ? `<button class="btn btn-danger" type="button" data-act="cancelAsk">${esc(tr('cancelRun'))}</button>` : ''}${del}`;
  }
  if (started() && !ui.node) ui.node = 'book';
  const bookRow = started() ? `<ul class="tree"><li><button type="button" class="node top${ui.node === 'book' ? ' sel' : ''}" data-node="book"><span class="dot ${esc(book.nodes.book || '')}"></span><span class="t">${esc(tr('bookSummary'))}</span></button></li></ul>` : '';
  // Once started, where the contents came from and remaking them sit under the tree.
  const from = started() && book.toc.source ? `<div class="toc-source"><span>${esc(tr(`toc_src_${book.toc.source}`))}</span><button class="linkbtn" type="button" data-act="remakeAsk">${esc(tr('remake'))}</button></div>` : '';
  main.innerHTML = `<div class="layout"><aside class="side">${bookRow}${treeHtml(book.toc.nodes)}${from}</aside>
    <section class="detail">${started() ? nodePane() : startPane()}</section></div>`;
}

// The title in the summary's language first, then the original after a slash, once the book summary gave one.
const bookName = (b) => (b.localTitle ? `${esc(b.localTitle)}<span class="orig"> / ${esc(b.title)}</span>` : esc(b.title));

async function loadBook(id) {
  const res = await api(`/api/books/${encodeURIComponent(id)}`);
  if (!res.ok) { toast(tr('notFound')); location.hash = ''; return false; }
  book = res.data.book;
  if (!started() && !methods) methods = (await api('/api/methods')).data.methods || [];
  if (!started() && methods.length === 1) ui.method = methods[0].id;
  return true;
}

async function startBook() {
  ui.startError = '';
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/start`, { method: 'POST', body: { method: ui.method } });
  if (!r.ok) { ui.startError = tr(`err_${r.data.error}`) === `err_${r.data.error}` ? tr('failed') : tr(`err_${r.data.error}`); return renderBook(); }
  ui.node = 'book';
  await loadBook(book.id);
  renderBook();
}

async function bookAction(path, body) {
  ui.loaded = null;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/${path}`, { method: 'POST', body });
  if (!r.ok) toast(tr('failed'));
  await loadBook(book.id);
  renderBook();
}

// Every failed part back in line at once, saying how many units went back.
async function retryFailed() {
  ui.loaded = null;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/retry-failed`, { method: 'POST' });
  toast(r.ok ? tr('retriedFailed', { n: r.data.count }) : tr('failed'));
  await loadBook(book.id);
  renderBook();
}

// The parts with words in other languages go through the language check again, saying how many.
async function fixLanguage() {
  ui.loaded = null;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/fix-language`, { method: 'POST' });
  toast(r.ok ? tr('fixLanguageStarted', { n: r.data.units }) : tr('failed'));
  await loadBook(book.id);
  renderBook();
}

// ---------- attempts and writing a part again ----------
const minSec = (ms) => (ms >= 60_000 ? tr('minSec', { m: Math.floor(ms / 60_000), s: Math.round((ms % 60_000) / 1000) }) : tr('sec', { s: Math.round(ms / 1000) }));
const when = (iso) => new Date(iso).toLocaleString(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function openAttempts() {
  modal = { type: 'attempts', units: null };
  renderDialog();
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/nodes/${encodeURIComponent(ui.node)}/attempts`);
  if (modal?.type !== 'attempts') return;
  modal.units = r.data.units || [];
  renderDialog();
}

function attemptsBody() {
  const result = ui.summary?.result;
  const about = result ? `<dl class="about">
      <dt>${esc(tr('aboutMethod'))}</dt><dd>${esc(result.method)}</dd>
      <dt>${esc(tr('f_model'))}</dt><dd>${esc(result.model || '-')}</dd>
      <dt>${esc(tr('f_skill'))}</dt><dd>${esc(result.skill)}</dd>
      <dt>${esc(tr('aboutAt'))}</dt><dd>${esc(when(result.at))}</dd>
      <dt>${esc(tr('aboutTook'))}</dt><dd>${esc(minSec(result.ms))}</dd>
      ${result.hint ? `<dt>${esc(tr('aboutHint'))}</dt><dd>${esc(result.hint)}</dd>` : ''}
    </dl>` : '';
  if (!modal.units) return about;
  const name = (u) => (u.kind === 'chunk' ? tr('unitPiece', { k: u.part[0], n: u.part[1] }) : u.group ? tr('unitGroup') : tr('unitWhole'));
  const many = modal.units.length > 1;
  return `${about}${modal.units.map((u) => `<section class="att-unit">${many ? `<h3>${esc(name(u))}</h3>` : ''}
    ${u.attempts.length ? u.attempts.map((a) => `<div class="att">
      <div class="att-head"><span class="${a.ok ? 'ok' : 'err'}">${esc((a.step === 'language' ? `${tr('attLanguage')} · ` : '') + (a.ok ? tr('attOk') : tr('attFail', { code: a.code || a.kind || '' })))}</span><span class="muted">${esc(when(a.at))}</span><span class="muted">${esc(minSec(a.ms || 0))}</span></div>
      ${a.message && (!a.ok || a.step === 'language') ? `<p class="att-msg">${esc(a.ok ? tr('attLanguageWords', { words: a.message }) : a.message)}</p>` : ''}
      ${a.raw ? `<details><summary>${esc(tr('rawAnswer'))}</summary><pre>${esc(a.raw)}</pre></details>` : ''}
    </div>`).join('') : `<p class="muted">${esc(tr('noAttempts'))}</p>`}</section>`).join('')}`;
}

function renderDialog() {
  if (!modal) { $('#modal').innerHTML = ''; return; }
  if (modal.type === 'add') return renderAdd();
  if (modal.type === 'ws') return renderWsDialog();
  if (modal.type === 'setup') return renderSetup();
  const head = (title) => `<div class="dlg-head"><h2>${esc(title)}</h2><span class="grow"></span><button class="btn btn-sm" type="button" data-act="close">${esc(tr('close'))}</button></div>`;
  if (modal.type === 'attempts') {
    $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg att-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('attempts'))}">${head(tr('attempts'))}<div class="dlg-body">${attemptsBody()}</div></section></div>`;
    return;
  }
  if (modal.type === 'remake') {
    $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('remake'))}" id="remakeForm">
      ${head(tr('remake'))}<div class="dlg-body">
        <p class="help">${esc(tr(['outline', 'markdown'].includes(book.toc.source) ? 'remakeHelpMarks' : 'remakeHelp'))}</p>
        ${started() ? `<p class="help">${esc(tr('remakeHelpStarted'))}</p>` : ''}
        <div class="dlg-foot"><button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(modal.busy ? tr('remaking') : tr('remake'))}</button></div>
      </div></form></div>`;
    return;
  }
  if (modal.type === 'delete') {
    $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('deleteBook'))}" id="deleteForm">
      ${head(tr('deleteBook'))}<div class="dlg-body">
        <p class="help">${esc(tr('deleteHelp', { title: book.title }))}</p>
        <div class="dlg-foot"><button class="btn btn-danger" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(tr('deleteBook'))}</button></div>
      </div></form></div>`;
    return;
  }
  if (modal.type === 'cancel') {
    $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('cancelRun'))}" id="cancelForm">
      ${head(tr('cancelRun'))}<div class="dlg-body">
        <p class="help">${esc(tr('cancelHelp'))}</p>
        <div class="dlg-foot"><button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(tr('cancelRun'))}</button></div>
      </div></form></div>`;
    return;
  }
  if (modal.type === 'resumOld') {
    $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('resumOld'))}" id="resumOldForm">
      ${head(tr('resumOld'))}<div class="dlg-body">
        <p class="help">${esc(tr('resumOldHelp', { n: book.oldUnits }))}</p>
        <div class="dlg-foot"><button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(tr('resummarize'))}</button></div>
      </div></form></div>`;
    return;
  }
  // Writing the part again: an optional reason, given to the model as a hint.
  $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('resummarize'))}" id="resumForm">
    ${head(tr('resummarize'))}<div class="dlg-body">
      <p class="help">${esc(tr('resumHelp'))}</p>
      <label class="field">${esc(tr('resumReason'))}<textarea id="resumReason" maxlength="1000" rows="3"></textarea></label>
      <div class="dlg-foot"><button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(tr('resummarize'))}</button></div>
    </div></form></div>`;
}

async function submitRemake() {
  modal.busy = true;
  renderDialog();
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/contents`, { method: 'POST' });
  modal = null;
  renderDialog();
  // Bookmarks give the same contents every time, so say whether anything changed.
  toast(tr(!r.ok ? 'failed' : r.data.same ? 'remadeSame' : 'remade'));
  Object.assign(ui, { node: null, loaded: null, summary: null });
  methods = null;
  await loadBook(book.id);
  renderBook();
}

async function submitCancel() {
  modal.busy = true;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/cancel`, { method: 'POST' });
  modal = null;
  renderDialog();
  if (!r.ok) toast(tr('failed'));
  ui.loaded = null;
  await loadBook(book.id);
  renderBook();
}

async function submitResumOld() {
  modal.busy = true;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/resummarize-old`, { method: 'POST' });
  modal = null;
  renderDialog();
  if (!r.ok) toast(tr(r.data.error === 'running' ? 'resumOldBusy' : 'failed'));
  ui.loaded = null;
  await loadBook(book.id);
  renderBook();
}

async function submitResum() {
  modal.busy = true;
  const reason = $('#resumReason').value;
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/nodes/${encodeURIComponent(ui.node)}/resummarize`, { method: 'POST', body: { reason } });
  modal = null;
  renderDialog();
  if (!r.ok) toast(tr('failed'));
  ui.loaded = null;
  await loadBook(book.id);
  renderBook();
}

// ---------- first-run setup: pick an AI found on this PC and a style; it makes the connection and the method ----------
/** The way into the setup where a summary method is missing. */
const setupCard = () => `<div class="setup-card"><p>${esc(tr('setup_card'))}</p><p><button class="btn btn-primary" type="button" data-act="setup">${esc(tr('setup_open'))}</button></p></div>`;

// modal for the setup: { type: 'setup', found: null while looking | { claude, local }, pick: 'claude' | a server address | 'custom',
// url (the address typed for custom), urlModels, model, style, busy, error }
async function openSetup() {
  if (!sd) await loadSettings();
  modal = { type: 'setup', found: null, pick: '', url: '', urlModels: null, model: '', style: DEFAULT_STYLE, busy: false, error: '' };
  renderSetup();
  const r = await api('/api/setup/detect', { method: 'POST' });
  if (modal?.type !== 'setup') return;
  modal.found = r.ok ? r.data : { claude: null, local: [] };
  modal.pick = modal.found.claude ? 'claude' : modal.found.local[0]?.baseUrl || 'custom';
  renderSetup();
}

/** The models of what is picked: Claude Code's aliases, a found server's models, or those of the typed address. */
function setupModels() {
  const f = modal.found;
  if (modal.pick === 'claude') return f.claude.models;
  if (modal.pick === 'custom') return modal.urlModels || [];
  return f.local.find((x) => x.baseUrl === modal.pick)?.models || [];
}

function renderSetup() {
  const f = modal.found;
  const radio = (value, title, desc) => `<button type="button" class="radio${modal.pick === value ? ' on' : ''}" role="radio" aria-checked="${modal.pick === value}" data-setup-pick="${esc(value)}"><span class="ring"></span><span><b>${esc(title)}</b>${desc ? `<span class="desc">${esc(desc)}</span>` : ''}</span></button>`;
  let body;
  // A local LLM needs a model: the first one the server lists until another is picked.
  if (f && modal.pick !== 'claude' && !modal.model) modal.model = setupModels()[0]?.id || '';
  if (!f) body = `<p class="muted">${esc(tr('setup_looking'))}</p>`;
  else {
    const picks = [
      ...(f.claude ? [radio('claude', tr('kind_claude'), tr('setup_claude'))] : []),
      ...f.local.map((x) => radio(x.baseUrl, tr('kind_local'), tr('setup_local', { url: x.baseUrl, n: x.models.length }))),
      radio('custom', tr('setup_custom'), tr('setup_custom_help')),
    ].join('');
    const none = !f.claude && !f.local.length ? `<p class="help">${esc(tr('setup_none'))}</p>` : '';
    const custom = modal.pick === 'custom' ? `<span class="inline"><input data-setup-url class="mono" value="${esc(modal.url)}" placeholder="http://127.0.0.1:8080/v1" spellcheck="false" autocomplete="off"><button class="btn" type="button" data-act="setupCheck">${esc(tr('checkConn'))}</button></span>${modal.urlModels === false ? `<span class="note err">${esc(tr('conn_err'))}</span>` : ''}` : '';
    const models = setupModels();
    const model = models.length ? `<label class="field">${esc(tr('f_model'))}<select data-setup-model>${modal.pick === 'claude' ? opt('', tr('model_default'), modal.model) : ''}${models.map((x) => opt(x.id, x.id, modal.model)).join('')}</select></label>` : '';
    const styleRadios = styles().map((x) => `<button type="button" class="radio${modal.style === x.prefix ? ' on' : ''}" role="radio" aria-checked="${modal.style === x.prefix}" data-setup-style="${esc(x.prefix)}"><span class="ring"></span><span><b>${esc(x.title)}</b>${x.desc ? `<span class="desc">${esc(x.desc)}</span>` : ''}</span></button>`).join('');
    body = `<p class="help">${esc(tr('setup_help'))}</p>
      <div class="field">${esc(tr('setup_ai'))}<div class="radios" role="radiogroup">${picks}</div>${none}${custom}</div>
      ${model}
      <div class="field">${esc(tr('f_style'))}<div class="radios" role="radiogroup">${styleRadios}</div></div>
      <p class="help">${esc(tr('setup_after'))}</p>`;
  }
  const ready = f && setupModels().length && (modal.pick === 'claude' || modal.model);
  $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('setup_title'))}" id="setupForm">
    <div class="dlg-head"><h2>${esc(tr('setup_title'))}</h2></div>
    <div class="dlg-body">${body}
      ${modal.error ? `<p class="note err">${esc(modal.error)}</p>` : ''}
      <div class="dlg-foot"><button class="btn" type="button" data-act="close" ${modal.busy ? 'disabled' : ''}>${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="submit" ${ready && !modal.busy ? '' : 'disabled'}>${esc(tr('setup_make'))}</button></div>
    </div></form></div>`;
}

/** The typed address: its models, or false when the server doesn't answer. */
async function setupCheck() {
  const r = await api('/api/connections/check', { method: 'POST', body: { connection: { kind: 'local', name: 'x', baseUrl: modal.url.trim() } } });
  if (modal?.type !== 'setup') return;
  modal.urlModels = r.data?.models?.length ? r.data.models : false;
  modal.model = '';
  renderSetup();
}

/** Saves a connection and a summary method for what was picked, and the contents reader when none is set. */
async function submitSetup() {
  const claude = modal.pick === 'claude';
  const baseUrl = modal.pick === 'custom' ? modal.url.trim() : modal.pick;
  const info = setupModels().find((x) => x.id === modal.model);
  const style = styles().find((x) => x.prefix === modal.style);
  const c = claude ? { id: newId(), kind: 'claude', name: tr('kind_claude'), bin: 'claude' } : { id: newId(), kind: 'local', name: tr('kind_local'), baseUrl };
  const m = { id: newId(), name: `${style?.title || modal.style} (${c.name})`, description: '', connection: c.id, model: modal.model, effort: '', steps: stepsFor(modal.style), language: 'auto', contextTokens: info?.context || 32768, maxOutputTokens: 8192, timeoutSec: 1200 };
  const st = sd.settings;
  const settings = { ...st, connections: [...st.connections, c], methods: [...st.methods, m], tocReader: st.tocReader?.connection ? st.tocReader : { connection: c.id, model: modal.model } };
  modal.busy = true;
  modal.error = '';
  renderSetup();
  const r = await api('/api/settings', { method: 'PUT', body: { settings } });
  if (!r.ok) { modal.busy = false; modal.error = tr('failed'); return renderSetup(); }
  modal = null;
  renderDialog();
  methods = null;
  if (route().view === 'settings') {
    sd.settings = r.data.settings;
    sd.sel.method = m.id;
    sd.sel.connection = c.id;
    return renderSettings('methods');
  }
  sd = null;
  toast(tr('setup_done'));
  if (book) { methods = (await api('/api/methods')).data.methods || []; ui.method = m.id; renderBook(); }
}

// ---------- add books ----------
// Files are picked with the browser's file dialog (several at once) and sent one at a time; the list shows
// where each one is. One new book opens at the end; with more, the shelf shows them.
const BOOK_TYPES = '.pdf,.txt,.md,.markdown';

function renderAdd() {
  if (!modal) { $('#modal').innerHTML = ''; return; }
  const files = modal.files || [];
  const done = files.length && !modal.busy;
  const row = (f) => `<li class="add-file"><span class="add-name">${esc(f.name)}</span><span class="add-state st-${esc(f.state)}">${esc(f.state === 'error' ? f.error : tr(`add_${f.state}`))}</span></li>`;
  $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('addTitle'))}" id="addForm">
    <div class="dlg-head"><h2>${esc(tr('addTitle'))}</h2></div>
    <div class="dlg-body">
      <p class="help">${esc(tr('addHelp'))}</p>
      <input id="addFiles" type="file" multiple accept="${BOOK_TYPES}" hidden>
      ${files.length ? `<ul class="add-files">${files.map(row).join('')}</ul>` : ''}
      <div class="dlg-foot"><button class="btn" type="button" data-act="close" ${modal.busy ? 'disabled' : ''}>${esc(tr(done ? 'close' : 'cancel'))}</button>
        <button class="btn btn-primary" type="button" data-act="pickFiles" ${modal.busy ? 'disabled' : ''}>${esc(modal.busy ? tr('adding') : tr(done ? 'addMore' : 'addPick'))}</button></div>
    </div></form></div>`;
}

async function addFiles(list) {
  if (!list.length) return;
  modal = { ...modal, busy: true, files: [...list].map((file) => ({ file, name: file.name, state: 'waiting' })) };
  renderAdd();
  for (const f of modal.files) {
    f.state = 'adding';
    renderAdd();
    const r = await upload(f.file);
    if (r.ok) { f.state = r.data.existing ? 'existing' : 'added'; f.id = r.data.book.id; }
    else { f.state = 'error'; f.error = tr(`err_${r.data.error}`) === `err_${r.data.error}` ? tr('failed') : tr(`err_${r.data.error}`); }
    renderAdd();
  }
  const ok = modal.files.filter((f) => f.id);
  if (modal.files.length === 1 && ok.length === 1) {
    modal = null;
    renderAdd();
    if (ok[0].state === 'existing') toast(tr('already'));
    location.hash = `#book/${ok[0].id}`;
    return;
  }
  modal.busy = false;
  renderAdd();
  if (route().view === 'books') render();
}

async function upload(file) {
  const res = await fetch(`/api/books/file?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { [HEADER]: apiToken(), ...(workspaceId && { 'X-Docket-Workspace': workspaceId }), 'Content-Type': 'application/octet-stream' },
    body: file,
  }).catch(() => null);
  if (!res) return { ok: false, data: { error: 'failed' } };
  if (res.status === 401) return signedOut();
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { ok: res.ok, data };
}

// ---------- delete a book ----------
async function submitDelete() {
  modal.busy = true;
  renderDialog();
  const r = await api(`/api/books/${encodeURIComponent(book.id)}`, { method: 'DELETE' });
  modal = null;
  renderDialog();
  if (!r.ok) return toast(tr('failed'));
  toast(tr('deleted'));
  book = null;
  location.hash = '';
}

// ---------- settings (the same page as docket-gits: menu on the left, one pane at a time) ----------
const PREVIEW = {
  light: { bg: '#f6f8fa', panel: '#ffffff', border: '#d0d7de', text: '#1f2328', muted: '#656d76', accent: '#0969da', bar: '#ffffff', barText: '#1f2328', font: 'inherit', sample: 'docket' },
  dark: { bg: '#0d1117', panel: '#161b22', border: '#30363d', text: '#e6edf3', muted: '#8d96a0', accent: '#2f81f7', bar: '#161b22', barText: '#e6edf3', font: 'inherit', sample: 'docket' },
  green: { bg: '#0b1410', panel: '#111d17', border: '#24412f', text: '#d6f2e0', muted: '#8fb39d', accent: '#2bff88', bar: '#0b1410', barText: '#2bff88', font: "'Barlow Condensed', sans-serif", sample: 'DOCKET' },
  g6: { bg: '#e2e2e0', panel: '#f1f1ef', border: '#8a8a88', text: '#1b1b1b', muted: '#4f4f4f', accent: '#1b1b1b', bar: '#1b1b1b', barText: '#f1f1ef', font: "'Fusion Pixel KO', monospace", sample: '[docket]' },
};
// The menu in two groups: what everyone sets, then what only some people need. The first pane opens by default.
const PANE_GROUPS = [
  ['nav_basic', [['methods', 'methods'], ['lang', 'language'], ['theme', 'theme'], ['account', 'account']]],
  ['nav_advanced', [['connections', 'connections'], ['skills', 'skillsPane'], ['tocReader', 'tocPane'], ['workspace', 'nav_workspace']]],
];
const PANES = PANE_GROUPS.flatMap(([, panes]) => panes);
const SAVED_PANES = ['workspace', 'methods', 'connections', 'tocReader'];
// Panes that read the settings but have nothing to save
const READ_PANES = ['skills']; // panes saved with the Save button; the rest apply at once
// Reasoning levels each kind of connection takes ('' leaves it to the CLI).
const EFFORTS = { claude: ['', 'low', 'medium', 'high', 'xhigh', 'max'] };
// Connections that pick a model: Claude Code by its aliases, a local LLM from its model server.
const PICKS_MODEL = ['claude', 'local'];
// The steps a method picks a step skill for, with the input each gives and the outputs it takes (server/layers.js).
const STEPS = {
  part: { input: 'part-text', outputs: ['notes', 'outline', 'markdown'] },
  piece: { input: 'piece-text', outputs: ['notes'] },
  join: { input: 'part-inputs', outputs: ['notes', 'outline', 'markdown'] },
  book: { input: 'book-inputs', outputs: ['notes', 'outline', 'markdown'] },
};
const LAYER_ORDER = ['step', 'module', 'function', 'legacy'];
const DEFAULT_STYLE = 'docket-notebooks-study-notes';
const stepsFor = (style) => Object.fromEntries(Object.keys(STEPS).map((s) => [s, `${style}-${s}`]));

/** A skill's title and description in the page's language, where the skill gives them (metadata title-<lang>), else as written. */
const skTitle = (k) => k?.titles?.[lang] || k?.title || '';
const skDesc = (k) => k?.descriptions?.[lang] || k?.description || '';

/** The step skills that fit a step; a skill of before the layers only when the method has it there already. */
function stepChoices(slot, current) {
  const want = STEPS[slot];
  return sd.skills.filter((k) => (k.layer === 'step' && k.input === want.input && want.outputs.includes(k.output)) || (k.layer === 'legacy' && k.name === current));
}

/** Styles that have a step skill for every step (<style>-part, -piece, -join, -book): picking one fills all four. */
function styles() {
  const names = new Set(sd.skills.filter((k) => k.layer === 'step').map((k) => k.name));
  return sd.skills.filter((k) => k.layer === 'step' && k.name.endsWith('-part')).map((k) => k.name.slice(0, -'-part'.length))
    .filter((p) => Object.keys(STEPS).every((s) => names.has(`${p}-${s}`)))
    .map((p) => { const k = sd.skills.find((x) => x.name === p); return { prefix: p, title: skTitle(k) || p, desc: skDesc(k) }; });
}

/** Why a skill can't be used for a step, in one phrase (server/layers.js and skills.js compose). */
const problemText = (p) => (p ? tr(`pb_${p.code}`, p) : '');
const OUT_LANGS = ['auto', 'ko', 'ja', 'en', 'zh', 'de', 'fr', 'es'];
const LANG_NAMES = { ko: '한국어', ja: '日本語', en: 'English', zh: '中文', de: 'Deutsch', fr: 'Français', es: 'Español' };
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

// The settings being edited: { settings, skills, memory, sel: { method, connection }, models: { connId: [...] }, checks: { connId: text }, error }
let sd = null;

async function loadSettings() {
  const r = await api('/api/settings');
  const st = r.data.settings;
  sd = { ...r.data, sel: { method: st.methods[0]?.id || null, connection: st.connections[0]?.id || null }, models: {}, checks: {}, error: '', note: '', wsName: ws?.workspace.name || '', open: new Set() };
}

const opt = (value, label, cur) => `<option value="${esc(value)}"${value === cur ? ' selected' : ''}>${esc(label)}</option>`;
const row = (label, control) => `<div class="form-row"><label>${esc(label)}</label>${control}</div>`;
// A folded part of a pane, for what most people never change. It stays open or closed across redraws (sd.open).
const fold = (key, label, inner) => `<details class="fold" data-fold="${esc(key)}"${sd.open?.has(key) ? ' open' : ''}><summary>${esc(label)}</summary><div class="fold-body">${inner}</div></details>`;
const listRows = (items, sel, kind) => `<div class="mlist">${items.map((x) => `<button type="button" class="mrow${x.id === sel ? ' on' : ''}" data-sel-${kind}="${esc(x.id)}"><b>${esc(x.name || tr(kind === 'method' ? 'newMethod' : 'newConnection'))}</b>${x.description ? `<span>${esc(x.description)}</span>` : ''}</button>`).join('')}</div>`;

async function loadModels(connId) {
  const c = sd.settings.connections.find((x) => x.id === connId);
  if (!c) return;
  sd.checks[connId] = '…';
  const r = await api('/api/connections/check', { method: 'POST', body: { connection: c } });
  if (r.data.models) {
    sd.models[connId] = r.data.models;
    sd.checks[connId] = c.kind === 'local' ? tr('conn_ok_server', { n: r.data.models.length }) : tr('conn_ok_cli', { name: tr(`kind_${c.kind}`) });
  } else {
    sd.models[connId] = null;
    sd.checks[connId] = tr('conn_err');
  }
  if (route().view === 'settings') renderSettings(route().pane);
}

function methodsPane() {
  const st = sd.settings;
  if (!st.connections.length) return `<h3>${esc(tr('methods'))}</h3>${setupCard()}`;
  const m = st.methods.find((x) => x.id === sd.sel.method);
  let form = '';
  if (m) {
    const models = sd.models[m.connection];
    const kind = st.connections.find((c) => c.id === m.connection)?.kind;
    if (PICKS_MODEL.includes(kind) && models === undefined) loadModels(m.connection);
    const modelCtl = models?.length
      ? `<select data-m="model">${(models.some((x) => x.id === m.model) || !m.model ? '' : opt(m.model, m.model, m.model))}${opt('', kind === 'claude' ? tr('model_default') : '', m.model)}${models.map((x) => opt(x.id, x.id, m.model)).join('')}</select>`
      : `<input data-m="model" value="${esc(m.model)}" spellcheck="false">`;
    // What most people set: the name, the AI, the model, the style and the language. The rest is folded.
    const advanced = `${EFFORTS[kind] ? row(tr('f_effort'), `<select data-m="effort">${EFFORTS[kind].map((e) => opt(e, e || tr('eff_default'), m.effort)).join('')}</select>`) : ''}
      ${stepRows(m)}
      <h4>${esc(tr('limits'))}</h4><p class="help">${esc(tr('limits_help'))}</p>
      ${row(tr('f_context'), `<input data-m="contextTokens" type="number" min="2048" value="${esc(m.contextTokens)}">`)}
      ${row(tr('f_maxout'), `<input data-m="maxOutputTokens" type="number" min="256" value="${esc(m.maxOutputTokens)}">`)}
      ${row(tr('f_timeout'), `<input data-m="timeoutMin" type="number" min="1" value="${esc(Math.round(m.timeoutSec / 60))}">`)}`;
    form = `<h4>${esc(m.name || tr('newMethod'))}</h4>
      ${row(tr('f_name'), `<input data-m="name" value="${esc(m.name)}" maxlength="80">`)}
      ${row(tr('f_desc'), `<input data-m="description" value="${esc(m.description)}" maxlength="200">`)}
      ${row(tr('f_connection'), `<select data-m="connection">${st.connections.map((c) => opt(c.id, c.name, m.connection)).join('')}</select>`)}
      ${PICKS_MODEL.includes(kind) ? row(tr('f_model'), modelCtl) : ''}
      ${styleRow(m)}
      ${row(tr('f_language'), `<select data-m="language">${OUT_LANGS.map((l) => opt(l, l === 'auto' ? tr('lang_auto') : LANG_NAMES[l], m.language)).join('')}</select>`)}
      ${fold(`method-${m.id}`, tr('advanced'), advanced)}
      ${row('', `<span><button class="btn btn-danger" type="button" data-act="delMethod">${esc(tr('delMethod'))}</button></span>`)}`;
  }
  return `<h3>${esc(tr('methods'))}</h3><p class="help">${esc(tr('methods_help'))}</p>${st.methods.length ? listRows(st.methods, sd.sel.method, 'method') : ''}
    <p class="inline"><button class="btn" type="button" data-act="setup">${esc(tr('setup_open'))}</button><button class="btn" type="button" data-act="addMethod">+ ${esc(tr('addMethod'))}</button></p>${form}`;
}

/** The style of a method's notes: one choice that sets the skill of every step, with what it writes. */
function styleRow(m) {
  const steps = (m.steps ||= stepsFor(DEFAULT_STYLE));
  const list = styles();
  const style = list.find((s) => Object.keys(STEPS).every((k) => steps[k] === `${s.prefix}-${k}`));
  return `<div class="form-row top"><label>${esc(tr('f_style'))}</label><span class="stack"><select data-mstyle>${style ? '' : opt('', tr('style_mixed'), '')}${list.map((s) => opt(s.prefix, s.title, style?.prefix || '')).join('')}</select>${style?.desc ? `<span class="help">${esc(style.desc)}</span>` : ''}</span></div>`;
}

/**
 * A method's step skills, one per step, offered only among those that fit it (the style above sets all four).
 * A skill written before the layers (moved from the method's one skill) is said so.
 */
function stepRows(m) {
  const steps = (m.steps ||= stepsFor(DEFAULT_STYLE));
  const rows = Object.keys(STEPS).map((slot) => {
    const choices = stepChoices(slot, steps[slot]);
    const missing = choices.some((k) => k.name === steps[slot]) ? '' : opt(steps[slot], tr('step_missing', { name: steps[slot] }), steps[slot]);
    const legacy = sd.skills.find((k) => k.name === steps[slot])?.layer === 'legacy' ? `<span class="help">${esc(tr('step_legacy'))}</span>` : '';
    return `<div class="form-row top"><label>${esc(tr(`step_${slot}`))}</label><span class="stack"><select data-ms="${slot}">${missing}${choices.map((k) => opt(k.name, skTitle(k), steps[slot])).join('')}</select>${legacy}</span></div>`;
  }).join('');
  return `<h4>${esc(tr('f_steps'))}</h4><p class="help">${esc(tr('steps_help'))}</p>${rows}`;
}

function connectionsPane() {
  const st = sd.settings;
  const c = st.connections.find((x) => x.id === sd.sel.connection);
  let form = '';
  if (c) {
    form = `<h4>${esc(c.name || tr('newConnection'))}</h4>
      ${row(tr('f_name'), `<input data-c="name" value="${esc(c.name)}" maxlength="80">`)}
      ${row(tr('f_kind'), `<select data-c="kind">${opt('local', tr('kind_local'), c.kind)}${opt('claude', tr('kind_claude'), c.kind)}</select>`)}
      ${c.kind === 'local'
        ? `<div class="form-row top"><label>${esc(tr('f_server'))}</label><span class="stack"><input data-c="baseUrl" value="${esc(c.baseUrl || '')}" placeholder="http://127.0.0.1:8080/v1" spellcheck="false"><span class="help">${esc(tr('server_help'))}</span></span></div>`
        : row(tr('f_bin'), `<input data-c="bin" value="${esc(c.bin || '')}" placeholder="claude" spellcheck="false">`)}
      ${row('', `<span class="inline"><button class="btn" type="button" data-act="checkConn">${esc(tr('checkConn'))}</button>${sd.checks[c.id] ? `<span class="help">${esc(sd.checks[c.id])}</span>` : ''}</span>`)}
      ${fold(`conn-${c.id}`, tr('advanced'), `<div class="form-row top"><label>${esc(tr('f_runs'))}</label><span class="stack">${c.kind === 'local'
        ? `<input data-c="runsDir" value="${esc(c.runsDir || '')}" placeholder="${esc(sd.records?.local || '')}" spellcheck="false"><span class="help">${esc(tr('runs_local'))}</span>`
        : `<span class="mono path">${esc(sd.records?.claude || '')}</span><span class="help">${esc(tr('runs_claude'))}</span>`}</span></div>
        ${c.kind === 'local' ? memoryRows() : ''}`)}
      ${row('', `<span><button class="btn btn-danger" type="button" data-act="delConnection">${esc(tr('delConnection'))}</button></span>`)}`;
  }
  return `<h3>${esc(tr('connections'))}</h3><p class="help">${esc(tr('connections_help'))}</p>${st.connections.length ? listRows(st.connections, sd.sel.connection, 'connection') : ''}
    <p><button class="btn" type="button" data-act="addConnection">+ ${esc(tr('addConnection'))}</button></p>${form}`;
}

/**
 * The skills: where your own skills are (the workspace's skills folder, Claude Code's or the Agent Skills folder),
 * each with where it was read from, the docket-notebooks plugin for Claude Code, installing the app's skills into
 * the Agent Skills folder, and each skill opened read-only with its files and a copy to customise. Its folder and why
 * a copy was passed over are shown only when they apply.
 */
function skillsPane() {
  const sp = sd.skillPlaces || { where: 'app', places: {} };
  const placeName = (p) => tr(`sk_place_${p}`);
  const options = ['app', 'claude', 'agents'].map((p) => {
    const here = p === 'app' || sp.places[p]?.available;
    return `<option value="${p}"${sp.where === p ? ' selected' : ''}${here ? '' : ' disabled'}>${esc(here ? placeName(p) : tr('sk_notHere', { place: placeName(p) }))}</option>`;
  }).join('');
  const done = sd.skillNote ? `<p class="help">${esc(sd.skillNote)}</p>` : '';
  const where = `<div class="form-row"><label>${esc(tr('sk_where'))}</label><select data-skills-place>${options}</select></div>`;
  const sel = sd.sel.skill || sd.skills[0]?.name;
  // Grouped by layer: steps first (what a method picks), then modules and function skills, then skills of before the layers.
  const rows = LAYER_ORDER.map((layer) => {
    const of = sd.skills.filter((k) => k.layer === layer);
    // A skill read from somewhere other than the app says where
    const from = (k) => (k.from && k.from !== 'app' ? ` <span class="sk-from">${esc(tr(`sk_from_${k.from}`))}</span>` : '');
    return of.length ? `<h5 class="sk-layer">${esc(tr(`layer_${layer}`))}</h5><div class="mlist">${of.map((k) => `<button type="button" class="mrow${k.name === sel ? ' on' : ''}" data-sel-skill="${esc(k.name)}"><b>${esc(skTitle(k))}${from(k)}</b><span>${esc(skDesc(k))}</span></button>`).join('')}</div>` : '';
  }).join('');
  const k = sd.skills.find((x) => x.name === sel);
  const files = sd.skillFiles?.[sel];
  if (k && files === undefined && sd.open.has('skills-own')) loadSkill(sel);
  const problem = files?.problem ? `<p class="note err">${esc(tr('sk_problem', { place: placeName(sp.where), why: tr(`sk_pb_${files.problem.code}`, { file: files.problem.file || '' }) }))}</p>` : '';
  const copy = k ? `<div class="form-row"><label>${esc(tr('sk_copy'))}</label><span class="stack"><span class="inline"><input data-sk-copy-name value="${esc(sd.copyName || '')}" placeholder="${esc(tr('sk_copy_name'))}" spellcheck="false" autocomplete="off"><button class="btn" type="button" data-sk-copy="${esc(k.name)}">${esc(tr('sk_copy_btn'))}</button></span><span class="help">${esc(tr('sk_copy_help', { dir: sp.own || '' }))}</span></span></div>` : '';
  const list = files ? [['SKILL.md', files.system], ...(files.prompt != null ? [['prompt.md', files.prompt]] : []), ...Object.entries(files.prompts || {}).map(([l, t]) => [`${l}.md`, t]), ...(files.register ? [['register.json', JSON.stringify(files.register, null, 2)]] : [])] : [];
  const shape = k && k.layer !== 'legacy' ? `<dt>${esc(tr('sk_layer'))}</dt><dd>${esc(tr(`layer1_${k.layer}`))}</dd><dt>${esc(tr('sk_io'))}</dt><dd class="mono">${esc(`${k.input} → ${k.output}`)}</dd>${k.uses.length ? `<dt>${esc(tr('sk_uses'))}</dt><dd class="mono">${esc(k.uses.join(', '))}</dd>` : ''}` : '';
  const detail = k ? `<h4>${esc(skTitle(k))}</h4>
    <dl class="about"><dt>${esc(tr('sk_name'))}</dt><dd class="mono">${esc(k.name)}</dd>${shape}${files?.dir ? `<dt>${esc(tr('sk_dir'))}</dt><dd class="mono">${esc(files.dir)}</dd>` : ''}</dl>
    ${k.layer === 'legacy' ? `<p class="help">${esc(tr('sk_legacy_help'))}</p>` : ''}
    ${problem}${copy}${list.map(([f, t]) => `<details class="sk-file"><summary class="mono">${esc(f)}</summary><pre>${esc(t)}</pre></details>`).join('')}` : '';
  // First the styles a summary method picks from; reading, copying and installing skills is folded.
  const styleList = `<div class="mlist">${styles().map((x) => `<div class="mrow"><b>${esc(x.title)}</b>${x.desc ? `<span>${esc(x.desc)}</span>` : ''}</div>`).join('')}</div>`;
  const own = sd.open.has('skills-own')
    ? `<p class="help">${esc(tr('sk_help'))}</p>${where}${done}${rows}${detail}${pluginPart()}${installPart()}` : '';
  return `<h3>${esc(tr('skillsPane'))}</h3><p class="help">${esc(tr('sk_styles_help'))}</p>${styleList}${fold('skills-own', tr('sk_own'), own)}`;
}

/** The docket-notebooks plugin for Claude Code: whether it is installed, and how to install it. Asked once per visit. */
function pluginPart() {
  if (sd.plugin === undefined) { sd.plugin = null; loadPlugin(false); }
  const p = sd.plugin;
  const state = p ? tr(`sk_plugin_${p.state}`, { version: p.version }) : tr('sk_plugin_wait');
  const how = p ? `<pre class="mono">/plugin marketplace add ${esc(p.marketplace)}\n/plugin install docket-notebooks@docket-notebooks</pre>` : '';
  return `<h4>${esc(tr('sk_plugin'))}</h4><p class="help">${esc(tr('sk_plugin_help'))}</p>
    <div class="form-row"><label>${esc(tr('sk_plugin_state'))}</label><span class="inline"><span>${esc(state)}</span><button class="btn" type="button" data-act="pluginCheck">${esc(tr('sk_plugin_check'))}</button></span></div>
    ${p && p.state !== 'on' ? `<p class="help">${esc(tr('sk_plugin_how'))}</p>${how}` : ''}`;
}

async function loadPlugin(fresh) {
  const r = await api('/api/skills/plugin', { method: 'POST', body: { fresh } });
  if (!sd) return;
  sd.plugin = r.ok ? r.data.plugin : { state: 'none', version: '', marketplace: '' };
  if (route().view === 'settings' && route().pane === 'skills') renderSettings('skills');
}

/** Installing the app's skills into the Agent Skills folder, like a plugin: one button, and where each skill stands. */
function installPart() {
  const it = sd.installs?.agents;
  if (!it) return '';
  const count = (st) => it.skills.filter((x) => x.state === st).length;
  const states = ['current', 'new_version', 'missing', 'edited'].filter((st) => count(st)).map((st) => tr(`sk_inst_${st}`, { n: count(st) })).join(' · ');
  const edited = it.skills.filter((x) => x.state === 'edited').map((x) => `<span class="inline"><span class="mono">${esc(x.name)}</span><button class="btn" type="button" data-sk-install-as="agents" data-name="${esc(x.name)}">${esc(tr('sk_inst_as'))}</button></span>`).join('');
  const needed = count('missing') + count('new_version') > 0;
  return `<h4>${esc(tr('sk_inst'))}</h4><p class="help">${esc(tr('sk_inst_help'))}</p>${sd.installNote ? `<p class="help">${esc(sd.installNote)}</p>` : ''}
    <div class="form-row top"><label>${esc(tr('sk_place_agents'))}</label><span class="stack">
      <span class="inline"><button class="btn" type="button" data-sk-install="agents"${needed ? '' : ' disabled'}>${esc(tr('sk_inst_btn'))}</button><span class="help mono">${esc(it.dir)}</span></span>
      <span class="help">${esc(states)}</span>${edited ? `<span class="help">${esc(tr('sk_inst_editedHelp'))}</span>${edited}` : ''}</span></div>`;
}

/** Installs into the Agent Skills folder, or one skill there under a new name; then reads the skills again. */
async function installCall(url, body) {
  const r = await api(url, { method: 'POST', body });
  sd.installNote = !r.ok ? tr('sk_failed') : r.data.as ? tr('sk_installedAs', { name: r.data.as })
    : [['installed', 'sk_installed'], ['updated', 'sk_updated'], ['kept', 'sk_kept']].filter(([f]) => r.data[f]?.length).map(([f, key]) => tr(key, { n: r.data[f].length })).join(' ');
  if (r.ok) { sd.installs = r.data.installs; if (r.data.skillPlaces) sd.skillPlaces = r.data.skillPlaces; }
  sd.skillFiles = {};
  renderSettings('skills');
}

/** Changes where skills are read from, or copies a skill to customise; then reads the skills again. */
async function skillsCall(url, method, body) {
  const r = await api(url, { method, body });
  sd.skillNote = r.ok && r.data.name ? tr('sk_copied', { name: r.data.name, dir: r.data.dir })
    : r.ok ? '' : tr(r.data?.error === 'name' ? 'sk_copy_err_name' : r.data?.error === 'taken' ? 'sk_copy_err_taken' : 'sk_failed');
  if (r.ok && r.data.skillPlaces) { sd.skillPlaces = r.data.skillPlaces; sd.settings.skillsFrom = r.data.skillPlaces.where; }
  if (r.ok && r.data.skills) sd.skills = r.data.skills;
  if (r.ok && r.data.name) { sd.sel.skill = r.data.name; sd.copyName = ''; }
  sd.skillFiles = {};
  renderSettings('skills');
}

async function loadSkill(name) {
  (sd.skillFiles ||= {})[name] = null;
  const r = await api(`/api/skills/${encodeURIComponent(name)}`);
  sd.skillFiles[name] = r.ok ? r.data.skill : null;
  if (route().view === 'settings') renderSettings(route().pane);
}

/** The model that reads a PDF's contents page at registration, or none (headings only). */
function tocPane() {
  const st = sd.settings;
  const t = (st.tocReader ||= { connection: '', model: '' });
  const picks = PICKS_MODEL.includes(st.connections.find((c) => c.id === t.connection)?.kind);
  const models = picks ? sd.models[t.connection] : null;
  if (picks && models === undefined) loadModels(t.connection);
  const modelCtl = models?.length
    ? `<select data-toc="model">${opt('', '', t.model)}${models.map((x) => opt(x.id, x.id, t.model)).join('')}</select>`
    : `<input data-toc="model" value="${esc(t.model)}" spellcheck="false">`;
  return `<h3>${esc(tr('tocPane'))}</h3><p class="help">${esc(tr('toc_help'))}</p>
    ${row(tr('f_connection'), `<select data-toc="connection">${opt('', tr('toc_none'), t.connection)}${st.connections.map((c) => opt(c.id, c.name, t.connection)).join('')}</select>`)}
    ${picks ? row(tr('f_model'), modelCtl) : ''}`;
}

/** The memory check before each call to a model server on this PC: one setting for every local LLM and workspace. */
function memoryRows() {
  const m = sd.settings.memory;
  return `<h4>${esc(tr('memoryPane'))} <span class="all-ws">${esc(tr('allWs'))}</span></h4><p class="help">${esc(tr('mem_help'))} ${esc(tr('mem_allWs'))}</p>
    ${row(tr('mem_use'), `<label class="inline"><input type="checkbox" data-mem="enabled" ${m.enabled ? 'checked' : ''}>${esc(tr('mem_enabled'))}</label>`)}
    ${row(tr('f_minFree'), `<input data-mem="minAvailableGB" type="number" min="0" step="0.5" value="${esc(m.minAvailableGB)}">`)}
    ${row(tr('f_maxUsed'), `<input data-mem="maxUsedPercent" type="number" min="1" max="100" value="${esc(m.maxUsedPercent)}">`)}
    ${row(tr('f_interval'), `<input data-mem="checkIntervalSec" type="number" min="5" value="${esc(m.checkIntervalSec)}">`)}
    <p class="help">${esc(tr('mem_now', { free: sd.memory.freeGB, total: sd.memory.totalGB, used: sd.memory.usedPercent }))}</p>`;
}

function renderSettings(pane) {
  setMid();
  $('#hdrTools').innerHTML = '';
  if (pane === 'memory') pane = 'connections'; // the memory check moved into a local LLM connection
  if (!PANES.some(([id]) => id === pane)) pane = PANES[0][0];
  if ((SAVED_PANES.includes(pane) || READ_PANES.includes(pane)) && !sd) { $('#main').innerHTML = ''; loadSettings().then(() => renderSettings(pane)); return; }
  const cur = window.docketTheme.current();
  const cards = [['', 'tSystem', [PREVIEW.light, PREVIEW.dark]], ['light', 'tLight', [PREVIEW.light]], ['dark', 'tDark', [PREVIEW.dark]], ['green', 'tGreen', [PREVIEW.green]], ['g6', 'tPixel', [PREVIEW.g6]]]
    .map(([id, label, parts]) => `<button type="button" class="theme-card${cur === id ? ' on' : ''}" role="radio" aria-checked="${cur === id}" data-theme-pick="${id}">
      <span class="prev" aria-hidden="true">${parts.map((p) => `<span class="prev-part" style="background:${p.bg}">
        <span class="prev-bar" style="background:${p.bar};color:${p.barText};font-family:${p.font};box-shadow:inset 0 -1px 0 ${p.border}">${esc(p.sample)}</span>
        <span class="prev-body"><i style="height:18px;background:${p.panel};box-shadow:inset 0 0 0 1px ${p.border}"></i><i style="height:6px;width:70%;background:${p.text}"></i><i style="height:5px;width:50%;background:${p.muted}"></i><i style="margin-top:auto;height:10px;width:44%;background:${p.accent}"></i></span>
      </span>`).join('')}</span>
      <span class="hint">${esc(tr(label))}</span></button>`).join('');
  const langs = Object.entries(LANGS).map(([id, label]) => `<button type="button" class="radio${lang === id ? ' on' : ''}" role="radio" aria-checked="${lang === id}" data-lang-pick="${id}"><span class="ring"></span>${esc(label)}</button>`).join('');
  const body = pane === 'workspace'
    ? `<h3>${esc(ws?.workspace.name || '')}</h3><p class="help">${esc(tr('ws_help'))}</p>
      ${row(tr('ws_name'), `<input data-ws-name maxlength="40" value="${esc(sd.wsName)}">`)}`
    : pane === 'methods' ? methodsPane()
    : pane === 'connections' ? connectionsPane()
    : pane === 'tocReader' ? tocPane()
    : pane === 'skills' ? skillsPane()
        : pane === 'theme'
          ? `<h3>${esc(tr('theme'))}</h3><p class="help">${esc(tr('themeHelp'))}</p><div class="theme-grid" role="radiogroup" aria-label="${esc(tr('theme'))}">${cards}</div>`
          : pane === 'lang'
            ? `<h3>${esc(tr('language'))}</h3><p class="help">${esc(tr('langHelp'))}</p><div class="radios" role="radiogroup" aria-label="${esc(tr('language'))}">${langs}</div>`
            : `<h3>${esc(tr('account'))}</h3><p class="help">${esc(tr('signedInAs', { name: user }))}</p>
              <p><button class="btn" type="button" data-act="signOut">${esc(tr('signOut'))}</button></p>
              <p class="help">${esc(tr('resetHelp'))}</p><p><code class="mono">node server/index.js --reset-password</code></p>`;
  const foot = SAVED_PANES.includes(pane)
    ? `<div class="sfoot">${sd.error ? `<span class="note err">${esc(sd.error)}</span>` : sd.note ? `<span class="help">${esc(sd.note)}</span>` : ''}<span class="grow"></span><button class="btn btn-primary" type="button" data-act="saveSettings">${esc(tr('save'))}</button></div>` : '';
  const scroll = $('.settings-pane')?.scrollTop || 0;
  $('#main').innerHTML = `<div class="spage"><h2>${esc(tr('settings'))}</h2><div class="sbox"><div class="settings-body">
    <nav class="settings-nav" aria-label="${esc(tr('settings'))}">${PANE_GROUPS.map(([group, panes]) => `<h5 class="nav-group">${esc(tr(group))}</h5>${panes.map(([id, label]) => `<a href="#settings/${id}" class="${pane === id ? 'on' : ''}">${esc(tr(label))}</a>`).join('')}`).join('')}</nav>
    <div class="settings-pane">${body}</div></div>${foot}</div></div>`;
  $('.settings-pane').scrollTop = scroll;
}

async function saveSettings() {
  sd.error = '';
  sd.note = '';
  // The workspace's name is saved with the rest; the header follows it.
  if (ws && sd.wsName.trim() !== ws.workspace.name) {
    const n = await api('/api/workspaces', { method: 'PUT', body: { id: ws.workspace.id, name: sd.wsName } });
    if (!n.ok) { sd.error = tr(n.data?.error === 'workspace_name' ? 'err_workspace_name' : 'failed'); return renderSettings(route().pane); }
    await loadWorkspaces();
    sd.wsName = ws.workspace.name;
  }
  const r = await api('/api/settings', { method: 'PUT', body: { settings: sd.settings } });
  if (!r.ok && r.data?.error === 'method_skill' && r.data.step) {
    sd.error = tr('err_s_method_step', { method: sd.settings.methods[r.data.at]?.name || '', step: tr(`step_${r.data.step}`), why: problemText(r.data.problem) });
  } else if (!r.ok) {
    sd.error = tr(`err_s_${r.data.error}`) === `err_s_${r.data.error}` ? tr('failed') : tr(`err_s_${r.data.error}`);
  } else {
    sd.settings = r.data.settings;
    sd.note = tr('savedNote');
    methods = null; // the start pane reads them again
  }
  renderSettings(route().pane);
}

/** A field on the settings page changed: the draft follows. Text keeps its focus; choices redraw. */
function settingsInput(el, redraw) {
  const st = sd.settings;
  const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  if (el.dataset.m) {
    const m = st.methods.find((x) => x.id === sd.sel.method);
    const f = el.dataset.m;
    if (f === 'timeoutMin') m.timeoutSec = Math.max(1, val) * 60;
    else m[f] = val;
    if (f === 'connection') { m.model = ''; m.effort = ''; }
    if (f === 'model') { const info = sd.models[m.connection]?.find((x) => x.id === val); if (info?.context) m.contextTokens = info.context; }
  } else if (el.dataset.ms || el.dataset.mstyle !== undefined) {
    const m = st.methods.find((x) => x.id === sd.sel.method);
    if (el.dataset.ms) m.steps = { ...m.steps, [el.dataset.ms]: val };
    else if (val) m.steps = stepsFor(val);
  } else if (el.dataset.c) {
    const c = st.connections.find((x) => x.id === sd.sel.connection);
    c[el.dataset.c] = val;
    if (['bin', 'kind', 'baseUrl'].includes(el.dataset.c)) { delete sd.models[c.id]; delete sd.checks[c.id]; }
  } else if (el.dataset.toc) {
    st.tocReader[el.dataset.toc] = val;
    if (el.dataset.toc === 'connection') st.tocReader.model = '';
  } else if (el.dataset.mem) {
    st.memory[el.dataset.mem] = val;
  } else return;
  sd.note = '';
  if (redraw) renderSettings(route().pane);
}

function settingsAction(act) {
  const st = sd.settings;
  switch (act) {
    case 'addMethod': {
      const m = { id: newId(), name: '', description: '', connection: st.connections[0].id, model: '', effort: '', steps: stepsFor(DEFAULT_STYLE), language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 };
      st.methods.push(m);
      sd.sel.method = m.id;
      break;
    }
    case 'delMethod': st.methods = st.methods.filter((x) => x.id !== sd.sel.method); sd.sel.method = st.methods[0]?.id || null; break;
    case 'addConnection': {
      const c = { id: newId(), kind: 'local', name: '' };
      st.connections.push(c);
      sd.sel.connection = c.id;
      break;
    }
    case 'delConnection': st.connections = st.connections.filter((x) => x.id !== sd.sel.connection); sd.sel.connection = st.connections[0]?.id || null; break;
    case 'checkConn': loadModels(sd.sel.connection); break;
    case 'saveSettings': return saveSettings();
    default: return;
  }
  renderSettings(route().pane);
}

// ---------- render ----------
async function render() {
  $('#userName').textContent = user;
  renderWorkspaces();
  $('#settingsLink').textContent = tr('settings');
  const r = route();
  if (r.view === 'settings') return renderSettings(r.pane);
  sd = null; // leaving the settings page drops unsaved edits
  if (r.view === 'book') {
    if (book?.id !== r.id) {
      book = null;
      Object.assign(ui, { node: null, method: null, startError: '' });
      renderBook();
      if (!(await loadBook(r.id))) return;
    }
    return renderBook();
  }
  book = null;
  const res = await api('/api/books');
  books = res.data.books || [];
  return renderBooks();
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  if (!e.target.closest('#userMenu')) $('#userMenu').open = false;
  if (!e.target.closest('#wsMenu')) $('#wsMenu').open = false;
  const t = e.target.closest('button, a, [data-overlay]');
  if (!t) return;
  if (t.closest('#wsMenu nav')) {
    $('#wsMenu').open = false;
    if (t.dataset.wsCreate !== undefined) { modal = { type: 'ws', name: '', copyFrom: '' }; return renderWsDialog(); }
    if (t.dataset.ws && t.dataset.ws !== ws?.workspace.id) switchWorkspace(t.dataset.ws);
    return;
  }
  if (t.matches('[data-overlay]')) { if (e.target === t && !modal?.busy) { modal = null; renderDialog(); } return; }
  if (t.closest('#userMenu nav')) $('#userMenu').open = false;
  const d = t.dataset;
  if (d.themePick !== undefined) { window.docketTheme.apply(d.themePick); return render(); }
  if (d.langPick) {
    lang = d.langPick;
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    document.documentElement.lang = lang;
    return render();
  }
  if (d.node && book) { ui.node = d.node; return renderBook(); }
  if (d.skInstall) return installCall('/api/skills/install', { target: d.skInstall });
  if (d.skInstallAs) return installCall('/api/skills/install-as', { target: d.skInstallAs, name: d.name });
  if (d.skCopy) return skillsCall(`/api/skills/${encodeURIComponent(d.skCopy)}/copy`, 'POST', { as: (sd.copyName || '').trim() });
  if (d.act === 'pluginCheck' && sd) { sd.plugin = null; renderSettings('skills'); return loadPlugin(true); }
  if (d.selMethod) { sd.sel.method = d.selMethod; return renderSettings('methods'); }
  if (d.selSkill) { sd.sel.skill = d.selSkill; return renderSettings('skills'); }
  if (d.selConnection) { sd.sel.connection = d.selConnection; return renderSettings('connections'); }
  if (sd && ['addMethod', 'delMethod', 'addConnection', 'delConnection', 'checkConn', 'saveSettings'].includes(d.act)) return settingsAction(d.act);
  if (d.method) { ui.method = d.method; ui.startError = ''; return renderBook(); }
  if (modal?.type === 'setup') {
    if (d.setupPick) { modal.pick = d.setupPick; modal.model = ''; return renderSetup(); }
    if (d.setupStyle) { modal.style = d.setupStyle; return renderSetup(); }
    if (d.act === 'setupCheck') return setupCheck();
  }
  switch (d.act) {
    case 'start': return startBook();
    case 'pause': return bookAction('pause');
    case 'resume': return bookAction('resume');
    case 'retry': return bookAction(`nodes/${encodeURIComponent(ui.node)}/retry`);
    case 'retryFailed': return retryFailed();
    case 'fixLanguage': return fixLanguage();
    case 'add': modal = { type: 'add' }; renderAdd(); return $('#addFiles').click();
    case 'pickFiles': return $('#addFiles').click();
    case 'deleteAsk': modal = { type: 'delete' }; return renderDialog();
    case 'setup': return openSetup();
    case 'close': modal = null; return renderDialog();
    case 'attempts': return openAttempts();
    case 'resumOld': modal = { type: 'resumOld' }; return renderDialog();
    case 'cancelAsk': modal = { type: 'cancel' }; return renderDialog();
    case 'remakeAsk': modal = { type: 'remake' }; return renderDialog();
    case 'resum': modal = { type: 'resum' }; renderDialog(); return $('#resumReason').focus();
    case 'signOut': await api('/api/auth/logout', { method: 'POST' }); return location.reload();
    default:
  }
});

document.addEventListener('input', (e) => {
  if (modal?.type === 'setup' && e.target.dataset.setupUrl !== undefined) { modal.url = e.target.value; modal.urlModels = null; return; }
  if (sd && e.target.dataset.wsName !== undefined) { sd.wsName = e.target.value; sd.note = ''; return; }
  if (sd && e.target.dataset.skCopyName !== undefined) { sd.copyName = e.target.value; return; }
  if (sd && e.target.matches('input:not([type=checkbox])')) settingsInput(e.target, false);
});
document.addEventListener('change', (e) => {
  if (modal?.type === 'setup' && e.target.dataset.setupModel !== undefined) { modal.model = e.target.value; return renderSetup(); }
  if (e.target.id === 'addFiles') return addFiles(e.target.files);
  if (sd && e.target.dataset.skillsPlace !== undefined) return skillsCall('/api/skills/place', 'PUT', { place: e.target.value });
  if (sd && e.target.matches('select, input[type=checkbox]')) settingsInput(e.target, true);
});

document.addEventListener('submit', (e) => {
  if (e.target.id === 'addForm') e.preventDefault();
  if (e.target.id === 'deleteForm') { e.preventDefault(); if (!modal?.busy) submitDelete(); }
  if (e.target.id === 'setupForm') { e.preventDefault(); if (!modal?.busy) submitSetup(); }
  if (e.target.id === 'wsForm') { e.preventDefault(); if (!modal?.busy) submitWs(); }
  if (e.target.id === 'remakeForm') { e.preventDefault(); if (!modal?.busy) submitRemake(); }
  if (e.target.id === 'cancelForm') { e.preventDefault(); if (!modal?.busy) submitCancel(); }
  if (e.target.id === 'resumOldForm') { e.preventDefault(); if (!modal?.busy) submitResumOld(); }
  if (e.target.id === 'resumForm') { e.preventDefault(); if (!modal?.busy) submitResum(); }
});

// A folded part of the settings remembers whether it is open; the skills fold reads its files once opened.
document.addEventListener('toggle', (e) => {
  const key = e.target.dataset?.fold;
  if (!sd || !key || e.target.open === sd.open.has(key)) return;
  if (e.target.open) sd.open.add(key); else sd.open.delete(key);
  if (key === 'skills-own' && e.target.open) renderSettings('skills');
}, true);

// Going to another page closes a dialog, unless it is busy (books being added go on, and one opens at the end).
window.addEventListener('hashchange', () => {
  if (modal && !modal.busy) { modal = null; renderDialog(); }
  render();
});

(async () => {
  const r = await api('/api/auth');
  user = r.data.user || '';
  if (user) await loadWorkspaces();
  render();
})();
