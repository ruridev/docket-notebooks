<p align="center"><img src="web/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-notebooks</h1>

<p align="center">Summarize the books on your PC chapter by chapter, and read the notes.</p>

docket-notebooks is a local web app for studying. You add a book file from your PC (a PDF with a text layer, a text file or Markdown), it reads the text once and builds the table of contents from the PDF's bookmarks or the headings, and then summarizes it part by part with the language model you choose: a model server on your PC (llama.cpp's llama-server, Ollama, LM Studio and others) or Claude Code.

It is being built. Today it adds books, shows their contents and summarizes them with a model server on your PC, one call at a time and only while enough memory is free; reading the notes in the app comes next.

Everything runs on your machine, and the book file itself is never copied or changed.

## Getting started

Needs Node.js 22.13+ on macOS, Windows or Linux.

```bash
git clone https://github.com/ruridev/docket-notebooks.git
cd docket-notebooks
npm install
npm start
```

Open http://127.0.0.1:4630 and create your account.

## Security

docket-notebooks listens on `127.0.0.1` only and keeps the text of your books in `data/`, readable by your user only. It reads book files only from your home folder (or the folders in `DOCKET_NOTEBOOKS_ROOTS`). Don't run it on a PC you share with other people.

## License

[MIT](LICENSE). PDF reading uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0).
