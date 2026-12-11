# Development

```bash
npm install
npm test
```

The tests never call a real model and never touch your own data. Stand-ins take the place of the agents (`test/fake-claude.js`, `test/fake-opencode.js`, `test/fake-hermes.js`) and of a model server (`test/model-server.js`). The sandbox tests run only on macOS and on Linux with bubblewrap.

Places to start reading:

- `server/index.js`: the server and its API
- `server/processor.js`: works through the summaries one model call at a time
- `server/providers/`: how Claude Code, OpenCode and Hermes Agent are called
- `server/skills.js`: how skills are found, read and checked
- `skills/`: the skills that come with the app
