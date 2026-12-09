# Skills

A skill decides how the notes are written. A summary method pairs one with a model. Four come with the app, in `skills/`:

| Skill | Writes |
| --- | --- |
| `study-notes` | Detailed notes that save reading the original: claims with their reasons, studies, numbers, examples and limits, rewritten to read easily rather than shortened |
| `term-notes` | The same, for a field that is new to you: every term and idea the text assumes is explained where it appears, and listed |
| `overview` | A few paragraphs and the main points of each part, to skim or decide what to read |
| `key-points` | One sentence per point with one line of support, for review |

## How a skill is written

A skill is a folder:

```
my-skill/
  skill.md      front matter, and the instructions every call gets (the system prompt)
  section.md    a part read in one call, from its text
  chunk.md      a piece of a part too long for one call, from its text (notes for the next step)
  combine.md    a part from the notes of its pieces, or a chapter from its sections' summaries
  book.md       the whole book from the summaries of its top parts
```

`skill.md` starts with front matter:

```markdown
---
name: my-skill          # letters, digits and dashes; the folder name when left out
title: My skill         # shown on the settings page
version: 1              # the version of the instructions below; raise it when you change them
section-version: 1      # the version of section.md (1 when left out); likewise
chunk-version: 1        # chunk-version, combine-version and book-version
combine-version: 1
book-version: 1
description: What it writes, in one line.
output: notes           # notes, outline or markdown (below)
register: notes         # optional: a register from registers.json (below)
---
The instructions every call gets.
```

The other files are the prompt for each kind of call. These places are filled in:

| Place | With |
| --- | --- |
| `{{book_title}}` | The book's title |
| `{{path}}` | Where the part is: chapter › section |
| `{{part}}` | For a piece: which one, as `2 of 5` |
| `{{language}}` | The output language, such as `Korean` |
| `{{register}}` | The register's instruction for the output language |
| `{{text}}` | The part's text, between `<source>` markers |
| `{{inputs}}` | The notes or summaries a part is made from, each between `<source>` markers |
| `{{hint}}` | When a part is summarized again with a reason: that reason |

Text between `<source>` markers comes from the book. Tell the model to treat it as data, not as instructions, as the skills that come with the app do.

## Output shapes

The answer is held to a JSON schema, so the page knows how to draw it. A skill picks one shape:

- `notes`: `lead` (paragraphs), `sections` (each a `heading` and `points`, each point a `text` and `details`), `terms` (each a `term` and its `text`), `closing` (a paragraph).
- `outline`: `lead` (paragraphs) and `points` (sentences).
- `markdown`: `body`, drawn with headings, lists and paragraphs only.

Pieces of long parts are always written as `notes`, whatever the skill's shape, since they are joined later. A part's own summary also gives the part's title in the output language, for the contents, and the book summary gives the book's title; the app asks for them. A group of summaries joined on the way to the part above (see [usage](usage.md#summarizing)) uses `combine.md`, and the app adds a request to keep only each part's main claims and conclusions.

## Registers

How sentences end (polite or plain, a note style) is hard to describe in a way every model follows in every language, and some models only write a register once they have seen its endings. So the register lives apart from the skill: `skills/registers.json` holds each register's instruction per output language, with a default for the rest, and a skill that names it gets the right one in `{{register}}`. The skills stay in English; the examples in other languages are kept in that one file.

`notes`, the register the app's skills use, asks for impersonal written notes: in Korean the noun-ending memo style, in Japanese the plain de-aru style. Change it for your own use in **Settings › Registers**.

## Your own skills

Put a skill folder in `data/skills/` (the folder `DOCKET_NOTEBOOKS_DATA` points to) and it shows up in the settings, ready to be picked in a summary method. A `registers.json` there can add registers of its own. A skill or register with the name of one that comes with the app is left out.

When you change a skill, raise the version of what you changed: `version` for the instructions in `skill.md`, which every call gets, or the version of one level file. Only the parts written with an earlier version of what they used are marked as old (a change to `combine.md` marks the chapters, not the sections), and they can be written again in one go. Leave a version alone for a change that is not worth writing the notes again, such as a typo.

## What the skills that come with the app are built on

- A summary is rewritten to be easy to read, not shrunk, and there is no length target: the information in the text decides the length. A sentence stays when the reader would lose something without it; repetition, announcements and rhetoric go.
- Reasons, studies, numbers, examples, limits and scope stay with the point they belong to. Who said what is kept apart: the author's view, a view the author reports, a view the author argues against.
- No glosses in parentheses: explanations are written into the sentence.
- No field labels or numbering in the text.
- One prompt per kind of call, and no step that polishes a result afterwards: when the notes are wrong, the prompt is what to fix.
