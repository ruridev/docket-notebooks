# Security

For an overview, see the [README](../README.md).

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-notebooks/security/advisories/new), not in a public issue.

## What docket-notebooks reads, writes and sends

- **Reads** the book files you add, once, and only from your home folder or the folders in `DOCKET_NOTEBOOKS_ROOTS`. A path is resolved (links followed) before it is checked, and only `.pdf`, `.txt`, `.md` and `.markdown` files are taken. After that the API takes book ids, never paths.
- **Writes** only in `data/`: the account, the settings, each book's text, contents, plan, notes and attempts (with the model's raw answers). The book files themselves are never copied or changed.
- **Sends** the text of your books to the model you set up, and to nothing else:
  - Hermes Agent runs as `hermes chat` on this PC and sends the prompt to the model Hermes is set up with, as Hermes always does; docket-notebooks gives it only Hermes' skills tools and never reads Hermes' settings, keys or `.env`;
  - Claude Code runs as `claude -p` on this PC, which sends the prompt to Anthropic as Claude Code always does.

  There is no telemetry.

## What docket-notebooks protects

- The page and the API listen on `127.0.0.1` only, so they cannot be reached from another device.
- The API checks the `Host` header (against DNS rebinding), the `Origin` header and a custom `X-Docket-Notebooks` header to reject requests from other web pages, and needs the signed-in session and its API token. Only the pages in `DOCKET_FRAME_ANCESTORS` (by default `http://localhost:4600`) may show it in a frame.
- `data/` is created with mode 0700 and its files with 0600 (owner only); on Windows it gets an access list for your user only (`icacls`). A program running as your user can still read it, so this is no defense against malware on your account. Don't run docket-notebooks on a PC you share with other people.
- PDFs are read by PDF.js in a separate process with a memory cap and a time limit, with scripts off, so a huge or broken file can't stall the server.
- Claude Code is run with an argument list (no shell), in an empty folder of its own, with no tools, no MCP servers, no project settings and no skills or commands, and with the book's text on stdin.
- Hermes Agent is run the same way (an argument list, an empty folder, the prompt on stdin), for one quiet turn with only its skills tools. Hermes may still let a skill read or change Hermes' own skills; the book's text goes in as data, as it does for every model.
- Skills are read from the `skills` folder of Claude Code or Hermes Agent only when you pick it in the settings, and the app writes there only when you press **Put them into …**, never over a skill that is there. It doesn't open their settings, keys, `.env` or history.
- The book's text and earlier notes go to the model between `<source>` markers, as data the prompts say not to follow. A model can still be misled by text written to do that; the worst it can do here is write wrong notes, or through Hermes change one of Hermes' skills, since it has no other tools and nothing it writes is run.
- The page draws notes and raw answers as text, never as HTML. Scripts load only from docket-notebooks itself (`Content-Security-Policy`).
- Error responses never include file paths or stack traces; those stay in the server's own output.
