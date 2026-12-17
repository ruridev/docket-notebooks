# Security

For an overview, see the [README](../README.md).

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-notebooks/security/advisories/new), not in a public issue.

## What docket-notebooks reads, writes and sends

- **Reads** only the book files you pick in the browser's file dialog, once, and only `.pdf`, `.txt`, `.md` and `.markdown` files. The page sends the file to the server, which reads it from a temporary copy in `data/` and deletes the copy right after. The server never opens a path on your PC for a book.
- **Writes** in `data/`: the account, the settings, each book's text, contents, notes and attempts with the model's raw answers. Book files on your PC are never changed. Deleting a book removes all of this for it, but not its run records.
- **Leaves a record of every model call**: in the workspace's folder under `data/workspaces/` for a local LLM, and where Claude Code keeps its own sessions, with the prompts (including the book's text) and the answers. docket-notebooks never deletes them ([run records](setup.md#run-records)).
- **Sends** the books' text only to the model you set up. With a local LLM it goes to the model server in the connection. With Claude Code it goes to Anthropic, as with any Claude Code use. There is no telemetry.
- **Agents' own files**: it never reads the agents' keys, history or settings. It never changes an agent's settings or installs the Claude Code plugin. It writes into an agent's skills folder only when you press **Copy to customise** or **Install in …**, and never over a skill you changed.

## What docket-notebooks protects

- The page and the API listen on `127.0.0.1` only. The API checks the `Host` and `Origin` headers, needs a custom header, the signed-in session and its API token, and can't be shown in a frame on another page.
- `data/` is readable by your user only. Any program running as your user can still read it, so this is no defense against malware on your account. Don't run docket-notebooks on a PC you share with other people.
- PDFs are read in a separate process with a memory cap, a time limit and scripts off, so a huge or broken file can't stall the server.
- Notes and raw answers are drawn as text, never as HTML, and scripts load only from docket-notebooks itself.
- Error responses don't include file paths or stack traces.
- Claude Code runs with no tools, no MCP servers and no `CLAUDE.md` files, in the app's own folder.
- A local LLM is called over HTTP only. No agent or other program runs, so the model has no tools at all.

## What to set

- To keep the books' text on this PC, use a local LLM whose model server runs on this PC.

## What a run can still do

The book's text goes to the model marked as data the prompts say not to follow. A book written to mislead a model can still make it write wrong notes. With the limits above it can't do more: it has no tools, and nothing it writes is run.
