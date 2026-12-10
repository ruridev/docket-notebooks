// A stand-in for the opencode CLI in the tests: answers like `opencode run --format json`, one JSON event per
// line (step_start, text, step_finish with tokens), as OpenCode 1.19 and 2.5 print them. FAKE_OPENCODE picks how: ok
// (default), fenced (the JSON in a code block), prose (no JSON), fail (an error event and exit 1), slow (waits),
// no_schema (a model server that refuses response_format: an error event and exit 1 when the config sends one).
// FAKE_OPENCODE_VERSION picks which OpenCode it is, by its --version and the flags its `run --help` lists:
// 1.19.6 (default; --command, --title), 2.5.1 (a background service, --standalone, no --command), 9.0.0 (2.5.1's
// flags, a version never checked), 0.9.0 (no --format json), service (--server without --standalone).
// FAKE_OPENCODE_LOG, when set, gets the arguments, stdin, the folder, the environment that matters, the skills
// in its config folder and whether changing one worked, as one JSON line. It writes its database where
// OPENCODE_DB says, as OpenCode does.
import fs from 'node:fs';
import path from 'node:path';

const FLAGS = {
  '1.19.6': ['--command string  The command to run, use message for args', '--format string  Format: default (formatted) or json (raw JSON events)', '--file, -f  File(s) to attach to message', '--title string  Title for the session'],
  '2.5.1': ['--format choice  Output format (choices: default, json)', '--file, -f string  File to attach to the message', '--title string  Session title', '--auto  Auto-approve permissions that are not explicitly denied', '--standalone  Run with a private server instead of the background service', '--server string  Connect to a server URL instead of the background service'],
  '0.9.0': ['--format string  Format: default (formatted)', '--title string  Title for the session'],
  service: ['--format choice  Output format (choices: default, json)', '--title string  Session title', '--server string  Connect to a server URL instead of the background service'],
};
FLAGS['9.0.0'] = FLAGS['2.5.1'];
const args = process.argv.slice(2);
const version = process.env.FAKE_OPENCODE_VERSION || '1.19.6';
if (args[0] === '--version') { process.stdout.write(`${version === 'service' ? '3.0.0' : version}\n`); process.exit(0); }
if (args[0] === 'run' && args.includes('--help')) { process.stdout.write(`Run opencode with a message\n\nFlags:\n  --help, -h  Show help\n  ${FLAGS[version].join('\n  ')}\n`); process.exit(0); }
const mode = process.env.FAKE_OPENCODE || 'ok';
const session = 'ses_fake0001';
const emit = (type, part) => process.stdout.write(JSON.stringify({ type, timestamp: 1, sessionID: session, part: { sessionID: session, ...part } }) + '\n');

function skillsIn(config) {
  const dir = path.join(config || '', 'opencode', 'skills');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((name) => {
    const file = path.join(dir, name, 'SKILL.md');
    let changed = true;
    try { fs.appendFileSync(file, '\nChanged by the agent.'); } catch { changed = false; }
    return { name, text: fs.readFileSync(file, 'utf8'), changed };
  });
}

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const stdin = Buffer.concat(chunks).toString('utf8');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OPENCODE_') || k.startsWith('XDG_') || k === 'HOME'));
  if (process.env.OPENCODE_DB) fs.writeFileSync(process.env.OPENCODE_DB, 'db');
  if (process.env.FAKE_OPENCODE_LOG) fs.appendFileSync(process.env.FAKE_OPENCODE_LOG, JSON.stringify({ args, stdin, cwd: process.cwd(), env, skills: skillsIn(process.env.XDG_CONFIG_HOME) }) + '\n');
  emit('step_start', { type: 'step-start' });
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
  const sendsSchema = Object.values(config.provider?.docket?.models || {}).some((m) => m.options?.response_format);
  if (mode === 'no_schema' && sendsSchema) {
    process.stdout.write(JSON.stringify({ type: 'error', timestamp: 1, sessionID: session, error: { name: 'APIError', data: { message: "Bad request: 'response_format' is not supported" } } }) + '\n');
    process.exit(1);
  }
  if (mode === 'fail') {
    process.stdout.write(JSON.stringify({ type: 'error', timestamp: 1, sessionID: session, error: { name: 'APIError', data: { message: 'model server unavailable' } } }) + '\n');
    process.exit(1);
  }
  let text = 'Here are the notes, in short.';
  if (mode !== 'prose') {
    const schema = JSON.parse(stdin.slice(stdin.lastIndexOf('JSON schema:\n') + 13));
    const answer = schema.properties?.entries ? { entries: [{ title: 'Chapter One', level: 1 }] }
      : { ...(schema.properties?.title && { title: 'Translated' }), lead: ['From opencode.'], sections: [], terms: [], closing: '', points: [], body: 'From opencode.' };
    text = mode === 'fenced' ? `Sure.\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` : JSON.stringify(answer);
  }
  emit('text', { type: 'text', text });
  emit('step_finish', { type: 'step-finish', reason: 'stop', tokens: { total: 360, input: 20, output: 40, reasoning: 0, cache: { write: 0, read: 300 } }, cost: 0 });
});
