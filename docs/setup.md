# Setup

How to install and run docket-notebooks. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22.13 or later
- macOS, Windows or Linux
- At least one of:
  - [Claude Code](https://claude.com/claude-code), installed and signed in on this PC
  - A local LLM: a model on an OpenAI-compatible server (llama-server, LM Studio, Ollama and the like)

## First run

1. Clone the repository, install and start:

   ```bash
   git clone https://github.com/ruridev/docket-notebooks.git
   cd docket-notebooks
   npm install
   npm start
   ```

2. Open the link the server prints (`Create the account: http://127.0.0.1:4630/?setup=...`) and create your account.
3. Add a book with **Add a book** and its full path.
4. On the book's page, press **Connect an AI**. The app looks for the Claude Code command and for a model server at the usual addresses (LM Studio `http://127.0.0.1:1234/v1`, Ollama `http://127.0.0.1:11434/v1`, llama-server `http://127.0.0.1:8080/v1`), or takes the address you type. Pick one, a model and the style of the notes. This makes a connection and a summary method, and uses the connection to read the contents pages of PDFs without bookmarks.

You can make more summary methods later in **Settings › Summary methods**, and change connections, skills and contents reading under **Advanced**.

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

## Local LLM

Set the model server's base address, such as `http://127.0.0.1:8080/v1`. Any server that answers the OpenAI chat completions API works: llama-server, LM Studio, Ollama, vLLM, or a proxy in front of one. The app lists the models at `<address>/models` and sends each call to `<address>/chat/completions`.

The app writes every request itself. The step skill's instructions are the system message. The skills it uses and the step's prompt, with the book's text, are the user message, followed by the schema of the answer. The schema also goes as `response_format`, so a server that supports it holds the answer to valid JSON. A server that refuses `response_format` gets the call again without it.

## Memory

Before each call to a local LLM on this PC (`127.0.0.1` or `localhost`), the app checks free memory set under **Advanced settings** of a local LLM connection in **Settings › Connections**. When there is too little, it waits and the book shows why. It does not look at graphics card memory, and it never loads or unloads a model itself.

## Run records

Every model call leaves a record with the prompt, including the book's text, and the answer:

- **Claude Code**: its usual session files, in `~/.claude/projects/`, in the folder for `data/claude-cwd`.
- **Local LLM**: one JSONL file per call in the workspace's `runs/` (`data/workspaces/<id>/runs/`): the request, then the server's answer.

You can pick another folder for a local LLM connection under **Advanced settings** in **Settings › Connections**. docket-notebooks never deletes a record; delete them yourself when you no longer need them. Claude Code removes its own sessions after `cleanupPeriodDays` (30 days unless set).

## Troubleshooting

**Port 4630 is already in use.** Start with `npm start -- --port=4730`.

**A book waits for the server.** The model server doesn't answer, the Claude Code command is missing or not signed in, the connection has no model server or the method no model, the run record can't be written, or the method's skill is gone. The book's page says which. It checks again after 1 minute, then 2, 4, up to 30, and goes on once the cause is fixed.

**A part keeps failing.** Open it and press **Attempts** to see each try and the raw answer. Timeouts and answers in the wrong shape are tried again twice, a few minutes apart, then the part is left as failed. Fix the cause (for a long part, a larger context or time limit in the summary method) and press **Try again**.

**The contents look wrong.** Press **Make the contents again**. For a PDF without bookmarks, pick a connection under **Settings › Contents reading** first.

**Starting over.** Stop docket-notebooks and delete `data/`.
