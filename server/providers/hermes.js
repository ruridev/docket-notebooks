// Hermes Agent on this PC (hermes chat). Local models are reached through Hermes: it decides the model
// and the server from its own settings, which this app never reads. Each call runs one quiet, one-shot
// turn with only Hermes' skills tools, in an empty folder of its own, with the prompt on stdin.
//   - Every call keeps a record: one JSONL file per run in the records folder (by default
//     <Hermes home>/runs/docket-notebooks), a first line with the prompt and then Hermes' own events
//     (--format stream-json), written as they come. The app never removes them.
//   - A skill that lives in Hermes is called as a slash command (/name, then the level's prompt), so
//     Hermes follows its own copy and records the use. Any other skill's instructions go first in the prompt.
//   - Hermes can't hold the answer to a schema, so the schema is asked for in the prompt and the JSON
//     object is taken out of the final answer; the app checks its shape as it does for every provider.
//   - Errors: the CLI is missing or the record can't be written -> infra (wait); a timeout, an answer
//     without JSON -> transient.
//   - It runs a model on this PC, so the memory check applies.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ProviderError } from './error.js';
import { agentHomes } from '../paths.js';

export const HERMES_EFFORTS = ['', 'none', 'low', 'medium', 'high'];
const CHECK_TTL = 60_000;
// Enough for the skill to be read; the summary itself needs no tools.
const MAX_TURNS = 4;

const command = (bin, args) => (bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args]);

/** The records folder: the one in the settings, or <Hermes home>/runs/docket-notebooks. A leading ~ is the home folder. */
export function hermesRunsDir(runsDir = '', env = process.env) {
  const set = String(runsDir || '').trim();
  if (!set) return path.join(agentHomes(env).hermes, 'runs', 'docket-notebooks');
  return path.resolve(/^~(?=$|[\\/])/.test(set) ? path.join(os.homedir(), set.slice(1)) : set);
}

/** A new record's file name: when it started, then a few random characters. */
const recordName = (now = new Date()) => `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}.jsonl`;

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

/** The first JSON object in a text: the whole text, a fenced block, or the span from the first { to the last }. */
export function jsonIn(text) {
  const t = String(text || '');
  const tries = [t, /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1], t.includes('{') ? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1) : null];
  for (const s of tries) {
    if (!s) continue;
    try {
      const v = JSON.parse(s.trim());
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* next */ }
  }
  return null;
}

/** The prompt Hermes gets: the skill (as a slash command when Hermes has it), the request, and the answer's schema. */
export function queryOf({ system, user, schema, skill }) {
  const ask = `Answer with one JSON object and nothing else. It must follow this JSON schema:\n${JSON.stringify(schema)}`;
  return skill ? `/${skill} ${user}\n\n${ask}` : `${system}\n\n${user}\n\n${ask}`;
}

/** connection: { bin = 'hermes', runsDir }; effort comes from the summary method. The model is Hermes'. */
export function createHermes(connection, { effort = '' } = {}) {
  const bin = String(connection.bin || 'hermes');
  const runsDir = hermesRunsDir(connection.runsDir);
  let checked = 0;

  async function check() {
    if (Date.now() - checked < CHECK_TTL) return;
    await new Promise((resolve, reject) => {
      const [cmd, args] = command(bin, ['--version']);
      execFile(cmd, args, { timeout: 30_000, windowsHide: true }, (err) => {
        if (err) return reject(new ProviderError('infra', 'cli_missing', err.code === 'ENOENT' ? 'hermes was not found' : String(err.message).slice(0, 300)));
        resolve();
      });
    });
    checked = Date.now();
  }

  // Hermes picks the model; there is nothing to choose here.
  async function models() {
    await check();
    return [];
  }

  /** skill: { name, from } of the skill that writes a summary, or null; only a skill in Hermes is named to it. */
  function call({ system, user, schema, skill = null, timeoutMs, signal }) {
    const query = queryOf({ system, user, schema, skill: skill?.from === 'hermes' ? skill.name : null });
    let record;
    try {
      fs.mkdirSync(runsDir, { recursive: true, mode: 0o700 });
      const file = path.join(runsDir, recordName());
      fs.writeFileSync(file, JSON.stringify({ type: 'query', text: query, timestamp: Date.now() }) + '\n', { flag: 'wx', mode: 0o600 });
      record = fs.createWriteStream(file, { flags: 'a' });
    } catch (e) {
      return Promise.reject(new ProviderError('infra', 'no_record', e.code || 'unwritable'));
    }
    record.on('error', () => {}); // a record that stops being written does not stop the summary
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-hermes-'));
    const args = ['chat', '--query-file', '-', '--quiet', '--format', 'stream-json', '--source', 'tool', '-t', 'skills', '--max-turns', String(MAX_TURNS),
      ...(HERMES_EFFORTS.includes(effort) && effort ? ['--reasoning', effort] : [])];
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
      const removeCwd = () => fs.rmSync(cwd, { recursive: true, force: true });
      const [cmd, cmdArgs] = command(bin, args);
      const child = spawn(cmd, cmdArgs, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const stop = (why) => { child.kill(); finish(reject, new ProviderError('transient', 'timeout', why)); };
      const onAbort = () => stop('stopped');
      const timer = setTimeout(() => stop(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.on('error', () => {});
      child.stdin.end(query);
      child.stdout.on('data', (c) => { out.push(c); record.write(c); });
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', (e) => {
        record.end();
        if (child.pid === undefined) removeCwd();
        finish(reject, new ProviderError('infra', 'cli_missing', e.code || e.message));
      });
      // The record is closed only when the process is gone, so a run stopped early keeps all it wrote.
      child.on('close', (code) => {
        record.end();
        removeCwd();
        const events = Buffer.concat(out).toString('utf8');
        const result = resultIn(events);
        const text = result?.text ?? '';
        if (code !== 0 || !result || result.exit_code) {
          const why = (result?.error || Buffer.concat(err).toString('utf8') || `exit ${code}`).slice(0, 300);
          return finish(reject, Object.assign(new ProviderError('transient', 'server_error', why), { raw: text || events }));
        }
        const json = jsonIn(text);
        if (!json) return finish(reject, Object.assign(new ProviderError('transient', 'bad_output'), { raw: text }));
        const usage = { input: result.tokens?.input || null, output: result.tokens?.output || null };
        finish(resolve, { json, raw: text, model: 'hermes', usage });
      });
    });
  }

  return { kind: 'hermes', usesLocalMemory: true, check, models, countTokens: async () => null, call };
}
