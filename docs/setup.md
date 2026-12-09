# Setup

How to install and run docket-notebooks. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22.13 or later
- macOS, Windows or Linux
- At least one language model:
  - [Hermes Agent](https://github.com/NousResearch/hermes-agent), set up on this PC with the model it should use (for example a local model on llama-server or Ollama), or
  - [Claude Code](https://claude.com/claude-code), installed and signed in on this PC

## First run

1. Clone the repository, install and start:

   ```bash
   git clone https://github.com/ruridev/docket-notebooks.git
   cd docket-notebooks
   npm install
   npm start
   ```

   The one dependency is PDF.js, for reading PDFs.

2. Open the link the server prints (`Create the account: http://127.0.0.1:4630/?setup=...`) and create your account.
3. In **Settings › Connections**, add where summaries are written:
   - **Hermes Agent**: the command, `hermes` when it is on your PATH. Hermes decides the model from its own settings.
   - **Claude Code**: the command, `claude` when it is on your PATH.

   **Check the connection** tells whether the command was found.
4. In **Settings › Summary methods**, make a method: a name, what it is for, the connection, the model (Claude Code only), a skill and the output language. Set the context limit to what the model takes.
5. Optionally, in **Settings › Contents reading**, pick a connection to read the contents page of PDFs without bookmarks.
6. Add a book with **Add a book** and its full path.

| Option | Default | |
| --- | --- | --- |
| `--port=<n>` or `DOCKET_NOTEBOOKS_PORT` | `4630` | Port to listen on |
| `DOCKET_NOTEBOOKS_DATA` | `./data` | Where the account, settings, the books' text and the notes are kept |
| `DOCKET_NOTEBOOKS_ROOTS` | your home folder | Folders book files may be in, separated like `PATH` |
| `DOCKET_FRAME_ANCESTORS` | `'self' http://localhost:4600 http://127.0.0.1:4600` | Pages allowed to show docket-notebooks in a frame. Set `"'self'"` to allow no other page |
| `DOCKET_NOTEBOOKS_FAKE_LLM` | not set | Set to `1` to offer a **Fake** summary method that writes placeholder notes, for trying the app without a model |

To update, stop docket-notebooks, run `git pull`, `npm install` and start it again. Your data is in `data/`, which git does not track.

## Memory

Before each call through Hermes Agent, which runs a model on this PC, docket-notebooks checks the free memory against **Settings › Memory** (least free memory, most memory in use). When there is too little it waits, checks again later, and the book shows why it is waiting. A call that has started is never stopped. The check does not apply to Claude Code, and it does not look at graphics card memory. docket-notebooks never loads or unloads a model itself.

## Calls through Claude Code

Each call runs `claude -p` once, with no tools, in the app's own folder `data/claude-cwd`. Your Claude Code settings apply (how it reaches the model, plugins), but `CLAUDE.md` files are not loaded. A summary calls its skill as `/<name>` with the level's prompt after it. A skill read from Claude Code's skills folder is called there; any other skill's `SKILL.md` is copied into `data/claude-cwd/.claude/skills/` first. A skill of the same name in `~/.claude/skills/` wins over that copy. The answer is held to the output's JSON schema.

## Calls through Hermes Agent

Each call runs `hermes chat --format stream-json` once, quietly, with only Hermes' skills tools, in an empty folder, with the prompt on stdin. A skill that is in Hermes (see [skills](skills.md#where-skills-are-read-from)) is called as `/<name>`, so Hermes follows its own copy and its history shows the use; any other skill's instructions are sent in the prompt. Hermes can't hold an answer to a JSON schema, so the schema is asked for in the prompt and the JSON object is taken out of the answer. An answer without one is tried again like any answer in the wrong shape.

## Run records

Every model run leaves a record, so you can see what a skill was given and what it wrote, and improve the skill from that:

- **Claude Code** keeps its usual session file for each run. All of them are in one folder, `~/.claude/projects/<path of data/claude-cwd, with - for / and other signs>/`, and each starts with the skill called as `/<name>`, so tools that count skill use from Claude Code's sessions count these.
- **Hermes Agent**: each run is one JSONL file in `<Hermes home>/runs/docket-notebooks/`, written as the run goes: a first line with the prompt (`{"type":"query"}`), then Hermes' `stream-json` events, ending with the `result`. Pick another folder for a connection in **Settings › Connections**.

docket-notebooks never deletes a record; delete them yourself when you no longer need them. Claude Code itself removes sessions older than `cleanupPeriodDays` in its settings (30 days unless set) when you use it; raise that to keep them longer. If the Hermes records folder can't be written, the book waits as it does for a missing command.

A connection made before Hermes was supported called a local model server directly. Such a connection is kept as it was, but it can't be used: the settings page asks you to switch its kind to **Hermes Agent**. Summary methods and books that use it follow the switch.

## Troubleshooting

**Port 4630 is already in use.** Start with `npm start -- --port=4730`.

**A book waits for the server.** The `hermes` or `claude` command is missing, Claude Code is not signed in, or a run's record can't be written (the Hermes records folder, or `data/claude-cwd`). Waiting does not count as a failed try; it checks again after 1 minute, then 2, 4, up to 30.

**A part keeps failing.** Open it and press **Attempts** to see each try and the raw answer. Timeouts and answers in the wrong shape are tried again after 2 and 10 minutes, then left as failed; press **Try again** after fixing the cause (for a long part, a larger context limit or time limit in the summary method).

**The contents look wrong.** Press **Make the contents again**. For a PDF without bookmarks, picking a connection under **Settings › Contents reading** first usually helps.

**Starting over.** Stop docket-notebooks and delete `data/`.
