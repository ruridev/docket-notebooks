# Setup

How to install and run docket-notebooks. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22.13 or later
- macOS, Windows or Linux
- At least one of:
  - [Claude Code](https://claude.com/claude-code), installed and signed in on this PC
  - [OpenCode](https://opencode.ai) or [Hermes Agent](https://github.com/NousResearch/hermes-agent), with a model on an OpenAI-compatible server on this PC (llama-server, Ollama and the like)

## First run

1. Clone the repository, install and start:

   ```bash
   git clone https://github.com/ruridev/docket-notebooks.git
   cd docket-notebooks
   npm install
   npm start
   ```

2. Open the link the server prints (`Create the account: http://127.0.0.1:4630/?setup=...`) and create your account.
3. In **Settings › Connections**, add a connection: Claude Code, OpenCode or Hermes Agent (see below). **Check the connection** tells whether the command was found, and lists the model server's models.
4. In **Settings › Summary methods**, make a method: the connection, the model, the skills and the output language. Set the context limit to what the model takes.
5. Optionally, in **Settings › Contents reading**, pick a connection to read the contents page of PDFs without bookmarks.
6. Add a book with **Add a book** and its full path.

To update, stop docket-notebooks, run `git pull` and `npm install`, and start it again. Your data stays in `data/`.

## Options

| Option | Default | |
| --- | --- | --- |
| `--port=<n>` or `DOCKET_NOTEBOOKS_PORT` | `4630` | Port to listen on |
| `DOCKET_NOTEBOOKS_DATA` | `./data` | Where the account, settings, the books' text and the notes are kept |
| `DOCKET_NOTEBOOKS_ROOTS` | your home folder | Folders book files may be in, separated like `PATH` |
| `DOCKET_NOTEBOOKS_FAKE_LLM` | not set | `1` offers a **Fake** summary method that writes placeholder notes, to try the app without a model |

## Claude Code

Set the command, `claude` when it is on your `PATH`. Your Claude Code settings apply, such as how it reaches the model. To call the app's skills from the plugin, install it ([skills](skills.md#the-claude-code-plugin)); without it the app still works.

## Calls through OpenCode and Hermes Agent

Set the command (`opencode`, `hermes`) and the model server's address, such as `http://127.0.0.1:8080/v1`. The app gives the agent the server and the model for each run; your own agent settings and skills are not used.

- **OpenCode**: the command is a name on your `PATH` or a full path. With the default, `opencode`, and none on `PATH`, the CLI bundled with OpenCode Desktop is used when it is installed. If **Check the connection** says your version is not supported, update OpenCode.
- **Hermes Agent**: the address may be left empty. Then `model.base_url` in Hermes' own `config.yaml` is used, and `model.default` for a summary method with no model; the settings page shows those values. If the file has neither, books that use the connection wait until you give one. The Hermes home is `HERMES_HOME`, or `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` on macOS and Linux.

On Windows, and on Linux without a working bubblewrap, the agent runs without an OS sandbox. Read [what that means](SECURITY.md#without-an-os-sandbox) before you use it.

## Memory

Before each call through OpenCode or Hermes Agent, the app checks free memory against **Settings › Memory**. When there is too little, it waits and the book shows why. It does not look at graphics card memory, and it never loads or unloads a model itself.

## Run records

Every model run leaves a record with the prompt, including the book's text, and the answer:

- **Claude Code**: its usual session files, in `~/.claude/projects/`, in the folder for `data/claude-cwd`.
- **OpenCode**: one JSONL file per run in `~/.local/share/opencode/runs/docket-notebooks/`.
- **Hermes Agent**: one JSONL file per run in `<Hermes home>/runs/docket-notebooks/`.

You can pick another folder for an OpenCode or Hermes connection in **Settings › Connections**. docket-notebooks never deletes a record; delete them yourself when you no longer need them. Claude Code removes its own sessions after `cleanupPeriodDays` (30 days unless set).

## Troubleshooting

**Port 4630 is already in use.** Start with `npm start -- --port=4730`.

**A book waits for the server.** The command is missing, Claude Code is not signed in, the connection has no model server or the method no model, the run record can't be written, or the method's skill is gone. The book's page says which. It checks again after 1 minute, then 2, 4, up to 30, and goes on once the cause is fixed.

**A part keeps failing.** Open it and press **Attempts** to see each try and the raw answer. Timeouts and answers in the wrong shape are tried again twice, a few minutes apart, then the part is left as failed. Fix the cause (for a long part, a larger context or time limit in the summary method) and press **Try again**.

**The contents look wrong.** Press **Make the contents again**. For a PDF without bookmarks, pick a connection under **Settings › Contents reading** first.

**Starting over.** Stop docket-notebooks and delete `data/`.
