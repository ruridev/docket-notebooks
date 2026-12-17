# Development

```bash
npm install
npm test
```

The tests never call a real model and never touch your own data. Stand-ins take the place of Claude Code (`test/fake-claude.js`) and of a model server (`test/model-server.js`).

Places to start reading:

- `server/index.js`: the server and its API
- `server/processor.js`: works through the summaries one model call at a time
- `server/providers/`: how Claude Code and a local LLM are called
- `server/skills.js`: how skills are found, read and checked
- `skills/`: the skills that come with the app
