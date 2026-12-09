// A stand-in for the hermes CLI in the tests: answers like `hermes chat --query-file - --format stream-json`,
// one JSON event per line, the final answer in the closing 'result' event. FAKE_HERMES picks how: ok
// (default), fenced (the JSON in a code block), prose (no JSON), fail (a failed run), slow (waits).
// FAKE_HERMES_LOG, when set, gets the arguments, stdin, the folder, the Hermes home, the skills found in it
// and whether changing one worked, as one JSON line. FAKE_HERMES_GATEWAY, when set, starts a background
// process as Hermes starts its gateway, notes it in the home's gateway.pid, and writes its pid to that file.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('Hermes Agent v9.9.9\n'); process.exit(0); }
const mode = process.env.FAKE_HERMES || 'ok';
const emit = (e) => process.stdout.write(JSON.stringify({ ...e, timestamp: 1 }) + '\n');

/** Each skill in the home's docket-notebooks category, and whether appending to its SKILL.md worked. */
function skillsIn(home) {
  const dir = path.join(home || '', 'skills', 'docket-notebooks');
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
  if (process.env.FAKE_HERMES_GATEWAY) {
    const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore', windowsHide: true });
    g.unref();
    fs.writeFileSync(path.join(process.env.HERMES_HOME, 'gateway.pid'), JSON.stringify({ pid: g.pid, kind: 'hermes-gateway', hermes_home: process.env.HERMES_HOME }));
    fs.writeFileSync(process.env.FAKE_HERMES_GATEWAY, String(g.pid));
  }
  if (process.env.FAKE_HERMES_LOG) fs.appendFileSync(process.env.FAKE_HERMES_LOG, JSON.stringify({ args, stdin, cwd: process.cwd(), home: process.env.HERMES_HOME, skills: skillsIn(process.env.HERMES_HOME) }) + '\n');
  emit({ type: 'system', subtype: 'init', model: 'local', session_id: '20261210_000000_abcdef' });
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
  if (mode === 'fail') {
    emit({ type: 'result', session_id: '20261210_000000_abcdef', exit_code: 1, text: '', error: 'provider unavailable', tokens: {} });
    process.stderr.write('\nsession_id: 20261210_000000_abcdef\n');
    process.exit(1);
  }
  let text = 'Here are the notes, in short.';
  if (mode !== 'prose') {
    const schema = JSON.parse(stdin.slice(stdin.lastIndexOf('JSON schema:\n') + 13));
    const answer = schema.properties?.entries ? { entries: [{ title: 'Chapter One', level: 1 }] }
      : { ...(schema.properties?.title && { title: 'Translated' }), lead: ['From hermes.'], sections: [], terms: [], closing: '', points: [], body: 'From hermes.' };
    text = mode === 'fenced' ? `Sure.\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` : JSON.stringify(answer);
  }
  emit({ type: 'text', text: text.slice(0, 5) });
  emit({ type: 'text', text: text.slice(5) });
  emit({ type: 'result', session_id: '20261210_000000_abcdef', exit_code: 0, text, tokens: { input: 300, output: 40, total: 340 } });
  process.stderr.write('\nsession_id: 20261210_000000_abcdef\n');
});
