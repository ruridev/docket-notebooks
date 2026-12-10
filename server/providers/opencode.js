// OpenCode on this PC (opencode run), the other way to reach a local model. Any version whose `opencode run` has
// --format json (opencode-cli.js reads what each one offers): the connection's command, or `opencode` on PATH, or the
// CLI of OpenCode Desktop. Each call runs once in a fresh run folder (agent-run.js): a new home whose OpenCode skills
// folder holds only the skills it needs, read-only, and none of the user's OpenCode settings. The app gives it
// its whole configuration in OPENCODE_CONFIG_CONTENT: the model server (an OpenAI-compatible address from the
// connection) and the model, every tool off, and no sharing or updating. Its agent has the app's own system
// prompt instead of OpenCode's: that one presents a coding agent with tools and harness messages, and a local model
// told so writes tool calls, plans or made-up harness messages instead of the answer.
//   - The step skill is called with --command <name>, which puts the skill's instructions in the message itself,
//     so no tool is needed to read it; a version without --command gets the skill's text in the message instead.
//     The request (the instructions of the skills the step uses and the step's prompt) and the answer's schema
//     come on stdin.
//   - --title is given where the version has it: without it OpenCode asks the model for a title in a second call.
//   - --standalone where the version has a background service: the run gets a private server of its own, with the
//     configuration below, instead of the service.
//   - Auto-update, the models list download and LSP downloads are off; OpenCode's own database
//     (OPENCODE_DB) is in the run folder, the app's alone, and goes with it.
//   - Every call keeps a record: one JSONL file per run in the records folder (by default
//     ~/.local/share/opencode/runs/docket-notebooks), the docket apps' common first line (with what was asked) and then OpenCode's
//     own events (--format json), written as they come. The app never removes them.
//   - The answer's schema also goes to the model server as response_format (json_schema), so a server that can
//     hold an answer to one (llama.cpp, LM Studio, vLLM, Ollama) can't write broken JSON in a long answer. A server
//     that refuses it gets the call again without, and is not sent one again while the app runs.
//   - Errors: the CLI is missing or lacks what a run needs (cli_unsupported, with what to do), no model server is
//     set, or the record can't be written -> infra (wait);
//     a timeout, a failed run, an answer without JSON -> transient.
//   - It runs a model on this PC, so the memory check applies.
import fs from 'node:fs';
import path from 'node:path';
import { ProviderError } from './error.js';
import { agentHomes } from '../paths.js';
import { askFor, command, runHeader, fenced, jsonIn, listModels, makeRun, recordsDir, runRecorded } from './agent-run.js';
import { CHECKED, capabilities, findBin } from './opencode-cli.js';

// The built-in tools, each turned off; '*' covers any other.
const TOOLS = ['*', 'bash', 'edit', 'write', 'read', 'grep', 'glob', 'list', 'patch', 'multiedit', 'todowrite', 'todoread', 'webfetch', 'websearch', 'task', 'skill', 'lsp'];

/** The records folder: the one in the settings, or ~/.local/share/opencode/runs/docket-notebooks. A leading ~ is the home folder. */
export const opencodeRunsDir = (runsDir = '', env = process.env) => recordsDir(runsDir, path.join(agentHomes(env).opencodeData, 'runs', 'docket-notebooks'));

// The system prompt of every call, in place of OpenCode's coding-agent one.
export const SYSTEM_PROMPT = `You write one answer for a program that reads it as JSON.
You have no tools, no files and no internet: everything you need is in the message. Do not plan, explore, search or call tools, and do not describe what you are going to do: write the answer itself, at once.
Answer with one JSON object that follows the schema at the end of the message, and nothing before or after it. Escape every double quote and line break inside a string.`;

/** An error that says the model server can't take the schema (response_format), rather than that the call failed. */
const SCHEMA_REFUSED = /response_format|json_schema|grammar/i;
const refused = new Set(); // `baseUrl model` of the servers that refused a schema

/**
 * OpenCode's whole configuration for a call: the model server and model, no tools, nothing shared or updated,
 * and the answer's schema for the server to hold the answer to, when there is one.
 */
export function configOf({ baseUrl, model, contextTokens, maxTokens, schema = null }) {
  const held = schema ? { options: { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } } } : {};
  return {
    $schema: 'https://opencode.ai/config.json',
    autoupdate: false,
    share: 'disabled',
    model: `docket/${model}`,
    provider: { docket: { npm: '@ai-sdk/openai-compatible', name: 'Model server', options: { baseURL: baseUrl },
      models: { [model]: { name: model, tool_call: false, limit: { context: contextTokens || 32768, output: maxTokens || 8192 }, ...held } } } },
    tools: Object.fromEntries(TOOLS.map((t) => [t, false])),
    permission: { edit: 'deny', bash: 'deny', webfetch: 'deny', external_directory: 'deny' },
    agent: { build: { steps: 2, prompt: SYSTEM_PROMPT } },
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

/** A skill's text as --command puts it in the message: its body, and the folder its relative paths start from. */
export function skillText(dir) {
  let text = '';
  try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim(); } catch { /* no text */ }
  return `${text}\n\nBase directory for this skill: ${dir.replaceAll('\\', '/')}`;
}

/** The arguments of `opencode run` for what this version offers. */
export function runArgs(caps, { title, command = null }) {
  return ['run', ...(caps.standalone && caps.server ? ['--standalone'] : []), '--format', 'json', ...(caps.title ? ['--title', title] : []), ...(command && caps.command ? ['--command', command] : [])];
}

/** connection: { bin = 'opencode', baseUrl, runsDir }; the model comes from the summary method. */
export function createOpencode(connection, { model = '', contextTokens = 0 } = {}) {
  const setting = String(connection.bin || 'opencode');
  const baseUrl = String(connection.baseUrl || '');
  const runsDir = opencodeRunsDir(connection.runsDir);

  /** The binary and what its version offers: { bin, version, caps }; throws infra when it can't run summaries. */
  async function cli() {
    const bin = findBin(setting);
    if (!bin) throw new ProviderError('infra', 'cli_missing', `OpenCode was not found (${setting === 'opencode' ? 'opencode on PATH, or OpenCode Desktop' : 'the command in the connection'}). Install it, or set its path in the connection.`);
    const c = await capabilities(bin);
    if (c.problem) throw new ProviderError('infra', 'cli_unsupported', c.problem);
    return { bin, version: c.version, caps: c.caps };
  }

  async function check() {
    if (!baseUrl) throw new ProviderError('infra', 'no_server', 'no model server is set for this connection');
    return cli();
  }

  /** For the connection check: the version found, and whether docket-notebooks was checked with it. */
  async function about() {
    const { version } = await cli();
    return { version, checked: CHECKED, verified: Boolean(version && CHECKED.includes(version)) };
  }

  async function models() {
    await check();
    return listModels(baseUrl);
  }

  /** skill: { name, dir, uses } of the step skill that writes a summary, or null. */
  async function call(req) {
    const { bin, caps } = await check();
    if (!model) throw new ProviderError('infra', 'no_model', 'no model is set for this summary method');
    const key = `${baseUrl} ${model}`;
    if (!req.schema || refused.has(key)) return once(bin, caps, req, false);
    try {
      return await once(bin, caps, req, true);
    } catch (e) {
      if (e.code !== 'server_error' || !SCHEMA_REFUSED.test(e.message)) throw e;
      refused.add(key);
      return once(bin, caps, req, false);
    }
  }

  /** One run of OpenCode; held: the server is given the schema to hold the answer to. */
  async function once(bin, caps, { system, user, schema, skill = null, maxTokens, timeoutMs, signal }, held) {
    let run;
    try {
      run = makeRun('opencode', skill, path.join('.config', 'opencode', 'skills'));
    } catch (e) {
      throw new ProviderError('infra', 'work_dir', e.code || 'unwritable');
    }
    const head = !skill ? system : caps.command ? '' : skillText(run.skillDir);
    const message = head ? `${head}\n\n${askFor(user, schema)}` : askFor(user, schema);
    const title = `docket-notebooks ${skill?.name || 'call'}`;
    const [cmd0, args0] = command(bin, runArgs(caps, { title, command: skill?.name }));
    const f = await fenced(cmd0, args0, run, baseUrl);
    const h = run.home;
    const env = {
      ...process.env,
      HOME: h, XDG_CONFIG_HOME: path.join(h, '.config'), XDG_DATA_HOME: path.join(h, '.local', 'share'),
      XDG_CACHE_HOME: path.join(h, '.cache'), XDG_STATE_HOME: path.join(h, '.local', 'state'),
      OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DB: path.join(run.root, 'opencode.db'),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(configOf({ baseUrl, model, contextTokens, maxTokens, schema: held ? schema : null })),
      ...f.env,
    };
    const { code, out, err } = await runRecorded({ cmd: f.cmd, args: f.args, env, cwd: run.work, stdin: message, dir: runsDir,
      header: runHeader({ agent: 'opencode', skill, model, prompt: message, meta: { command: (caps.command && skill?.name) || null, title, schemaHeld: held } }), timeoutMs, signal, onEnd: run.remove });
    const r = readEvents(out);
    if (code !== 0 || r.error) {
      throw Object.assign(new ProviderError('transient', 'server_error', (r.error || err || `exit ${code}`).slice(0, 300)), { raw: r.text || out });
    }
    const json = jsonIn(r.text);
    if (!json) throw Object.assign(new ProviderError('transient', 'bad_output'), { raw: r.text });
    return { json, raw: r.text, model, usage: { input: r.usage.input || null, output: r.usage.output || null } };
  }

  return { kind: 'opencode', usesLocalMemory: true, check, about, models, countTokens: async () => null, call };
}
