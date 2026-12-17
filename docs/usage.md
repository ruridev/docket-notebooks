# Usage

How to use docket-notebooks once it runs. For installing, see [Setup](setup.md).

## Adding a book

**Add a book** opens your browser's file dialog. Pick a PDF with a text layer, a `.txt` file or a Markdown file, or several at once; the list shows each one as it is read. The app reads each file's text once and works from that copy. Adding the same file again, under any name, gives the book you already have. A scanned PDF without a text layer can't be summarized; there is no OCR.

**Delete book**, at the top of a book's page, removes the book from the app with its text, contents and summaries. It can't be undone. The file on your PC and the run records stay.

## Contents

Before a book is started, its page shows the contents, where they came from and how many parts will be summarized. They come from the PDF's bookmarks or the Markdown headings. For a PDF without bookmarks, they come from the book's own contents page, read by the model under **Settings › Contents reading**, or else from the lines in larger type, or else from groups of 20 pages. A paper gets one part per section (Abstract, Introduction, ...), found by the usual section names even when the headings are set in the body size. Parts such as the index or the bibliography are shown struck through and not summarized.

The contents can't be edited by hand. When they look wrong, press **Make the contents again**. On a book already started, this throws its summaries away.

## Summarizing

Pick a summary method and press **Start**. Long parts are read in pieces, chapters are written from their sections, and the book summary comes last. Books are worked through one model call at a time, in the order they were started. The method is copied onto the book when it starts, so later changes to the method don't affect it.

The book list and each book's page show where things stand: queued, running, waiting, paused, has failures, done or canceled. Open a waiting part to see why it waits.

- **Pause** lets the running call finish and starts no more; **Resume** goes on.
- **Cancel** stops for good. Parts that have notes keep them; the rest are left out.
- **Try again** puts a failed part back in line. **Try all failed parts again** does that for every failed part.

A part above a failed one waits for it. Opening it lists the failed parts it waits for.

## Reading

Opening a summarized part shows its notes. Once summarized, parts and the book show their titles in the output language.

- **Attempts** shows what the notes were made with and every try, with the raw answer.
- **Summarize again** writes the part again with the same method. An optional reason goes to the model as a hint. The parts above are not written again.

When a skill a part was written with changes, the part is marked as written with an earlier version ([skills](skills.md#when-a-skill-changes)), and the book list shows **Can be summarized again**. **Summarize old parts again** writes them again together with every part above them.

## Workspaces

A workspace is a separate world on one PC, for example work and personal: its own bookshelf, connections, summary methods, contents reading, skills and run records. The switcher in the middle of the header shows the current one, switches to another, and creates new ones. A new workspace can start with a copy of another one's settings; its books are not copied. The account, the theme, the language and the memory check are shared, and model calls run one at a time across all workspaces.

## Settings

The menu has two groups. Every setting belongs to the current workspace, except those marked **All workspaces**.

Basics:

- **Summary methods**: the connection, the model, the style of the notes and the output language. **Connect an AI** makes a connection and a method in one go. Under **Advanced settings**: the reasoning level, the step skill of each step, and limits on context, answer length and time per call.
- **Language**, **Theme**, **Account**.

Advanced:

- **Connections**: a local LLM with its model server address, or Claude Code with its command. Under **Advanced settings**: where run records go ([setup](setup.md#run-records)) and, for a local LLM, the memory check (all workspaces): the free memory needed before each call to a model on this PC.
- **Skills**: the styles the notes can be written in. Under **Change the skills yourself**: the skills and their files, **Copy to customise**, where your own skills are read from, whether the Claude Code plugin is installed, and installing the app's skills into the Agent Skills folder ([skills](skills.md)).
- **Contents reading**: the connection and model that read contents pages, or none.
- **This workspace**: its name.
