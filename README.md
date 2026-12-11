<p align="center"><img src="web/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-notebooks</h1>

<p align="center">Summarize the books on your PC chapter by chapter, and read the notes.</p>

docket-notebooks is a local web app for studying. Add a book file from your PC (a PDF with a text layer, a text file or Markdown). It builds the contents and summarizes the book part by part with the model you choose: a model server on your PC through OpenCode or Hermes Agent, or Claude Code.

- **Contents first**: check the contents before summarizing, and make them again when they look wrong.
- **Read as you go**: each part shows its notes as soon as they are done.
- **Your way of summarizing**: skills decide how the notes are written. Four styles come with the app, also as a Claude Code plugin, and you can copy and change any of them ([skills](docs/skills.md)).

## Getting started

Needs Node.js 22.13+ on macOS, Windows or Linux, and Claude Code, OpenCode or Hermes Agent.

```bash
git clone https://github.com/ruridev/docket-notebooks.git
cd docket-notebooks
npm install
npm start
```

Open the link the server prints and create your account. Then set up a connection and a summary method: [docs/setup.md](docs/setup.md).

## Before you use it

- It listens on `127.0.0.1` only. Don't run it on a PC you share with other people.
- It reads book files only from your home folder (or the folders you set), and never copies or changes them. Their text is kept in `data/`.
- The text goes only to the model you set up. With Claude Code it goes to Anthropic, as with any Claude Code use.
- OpenCode and Hermes Agent run in an OS sandbox on macOS and on Linux with bubblewrap. On Windows they run without one, and the page shows **No sandbox**.
- Every run leaves a record with the book's text in it, and the app never deletes it ([run records](docs/setup.md#run-records)).

Details: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md)
- [Usage](docs/usage.md)
- [Skills](docs/skills.md)
- [Security](docs/SECURITY.md)
- [Development](docs/development.md)

## License

[MIT](LICENSE). PDF reading uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
