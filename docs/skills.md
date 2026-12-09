# Skills

A skill decides how the notes are written. A summary method pairs one with a model. Four come with the app, in `skills/`:

| Skill | Writes |
| --- | --- |
| `docket-notebooks-study-notes` | Detailed notes that save reading the original: claims with their reasons, studies, numbers, examples and limits, rewritten to read easily rather than shortened |
| `docket-notebooks-term-notes` | The same, for a field that is new to you: every term and idea the text assumes is explained where it appears, and listed |
| `docket-notebooks-overview` | A few paragraphs and the main points of each part, to skim or decide what to read |
| `docket-notebooks-key-points` | One sentence per point with one line of support, for review |

## Where skills are read from

Skills are [Agent Skills](https://agentskills.io) folders, so they can live with the rest of your skills in Claude Code or Hermes Agent and be improved there. In **Settings › Skills**, pick where they are read from:

- **The app**: the skills in `skills/`, and your own in `data/skills/`.
- **Claude Code**: `~/.claude/skills/<name>/` (under `CLAUDE_CONFIG_DIR` when it is set).
- **Hermes Agent**: `<Hermes home>/skills/`, in any category folder. The Hermes home is `HERMES_HOME`, or `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` on macOS and Linux.

`DOCKET_NOTEBOOKS_CLAUDE_DIR` and `DOCKET_NOTEBOOKS_HERMES_HOME` point the app at other folders.

When Claude Code or Hermes is picked, a skill is read from there first, then from `data/skills/`, then from the app. A skill the environment doesn't have is the app's. A copy there that can't be used (a level file is missing, the name in `SKILL.md` is not the folder's, the output shape is unknown, Hermes has two skills by that name or has archived it) is passed over for the app's skill, and the skill's page in the settings says why.

**Put them into Claude Code** (or Hermes) copies the app's skills that the environment doesn't have yet: into `~/.claude/skills/`, or into a `docket-notebooks` category in Hermes' skills folder. Nothing is written there until you press it. A skill that is already there by the same name is left as it is, edited or not. When the app comes with a newer version of a skill and your copy is still as the app put it, the skill's page offers to replace it; an edited copy is never replaced.

The app reads only the `skills` folders. It doesn't open Claude Code's or Hermes' settings, keys or history.

## How a skill is written

A skill is a folder whose name is the skill's name:

```
my-skill/
  SKILL.md        front matter, and the instructions every call gets (the system prompt)
  section.md      a part read in one call, from its text
  chunk.md        a piece of a part too long for one call, from its text (notes for the next step)
  combine.md      a part from the notes of its pieces, or a chapter from its sections' summaries
  book.md         the whole book from the summaries of its top parts
  register.json   how sentences end, per output language
```

`SKILL.md` starts with front matter:

```markdown
---
name: my-skill                  # the folder's name
description: What it writes, in one line.
disable-model-invocation: true  # Claude Code: don't load it in other conversations on its own
metadata:
  title: My skill               # shown in the settings
  output: notes                 # notes, outline or markdown (below)
  max-output-tokens: 4096       # optional: a lower answer limit than the method's
---
The instructions every call gets.
```

`SKILL.md` is sent as it is. The level files are the prompt for each kind of call, with these places filled in:

| Place | With |
| --- | --- |
| `{{book_title}}` | The book's title |
| `{{path}}` | Where the part is: chapter › section |
| `{{part}}` | For a piece: which one, as `2 of 5` |
| `{{language}}` | The output language, such as `Korean` |
| `{{register}}` | The text for the output language from `register.json` |
| `{{text}}` | The part's text, between `<source>` markers |
| `{{inputs}}` | The notes or summaries a part is made from, each between `<source>` markers |
| `{{hint}}` | When a part is summarized again with a reason: that reason |

Text between `<source>` markers comes from the book. Tell the model to treat it as data, not as instructions, as the skills that come with the app do.

## Output shapes

The answer is held to a JSON schema, so the page knows how to draw it. The schemas are part of the app, not of the skill, so editing a skill can't break how its answers are read. A skill picks one shape:

- `notes`: `lead` (paragraphs), `sections` (each a `heading` and `points`, each point a `text` and `details`), `terms` (each a `term` and its `text`), `closing` (a paragraph).
- `outline`: `lead` (paragraphs) and `points` (sentences).
- `markdown`: `body`, drawn with headings, lists and paragraphs only.

Pieces of long parts are always written as `notes`, whatever the skill's shape, since they are joined later. A part's own summary also gives the part's title in the output language, for the contents, and the book summary gives the book's title; the app asks for them. A group of summaries joined on the way to the part above (see [usage](usage.md#summarizing)) uses `combine.md`, and the app adds a request to keep only each part's main claims and conclusions.

## Registers

How sentences end (polite or plain, a note style) is hard to describe in a way every model follows in every language, and some models only write a register once they have seen its endings. So the register is kept apart: `register.json` holds the instruction per output language, with a `default` for the rest, and the level files put it where they write `{{register}}`. The instructions stay in English; the examples in other languages are kept in that one file.

The app's skills ask for impersonal written notes: in Korean the noun-ending memo style, in Japanese the plain de-aru style.

## When a skill changes

Each note keeps a hash of what it was written with: `SKILL.md`'s instructions and output shape, the level file it used, and its register text. When one of them is no longer what the skill says, the note is marked as old (a change to `combine.md` marks the chapters, not the sections), and old notes can be written again in one go. Line endings and spaces at line ends don't count, and neither does the description, so saving a file on another system or rewording the description marks nothing.

## What the skills that come with the app are built on

- A summary is rewritten to be easy to read, not shrunk, and there is no length target: the information in the text decides the length. A sentence stays when the reader would lose something without it; repetition, announcements and rhetoric go.
- Reasons, studies, numbers, examples, limits and scope stay with the point they belong to. Who said what is kept apart: the author's view, a view the author reports, a view the author argues against.
- No glosses in parentheses: explanations are written into the sentence.
- No field labels or numbering in the text.
- One prompt per kind of call, and no step that polishes a result afterwards: when the notes are wrong, the prompt is what to fix.
