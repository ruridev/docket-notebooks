<p align="center"><img src="web/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-notebooks</h1>

<p align="center">Summarize the books on your PC chapter by chapter, and read the notes.</p>

<p align="center"><a href="LICENSE"><img src="https://img.shields.io/github/license/ruridev/docket-notebooks" alt="License: MIT"></a></p>

docket-notebooks is a local web app for studying. Add a book file from your PC (a PDF with a text layer, a text file or Markdown). It builds the contents and summarizes the book part by part with the model you choose: a local LLM on any OpenAI-compatible server, or Claude Code.

- **Contents first**: check the contents before summarizing, and make them again when they look wrong.
- **Read as you go**: each part shows its notes as soon as they are done.
- **Workspaces**: keep separate bookshelves and settings, for example for work and personal use.
- **Your way of summarizing**: skills decide how the notes are written. Four styles come with the app, also as a Claude Code plugin, and you can copy and change any of them ([skills](docs/skills.md)).

## Getting started

Needs Node.js 22.13+ on macOS, Windows or Linux, and Claude Code or an OpenAI-compatible model server (llama-server, LM Studio, Ollama and the like).

```bash
git clone https://github.com/ruridev/docket-notebooks.git
cd docket-notebooks
npm install
npm start
```

Open the link the server prints and create your account. Add a book, then press **Connect an AI** on its page. Details: [docs/setup.md](docs/setup.md).

## Before you use it

- It listens on `127.0.0.1` only. Don't run it on a PC you share with other people.
- It reads book files only from your home folder (or the folders you set), and never copies or changes them. Their text is kept in `data/`.
- The text goes only to the model you set up. With Claude Code it goes to Anthropic, as with any Claude Code use.
- Every model call leaves a record with the book's text in it, and the app never deletes it ([run records](docs/setup.md#run-records)).

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md): requirements, first run, options, run records, troubleshooting
- [Usage](docs/usage.md): adding a book, contents, summarizing, reading, workspaces, settings
- [Skills](docs/skills.md): the Claude Code plugin, changing a skill, how a skill is written
- [Security](docs/SECURITY.md): what docket-notebooks reads and sends, and how to report a vulnerability
- [Development](docs/development.md): tests and where to start reading

## License

[MIT](LICENSE). PDF reading uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
