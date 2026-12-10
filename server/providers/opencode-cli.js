// The user's OpenCode CLI, whatever version it is: where it is, what it says it is, and what its `opencode run`
// offers, read from its own --help (asked once per binary and change). docket-notebooks uses only the stable core
// and adapts to the rest:
//   format      --format json: the events a run is read from. Needed
//   standalone  a private server for the run. Where the CLI has a background service (--server), a run must have its
//               own, or it would run in that service, with that service's settings and outside the run's folder. Needed there
//   command     a skill by name; without it the skill's text goes into the message
//   title       no second model call to name the session; without it OpenCode may make one
// Another version than those in CHECKED still runs; the connection check says it was not checked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { command, onPath } from './agent-run.js';

/** The OpenCode versions docket-notebooks was checked with. */
export const CHECKED = ['1.19.6', '2.5.1'];

/** What a version of `opencode run` offers, from its --help text. */
export function parseRunHelp(text) {
  const t = String(text || '');
  const has = (flag) => new RegExp(`(^|[\\s,])--${flag}(?![\\w-])`, 'm').test(t);
  return { format: has('format') && /\bjson\b/.test(t), standalone: has('standalone'), server: has('server'), command: has('command'), title: has('title') };
}

/** Why this OpenCode can't write summaries, as the user can act on it, or null. */
export function capabilityProblem(caps, version) {
  const v = version ? `OpenCode ${version}` : 'This OpenCode';
  if (!caps) return `${v} did not answer \`opencode run --help\`, so docket-notebooks can't tell how to run it. Update OpenCode, or set the path of a working one in the connection.`;
  if (!caps.format) return `${v} lacks \`opencode run --format json\`, which docket-notebooks reads a run from. Update OpenCode.`;
  if (caps.server && !caps.standalone) return `${v} runs through a background service and lacks \`opencode run --standalone\`, so a run can't have its own settings. Update OpenCode.`;
  return null;
}

/**
 * Where OpenCode Desktop keeps the CLI it bundles (resources/opencode-cli of the app). Windows as it installs;
 * macOS and Linux by the same app layout.
 */
export function desktopBins(env = process.env, home = os.homedir(), platform = process.platform) {
  if (platform === 'win32') return env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe')] : [];
  if (platform === 'darwin') return ['/Applications/OpenCode.app/Contents/Resources/opencode-cli', path.join(home, 'Applications', 'OpenCode.app', 'Contents', 'Resources', 'opencode-cli')];
  return ['/opt/OpenCode/resources/opencode-cli'];
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * The opencode to run: the connection's command (a path, or a name looked up on PATH), else, when it is the default
 * name `opencode` and PATH has none, the CLI of OpenCode Desktop. null: not found.
 */
export function findBin(setting = '', env = process.env, home = os.homedir(), platform = process.platform) {
  const want = String(setting || '').trim() || 'opencode';
  if (path.isAbsolute(want) || want.includes('/') || want.includes('\\')) return isFile(want) ? path.resolve(want) : null;
  const found = onPath(want, env, platform);
  if (found || want !== 'opencode') return found;
  return desktopBins(env, home, platform).find(isFile) || null;
}

const asked = new Map();
// What the CLI prints for args (out and err), asked once per binary and change; '' when it can't be started, and
// then asked again next time.
function ask(bin, args, timeout) {
  let mtime = 0;
  try { mtime = fs.statSync(bin).mtimeMs; } catch { /* asked anyway */ }
  const key = `${bin}\0${mtime}\0${args.join(' ')}`;
  if (!asked.has(key)) {
    const [cmd, argv] = command(bin, args);
    asked.set(key, new Promise((resolve) => execFile(cmd, argv, { timeout, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } },
      (err, stdout, stderr) => {
        const text = `${stdout || ''}\n${stderr || ''}`.trim();
        if (!text) asked.delete(key);
        resolve(text);
      })));
  }
  return asked.get(key);
}

/** What a run needs to know of the binary: { version, caps, problem }. */
export async function capabilities(bin) {
  const [v, help] = await Promise.all([ask(bin, ['--version'], 15_000), ask(bin, ['run', '--help'], 30_000)]);
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(String(v || ''))?.[0] || null;
  const caps = help && /--[a-z]/.test(help) ? parseRunHelp(help) : null;
  return { version, caps, problem: capabilityProblem(caps, version) };
}
