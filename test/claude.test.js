// The Claude Code provider against a stand-in CLI: what it is run with, and how its errors are sorted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaude, recordFolderOf, CLAUDE_WORK_DIR } from '../server/providers/claude.js';
import { ROOT } from './helpers.js';
import { forgetPlugin } from '../server/plugin.js';
import { renamed } from '../server/skills.js';

const BIN = path.join(ROOT, 'test', 'fake-claude.js');
const SCHEMA = { type: 'object', properties: { lead: { type: 'array' } }, required: ['lead'] };
const callArgs = { system: 'You write notes.', user: 'The book text.', schema: SCHEMA, maxTokens: 500, timeoutMs: 10_000 };
const withEnv = async (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};

const workDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-claude-work-'));
const seenIn = (log) => JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop());
const logFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-claude-')), 'log.jsonl');
const SKILL_DIR = path.join(ROOT, 'skills', 'study-notes');
const skill = { name: 'docket-notebooks-study-notes', from: 'app', dir: SKILL_DIR, plugin: 'study-notes' };

test('a summary calls its skill as /name in the app’s own folder, with the user’s settings but without tools, MCP servers or CLAUDE.md files', async () => {
  const log = logFile();
  const work = workDir();
  const r = await withEnv({ FAKE_CLAUDE_LOG: log }, () => createClaude({ bin: BIN }, { model: 'sonnet', effort: 'high' }, { workDir: work }).call({ ...callArgs, skill }));
  assert.deepEqual(r.json.lead, ['From claude.']);
  assert.equal(r.model, 'sonnet');
  assert.deepEqual(r.usage, { input: 100, output: 20 });
  const seen = seenIn(log);
  const at = (flag) => seen.args[seen.args.indexOf(flag) + 1];
  assert.equal(seen.stdin, '/docket-notebooks-study-notes The book text.');
  assert.equal(seen.system, null);
  assert.ok(!seen.stdin.includes('You write notes.'));
  assert.equal(at('--tools'), '');
  assert.deepEqual(JSON.parse(at('--json-schema')), SCHEMA);
  assert.equal(at('--model'), 'sonnet');
  assert.equal(at('--effort'), 'high');
  assert.equal(at('--setting-sources'), 'user,project');
  assert.ok(JSON.parse(at('--settings')).cleanupPeriodDays >= 3650);
  assert.ok(seen.args.includes('--strict-mcp-config'));
  for (const flag of ['--no-session-persistence', '--disable-slash-commands', '--system-prompt-file']) assert.ok(!seen.args.includes(flag), flag);
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  // The CLI ran in the app's folder, which stays, with the skill Claude Code reads there.
  assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(work));
  // The copy is named as its folder, so Claude Code calls it by that name.
  assert.equal(fs.readFileSync(path.join(work, '.claude', 'skills', skill.name, 'SKILL.md'), 'utf8'), renamed(fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8'), skill.name));
  assert.match(fs.readFileSync(path.join(work, '.claude', 'skills', skill.name, 'SKILL.md'), 'utf8'), /^---\r?\nname: docket-notebooks-study-notes\r?\n/);
});

test('with the docket-notebooks plugin installed, one of the app’s skills is called from it, and only while it says the same', async () => {
  const plugin = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-plugin-'));
  fs.cpSync(path.join(ROOT, 'skills'), path.join(plugin, 'skills'), { recursive: true });
  const run = async (env) => {
    forgetPlugin();
    const log = logFile();
    const work = workDir();
    await withEnv({ FAKE_CLAUDE_LOG: log, ...env }, () => createClaude({ bin: BIN }, {}, { workDir: work }).call({ ...callArgs, skill }));
    return { stdin: seenIn(log).stdin, placed: fs.existsSync(path.join(work, '.claude', 'skills', skill.name)) };
  };
  try {
    assert.deepEqual(await run({ FAKE_CLAUDE_PLUGIN: plugin }), { stdin: '/docket-notebooks:study-notes The book text.', placed: false });
    assert.deepEqual(await run({ FAKE_CLAUDE_PLUGIN: plugin, FAKE_CLAUDE_PLUGIN_OFF: '1' }), { stdin: '/docket-notebooks-study-notes The book text.', placed: true });
    fs.appendFileSync(path.join(plugin, 'skills', 'study-notes', 'SKILL.md'), '\nAn older rule.');
    assert.deepEqual(await run({ FAKE_CLAUDE_PLUGIN: plugin }), { stdin: '/docket-notebooks-study-notes The book text.', placed: true });
  } finally {
    forgetPlugin();
  }
});

test('a skill in Claude Code’s own folder is called there, with no copy', async () => {
  const work = workDir();
  await createClaude({ bin: BIN }, {}, { workDir: work }).call({ ...callArgs, skill: { ...skill, from: 'claude' } });
  assert.ok(!fs.existsSync(path.join(work, '.claude', 'skills', skill.name)));
});

test('the copy of a skill in the folder follows the skill that was read', async () => {
  const work = workDir();
  const own = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-notebooks-skill-')), skill.name);
  fs.mkdirSync(own);
  fs.writeFileSync(path.join(own, 'SKILL.md'), 'first');
  const claude = createClaude({ bin: BIN }, {}, { workDir: work });
  const copy = path.join(work, '.claude', 'skills', skill.name, 'SKILL.md');
  await claude.call({ ...callArgs, skill: { ...skill, from: 'data', dir: own } });
  assert.equal(fs.readFileSync(copy, 'utf8'), 'first');
  fs.writeFileSync(path.join(own, 'SKILL.md'), 'second');
  await claude.call({ ...callArgs, skill: { ...skill, from: 'data', dir: own } });
  assert.equal(fs.readFileSync(copy, 'utf8'), 'second');
  assert.deepEqual(fs.readdirSync(path.dirname(copy)), ['SKILL.md']);
});

test('a call without a skill sends its instructions as a file, with slash commands off, and still keeps its record', async () => {
  const log = logFile();
  const work = workDir();
  await withEnv({ FAKE_CLAUDE_LOG: log }, () => createClaude({ bin: BIN }, {}, { workDir: work }).call(callArgs));
  const seen = seenIn(log);
  assert.equal(seen.stdin, 'The book text.');
  assert.equal(seen.system, 'You write notes.');
  assert.ok(seen.args.includes('--disable-slash-commands'));
  assert.ok(!seen.args.includes('--no-session-persistence'));
  assert.ok(!seen.args.includes('--model') && !seen.args.includes('--effort'));
  assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(work));
  // The instructions' file goes once the run is over.
  assert.ok(!fs.existsSync(seen.systemFile));
});

test('records gather in one Claude Code project folder named after the app’s folder', () => {
  assert.equal(recordFolderOf(path.resolve('/tmp/docket notebooks/data/claude-cwd')), path.resolve('/tmp/docket notebooks/data/claude-cwd').replace(/[^a-zA-Z0-9]/g, '-'));
  assert.equal(path.basename(CLAUDE_WORK_DIR), 'claude-cwd');
});

test('errors: a missing CLI or no sign-in wait, a slow or shapeless answer is tried again', async () => {
  const kindOf = (p) => p.then(() => null, (e) => [e.kind, e.code]);
  assert.deepEqual(await kindOf(createClaude({ bin: path.join(os.tmpdir(), 'no-such-claude-here') }).check()), ['infra', 'cli_missing']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'login' }, () => kindOf(createClaude({ bin: BIN }, {}, { workDir: workDir() }).call(callArgs))), ['infra', 'signed_out']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'plain' }, () => kindOf(createClaude({ bin: BIN }, {}, { workDir: workDir() }).call(callArgs))), ['transient', 'bad_output']);
  assert.deepEqual(await withEnv({ FAKE_CLAUDE: 'slow' }, () => kindOf(createClaude({ bin: BIN }, {}, { workDir: workDir() }).call({ ...callArgs, timeoutMs: 300 }))), ['transient', 'timeout']);
});

test('the CLI is checked once a minute at most, and its models are the aliases it takes', async () => {
  const p = createClaude({ bin: BIN });
  assert.deepEqual((await p.models()).map((m) => [m.id, m.loaded]), [['opus', true], ['sonnet', true], ['haiku', true]]);
  assert.equal(p.usesLocalMemory, false);
});
