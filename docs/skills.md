# Skills

A skill decides how the notes are written. A summary method pairs one with a model. Four come with the app, in `skills/`, known in the app as `docket-notebooks-<folder>`:

| Skill | Writes |
| --- | --- |
| `docket-notebooks-study-notes` | Detailed notes that save reading the original: claims with their reasons, studies, numbers, examples and limits, rewritten to read easily rather than shortened |
| `docket-notebooks-term-notes` | The same, for a field that is new to you: every term and idea the text assumes is explained where it appears, and listed |
| `docket-notebooks-overview` | A few paragraphs and the main points of each part, to skim or decide what to read |
| `docket-notebooks-key-points` | One sentence per point with one line of support, for review |

## The Claude Code plugin

`skills/` is the one source of the app's skills, and it is also a Claude Code plugin: this repository is a plugin marketplace with one plugin, `docket-notebooks`. Install it inside Claude Code:

```
/plugin marketplace add ruridev/docket-notebooks
/plugin install docket-notebooks@docket-notebooks
```

(or `/plugin marketplace add <the path of your clone>`). Its skills are then `/docket-notebooks:<name>`, such as `/docket-notebooks:study-notes`, and Claude Code summary methods call them from it. **Settings › Skills** says whether it is installed and shows these lines. docket-notebooks never installs it itself. When the plugin's copy of a skill is not the app's (an older plugin version), the app gives Claude Code its own copy instead, so notes are never marked with a version that didn't write them.

## Changing a skill

Plugin updates replace the plugin's files, so don't edit them. Open the skill in **Settings › Skills** and use **Copy to customise**: it copies the skill under a new name into your own skills folder (below). Edit the copy there and pick it in a summary method.

## Where skills are read from

Skills are [Agent Skills](https://agentskills.io) folders, so your own can live with the rest of your skills in Claude Code or Hermes Agent and be improved there. In **Settings › Skills**, pick where your own skills are read from, and where **Copy to customise** puts a copy:

- **The app**: the skills in `skills/`, and your own in `data/skills/`.
- **Claude Code**: `~/.claude/skills/<name>/` (under `CLAUDE_CONFIG_DIR` when it is set).
- **Hermes Agent**: `<Hermes home>/skills/`, in any category folder. The Hermes home is `HERMES_HOME`, or `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` on macOS and Linux.

`DOCKET_NOTEBOOKS_CLAUDE_DIR`, `DOCKET_NOTEBOOKS_HERMES_HOME`, `DOCKET_NOTEBOOKS_OPENCODE_CONFIG` (for `~/.config/opencode`) and `DOCKET_NOTEBOOKS_OPENCODE_DATA` (for `~/.local/share/opencode`) point the app at other folders.

When Claude Code or Hermes is picked, a skill is read from there first, then from `data/skills/`, then from the app. A skill the environment doesn't have is the app's, and so is a copy of an app skill the app installed there earlier and nobody has edited since. A copy there that can't be used (a level file is missing, the name in `SKILL.md` is not the folder's, the output shape is unknown, Hermes has two skills by that name or has archived it) is passed over for the app's skill, and the skill's page in the settings says why.

Summaries through OpenCode or Hermes don't read these folders as the agent would: the app gives the agent a read-only copy of the one skill it needs for each run ([setup](setup.md#calls-through-opencode-and-hermes-agent)).

## Using the app's skills in OpenCode and Hermes

To use the app's skills in your own OpenCode or Hermes, press **Install in OpenCode** or **Install in Hermes Agent** in **Settings › Skills**. They are copied as `docket-notebooks-<name>` (OpenCode and Hermes have no plugin names, and Hermes refuses two skills of one name) into `~/.config/opencode/skills/`, or a `docket-notebooks` category in Hermes' skills folder. Nothing is written there until you press the button, and the agents' settings files (`opencode.json`, Hermes' `config.yaml`) are never changed.

The page shows where each skill stands. When the app comes with a new version and the copy there is as the app put it, the button installs the new version. A copy you changed, or a skill of that name the app didn't put there, is never written over; **Install under a new name** puts the app's version next to it as `docket-notebooks-<name>-2`.

For skills the app reads only the `skills` folders. It doesn't open Claude Code's, OpenCode's or Hermes' keys or history, nor their settings, except the model server and model lines of Hermes' `config.yaml` when a Hermes connection leaves them empty ([setup](setup.md#first-run)).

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
