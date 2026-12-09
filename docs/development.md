# Development

```bash
npm install
npm test
```

The tests never call a real model and never touch your own data:

- PDFs are written by `test/pdf.js` (pages of text in Helvetica, bookmarks, pages with no text).
- Stand-ins take the place of the agents: `test/fake-claude.js` answers like `claude -p --output-format json` (and `claude plugin list --json`), `test/fake-opencode.js` like `opencode run --format json`, and `test/fake-hermes.js` like `hermes chat --format stream-json`; the OpenCode and Hermes ones also report the run home and skill copy they were given. `test/model-server.js` lists models like an OpenAI-compatible server. Their run records go to temporary folders.
- The sandbox (`server/jail.js`, copied from docket-gits) is tried for real only on macOS and Linux with bubblewrap; on Windows those tests are skipped.
- The server runs on a free port with its data in a temporary folder (`test/helpers.js`); `DOCKET_NOTEBOOKS_FAKE_LLM` offers the placeholder summary method.

The processor tests (`test/processor.test.js`) run the processor step by step with a clock they move, so retries, waits and restarts are checked without waiting.
