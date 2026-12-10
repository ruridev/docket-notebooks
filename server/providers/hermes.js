// Hermes Agent on this PC (hermes chat), one way to reach a local model. Each call runs one quiet, one-shot
// turn in a fresh run folder (agent-run.js): a new Hermes home with only the skills it needs, read-only, and
// none of the user's Hermes settings, so the app tells it the model server and the model: the connection's and
// the method's, or where those are left empty, the defaults in the user's Hermes config.yaml (hermesDefaults:
// only model.base_url and model.default are read, nothing is written; .env and auth.json are never opened). Hermes needs its
// skills tools to follow a skill; whatever they do lands in the throwaway copy, never in a skill of the user's.
//   - Every call keeps a record: one JSONL file per run in the records folder (by default
//     <Hermes home>/runs/docket-notebooks), the docket apps' common first line (with the prompt) and then Hermes' own events
//     (--format stream-json), written as they come. The app never removes them.
//   - A summary calls its step skill as a slash command (/name, then the request: the instructions of the
//     skills the step uses and the step's prompt), so Hermes follows the skill and the record shows which one it was.
//   - Hermes can't hold the answer to a schema, so the schema is asked for in the prompt and the JSON
//     object is taken out of the final answer; the app checks its shape as it does for every provider.
//   - Errors: the CLI is missing, no model server is set, or the record can't be written -> infra (wait);
//     a timeout, an answer without JSON -> transient.
//   - It runs a model on this PC, so the memory check applies.
import fs from 'node:fs';
import path from 'node:path';
import { ProviderError } from './error.js';
import { agentHomes } from '../paths.js';
import { askFor, command, runHeader, fenced, isServerUrl, jsonIn, listModels, makeRun, recordsDir, runRecorded, versionCheck } from './agent-run.js';

export { jsonIn };
export const HERMES_EFFORTS = ['', 'none', 'low', 'medium', 'high'];
// Enough for the skill to be read; the summary itself needs no tools.
const MAX_TURNS = 4;

/** The records folder: the one in the settings, or <Hermes home>/runs/docket-notebooks. A leading ~ is the home folder. */
export const hermesRunsDir = (runsDir = '', env = process.env) => recordsDir(runsDir, path.join(agentHomes(env).hermes, 'runs', 'docket-notebooks'));

const unquote = (v) => v.trim().replace(/\s+#.*$/, '').replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

/**
 * The model server and model the user's Hermes uses by default, from <Hermes home>/config.yaml: the model
 * section's base_url and default (or a model: <name> line). { baseUrl, model, file }; empty strings where not found.
 * Only those lines are looked at; nothing else in the file is kept.
 */
export function hermesDefaults(env = process.env) {
  const file = path.join(agentHomes(env).hermes, 'config.yaml');
  const out = { baseUrl: '', model: '', file };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  let inModel = false;
  for (const line of text.split(/\r?\n/)) {
    const top = /^([\w-]+):\s*(.*)$/.exec(line);
    if (top) {
      inModel = top[1] === 'model';
      if (inModel && top[2] && !top[2].startsWith('#')) out.model = unquote(top[2]);
      continue;
    }
    const sub = inModel && /^\s+(base_url|default):\s*(.+)$/.exec(line);
    if (!sub) continue;
    const v = unquote(sub[2]);
    if (sub[1] === 'base_url' && isServerUrl(v)) out.baseUrl = v;
    if (sub[1] === 'default' && /^[\w.:/@+-]{1,200}$/.test(v)) out.model = v;
  }
  return out;
}

/** What Hermes' stream-json events say at the end: the 'result' event, or null. */
export function resultIn(text) {
  let result = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type === 'result') result = e;
    } catch { /* not an event */ }
  }
  return result;
}

/** The prompt Hermes gets: the skill as a slash command, the request, and the answer's schema; with no skill, the instructions first. */
export function queryOf({ system, user, schema, skill }) {
  return skill ? `/${skill} ${askFor(user, schema)}` : `${system}\n\n${askFor(user, schema)}`;
}

/** connection: { bin = 'hermes', baseUrl, runsDir }; model and effort come from the summary method. */
export function createHermes(connection, { model: methodModel = '', effort = '' } = {}) {
  const bin = String(connection.bin || 'hermes');
  // Read at each use, so a change in Hermes' settings counts at the next call.
  const server = () => String(connection.baseUrl || '') || hermesDefaults().baseUrl;
  let baseUrl = '';
  let model = '';
  const runsDir = hermesRunsDir(connection.runsDir);
  const cliCheck = versionCheck(bin, 'hermes');

  async function check() {
    baseUrl = server();
    model = String(methodModel || '') || hermesDefaults().model;
    if (!baseUrl) throw new ProviderError('infra', 'no_server', 'no model server is set for this connection or in Hermes\' settings');
    await cliCheck();
  }

  async function models() {
    await check();
    return listModels(baseUrl);
  }

  /** skill: { name, dir, uses } of the step skill that writes a summary, or null. */
  async function call({ system, user, schema, skill = null, timeoutMs, signal }) {
    await check();
    if (!model) throw new ProviderError('infra', 'no_model', 'no model is set for this summary method');
    const query = queryOf({ system, user, schema, skill: skill?.name || null });
    let run;
    try {
      run = makeRun('hermes', skill, path.join('skills', 'docket-notebooks'));
    } catch (e) {
      throw new ProviderError('infra', 'work_dir', e.code || 'unwritable');
    }
    const args = ['chat', '--query-file', '-', '--quiet', '--format', 'stream-json', '--source', 'tool', '-t', 'skills', '--max-turns', String(MAX_TURNS),
      '--ignore-user-config', '--ignore-rules', '--provider', 'custom', '--base-url', baseUrl, '-m', model,
      ...(HERMES_EFFORTS.includes(effort) && effort ? ['--reasoning', effort] : [])];
    const [cmd0, args0] = command(bin, args);
    const f = await fenced(cmd0, args0, run, baseUrl);
    const env = { ...process.env, HERMES_HOME: run.home, ...(process.platform !== 'win32' && { HOME: run.home }), ...f.env };
    const { code, out, err } = await runRecorded({ cmd: f.cmd, args: f.args, env, cwd: run.work, stdin: query, dir: runsDir,
      header: runHeader({ agent: 'hermes', skill, model, prompt: query }), timeoutMs, signal, onEnd: run.remove });
    const result = resultIn(out);
    const text = result?.text ?? '';
    if (code !== 0 || !result || result.exit_code) {
      const why = (result?.error || err || `exit ${code}`).slice(0, 300);
      throw Object.assign(new ProviderError('transient', 'server_error', why), { raw: text || out });
    }
    const json = jsonIn(text);
    if (!json) throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: text });
    return { json, raw: text, model, usage: { input: result.tokens?.input || null, output: result.tokens?.output || null } };
  }

  return { kind: 'hermes', usesLocalMemory: true, check, models, countTokens: async () => null, call };
}
