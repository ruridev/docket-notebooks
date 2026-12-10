// OpenCode on this PC (opencode run), the other way to reach a local model. Tested with OpenCode 1.19.6
// (docs/setup.md). Each call runs once in a fresh run folder (agent-run.js): a new home whose OpenCode skills
// folder holds only the skills it needs, read-only, and none of the user's OpenCode settings. The app gives it
// its whole configuration in OPENCODE_CONFIG_CONTENT: the model server (an OpenAI-compatible address from the
// connection) and the model, every tool off, and no sharing or updating.
//   - The step skill is called with --command <name>, which puts the skill's instructions in the message itself,
//     so no tool is needed to read it; the request (the instructions of the skills the step uses and the step's
//     prompt) and the answer's schema come on stdin.
//   - --title is always given: without it OpenCode asks the model for a title in a second call alongside.
//   - Auto-update, the models list download and LSP downloads are off; OpenCode's own database
//     (OPENCODE_DB) is in the run folder, the app's alone, and goes with it.
//   - Every call keeps a record: one JSONL file per run in the records folder (by default
//     ~/.local/share/opencode/runs/docket-notebooks), the docket apps' common first line (with what was asked) and then OpenCode's
//     own events (--format json), written as they come. The app never removes them.
//   - Errors: the CLI is missing, no model server is set, or the record can't be written -> infra (wait);
//     a timeout, a failed run, an answer without JSON -> transient.
//   - It runs a model on this PC, so the memory check applies.
import path from 'node:path';
import { ProviderError } from './error.js';
import { agentHomes } from '../paths.js';
import { askFor, command, runHeader, fenced, jsonIn, listModels, makeRun, recordsDir, runRecorded, versionCheck } from './agent-run.js';

// The built-in tools, each turned off; '*' covers any other.
const TOOLS = ['*', 'bash', 'edit', 'write', 'read', 'grep', 'glob', 'list', 'patch', 'multiedit', 'todowrite', 'todoread', 'webfetch', 'websearch', 'task', 'skill', 'lsp'];

/** The records folder: the one in the settings, or ~/.local/share/opencode/runs/docket-notebooks. A leading ~ is the home folder. */
export const opencodeRunsDir = (runsDir = '', env = process.env) => recordsDir(runsDir, path.join(agentHomes(env).opencodeData, 'runs', 'docket-notebooks'));

/** OpenCode's whole configuration for a call: the model server and model, no tools, nothing shared or updated. */
export function configOf({ baseUrl, model, contextTokens, maxTokens }) {
  return {
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
    model: `docket/${model}`,
    provider: { docket: { npm: '@ai-sdk/openai-compatible', name: 'Model server', options: { baseURL: baseUrl },
      models: { [model]: { name: model, tool_call: false, limit: { context: contextTokens || 32768, output: maxTokens || 8192 } } } } },
    tools: Object.fromEntries(TOOLS.map((t) => [t, false])),
    permission: { edit: 'deny', bash: 'deny', webfetch: 'deny', external_directory: 'deny' },
    agent: { build: { steps: 2 } },
  };
}

/** What OpenCode's --format json events say: the text it wrote, tokens, and an error if it reported one. */
export function readEvents(text) {
  const parts = [];
  const usage = { input: 0, output: 0 };
  let error = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === 'text' && typeof e.part?.text === 'string') parts.push(e.part.text);
    if (e?.type === 'step_finish' && e.part?.tokens) {
      usage.input += (e.part.tokens.input || 0) + (e.part.tokens.cache?.read || 0);
      usage.output += e.part.tokens.output || 0;
    }
    if (e?.type === 'error') error = String(e.error?.data?.message || e.error?.message || e.error?.name || e.message || 'error');
  }
  return { text: parts.join(''), usage, error };
}

/** connection: { bin = 'opencode', baseUrl, runsDir }; the model comes from the summary method. */
export function createOpencode(connection, { model = '', contextTokens = 0 } = {}) {
  const bin = String(connection.bin || 'opencode');
  const baseUrl = String(connection.baseUrl || '');
  const runsDir = opencodeRunsDir(connection.runsDir);
  const cliCheck = versionCheck(bin, 'opencode');

  async function check() {
    if (!baseUrl) throw new ProviderError('infra', 'no_server', 'no model server is set for this connection');
    await cliCheck();
  }

  async function models() {
    await check();
    return listModels(baseUrl);
  }

  /** skill: { name, dir, uses } of the step skill that writes a summary, or null. */
  async function call({ system, user, schema, skill = null, maxTokens, timeoutMs, signal }) {
    await check();
    if (!model) throw new ProviderError('infra', 'no_model', 'no model is set for this summary method');
    let run;
    try {
      run = makeRun('opencode', skill, path.join('.config', 'opencode', 'skills'));
    } catch (e) {
      throw new ProviderError('infra', 'work_dir', e.code || 'unwritable');
    }
    const message = skill ? askFor(user, schema) : `${system}\n\n${askFor(user, schema)}`;
    const title = `docket-notebooks ${skill?.name || 'call'}`;
    const args = ['run', '--format', 'json', '--title', title, ...(skill ? ['--command', skill.name] : [])];
    const [cmd0, args0] = command(bin, args);
    const { cmd, args: argv } = fenced(cmd0, args0, run, baseUrl);
    const h = run.home;
    const env = {
      ...process.env,
      HOME: h, XDG_CONFIG_HOME: path.join(h, '.config'), XDG_DATA_HOME: path.join(h, '.local', 'share'),
      XDG_CACHE_HOME: path.join(h, '.cache'), XDG_STATE_HOME: path.join(h, '.local', 'state'),
      OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DB: path.join(run.root, 'opencode.db'),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(configOf({ baseUrl, model, contextTokens, maxTokens })),
    };
    const { code, out, err } = await runRecorded({ cmd, args: argv, env, cwd: run.work, stdin: message, dir: runsDir,
      header: runHeader({ agent: 'opencode', skill, model, prompt: message, meta: { command: skill?.name || null, title } }), timeoutMs, signal, onEnd: run.remove });
    const r = readEvents(out);
    if (code !== 0 || r.error) {
      throw Object.assign(new ProviderError('transient', 'server_error', (r.error || err || `exit ${code}`).slice(0, 300)), { raw: r.text || out });
    }
    const json = jsonIn(r.text);
    if (!json) throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: r.text });
    return { json, raw: r.text, model, usage: { input: r.usage.input || null, output: r.usage.output || null } };
  }

  return { kind: 'opencode', usesLocalMemory: true, check, models, countTokens: async () => null, call };
}
