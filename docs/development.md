# Development

```bash
npm install
npm test
```

The tests never call a real model and never touch your own data:

- PDFs are written by `test/pdf.js` (pages of text in Helvetica, bookmarks, pages with no text).
- A stand-in model server (`test/llm-server.js`) answers the chat completions API with whatever a test sets, a stand-in `claude` (`test/fake-claude.js`) answers like `claude -p --output-format json`, and a stand-in `hermes` (`test/fake-hermes.js`) like `hermes chat --format stream-json`. Their run records go to temporary folders.
- The server runs on a free port with its data in a temporary folder (`test/helpers.js`); `DOCKET_NOTEBOOKS_FAKE_LLM` offers the placeholder summary method.

The processor tests (`test/processor.test.js`) run the processor step by step with a clock they move, so retries, waits and restarts are checked without waiting.
