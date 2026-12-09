// The app's skills as a Claude Code plugin: this repository is a marketplace (.claude-plugin/marketplace.json)
// with one plugin, docket-notebooks, whose skills are skills/. The user installs it inside Claude Code; the
// app only asks Claude Code whether it is there (claude plugin list --json), and never installs it.
// A summary calls the plugin's copy of a skill only when it says the same as the app's (see sameSkill),
// so a plugin a version behind never writes notes the app takes for the current skill's.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hashOf, parseFrontMatter } from './skills.js';

export const PLUGIN = 'docket-notebooks';
const TTL = 60_000;
const cache = new Map(); // bin -> { at, value }

/** A .js file runs with node (the tests' stand-in). */
const command = (bin, args) => (bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args]);

/** The plugin's entry in Claude Code's list (as `claude plugin list --json` prints it), or null. */
export function pluginIn(list) {
  if (!Array.isArray(list)) return null;
  const p = list.find((x) => typeof x?.id === 'string' && x.id.split('@')[0] === PLUGIN);
  return p ? { id: p.id, version: p.version || '', enabled: p.enabled !== false, dir: typeof p.installPath === 'string' ? p.installPath : null } : null;
}

/** Whether the plugin is installed in the Claude Code at bin: { id, version, enabled, dir } or null. Asked once a minute at most. */
export function claudePlugin(bin = 'claude') {
  const hit = cache.get(bin);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = new Promise((resolve) => {
    const [cmd, args] = command(bin, ['plugin', 'list', '--json']);
    execFile(cmd, args, { timeout: 30_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(pluginIn(JSON.parse(stdout))); } catch { resolve(null); }
    });
  });
  cache.set(bin, { at: Date.now(), value });
  return value;
}

/** Forgets what Claude Code said, so the next question asks again (after the user says they installed it). */
export const forgetPlugin = () => cache.clear();

/** Whether the plugin's copy of an app skill (its folder name) has the same SKILL.md as the app's. */
export function sameSkill(pluginDir, skill) {
  try {
    const mine = parseFrontMatter(fs.readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8'));
    const theirs = parseFrontMatter(fs.readFileSync(path.join(pluginDir, 'skills', skill.plugin, 'SKILL.md'), 'utf8'));
    return hashOf(theirs.body, JSON.stringify(theirs.meta)) === hashOf(mine.body, JSON.stringify(mine.meta));
  } catch {
    return false;
  }
}
