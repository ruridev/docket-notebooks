// A stand-in for the hermes CLI in the tests: answers like `hermes chat --query-file - --format stream-json`,
// one JSON event per line, the final answer in the closing 'result' event. FAKE_HERMES picks how: ok
// (default), fenced (the JSON in a code block), prose (no JSON), fail (a failed run), slow (waits).
// FAKE_HERMES_LOG, when set, gets the arguments and stdin as one JSON line.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('Hermes Agent v9.9.9\n'); process.exit(0); }
const mode = process.env.FAKE_HERMES || 'ok';
const emit = (e) => process.stdout.write(JSON.stringify({ ...e, timestamp: 1 }) + '\n');
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const stdin = Buffer.concat(chunks).toString('utf8');
  if (process.env.FAKE_HERMES_LOG) fs.appendFileSync(process.env.FAKE_HERMES_LOG, JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\n');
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
