// A stand-in for an OpenAI-compatible model server in the tests: it lists models (GET /v1/models) and answers chat
// calls (POST /v1/chat/completions) with answer(body), which returns { status = 200, json } or a raw { status, text }.
// Every chat request it got is kept in requests.
import http from 'node:http';

/** Starts it on a free loopback port: { url (…/v1), requests, close() }. */
export function modelServer(ids, answer = () => ({ json: { model: ids[0], choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] } })) {
  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }));
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const parts = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
        requests.push(body);
        const a = answer(body, requests.length);
        res.writeHead(a.status || 200, { 'content-type': 'application/json' });
        res.end(a.text ?? JSON.stringify(a.json));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => server.close() })));
}
