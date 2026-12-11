# Security

For an overview, see the [README](../README.md).

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-notebooks/security/advisories/new), not in a public issue.

## What docket-notebooks reads, writes and sends

- **Reads** the book files you add, once, and only `.pdf`, `.txt`, `.md` and `.markdown` files in your home folder or the folders in `DOCKET_NOTEBOOKS_ROOTS`. Links are followed before the path is checked.
- **Writes** in `data/`: the account, the settings, each book's text, contents, notes and attempts with the model's raw answers. Book files are never copied or changed.
- **Leaves a record of every model run** where the agent keeps its own, with the prompts (including the book's text) and the answers. docket-notebooks never deletes them ([run records](setup.md#run-records)).
- **Sends** the books' text only to the model you set up. With OpenCode or Hermes Agent it goes to the model server in the connection. With Claude Code it goes to Anthropic, as with any Claude Code use. There is no telemetry.
- **Agents' own files**: it never reads the agents' keys, history or settings, except Hermes' model server and model lines when a Hermes connection leaves them empty. It never changes an agent's settings or installs the Claude Code plugin. It writes into an agent's skills folder only when you press **Copy to customise** or **Install in …**, and never over a skill you changed.

## What docket-notebooks protects

- The page and the API listen on `127.0.0.1` only. The API checks the `Host` and `Origin` headers, needs a custom header, the signed-in session and its API token, and can't be shown in a frame on another page.
- `data/` is readable by your user only. Any program running as your user can still read it, so this is no defense against malware on your account. Don't run docket-notebooks on a PC you share with other people.
- PDFs are read in a separate process with a memory cap, a time limit and scripts off, so a huge or broken file can't stall the server.
- Notes and raw answers are drawn as text, never as HTML, and scripts load only from docket-notebooks itself.
- Error responses don't include file paths or stack traces.
- Claude Code runs with no tools, no MCP servers and no `CLAUDE.md` files, in the app's own folder.
- OpenCode runs with every tool off, and Hermes Agent with only its skills tools, which it needs to follow a skill. Each run gets a fresh folder that is removed afterwards, holding a read-only copy of the skills that step uses and none of your other skills or agent settings.
- Where the PC has an OS sandbox (macOS, and Linux with a bubblewrap that can start), the agent always runs in it. It can write only its run folder, can't read your keys, the agents' settings or `data/`, and can reach only the model server.

## What to set

- Keep `DOCKET_NOTEBOOKS_ROOTS` to the folders your books are in, if your home folder holds more than you want the app to read.
- To keep the books' text on this PC, use OpenCode or Hermes Agent with a model server on this PC.
- On Linux, install bubblewrap so agents run in a sandbox.

## What a run can still do

The book's text goes to the model marked as data the prompts say not to follow. A book written to mislead a model can still make it write wrong notes. With the limits above it can't do more: it has no tools that reach beyond its run folder, and nothing it writes is run.

## Without an OS sandbox

On Windows, and on Linux where bubblewrap is missing or can't start, OpenCode and Hermes Agent run without a sandbox, as your user. Only the agent's own limits above hold it; nothing in the OS keeps it from your files, your keys, `data/` or the network. The fresh run folder still keeps your skills unchanged. The page shows **No sandbox** in the header, and **Settings › Connections** explains it. There is no setting to turn the sandbox off where it exists, or on where it doesn't.
