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

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { [HEADER]: apiToken(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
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
let modal = null; // { type: 'add', busy, error }
let methods = null; // [{ id, name, description }]
const ui = { node: null, method: null, startError: '' };

const route = () => {
  const h = location.hash.replace(/^#/, '');
  const [view, arg] = h.split('/');
  if (view === 'book' && arg) return { view: 'book', id: arg };
  if (view === 'settings') return { view: 'settings', pane: arg || 'lang' };
  return { view: 'books' };
};

// ---------- book list ----------
const bar = (p, done) => `<span class="bar${done ? ' done' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><i style="width:${p.total ? Math.round((p.done / p.total) * 100) : 0}%"></i></span>`;
function renderBooks() {
  $('#hdrMid').innerHTML = '';
  $('#hdrTools').innerHTML = `<button class="btn btn-primary" type="button" data-act="add">+ ${esc(tr('addBook'))}</button>`;
  const main = $('#main');
  if (!books) { main.innerHTML = ''; return; }
  if (!books.length) { main.innerHTML = `<div class="page"><p class="empty">${esc(tr('noBooks'))}</p></div>`; return; }
  main.innerHTML = `<div class="page"><div class="blist">${books.map((b) => `<a class="brow" href="#book/${esc(b.id)}">
    <span class="btitle">${esc(b.title)}</span>
    ${b.progress ? bar(b.progress, b.state === 'done') : ''}
    <span class="bstate st-${esc(b.state)}">${esc(tr(`st_${b.state}`))}</span></a>`).join('')}</div></div>`;
}

// ---------- book ----------
const nodeTitle = (n) => n.title || (n.label ? tr(`label_${n.label.kind}`, n.label) : '');
const findNode = (nodes, id) => { for (const n of nodes) { if (n.id === id) return n; const f = findNode(n.children, id); if (f) return f; } return null; };
const started = () => book && !['draft', 'unreadable'].includes(book.status);

function treeHtml(nodes) {
  return `<ul class="tree">${nodes.map((n) => {
    const st = n.skip ? 'skip' : started() ? book.nodes[n.id] || 'empty' : '';
    return `<li><button type="button" class="node${n.skip ? ' skip' : ''}${ui.node === n.id ? ' sel' : ''}" data-node="${esc(n.id)}"><span class="dot ${esc(st)}"></span><span class="t">${esc(nodeTitle(n))}</span></button>${n.children.length ? treeHtml(n.children) : ''}</li>`;
  }).join('')}</ul>`;
}

/** Why the book's next part has not started, in one sentence. */
function waitText(w) {
  if (!w) return '';
  if (w.kind === 'server') return tr('w_server', { time: new Date(w.until).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) });
  if (w.kind === 'memory' && w.need != null) return tr('w_memory', { free: w.free, need: w.need });
  if (w.kind === 'memory') return tr('w_memory_pct', { used: w.used, max: w.max });
  return '';
}

function nodePane() {
  const isBook = ui.node === 'book';
  const n = isBook ? null : findNode(book.toc.nodes, ui.node);
  const title = isBook ? tr('bookSummary') : nodeTitle(n);
  const st = isBook ? book.nodes.book : n.skip ? 'skip' : book.nodes[n.id] || 'empty';
  let line = tr(`n_${st}`);
  if (st === 'pending' || st === 'partial') {
    if (book.status === 'paused') line = tr('n_paused');
    else if (book.wait) line = waitText(book.wait);
    else if (book.state === 'queued') line = tr('n_queued');
  }
  return `<div class="article"><h1>${esc(title)}</h1><p class="state-line${st === 'failed' ? ' err' : ''}">${esc(line)}</p>
    ${st === 'failed' ? `<p><button class="btn" type="button" data-act="retry">${esc(tr('retry'))}</button></p>` : ''}</div>`;
}

function startPane() {
  const list = methods || [];
  return `<div class="start"><h2>${esc(tr('startTitle'))}</h2>
    ${list.length ? `<div class="radios" role="radiogroup">${list.map((m) => `<button type="button" class="radio${ui.method === m.id ? ' on' : ''}" role="radio" aria-checked="${ui.method === m.id}" data-method="${esc(m.id)}"><span class="ring"></span><span><b>${esc(m.name)}</b>${m.description ? `<span class="desc">${esc(m.description)}</span>` : ''}</span></button>`).join('')}</div>`
    : `<p class="muted">${esc(tr('noMethods'))}</p><p><a class="btn" href="#settings/methods">${esc(tr('toSettings'))}</a></p>`}
    ${ui.startError ? `<p class="note err">${esc(ui.startError)}</p>` : ''}
    ${list.length ? `<button class="btn btn-primary" type="button" data-act="start" ${ui.method ? '' : 'disabled'}>${esc(tr('start'))}</button>` : ''}</div>`;
}

function renderBook() {
  const main = $('#main');
  $('#hdrTools').innerHTML = '';
  if (!book) { $('#hdrMid').innerHTML = ''; main.innerHTML = ''; return; }
  $('#hdrMid').innerHTML = `<span class="cur-name">${esc(book.title)}</span>`;
  if (book.status === 'unreadable') {
    main.innerHTML = `<div class="page"><p class="empty">${esc(tr('unreadable'))}</p></div>`;
    return;
  }
  if (started()) {
    $('#hdrTools').innerHTML = `${book.progress ? bar(book.progress, book.status === 'done') : ''}
      ${book.status === 'running' ? `<button class="btn" type="button" data-act="pause">${esc(tr('pause'))}</button>` : ''}
      ${book.status === 'paused' ? `<button class="btn" type="button" data-act="resume">${esc(tr('resume'))}</button>` : ''}`;
  }
  if (started() && !ui.node) ui.node = 'book';
  const bookRow = started() ? `<ul class="tree"><li><button type="button" class="node top${ui.node === 'book' ? ' sel' : ''}" data-node="book"><span class="dot ${esc(book.nodes.book || '')}"></span><span class="t">${esc(tr('bookSummary'))}</span></button></li></ul>` : '';
  main.innerHTML = `<div class="layout"><aside class="side">${bookRow}${treeHtml(book.toc.nodes)}</aside>
    <section class="detail">${started() ? nodePane() : startPane()}</section></div>`;
}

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
  const r = await api(`/api/books/${encodeURIComponent(book.id)}/${path}`, { method: 'POST', body });
  if (!r.ok) toast(tr('failed'));
  await loadBook(book.id);
  renderBook();
}

// ---------- add a book ----------
function renderAdd() {
  if (!modal) { $('#modal').innerHTML = ''; return; }
  $('#modal').innerHTML = `<div class="overlay" data-overlay><form class="dlg add-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('addTitle'))}" id="addForm">
    <div class="dlg-head"><h2>${esc(tr('addTitle'))}</h2></div>
    <div class="dlg-body">
      <label class="field">${esc(tr('addPath'))}<input id="addPath" class="mono" autocomplete="off" spellcheck="false" placeholder="${esc(tr('addPathHint'))}" value="${esc(modal.path || '')}" ${modal.busy ? 'disabled' : ''}></label>
      ${modal.error ? `<p class="note err">${esc(modal.error)}</p>` : ''}
      <div class="dlg-foot"><button class="btn" type="button" data-act="close" ${modal.busy ? 'disabled' : ''}>${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="submit" ${modal.busy ? 'disabled' : ''}>${esc(modal.busy ? tr('adding') : tr('addRun'))}</button></div>
    </div></form></div>`;
  if (!modal.busy) $('#addPath').focus();
}

async function submitAdd() {
  const path = $('#addPath').value.trim();
  modal = { ...modal, path, busy: true, error: '' };
  renderAdd();
  const r = await api('/api/books', { method: 'POST', body: { path } });
  if (!r.ok) {
    modal = { ...modal, busy: false, error: tr(`err_${r.data.error}`) === `err_${r.data.error}` ? tr('failed') : tr(`err_${r.data.error}`) };
    return renderAdd();
  }
  modal = null;
  renderAdd();
  if (r.data.existing) toast(tr('already'));
  location.hash = `#book/${r.data.book.id}`;
}

// ---------- settings (the same page as docket-gits: menu on the left, one pane at a time) ----------
const PREVIEW = {
  light: { bg: '#f6f8fa', panel: '#ffffff', border: '#d0d7de', text: '#1f2328', muted: '#656d76', accent: '#0969da', bar: '#ffffff', barText: '#1f2328', font: 'inherit', sample: 'docket' },
  dark: { bg: '#0d1117', panel: '#161b22', border: '#30363d', text: '#e6edf3', muted: '#8d96a0', accent: '#2f81f7', bar: '#161b22', barText: '#e6edf3', font: 'inherit', sample: 'docket' },
  green: { bg: '#0b1410', panel: '#111d17', border: '#24412f', text: '#d6f2e0', muted: '#8fb39d', accent: '#2bff88', bar: '#0b1410', barText: '#2bff88', font: "'Barlow Condensed', sans-serif", sample: 'DOCKET' },
  g6: { bg: '#e2e2e0', panel: '#f1f1ef', border: '#8a8a88', text: '#1b1b1b', muted: '#4f4f4f', accent: '#1b1b1b', bar: '#1b1b1b', barText: '#f1f1ef', font: "'Fusion Pixel KO', monospace", sample: '[docket]' },
};
const PANES = [['methods', 'methods'], ['connections', 'connections'], ['memory', 'memoryPane'], ['lang', 'language'], ['theme', 'theme'], ['account', 'account']];
const SAVED_PANES = ['methods', 'connections', 'memory']; // panes saved with the Save button; the rest apply at once
const OUT_LANGS = ['auto', 'ko', 'ja', 'en', 'zh', 'de', 'fr', 'es'];
const LANG_NAMES = { ko: '한국어', ja: '日本語', en: 'English', zh: '中文', de: 'Deutsch', fr: 'Français', es: 'Español' };
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

// The settings being edited: { settings, skills, memory, sel: { method, connection }, models: { connId: [...] }, checks: { connId: text }, error }
let sd = null;

async function loadSettings() {
  const r = await api('/api/settings');
  const st = r.data.settings;
  sd = { ...r.data, sel: { method: st.methods[0]?.id || null, connection: st.connections[0]?.id || null }, models: {}, checks: {}, error: '', note: '' };
}

const opt = (value, label, cur) => `<option value="${esc(value)}"${value === cur ? ' selected' : ''}>${esc(label)}</option>`;
const row = (label, control) => `<div class="form-row"><label>${esc(label)}</label>${control}</div>`;
const listRows = (items, sel, kind) => `<div class="mlist">${items.map((x) => `<button type="button" class="mrow${x.id === sel ? ' on' : ''}" data-sel-${kind}="${esc(x.id)}"><b>${esc(x.name || tr(kind === 'method' ? 'newMethod' : 'newConnection'))}</b>${x.description ? `<span>${esc(x.description)}</span>` : ''}</button>`).join('')}</div>`;

async function loadModels(connId) {
  const c = sd.settings.connections.find((x) => x.id === connId);
  if (!c) return;
  sd.checks[connId] = '…';
  const r = await api('/api/connections/check', { method: 'POST', body: { connection: c } });
  if (r.data.models) {
    sd.models[connId] = r.data.models;
    const loaded = r.data.models.filter((m) => m.loaded).map((m) => m.id);
    sd.checks[connId] = loaded.length ? tr('conn_ok', { models: loaded.join(', ') }) : tr('conn_ok_none');
  } else {
    sd.models[connId] = null;
    sd.checks[connId] = tr(r.data.error === 'address' ? 'err_s_address' : 'conn_err');
  }
  if (route().view === 'settings') renderSettings(route().pane);
}

function methodsPane() {
  const st = sd.settings;
  if (!st.connections.length) return `<h3>${esc(tr('methods'))}</h3><p class="help">${esc(tr('noConnections'))}</p><p><a class="btn" href="#settings/connections">${esc(tr('connections'))}</a></p>`;
  const m = st.methods.find((x) => x.id === sd.sel.method);
  let form = '';
  if (m) {
    const models = sd.models[m.connection];
    if (models === undefined) loadModels(m.connection);
    const modelCtl = models?.length
      ? `<select data-m="model">${(models.some((x) => x.id === m.model) || !m.model ? '' : opt(m.model, m.model, m.model))}${opt('', '', m.model)}${models.map((x) => opt(x.id, x.id, m.model)).join('')}</select>`
      : `<input data-m="model" value="${esc(m.model)}" spellcheck="false">`;
    form = `<h4>${esc(m.name || tr('newMethod'))}</h4>
      ${row(tr('f_name'), `<input data-m="name" value="${esc(m.name)}" maxlength="80">`)}
      ${row(tr('f_desc'), `<input data-m="description" value="${esc(m.description)}" maxlength="200">`)}
      ${row(tr('f_connection'), `<select data-m="connection">${st.connections.map((c) => opt(c.id, c.name, m.connection)).join('')}</select>`)}
      ${row(tr('f_model'), modelCtl)}
      ${row(tr('f_effort'), `<select data-m="effort">${opt('off', tr('eff_off'), m.effort)}${opt('on', tr('eff_on'), m.effort)}</select>`)}
      ${row(tr('f_skill'), `<select data-m="skill">${sd.skills.map((k) => opt(k.name, k.title, m.skill)).join('')}</select>`)}
      ${row(tr('f_language'), `<select data-m="language">${OUT_LANGS.map((l) => opt(l, l === 'auto' ? tr('lang_auto') : LANG_NAMES[l], m.language)).join('')}</select>`)}
      <h4>${esc(tr('limits'))}</h4>
      ${row(tr('f_context'), `<input data-m="contextTokens" type="number" min="2048" value="${esc(m.contextTokens)}">`)}
      ${row(tr('f_maxout'), `<input data-m="maxOutputTokens" type="number" min="256" value="${esc(m.maxOutputTokens)}">`)}
      ${row(tr('f_timeout'), `<input data-m="timeoutMin" type="number" min="1" value="${esc(Math.round(m.timeoutSec / 60))}">`)}
      ${row('', `<span><button class="btn btn-danger" type="button" data-act="delMethod">${esc(tr('delMethod'))}</button></span>`)}`;
  }
  return `<h3>${esc(tr('methods'))}</h3>${st.methods.length ? listRows(st.methods, sd.sel.method, 'method') : ''}
    <p><button class="btn" type="button" data-act="addMethod">+ ${esc(tr('addMethod'))}</button></p>${form}`;
}

function connectionsPane() {
  const st = sd.settings;
  const c = st.connections.find((x) => x.id === sd.sel.connection);
  let form = '';
  if (c) {
    form = `<h4>${esc(c.name || tr('newConnection'))}</h4>
      ${row(tr('f_name'), `<input data-c="name" value="${esc(c.name)}" maxlength="80">`)}
      ${row(tr('f_kind'), `<select data-c="kind">${opt('local', tr('kind_local'), c.kind)}</select>`)}
      ${row(tr('f_baseUrl'), `<input data-c="baseUrl" value="${esc(c.baseUrl)}" placeholder="http://127.0.0.1:8080" spellcheck="false">`)}
      ${row(tr('f_checkLoaded'), `<span><input type="checkbox" data-c="checkLoaded" ${c.checkLoaded !== false ? 'checked' : ''}></span>`)}
      ${row(tr('f_jsonSchema'), `<span><input type="checkbox" data-c="jsonSchema" ${c.jsonSchema !== false ? 'checked' : ''}></span>`)}
      ${row('', `<span class="inline"><button class="btn" type="button" data-act="checkConn">${esc(tr('checkConn'))}</button>${sd.checks[c.id] ? `<span class="help">${esc(sd.checks[c.id])}</span>` : ''}</span>`)}
      ${row('', `<span><button class="btn btn-danger" type="button" data-act="delConnection">${esc(tr('delConnection'))}</button></span>`)}`;
  }
  return `<h3>${esc(tr('connections'))}</h3>${st.connections.length ? listRows(st.connections, sd.sel.connection, 'connection') : ''}
    <p><button class="btn" type="button" data-act="addConnection">+ ${esc(tr('addConnection'))}</button></p>${form}`;
}

function memoryPaneHtml() {
  const m = sd.settings.memory;
  return `<h3>${esc(tr('memoryPane'))}</h3>
    ${row(tr('mem_use'), `<label class="inline"><input type="checkbox" data-mem="enabled" ${m.enabled ? 'checked' : ''}>${esc(tr('mem_enabled'))}</label>`)}
    ${row(tr('f_minFree'), `<input data-mem="minAvailableGB" type="number" min="0" step="0.5" value="${esc(m.minAvailableGB)}">`)}
    ${row(tr('f_maxUsed'), `<input data-mem="maxUsedPercent" type="number" min="1" max="100" value="${esc(m.maxUsedPercent)}">`)}
    ${row(tr('f_interval'), `<input data-mem="checkIntervalSec" type="number" min="5" value="${esc(m.checkIntervalSec)}">`)}
    <p class="help">${esc(tr('mem_now', { free: sd.memory.freeGB, total: sd.memory.totalGB, used: sd.memory.usedPercent }))}</p>`;
}

function renderSettings(pane) {
  $('#hdrMid').innerHTML = '';
  $('#hdrTools').innerHTML = '';
  if (!PANES.some(([id]) => id === pane)) pane = 'methods';
  if (SAVED_PANES.includes(pane) && !sd) { $('#main').innerHTML = ''; loadSettings().then(() => renderSettings(pane)); return; }
  const cur = window.docketTheme.current();
  const cards = [['', 'tSystem', [PREVIEW.light, PREVIEW.dark]], ['light', 'tLight', [PREVIEW.light]], ['dark', 'tDark', [PREVIEW.dark]], ['green', 'tGreen', [PREVIEW.green]], ['g6', 'tPixel', [PREVIEW.g6]]]
    .map(([id, label, parts]) => `<button type="button" class="theme-card${cur === id ? ' on' : ''}" role="radio" aria-checked="${cur === id}" data-theme-pick="${id}">
      <span class="prev" aria-hidden="true">${parts.map((p) => `<span class="prev-part" style="background:${p.bg}">
        <span class="prev-bar" style="background:${p.bar};color:${p.barText};font-family:${p.font};box-shadow:inset 0 -1px 0 ${p.border}">${esc(p.sample)}</span>
        <span class="prev-body"><i style="height:18px;background:${p.panel};box-shadow:inset 0 0 0 1px ${p.border}"></i><i style="height:6px;width:70%;background:${p.text}"></i><i style="height:5px;width:50%;background:${p.muted}"></i><i style="margin-top:auto;height:10px;width:44%;background:${p.accent}"></i></span>
      </span>`).join('')}</span>
      <span class="hint">${esc(tr(label))}</span></button>`).join('');
  const langs = Object.entries(LANGS).map(([id, label]) => `<button type="button" class="radio${lang === id ? ' on' : ''}" role="radio" aria-checked="${lang === id}" data-lang-pick="${id}"><span class="ring"></span>${esc(label)}</button>`).join('');
  const body = pane === 'methods' ? methodsPane()
    : pane === 'connections' ? connectionsPane()
      : pane === 'memory' ? memoryPaneHtml()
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
    <nav class="settings-nav" aria-label="${esc(tr('settings'))}">${PANES.map(([id, label]) => `<a href="#settings/${id}" class="${pane === id ? 'on' : ''}">${esc(tr(label))}</a>`).join('')}</nav>
    <div class="settings-pane">${body}</div></div>${foot}</div></div>`;
  $('.settings-pane').scrollTop = scroll;
}

async function saveSettings() {
  sd.error = '';
  sd.note = '';
  const r = await api('/api/settings', { method: 'PUT', body: { settings: sd.settings } });
  if (!r.ok) {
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
    if (f === 'model') { const info = sd.models[m.connection]?.find((x) => x.id === val); if (info?.context) m.contextTokens = info.context; }
  } else if (el.dataset.c) {
    const c = st.connections.find((x) => x.id === sd.sel.connection);
    c[el.dataset.c] = val;
    if (el.dataset.c === 'baseUrl') { delete sd.models[c.id]; delete sd.checks[c.id]; }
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
      const m = { id: newId(), name: '', description: '', connection: st.connections[0].id, model: '', effort: 'off', skill: sd.skills[0]?.name || '', language: 'auto', contextTokens: 32768, maxOutputTokens: 8192, timeoutSec: 1200 };
      st.methods.push(m);
      sd.sel.method = m.id;
      break;
    }
    case 'delMethod': st.methods = st.methods.filter((x) => x.id !== sd.sel.method); sd.sel.method = st.methods[0]?.id || null; break;
    case 'addConnection': {
      const c = { id: newId(), kind: 'local', name: '', baseUrl: '', checkLoaded: true, jsonSchema: true };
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
  const t = e.target.closest('button, a, [data-overlay]');
  if (!t) return;
  if (t.matches('[data-overlay]')) { if (e.target === t && !modal?.busy) { modal = null; renderAdd(); } return; }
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
  if (d.selMethod) { sd.sel.method = d.selMethod; return renderSettings('methods'); }
  if (d.selConnection) { sd.sel.connection = d.selConnection; return renderSettings('connections'); }
  if (sd && ['addMethod', 'delMethod', 'addConnection', 'delConnection', 'checkConn', 'saveSettings'].includes(d.act)) return settingsAction(d.act);
  if (d.method) { ui.method = d.method; ui.startError = ''; return renderBook(); }
  switch (d.act) {
    case 'start': return startBook();
    case 'pause': return bookAction('pause');
    case 'resume': return bookAction('resume');
    case 'retry': return bookAction(`nodes/${encodeURIComponent(ui.node)}/retry`);
    case 'add': modal = { type: 'add' }; return renderAdd();
    case 'close': modal = null; return renderAdd();
    case 'signOut': await api('/api/auth/logout', { method: 'POST' }); return location.reload();
    default:
  }
});

document.addEventListener('input', (e) => { if (sd && e.target.matches('input:not([type=checkbox])')) settingsInput(e.target, false); });
document.addEventListener('change', (e) => { if (sd && e.target.matches('select, input[type=checkbox]')) settingsInput(e.target, true); });

document.addEventListener('submit', (e) => {
  if (e.target.id === 'addForm') { e.preventDefault(); if (!modal?.busy) submitAdd(); }
});

// Going to another page closes the add dialog, unless a file is being read (it then opens that book).
window.addEventListener('hashchange', () => {
  if (modal && !modal.busy) { modal = null; renderAdd(); }
  render();
});

(async () => {
  const r = await api('/api/auth');
  user = r.data.user || '';
  render();
})();
