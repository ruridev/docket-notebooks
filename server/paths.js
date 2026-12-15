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

/** The folders skills/ folders are in: Claude Code's (~/.claude) and the Agent Skills one many agents share (~/.agents). */
export function agentHomes(env = process.env) {
  return {
    claude: path.resolve(env.DOCKET_NOTEBOOKS_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')),
    agents: path.resolve(env.DOCKET_NOTEBOOKS_AGENTS_DIR || path.join(os.homedir(), '.agents')),
  };
}
