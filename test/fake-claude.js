// A stand-in for the claude CLI in the tests: answers like `claude -p --output-format json`.
// FAKE_CLAUDE picks how: ok (default), login (not signed in), slow (waits), plain (no structured output).
// FAKE_CLAUDE_LOG, when set, gets the arguments, the system prompt file, stdin, the folder and the
// environment that matters as one JSON line. `plugin list --json` lists the docket-notebooks plugin as
// installed in FAKE_CLAUDE_PLUGIN when that is set (turned off when FAKE_CLAUDE_PLUGIN_OFF is set).
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('9.9.9 (Claude Code)\n'); process.exit(0); }
if (args[0] === 'plugin' && args[1] === 'list') {
  const dir = process.env.FAKE_CLAUDE_PLUGIN;
  process.stdout.write(JSON.stringify(dir ? [{ id: 'docket-notebooks@docket-notebooks', version: '0.1.0', scope: 'user', enabled: !process.env.FAKE_CLAUDE_PLUGIN_OFF, installPath: dir }] : []));
  process.exit(0);
}
const mode = process.env.FAKE_CLAUDE || 'ok';
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const stdin = Buffer.concat(chunks).toString('utf8');
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const systemFile = at('--system-prompt-file');
  if (process.env.FAKE_CLAUDE_LOG) {
    fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, system: systemFile ? fs.readFileSync(systemFile, 'utf8') : null, systemFile, stdin, cwd: process.cwd(), env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS } }) + '\n');
  }
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
  if (mode === 'login') {
    process.stdout.write(JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }));
    process.exit(1);
  }
  const schema = JSON.parse(at('--json-schema') || '{}');
  const answer = schema.properties?.entries ? { entries: [{ title: 'Chapter One', level: 1 }] }
    : { ...(schema.properties?.title && { title: 'Translated' }), lead: ['From claude.'], sections: [], terms: [], closing: '', points: [], body: 'From claude.' };
  process.stdout.write(JSON.stringify({
    is_error: false, result: '', ...(mode !== 'plain' && { structured_output: answer }),
    usage: { input_tokens: 100, output_tokens: 20 }, modelUsage: { [at('--model') || 'claude-default']: {} },
  }));
});
