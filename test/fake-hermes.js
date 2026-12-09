// A stand-in for the hermes CLI in the tests: answers like `hermes chat --query-file - --quiet`, the
// final answer and then a session line. FAKE_HERMES picks how: ok (default), fenced (the JSON in a code
// block), prose (no JSON), fail (exits with an error), slow (waits).
// FAKE_HERMES_LOG, when set, gets the arguments and stdin as one JSON line.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('Hermes Agent v9.9.9\n'); process.exit(0); }
const mode = process.env.FAKE_HERMES || 'ok';
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const stdin = Buffer.concat(chunks).toString('utf8');
  if (process.env.FAKE_HERMES_LOG) fs.appendFileSync(process.env.FAKE_HERMES_LOG, JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\n');
  if (mode === 'slow') await new Promise((r) => setTimeout(r, 3000));
  if (mode === 'fail') { process.stderr.write('Error: provider unavailable\n'); process.exit(1); }
  if (mode === 'prose') { process.stdout.write('Here are the notes, in short.\n'); process.exit(0); }
  const schema = JSON.parse(stdin.slice(stdin.lastIndexOf('JSON schema:\n') + 13));
  const answer = schema.properties?.entries ? { entries: [{ title: 'Chapter One', level: 1 }] }
    : { ...(schema.properties?.title && { title: 'Translated' }), lead: ['From hermes.'], sections: [], terms: [], closing: '', points: [], body: 'From hermes.' };
  const text = JSON.stringify(answer);
  process.stdout.write(`${mode === 'fenced' ? `Sure.\n\`\`\`json\n${text}\n\`\`\`` : text}\n\nsession_id: 20261210_000000_abcdef\n`);
});
