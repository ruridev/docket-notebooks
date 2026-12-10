# Security

For an overview, see the [README](../README.md).

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-notebooks/security/advisories/new), not in a public issue.

## What docket-notebooks reads, writes and sends

- **Reads** the book files you add, once, and only from your home folder or the folders in `DOCKET_NOTEBOOKS_ROOTS`. A path is resolved (links followed) before it is checked, and only `.pdf`, `.txt`, `.md` and `.markdown` files are taken. After that the API takes book ids, never paths.
- **Writes** in `data/`: the account, the settings, each book's text, contents, plan, notes and attempts (with the model's raw answers). The book files themselves are never copied or changed.
- **Keeps a record of every model run** where the agent keeps its own (see [run records](setup.md#run-records)): Claude Code's session files under `~/.claude/projects/`, and one JSONL file per run under `~/.local/share/opencode/runs/docket-notebooks/` (OpenCode) or `<Hermes home>/runs/docket-notebooks/` (Hermes). They hold the prompts, with the book's text, and the answers. docket-notebooks never deletes them.
- **Sends** the text of your books to the model you set up, and to nothing else:
  - OpenCode and Hermes Agent run on this PC (`opencode run`, `hermes chat`) and send the prompt to the model server set in the connection; docket-notebooks never reads their keys, `.env` or `auth.json`, and of their settings only two lines of Hermes' `config.yaml` (`model.base_url`, `model.default`) when a Hermes connection leaves them empty; it never writes them;
  - Claude Code runs as `claude -p` on this PC, which sends the prompt to Anthropic as Claude Code always does.

  There is no telemetry.

## What docket-notebooks protects

- The page and the API listen on `127.0.0.1` only, so they cannot be reached from another device.
- The API checks the `Host` header (against DNS rebinding), the `Origin` header and a custom `X-Docket-Notebooks` header to reject requests from other web pages, and needs the signed-in session and its API token. Only the pages in `DOCKET_FRAME_ANCESTORS` (by default `http://localhost:4600`) may show it in a frame.
- `data/` is created with mode 0700 and its files with 0600 (owner only); on Windows it gets an access list for your user only (`icacls`). A program running as your user can still read it, so this is no defense against malware on your account. Don't run docket-notebooks on a PC you share with other people.
- PDFs are read by PDF.js in a separate process with a memory cap and a time limit, with scripts off, so a huge or broken file can't stall the server.
- Claude Code is run with an argument list (no shell), in the app's own folder (`data/claude-cwd`), with no tools, no MCP servers and no `CLAUDE.md` files, with your Claude Code settings, and the prompt on stdin. A skill that isn't in Claude Code's skills folder is copied into that folder.
- OpenCode and Hermes Agent are run the same way (an argument list, the prompt on stdin), each call in a fresh run folder removed afterwards: a new home holding only read-only copies of the step skill it needs and the skills that step uses, none of your other skills or agent settings. OpenCode gets every tool off; Hermes only its skills tools, which it needs to follow a skill and which can touch only that copy. On macOS and Linux the agent runs in a sandbox (`sandbox-exec`, or bubblewrap) that lets it write only the run folder, keeps it from your keys, the agents' settings and `data/`, and lets it reach only the model server's port on loopback. On Windows there is no such sandbox: the run folder keeps your skills as they are, but the agent runs as your user.
- Skills are read from the `skills` folder of Claude Code or Hermes Agent only when you pick it in the settings. The app writes into an agent's skills folder only when you press a button (**Copy to customise**, **Install in …**), under a name that is free or over a copy it installed that nobody has changed. It never installs the Claude Code plugin and never changes an agent's settings file. It doesn't open their keys, `.env` or history, nor their settings except the two Hermes lines above.
- The book's text and earlier notes go to the model between `<source>` markers, as data the prompts say not to follow. A model can still be misled by text written to do that; the worst it can do here is write wrong notes, since it has no tools that reach beyond its run folder and nothing it writes is run.
- The page draws notes and raw answers as text, never as HTML. Scripts load only from docket-notebooks itself (`Content-Security-Policy`).
- Error responses never include file paths or stack traces; those stay in the server's own output.
