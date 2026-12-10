<p align="center"><img src="web/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-notebooks</h1>

<p align="center">Summarize the books on your PC chapter by chapter, and read the notes.</p>

docket-notebooks is a local web app for studying. Add a book file from your PC (a PDF with a text layer, a text file or Markdown): it reads the text once, builds the contents from the PDF's bookmarks or, when there are none, from the book's own contents page and headings, and summarizes it part by part with the language model you choose: a local model through Hermes Agent, or Claude Code.

- **Contents first**: check the contents before summarizing, and make them again when they look wrong.
- **Bottom up**: long parts are read in pieces, chapters are written from their sections, and the book summary comes last. One model call at a time, and only while enough memory is free.
- **Read as you go**: each part shows its notes as soon as they are done, with every attempt and its raw answer one click away.
- **Your way of summarizing**: summary methods pair a model with skills that say how the notes are written, in three layers: function skills that do one thing, module skills that use them together, and a step skill for each step of a summary, each with a fixed input and output. Skills for four styles come with the app, also as a Claude Code plugin (`/plugin install docket-notebooks@docket-notebooks` after `/plugin marketplace add ruridev/docket-notebooks`); copy one of any layer under a new name to change it, or install them into OpenCode or Hermes Agent to use them there.

Everything runs on your machine. The book file itself is never copied or changed, and nothing is sent anywhere except to the model you set up.

## Getting started

Needs Node.js 22.13+ on macOS, Windows or Linux.

```bash
git clone https://github.com/ruridev/docket-notebooks.git
cd docket-notebooks
npm install
npm start
```

Open http://127.0.0.1:4630 and create your account. Details: [docs/setup.md](docs/setup.md).

## Security

docket-notebooks listens on `127.0.0.1` only and keeps the text of your books in `data/`, readable by your user only. It reads book files only from your home folder (or the folders in `DOCKET_NOTEBOOKS_ROOTS`), and sends their text only to the model you set up. Don't run it on a PC you share with other people.

A summary method that uses [Claude Code](https://claude.com/claude-code) sends the book's text to the Claude Code CLI on your PC (`claude`), with no tools, so it cannot read or change files. The text then goes to Anthropic as with any Claude Code use. A method that uses a model server on this PC keeps the text on this PC. A method that uses OpenCode or Hermes Agent runs the agent in a fresh folder with a read-only copy of its skill, in an OS sandbox where the PC has one (macOS, Linux with bubblewrap); elsewhere, such as on Windows, it runs without one, and the page shows **No sandbox**. Every run leaves a record where the agent keeps its own (Claude Code's sessions, `~/.local/share/opencode/runs/docket-notebooks/` or `<Hermes home>/runs/docket-notebooks/`), with the book's text in it; docket-notebooks never deletes them ([run records](docs/setup.md#run-records)). Details: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md): requirements, first run, options, troubleshooting
- [Usage](docs/usage.md): adding books, contents, summary methods, reading
- [Skills](docs/skills.md): how the notes are written, and writing your own skill
- [Security](docs/SECURITY.md): what docket-notebooks reads, writes and sends, and how to report a vulnerability
- [Development](docs/development.md): tests

## License

[MIT](LICENSE). PDF reading uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
