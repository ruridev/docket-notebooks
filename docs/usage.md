# Usage

How to use docket-notebooks once it runs. For installing, see [Setup](setup.md).

## Adding a book

**Add a book** takes the full path of a file on this PC: a PDF with a text layer, a `.txt` file or a Markdown file. The file is not copied: docket-notebooks reads its text once, keeps that copy in `data/books/<id>/text/`, and works from it from then on. Adding the same file again opens the book you already have.

A PDF that is a scan without a text layer is listed as one that can't be summarized. There is no OCR.

## Contents

Before a book is started, its page shows the contents on the left and, on the right, where they came from and how many parts will be summarized. They come from, in order:

1. the PDF's bookmarks, or the headings of a Markdown file;
2. for a PDF without bookmarks, the book's own contents page, read by the model chosen under **Settings › Contents reading**, matched to the lines set in larger type;
3. the lines in larger type alone;
4. groups of 20 pages.

The contents page is looked for in the first 30 pages (a third of a short book), and at the end only when a page there is titled as contents, so an index is not taken for it. Parts such as the contents, the index, the bibliography or the acknowledgments are not summarized; they are shown struck through.

There is no editing of the contents by hand. When they look wrong, press **Make the contents again**: they are made again from the book's text with the current rules and model. On a book already started, this throws its summaries away and goes back to before the start.

## Summarizing

Pick a summary method and press **Start**. The book is planned as units, one model call each, and worked through one unit at a time, for all books in the order they were started:

- a part that fits in one call is summarized from its text;
- a longer part is read in pieces, and its notes are joined from the pieces' notes;
- a chapter is written from its sections' summaries and its own opening;
- the book summary comes last, from the chapters'.

No call joins more than four summaries. When a part has more, they are first joined in groups of up to four. A group is only a step on the way: it keeps each part's main claims and conclusions, and is not shown on its own.

The method is copied onto the book when it starts, so changing it in the settings later does not change a book in progress.

The list shows each book's progress and where it stands: queued, running, waiting for memory or for the server, paused, has failures, done or canceled. A book page shows the same for each part; a part that is waiting says why when you open it. The page shows the latest state when you reload it.

- **Pause** lets the running call finish and starts no more; **Resume** goes on.
- **Cancel** stops for good: the running call is stopped, parts that have notes keep them, and parts not written yet are left out.
- **Try again** on a failed part puts it back in line. **Try all failed parts again**, at the top while any part has failed, does that for every failed part at once.

A part above a failed one cannot be finished, and waits. Opening it lists the failed parts it waits for; choose one to open it and try it again.

## Reading

Opening a summarized part shows its notes: the opening paragraphs, the points under each heading with their details, terms worth knowing and the closing paragraph. Once a part is summarized, the contents show its title in the output language; the book's own title shows on hover. Once the book summary is written, the list and the book page show the book's title in the output language, with the original after a slash.

- **Attempts** shows what the notes were made with (method, model, skill, when, how long) and every try of the part, with the raw answer.
- **Summarize again** writes the part again from the book's text with the same method. An optional reason goes to the model as a hint. The current notes stay until the new ones are in; the parts above are not written again.

When a step skill changes in what a part was written with (the skills it uses, its prompt, its own instructions, or its register), parts written before are marked as written with an earlier version (see [skills](skills.md#when-a-skill-changes)), and the book list shows **Can be summarized again**. **Summarize old parts again** writes them again together with every part above them, the parts first and the book summary last.

## Settings

- **Summary methods**: name, use, connection, model, reasoning (none to high for Hermes Agent; low to max for Claude Code), the step skill of each step (or a style for all four), output language, and limits: context, longest answer and time per call.
- **Connections**: Claude Code, OpenCode or Hermes Agent, each with its command; for OpenCode and Hermes the model server's address; and where its run records go (a folder you can change for OpenCode and Hermes). See [setup](setup.md#run-records).
- **Skills**: the skills by layer (step, module, function), each with its input, output, the skills it uses, its files to read and **Copy to customise**; where your own skills are read from (the app, Claude Code, OpenCode or Hermes Agent); whether the docket-notebooks plugin is installed in Claude Code; and buttons that install the app's skills into OpenCode and Hermes. See [skills](skills.md).
- **Contents reading**: the connection and model that read contents pages, or none.
- **Memory**: the limits checked before each call to a model on this PC.
- **Language**, **Theme**, **Account**: as in the other docket apps.
