// Workspaces: separate worlds on one PC (for example work and personal). Each has its own bookshelf, settings,
// skills and run records; nothing is shared between them but the account and the PC-wide settings below.
//
// data/workspaces.json        the list: { list: [{ id, name }] }
// data/app.json               PC-wide settings: the memory check (one PC, one memory)
// data/workspaces/<id>/       settings.json, books/, skills/, runs/
// data/auth.json, data/claude-cwd/ and data/skills-installed.json stay where they are: the account, Claude Code's
// working folder and what was installed into the Agent Skills folder are the PC's.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.js';

export const DEFAULT_ID = 'default';
// What lived directly under data/ before workspaces, and belongs to the default workspace now
const MOVED = ['settings.json', 'books', 'skills', 'runs'];
// Settings that are the same in every workspace
export const APP_KEYS = ['memory'];
const NAME_MAX = 40;

const registryFile = (dataDir) => path.join(dataDir, 'workspaces.json');
export const appFile = (dataDir) => path.join(dataDir, 'app.json');
export const dataOf = (dataDir, id) => path.join(dataDir, 'workspaces', id);
export const validId = (id) => typeof id === 'string' && /^[a-z0-9]{1,12}$/.test(id);

const pick = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k)));
const omit = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

/** A name shown in the header: one line, trimmed, 1 to 40 characters; null otherwise. */
export function cleanName(name) {
  const n = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return n && n.length <= NAME_MAX ? n : null;
}

/**
 * Moves the data of a docket-notebooks without workspaces into the default workspace, and its PC-wide settings
 * into app.json. The list is written last, so a start that stops midway finishes the move next time; nothing is
 * deleted. Returns whether it ran.
 */
export function migrate(dataDir, name = 'Default') {
  if (fs.existsSync(registryFile(dataDir))) return false;
  const dir = dataOf(dataDir, DEFAULT_ID);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of MOVED) {
    const from = path.join(dataDir, f);
    if (fs.existsSync(from) && !fs.existsSync(path.join(dir, f))) fs.renameSync(from, path.join(dir, f));
  }
  const settingsFile = path.join(dir, 'settings.json');
  const saved = readJson(settingsFile, null);
  if (saved) {
    if (!fs.existsSync(appFile(dataDir))) writeJson(appFile(dataDir), pick(saved, APP_KEYS));
    writeJson(settingsFile, omit(saved, APP_KEYS));
  }
  writeJson(registryFile(dataDir), { list: [{ id: DEFAULT_ID, name }] });
  return true;
}

export function list(dataDir) {
  const reg = readJson(registryFile(dataDir), null);
  const items = Array.isArray(reg?.list) ? reg.list.filter((w) => validId(w?.id) && typeof w.name === 'string') : [];
  return items.length ? items : [{ id: DEFAULT_ID, name: 'Default' }];
}

/**
 * A new workspace: { id, name }. copyFrom: the id of a workspace whose settings (connections, summary methods,
 * contents reading, where skills are read from) the new one starts with; its books, skills and records are not copied.
 */
export function create(dataDir, { name, copyFrom } = {}) {
  const clean = cleanName(name);
  if (!clean) throw new Error('invalid name');
  const items = list(dataDir);
  let id;
  do id = `w${crypto.randomBytes(3).toString('hex')}`; while (items.some((w) => w.id === id));
  const dir = dataOf(dataDir, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const from = copyFrom && items.some((w) => w.id === copyFrom) ? readJson(path.join(dataOf(dataDir, copyFrom), 'settings.json'), null) : null;
  if (from) writeJson(path.join(dir, 'settings.json'), omit(from, APP_KEYS));
  const item = { id, name: clean };
  writeJson(registryFile(dataDir), { list: [...items, item] });
  return item;
}

export function rename(dataDir, id, name) {
  const clean = cleanName(name);
  if (!clean) throw new Error('invalid name');
  const items = list(dataDir);
  if (!items.some((w) => w.id === id)) throw new Error('not found');
  writeJson(registryFile(dataDir), { list: items.map((w) => (w.id === id ? { ...w, name: clean } : w)) });
  return clean;
}
