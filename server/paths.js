import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(ROOT, 'web');
export const DATA_DIR = path.resolve(process.env.DOCKET_NOTEBOOKS_DATA || path.join(ROOT, 'data'));

/** Folders a book file may be in: DOCKET_NOTEBOOKS_ROOTS (separated like PATH), or the home folder. */
export function allowedRoots(env = process.env) {
  const list = (env.DOCKET_NOTEBOOKS_ROOTS || '').split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  return (list.length ? list : [os.homedir()]).map((p) => path.resolve(p));
}

export function portFromArgs(argv = process.argv) {
  const arg = argv.find((a) => a.startsWith('--port='));
  const v = Number(arg ? arg.slice(7) : process.env.DOCKET_NOTEBOOKS_PORT || 4630);
  return Number.isInteger(v) && v > 0 && v < 65536 ? v : 4630;
}

/**
 * The agents' own folders: Claude Code's (~/.claude), the Hermes Agent home, and OpenCode's config folder
 * (~/.config/opencode, where its skills folder is) and data folder (~/.local/share/opencode, where run records go).
 */
export function agentHomes(env = process.env, platform = process.platform) {
  const home = os.homedir();
  const hermes = env.DOCKET_NOTEBOOKS_HERMES_HOME || env.HERMES_HOME
    || (platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'hermes') : path.join(home, '.hermes'));
  return {
    claude: path.resolve(env.DOCKET_NOTEBOOKS_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')),
    hermes: path.resolve(hermes),
    opencode: path.resolve(env.DOCKET_NOTEBOOKS_OPENCODE_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode')),
    opencodeData: path.resolve(env.DOCKET_NOTEBOOKS_OPENCODE_DATA || path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode')),
  };
}
