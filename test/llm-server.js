// A stand-in for a local model server (the chat completions API), for the tests. Nothing is loaded:
// it answers with what the test sets, and keeps the requests it got.
import http from 'node:http';

/**
 * state.models: [{ id, status? }]  ('loaded' | 'unloaded'; leave it out for a server without load states)
 * state.reply(body) -> { status?, json?, text?, delayMs? }  what /v1/chat/completions answers
 */
export async function startLlmServer(state = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', async () => {
      const body = data ? JSON.parse(data) : null;
      requests.push({ method: req.method, url: req.url, body });
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: (state.models || []).map((m) => ({ id: m.id, aliases: [], ...(m.status && { status: { value: m.status, args: m.args || [] } }) })) }));
      }
      if (req.url === '/v1/chat/completions') {
        const r = state.reply ? state.reply(body) : {};
        if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
        if (res.destroyed) return;
        if (r.drop) return req.socket.destroy();
        res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
        return res.end(r.text ?? JSON.stringify({
          model: body.model,
          choices: [{ message: { content: typeof r.content === 'string' ? r.content : JSON.stringify(r.json ?? { lead: ['ok'], sections: [], terms: [], limits: [], closing: '' }) }, finish_reason: r.finish || 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 30 },
        }));
      }
      res.writeHead(404);
      res.end('not found');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, port, requests, state, stop: () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); }) };
}
