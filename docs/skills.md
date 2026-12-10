# Skills

Skills decide how the notes are written. They come in three layers, each with a fixed input and output:

- A **function skill** does one thing, such as writing key points or explaining the terms a newcomer needs.
- A **module skill** uses function skills together, such as study notes with the field's terms explained.
- A **step skill** writes one step of a summary with function and module skills, taking that step's input and giving its output.

A summary has four steps that a model writes, and a summary method picks a step skill for each:

| Step | Input (the app makes it) | Output (the app checks it) |
| --- | --- | --- |
| A part from its text | `part-text`: the book, the part, its text | `notes`, `outline` or `markdown` |
| A piece of a long part | `piece-text`: the book, the part, which piece, its text | `notes` |
| A part from its pieces or sub-parts | `part-inputs`: the book, the part, the notes it is made from | `notes`, `outline` or `markdown` |
| The whole book | `book-inputs`: the book, the summaries of its top parts | `notes`, `outline` or `markdown` |

Function and module skills take `material`: whatever the step that uses them was given. Reading the book, making its contents and splitting it into parts are the app's own work, not skills. Any skill that says the same input and output can take another's place.

These come with the app, in `skills/`, known in the app as `docket-notebooks-<folder>`:

| Skill | Layer | Writes |
| --- | --- | --- |
| `study-notes` | function | Detailed notes that save reading the original: claims with their reasons, studies, numbers, examples and limits, rewritten to read easily rather than shortened |
| `overview` | function | A few paragraphs and the main points, to skim or decide what to read |
| `key-points` | function | One sentence per point with one line of support, for review |
| `explain-terms` | function | Every term and idea the text assumes, explained where it appears and listed |
| `term-notes` | module | Study notes for a field that is new to you: `study-notes` with `explain-terms` |
| `<style>-part`, `-piece`, `-join`, `-book` | step | The four steps for each of `study-notes`, `term-notes`, `overview` and `key-points` |

In a summary method, **All steps at once** picks a style's four step skills; each step can also be set on its own.

## The Claude Code plugin

`skills/` is the one source of the app's skills, and it is also a Claude Code plugin: this repository is a plugin marketplace with one plugin, `docket-notebooks`. Install it inside Claude Code:

```
/plugin marketplace add ruridev/docket-notebooks
/plugin install docket-notebooks@docket-notebooks
```

(or `/plugin marketplace add <the path of your clone>`). Its skills are then `/docket-notebooks:<name>`, such as `/docket-notebooks:study-notes-part`, and Claude Code summary methods call them from it. **Settings › Skills** says whether it is installed and shows these lines. docket-notebooks never installs it itself. When the plugin's copy of a skill is not the app's (an older plugin version), the app gives Claude Code its own copy instead, so notes are never marked with a version that didn't write them.

## How a run uses the layers

A run writes one step and calls only its step skill, as `/name`, with no tools. Since the run can't open other skill files, the app gives it the instructions of the skills the step uses with the request, each between `<skill name="..." layer="...">` markers, in the order the step names them (a module followed by its function skills). The step skill's own instructions say to follow them together, the later one winning where two speak of the same thing. The run record shows all of it.

## Changing a skill

Plugin updates replace the plugin's files, so don't edit them. Open the skill in **Settings › Skills** and use **Copy to customise**, for a skill of any layer: it copies the skill under a new name into your own skills folder (below). Edit the copy there. Pick a step skill in a summary method; to use your own function or module skill, copy a step skill too and name yours in its `docket-notebooks-uses`. A copied step skill names the app's skills it uses by their full names (`docket-notebooks-study-notes`), so it goes on using them from anywhere.

A method takes for each step only a step skill with that step's input and an output it allows, and whose skills are there and of a layer it can use; saving says what doesn't fit. A book whose step skill stops fitting (it was edited, or a skill it uses is gone) waits with the reason on its page and goes on once it is fixed; other books go on meanwhile.

## Where skills are read from

Skills are [Agent Skills](https://agentskills.io) folders, so your own can live with the rest of your skills in Claude Code, OpenCode or Hermes Agent and be improved there. In **Settings › Skills**, pick where your own skills are read from, and where **Copy to customise** puts a copy:

- **The app**: the skills in `skills/`, and your own in `data/skills/`.
- **Claude Code**: `~/.claude/skills/<name>/` (under `CLAUDE_CONFIG_DIR` when it is set).
- **OpenCode**: `~/.config/opencode/skills/<name>/` (under `XDG_CONFIG_HOME` when it is set). Pick it to summarize with the app's skills as you changed them after installing them there ([below](#using-the-apps-skills-in-opencode-and-hermes)).
- **Hermes Agent**: `<Hermes home>/skills/`, in any category folder. The Hermes home is `HERMES_HOME`, or `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` on macOS and Linux.

`DOCKET_NOTEBOOKS_CLAUDE_DIR`, `DOCKET_NOTEBOOKS_HERMES_HOME`, `DOCKET_NOTEBOOKS_OPENCODE_CONFIG` (for `~/.config/opencode`) and `DOCKET_NOTEBOOKS_OPENCODE_DATA` (for `~/.local/share/opencode`) point the app at other folders.

When Claude Code, OpenCode or Hermes is picked, a skill is read from there first, then from `data/skills/`, then from the app. A skill the environment doesn't have is the app's, and so is a copy of an app skill the app installed there earlier and nobody has edited since. A copy there that can't be used (a file it needs is missing, the name in `SKILL.md` is not the folder's, its layer, input or output is unknown, a function names skills to use or a module none, Hermes has two skills by that name or has archived it) is passed over for the app's skill, and the skill's page in the settings says why.

Summaries through OpenCode or Hermes don't read these folders as the agent would: the app gives the agent a read-only copy of the step skill and the skills it uses for each run ([setup](setup.md#calls-through-opencode-and-hermes-agent)).

## Using the app's skills in OpenCode and Hermes

To use the app's skills in your own OpenCode or Hermes, press **Install in OpenCode** or **Install in Hermes Agent** in **Settings › Skills**. They are copied as `docket-notebooks-<name>` (OpenCode and Hermes have no plugin names, and Hermes refuses two skills of one name) into `~/.config/opencode/skills/`, or a `docket-notebooks` category in Hermes' skills folder. Nothing is written there until you press the button, and the agents' settings files (`opencode.json`, Hermes' `config.yaml`) are never changed. Without opening the app, `npm run install-opencode-skills` does the same for OpenCode.

The page shows where each skill stands. When the app comes with a new version and the copy there is as the app put it, the button installs the new version. A copy you changed, or a skill of that name the app didn't put there, is never written over; **Install under a new name** puts the app's version next to it as `docket-notebooks-<name>-2`.

For skills the app reads only the `skills` folders. It doesn't open Claude Code's, OpenCode's or Hermes' keys or history, nor their settings, except the model server and model lines of Hermes' `config.yaml` when a Hermes connection leaves them empty ([setup](setup.md#first-run)).

## How a skill is written

A skill is a folder whose name is the skill's name. A function or module skill is one `SKILL.md`; a step skill has two more files:

```
my-part/
  SKILL.md        front matter, and the step's own instructions: what it does with the skills it uses
  prompt.md       the step's request, with the places below filled in by the app
  register.json   how sentences end, per output language
```

`SKILL.md` starts with front matter. The app's own keys are under `metadata`, as Agent Skills keep them:

```markdown
---
name: my-part                              # the folder's name
description: What it writes, in one line.
disable-model-invocation: true             # Claude Code: don't load it in other conversations on its own
metadata:
  title: My notes (a part from its text)   # shown in the settings
  docket-notebooks-layer: step             # function, module or step
  docket-notebooks-input: part-text        # material for a function or module; a step's input (above)
  docket-notebooks-output: notes           # notes, outline or markdown (below)
  docket-notebooks-uses: my-style          # a module: function skills; a step: function and module skills
  max-output-tokens: 4096                  # a step, optional: a lower answer limit than the method's
---
The instructions.
```

`SKILL.md` is sent as it is. A step's `prompt.md` is its request, with these places filled in:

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

A skill written before the layers has no `docket-notebooks-layer`: its `SKILL.md` (with `output` under `metadata`) holds the instructions for every call, and `section.md`, `chunk.md`, `combine.md` and `book.md` the request for each step. It still writes every step as before where a summary method had it, and the settings say so; a new pick needs a step skill.

## Output shapes

The answer is held to a JSON schema, so the page knows how to draw it. The schemas are part of the app, not of the skill, so editing a skill can't break how its answers are read. A skill picks one shape:

- `notes`: `lead` (paragraphs), `sections` (each a `heading` and `points`, each point a `text` and `details`), `terms` (each a `term` and its `text`), `closing` (a paragraph).
- `outline`: `lead` (paragraphs) and `points` (sentences).
- `markdown`: `body`, drawn with headings, lists and paragraphs only.

A piece of a long part is always `notes`, since the pieces are joined later. A part's own summary also gives the part's title in the output language, for the contents, and the book summary gives the book's title; the app asks for them. A group of summaries joined on the way to the part above (see [usage](usage.md#summarizing)) is written by the step for a part from its pieces or sub-parts, and the app adds a request to keep only each part's main claims and conclusions.

## Registers

How sentences end (polite or plain, a note style) is hard to describe in a way every model follows in every language, and some models only write a register once they have seen its endings. So the register is kept apart: `register.json` holds the instruction per output language, with a `default` for the rest, and each step's `prompt.md` puts it where it writes `{{register}}`. The instructions stay in English; the examples in other languages are kept in that one file.

The app's skills ask for impersonal written notes: in Korean the noun-ending memo style, in Japanese the plain de-aru style.

## When a skill changes

Each note keeps a hash of what it was written with: the instructions of the skills its step used (and their output shapes), the step's `prompt.md`, the step's own `SKILL.md`, and its register text. When one of them is no longer what the step says, the note is marked as old (a change to the joining step marks the chapters, not the sections), and old notes can be written again in one go. Line endings and spaces at line ends don't count, and neither does the description, so saving a file on another system or rewording the description marks nothing. A step that uses one function skill gets the hashes the whole skill had before the layers, so notes written then with `study-notes`, `overview` or `key-points` stay current; `term-notes` was split into two skills, so its notes are marked old.

## What the skills that come with the app are built on

- A summary is rewritten to be easy to read, not shrunk, and there is no length target: the information in the text decides the length. A sentence stays when the reader would lose something without it; repetition, announcements and rhetoric go.
- Reasons, studies, numbers, examples, limits and scope stay with the point they belong to. Who said what is kept apart: the author's view, a view the author reports, a view the author argues against.
- No glosses in parentheses: explanations are written into the sentence.
- No field labels or numbering in the text.
- One request per step, and no step that polishes a result afterwards: when the notes are wrong, the prompt is what to fix.
