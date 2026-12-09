// Claude Code on this PC (claude -p). Each call runs the CLI once, in an empty folder of its own, with no
// tools, no MCP servers, no project settings, no skills or commands and no saved session. The skill's
// instructions go in as the system prompt (from a file: command lines are limited to 32,767 characters on
// Windows) and the book's text on stdin; the answer is held to the output's JSON schema.
//   - Errors: the CLI is missing or not signed in -> infra (wait); a timeout, an overloaded or limited API,
//     an answer without the schema -> transient; nothing is permanent.
//   - It runs on Anthropic's servers, so the memory check is off for it by default.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderError } from './error.js';

export const CLAUDE_EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
// Model aliases the CLI takes; a full model id works too.
const MODELS = ['opus', 'sonnet', 'haiku'];
const CONTEXT = 200_000;
const CHECK_TTL = 60_000;

/** A .js file runs with node (the tests' stand-in, and it works the same on Windows). */
const command = (bin, args) => (bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args]);

/** Sorts the CLI's own error text. */
function errorOf(text) {
  const t = String(text || '');
  if (/log ?in|logged out|auth|credential|api key/i.test(t)) return new ProviderError('infra', 'signed_out', t.slice(0, 300));
  if (/overload|rate|limit|529|5\d\d|timeout|network|ECONN/i.test(t)) return new ProviderError('transient', 'server_error', t.slice(0, 300));
  return new ProviderError('transient', 'bad_output', t.slice(0, 300));
}

/** connection: { bin = 'claude' }; model and effort come from the summary method. */
export function createClaude(connection, { model = '', effort = '' } = {}) {
  const bin = String(connection.bin || 'claude');
  let checked = 0;

  async function check() {
    if (Date.now() - checked < CHECK_TTL) return;
    await new Promise((resolve, reject) => {
      const [cmd, args] = command(bin, ['--version']);
      execFile(cmd, args, { timeout: 20_000, windowsHide: true }, (err) => {
        if (err?.code === 'ENOENT') return reject(new ProviderError('infra', 'cli_missing', 'claude was not found'));
        if (err) return reject(new ProviderError('infra', 'cli_missing', String(err.message).slice(0, 300)));
        resolve();
      });
    });
    checked = Date.now();
  }

  async function models() {
    await check();
    return MODELS.map((id) => ({ id, aliases: [], loaded: true, context: CONTEXT }));
  }

  function call({ system, user, schema, timeoutMs, signal }) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-claude-'));
    const systemFile = path.join(cwd, 'system.md');
    fs.writeFileSync(systemFile, system);
    const args = ['-p', '--output-format', 'json', '--tools', '', '--json-schema', JSON.stringify(schema),
      '--system-prompt-file', systemFile, '--strict-mcp-config', '--setting-sources', 'user',
      '--disable-slash-commands', '--no-session-persistence',
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
    return new Promise((resolve, reject) => {
      const out = [];
      const err = [];
      let done = false;
      const finish = (fn, v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn(v);
      };
      // Only once the process is gone: Windows cannot remove a folder a running process works in.
      const removeCwd = () => fs.rmSync(cwd, { recursive: true, force: true });
      const [cmd, cmdArgs] = command(bin, args);
      const child = spawn(cmd, cmdArgs, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const stop = (why) => { child.kill(); finish(reject, new ProviderError('transient', 'timeout', why)); };
      const onAbort = () => stop('stopped');
      const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.on('error', () => {}); // the CLI may exit before reading it all; 'close' reports the run
      child.stdin.end(user);
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', (e) => {
        if (child.pid === undefined) removeCwd();
        finish(reject, new ProviderError('infra', 'cli_missing', e.code || e.message));
      });
      child.on('close', (code) => {
        removeCwd();
        const text = Buffer.concat(out).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not json */ }
        if (code !== 0 || !parsed || parsed.is_error) {
          return finish(reject, Object.assign(errorOf(parsed?.result || Buffer.concat(err).toString('utf8') || `exit ${code}`), { raw: text }));
        }
        if (!parsed.structured_output || typeof parsed.structured_output !== 'object') {
          return finish(reject, Object.assign(new ProviderError('transient', 'bad_output'), { raw: text }));
        }
        const usedModel = Object.keys(parsed.modelUsage || {})[0] || model || 'claude';
        finish(resolve, {
          json: parsed.structured_output,
          raw: JSON.stringify(parsed.structured_output),
          model: usedModel,
          usage: { input: parsed.usage?.input_tokens ?? null, output: parsed.usage?.output_tokens ?? null },
        });
      });
    });
  }

  return { kind: 'claude', usesLocalMemory: false, check, models, countTokens: async () => null, call };
}
