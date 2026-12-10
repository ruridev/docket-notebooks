# Setup

How to install and run docket-notebooks. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22.13 or later
- macOS, Windows or Linux
- At least one language model:
  - [Claude Code](https://claude.com/claude-code), installed and signed in on this PC, or
  - a local model on an OpenAI-compatible server on this PC (llama-server, Ollama and the like), reached through
    [OpenCode](https://opencode.ai) (any version whose `opencode run` has `--format json`; see [OpenCode versions](#opencode-versions)) or
    [Hermes Agent](https://github.com/NousResearch/hermes-agent)
- On Windows, an agent installed with npm works too: its `.cmd` launcher can't be started without a shell, so docket-notebooks starts the program the launcher would.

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
   - **Claude Code**: the command, `claude` when it is on your PATH.
   - **OpenCode** or **Hermes Agent**: the command (`opencode`, `hermes`) and the model server's address, such as `http://127.0.0.1:8080/v1`. For Hermes it may be left empty: then the `model.base_url` in Hermes' own `config.yaml` is used, and `model.default` for a summary method with no model. The settings page shows those values and the file they came from.

   **Check the connection** tells whether the command was found, and lists the model server's models.
4. In **Settings › Summary methods**, make a method: a name, what it is for, the connection, the model, the skills (a style for all steps, or a step skill for each) and the output language. Set the context limit to what the model takes.
5. Optionally, in **Settings › Contents reading**, pick a connection to read the contents page of PDFs without bookmarks.
6. Add a book with **Add a book** and its full path.

| Option | Default | |
| --- | --- | --- |
| `--port=<n>` or `DOCKET_NOTEBOOKS_PORT` | `4630` | Port to listen on |
| `DOCKET_NOTEBOOKS_DATA` | `./data` | Where the account, settings, the books' text and the notes are kept |
| `DOCKET_NOTEBOOKS_ROOTS` | your home folder | Folders book files may be in, separated like `PATH` |
| `DOCKET_NOTEBOOKS_FAKE_LLM` | not set | Set to `1` to offer a **Fake** summary method that writes placeholder notes, for trying the app without a model |

To update, stop docket-notebooks, run `git pull`, `npm install` and start it again. Your data is in `data/`, which git does not track.

## Memory

Before each call through OpenCode or Hermes Agent, which run a model on this PC, docket-notebooks checks the free memory against **Settings › Memory** (least free memory, most memory in use). When there is too little it waits, checks again later, and the book shows why it is waiting. A call that has started is never stopped. The check does not apply to Claude Code, and it does not look at graphics card memory. docket-notebooks never loads or unloads a model itself.

## Calls through Claude Code

Each call runs `claude -p` once, with no tools, in the app's own folder `data/claude-cwd`. Your Claude Code settings apply (how it reaches the model, plugins), but `CLAUDE.md` files are not loaded. A summary calls its skill with the level's prompt after it. With the [docket-notebooks plugin](skills.md#the-claude-code-plugin) installed, one of the app's skills is called from it as `/docket-notebooks:<name>`, as long as the plugin's copy says the same as the app's; otherwise it is called as `/docket-notebooks-<name>` from a copy in `data/claude-cwd/.claude/skills/`. A skill read from Claude Code's skills folder is called there as `/<name>`. The answer is held to the output's JSON schema.

## Calls through OpenCode and Hermes Agent

Agents only read skills. Each call runs in a new folder of its own, removed when the call ends: a fresh home for the agent holding a read-only copy of the step skill it needs and the skills that step uses, and nothing else, and an empty working folder. Your own skills and the agent's own settings are never handed to it, so the app tells it the model server (from the connection) and the model (from the summary method). Where the PC has an OS sandbox (`sandbox-exec` on macOS, bubblewrap on Linux when it is installed and can start), the agent always runs in it: it can write only its run folder, can't write the skill, can't read your keys, the agents' own settings or docket-notebooks' data, and reaches only the model server. A server on this PC (`127.0.0.1` or `localhost`) is reached at its port; a server elsewhere is reached through a proxy of the run's own that lets through only that server's host and port (the agent is given it in `HTTPS_PROXY` and `HTTP_PROXY`). Where there is no sandbox (Windows, or Linux without a working bubblewrap) the agent runs as you, and the fresh run folder is what keeps your skills as they are; the header shows **No sandbox**, and **Settings › Connections** says what that means.

- **OpenCode**: `opencode run --format json --title … --command <step skill>`, with the request on stdin: the instructions of the skills the step uses, then the step's prompt. The configuration comes in `OPENCODE_CONFIG_CONTENT`: the model server as an OpenAI-compatible provider, every tool off, the app's own system prompt in place of OpenCode's coding-agent one (which has a local model plan, call tools or write made-up harness messages instead of answering), no sharing; auto-update, the models list download and LSP downloads are off. OpenCode's own database (`OPENCODE_DB`) is in the run folder and goes with it. How the command line looks depends on the version; see [OpenCode versions](#opencode-versions).
- **Hermes Agent**: `hermes chat --format stream-json`, quietly, with only Hermes' skills tools (Hermes needs them to follow a skill; anything they change is in the throwaway copy), `--ignore-user-config --ignore-rules`, and the model server and model as arguments. The step skill is called as `/docket-notebooks-<name>` (or your skill's name), with the instructions of the skills it uses and the step's prompt after it. A gateway Hermes starts in the run's home is stopped when the run ends.

Neither can hold an answer to a JSON schema, so the schema is asked for in the prompt and the JSON object is taken out of the answer. OpenCode also passes the schema on to the model server (`response_format`), so a server that can hold an answer to one, such as llama.cpp, LM Studio, vLLM or Ollama, can't write broken JSON in a long answer; a server that refuses it gets the call again without, and is not sent one again until the app restarts. An answer without one is tried again like any answer in the wrong shape.

### OpenCode versions

docket-notebooks works with the OpenCode you have. It reads what your version's `opencode run --help` offers (once per binary, and again when the binary changes) and uses only what is there:

- `--format json` is needed: the run is read from its events. A version without it is refused, and **Check the connection** says to update OpenCode.
- Where `opencode run` has a background service (`--server`), each run gets a private server of its own with `--standalone`. A version with a service but without `--standalone` is refused.
- With `--command`, the step skill is called by name. Without it, the skill's text goes into the message instead.
- With `--title`, OpenCode makes no second model call to name the session.

**Check the connection** shows the version it found, and says when docket-notebooks was not checked with it (checked: 1.19.6 and 2.5.1). Such a version still runs.

The command in the connection is a name on your `PATH` or a full path. With the default, `opencode`, and none on `PATH`, the CLI that OpenCode Desktop bundles is used when it is installed:

| System | OpenCode Desktop's CLI |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` |
| macOS | `/Applications/OpenCode.app/Contents/Resources/opencode-cli` (or under `~/Applications`) |
| Linux | `/opt/OpenCode/resources/opencode-cli` |

## Run records

Every model run leaves a record, so you can see what a skill was given and what it wrote, and improve the skill from that:

- **Claude Code** keeps its usual session file for each run. All of them are in one folder, `~/.claude/projects/<path of data/claude-cwd, with - for / and other signs>/`, and each starts with the step skill called as `/<name>`, so tools that count skill use from Claude Code's sessions count these.
- **OpenCode**: each run is one JSONL file in `~/.local/share/opencode/runs/docket-notebooks/` (under `XDG_DATA_HOME` when it is set), written as the run goes: the common first line (below), then OpenCode's `--format json` events (`step_start`, `text`, `step_finish` with tokens, or `error`).
- **Hermes Agent**: each run is one JSONL file in `<Hermes home>/runs/docket-notebooks/`, written as the run goes: the common first line, then Hermes' `stream-json` events, ending with the `result`.

The first line of an OpenCode or Hermes record is the same in every docket app, so a tool can read records without knowing which app wrote them: `{"type":"docket-run","v":1,"app":"docket-notebooks","agent":"opencode" or "hermes","skills":["<skill>"],"model":"…","prompt":"<what was sent>","startedAt":"<ISO time>"}`, with anything only this app records under `meta` (for OpenCode, the `command` and `title`). The lines after it are the agent's own events, unchanged.

Pick another folder for an OpenCode or Hermes connection in **Settings › Connections**, for example when the agent is installed somewhere else.

docket-notebooks never deletes a record; delete them yourself when you no longer need them. Claude Code itself removes sessions older than `cleanupPeriodDays` in its settings (30 days unless set) when you use it; raise that to keep them longer. If an agent's records folder can't be written, the book waits as it does for a missing command.

A connection made before OpenCode and Hermes were supported called a local model server directly. Such a connection is kept as it was, but it can't be used: the settings page asks you to switch its kind to **OpenCode** or **Hermes Agent**; its server address carries over. Summary methods and books that use it follow the switch. A Hermes connection made before the app gave Hermes the model server has no address, so it uses the defaults in Hermes' `config.yaml` as above; when that file has none either, books that use it wait until you give one.

## Troubleshooting

**Port 4630 is already in use.** Start with `npm start -- --port=4730`.

**A book waits for the server.** The `opencode`, `hermes` or `claude` command is missing, Claude Code is not signed in, an OpenCode or Hermes connection has no model server or its summary method no model, or a run's record can't be written (the agent's records folder, or `data/claude-cwd`). A book also waits when its summary method's skill is not there (removed, renamed, or in a skills folder not picked); it goes on once the skill is back. Waiting does not count as a failed try; it checks again after 1 minute, then 2, 4, up to 30.

**A part keeps failing.** Open it and press **Attempts** to see each try and the raw answer. Timeouts and answers in the wrong shape are tried again after 2 and 10 minutes, then left as failed; press **Try again** after fixing the cause (for a long part, a larger context limit or time limit in the summary method).

**The contents look wrong.** Press **Make the contents again**. For a PDF without bookmarks, picking a connection under **Settings › Contents reading** first usually helps.

**Starting over.** Stop docket-notebooks and delete `data/`.
