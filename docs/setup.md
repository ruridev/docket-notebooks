# Setup

How to install and run docket-notebooks. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22.13 or later
- macOS, Windows or Linux
- At least one language model:
  - a model server on this PC that answers the chat completions API (`/v1/chat/completions` and `/v1/models`), such as llama.cpp's `llama-server`, Ollama or LM Studio, or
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
   - **Local LLM**: the server's address on this PC, for example `http://127.0.0.1:8080` for llama-server or `http://127.0.0.1:11434` for Ollama. **Check the connection** lists its models.
   - **Claude Code**: the command, `claude` when it is on your PATH.
4. In **Settings › Summary methods**, make a method: a name, what it is for, the connection, the model, a skill and the output language. For a local model, the context limit is filled in from the server when it tells it.
5. Optionally, in **Settings › Contents reading**, pick a connection and model to read the contents page of PDFs without bookmarks. A small model is enough.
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

Before each call to a model on this PC, docket-notebooks checks the free memory against **Settings › Memory** (least free memory, most memory in use). When there is too little it waits, checks again later, and the book shows why it is waiting. A call that has started is never stopped. The check does not apply to Claude Code, and it does not look at graphics card memory.

A local model is only called when the server has it loaded. A server that loads models on demand (such as llama-server in router mode) would otherwise load it, which may not fit beside what is running. Turn off **Call loaded models only** on the connection to let the server decide.

## Troubleshooting

**Port 4630 is already in use.** Start with `npm start -- --port=4730`.

**A book waits for the server.** The model server is not running, the model is not loaded, or (for Claude Code) the CLI is missing or not signed in. Waiting does not count as a failed try; it checks again after 1 minute, then 2, 4, up to 30.

**A part keeps failing.** Open it and press **Attempts** to see each try and the raw answer. Timeouts and answers in the wrong shape are tried again after 2 and 10 minutes, then left as failed; press **Try again** after fixing the cause (for a long part, a larger context limit or time limit in the summary method).

**The contents look wrong.** Press **Make the contents again**. For a PDF without bookmarks, picking a model under **Settings › Contents reading** first usually helps.

**Starting over.** Stop docket-notebooks and delete `data/`.
