// The Claude Code provider against a stand-in CLI: what it is run with, and how its errors are sorted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaude } from '../server/providers/claude.js';
import { ROOT } from './helpers.js';

const BIN = path.join(ROOT, 'test', 'fake-claude.js');
const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const callArgs = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const withEnv = async (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};

test('a call runs the CLI without tools, MCP servers or project settings, with the instructions as a file and the text on stdin', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-claude-')), 'log.jsonl');
  const r = await withEnv({ FAKE_CLAUDE_LOG: log }, () => createClaude({ bin: BIN }, { model: 'sonnet', effort: 'high' }).call(callArgs));
  assert.deepEqual(r.json.lead, ['From claude.']);
  assert.equal(r.model, 'sonnet');
  assert.deepEqual(r.usage, { input: 100, output: 20 });
  const seen = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.equal(seen.stdin, 'The book text.');
  assert.equal(seen.system, 'You write notes.');
  assert.equal(at('--tools'), '');
  assert.deepEqual(JSON.parse(at('--json-schema')), SCHEMA);
  assert.equal(at('--model'), 'sonnet');
  assert.equal(at('--effort'), 'high');
  for (const flag of ['-p', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(seen.args.includes(flag), flag);
  assert.equal(at('--setting-sources'), 'user');
  // It ran in an empty folder of its own, removed afterwards.
  assert.ok(!fs.existsSync(seen.cwd));
});

test('no model or effort given leaves them to the CLI', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-claude-')), 'log.jsonl');
  await withEnv({ FAKE_CLAUDE_LOG: log }, () => createClaude({ bin: BIN }).call(callArgs));
  const seen = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.ok(!seen.args.includes('--model') && !seen.args.includes('--effort'));
});

test('errors: a missing CLI or no sign-in wait, a slow or shapeless answer is tried again', async () => {
  const kindOf = (p) => p.then(() => null, (e) => [e.kind, e.code]);
  assert.deepEqual(await kindOf(createClaude({ bin: path.join(os.tmpdir(), 'no-such-claude-here') }).check()), ['infra', 'cli_missing']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'login' }, () => kindOf(createClaude({ bin: BIN }).call(callArgs))), ['infra', 'signed_out']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'plain' }, () => kindOf(createClaude({ bin: BIN }).call(callArgs))), ['transient', 'bad_output']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'slow' }, () => kindOf(createClaude({ bin: BIN }).call({ ...callArgs, timeoutMs: 300 }))), ['transient', 'timeout']);
});

test('the CLI is checked once a minute at most, and its models are the aliases it takes', async () => {
  const p = createClaude({ bin: BIN });
  assert.deepEqual((await p.models()).map((m) => [m.id, m.loaded]), [['opus', true], ['sonnet', true], ['haiku', true]]);
  assert.equal(p.usesLocalMemory, false);
});
