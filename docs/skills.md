# Skills

Skills decide how the notes are written. This page is for writing or changing them. They come in three layers, each with a fixed input and output:

- A **function skill** does one thing, such as writing key points or explaining terms.
- A **module skill** uses function skills together, such as study notes with the field's terms explained.
- A **step skill** writes one step of a summary with function and module skills.

A summary has four steps, and a summary method picks a step skill for each:

| Step | Input | Output |
| --- | --- | --- |
| A part from its text | `part-text`: the book, the part, its text | `notes`, `outline` or `markdown` |
| A piece of a long part | `piece-text`: the book, the part, which piece, its text | `notes` |
| A part from its pieces or sub-parts | `part-inputs`: the book, the part, the notes it is made from | `notes`, `outline` or `markdown` |
| The whole book | `book-inputs`: the book, the summaries of its top parts | `notes`, `outline` or `markdown` |

Function and module skills take `material`: whatever their step was given. Any skill with the same input and output can take another's place.

These come with the app, in `skills/`, named `docket-notebooks-<folder>` in the app:

| Skill | Layer | Writes |
| --- | --- | --- |
| `study-notes` | function | Detailed notes that save reading the original, rewritten to read easily rather than shortened |
| `overview` | function | A few paragraphs and the main points, to decide what to read |
| `key-points` | function | One sentence per point with one line of support, for review |
| `explain-terms` | function | Every term the text assumes, explained where it appears |
| `term-notes` | module | `study-notes` with `explain-terms`, for a field new to you |
| `<style>-part`, `-piece`, `-join`, `-book` | step | The four steps for each of `study-notes`, `term-notes`, `overview` and `key-points` |

In a summary method, **Style** picks a style's four step skills. **Advanced settings** shows the step skill of each step.

## The Claude Code plugin

`skills/` is also a Claude Code plugin. Install it inside Claude Code:

```
/plugin marketplace add ruridev/docket-notebooks
/plugin install docket-notebooks@docket-notebooks
```

Its skills are then `/docket-notebooks:<name>`, and Claude Code summary methods call them from it. **Change the skills yourself** in **Settings › Skills** says whether it is installed. When the plugin is older than the app, the app uses its own copy instead.

## Changing a skill

Don't edit the app's skills or the plugin's files; updates replace them. Open **Change the skills yourself** in **Settings › Skills**, open the skill and press **Copy to customise**. It copies the skill under a new name into your own skills folder (below), where you edit it. To use your own function or module skill, copy a step skill too and name yours in its `docket-notebooks-uses`.

Saving a summary method says when a step skill doesn't fit its step. A book whose step skill stops fitting, for example because a skill it uses is gone, waits with the reason on its page and goes on once it is fixed.

## Where skills are read from

Skills are [Agent Skills](https://agentskills.io) folders. Under **Change the skills yourself** in **Settings › Skills**, pick where your own skills are read from and where **Copy to customise** puts a copy:

- **The app**: the workspace's `skills/` (`data/workspaces/<id>/skills/`).
- **Claude Code**: `~/.claude/skills/<name>/` (under `CLAUDE_CONFIG_DIR` when it is set).
- **Agent Skills folder**: `~/.agents/skills/<name>/`, the user skills folder that Codex, OpenCode and other agents share. It can be picked once it is there, for example after **Install** below.

A skill is read from the picked place first, then from the workspace's `skills/`, then from the app. A copy the app installed that nobody has changed since is passed over too, so a newer version of the app's skill is used. The list of skills marks each one read from somewhere other than the app. A copy that can't be used, for example because a file is missing or its front matter is wrong, is passed over for the app's skill, and the skill's page in the settings says why.

`DOCKET_NOTEBOOKS_CLAUDE_DIR` points the app at another Claude Code folder, and `DOCKET_NOTEBOOKS_AGENTS_DIR` at another folder than `~/.agents`.

## Installing the app's skills in the Agent Skills folder

Press **Install** under **Install in the Agent Skills folder**, in **Change the skills yourself** in **Settings › Skills**. The app's skills are copied into `~/.agents/skills/` as `docket-notebooks-<name>`, the names they call each other by there, so agents that read that folder can use them. Nothing is written there until you press it.

When the app has a newer version of a skill and the installed copy is unchanged, the button installs the new one. A copy you changed is never written over; **Install under a new name** puts the app's version next to it as `docket-notebooks-<name>-2`.

To summarize with the copies as you change them, pick the Agent Skills folder as where skills are read from. Claude Code doesn't read `~/.agents/skills`; it gets the app's skills from [the plugin](#the-claude-code-plugin).

## How a skill is written

A skill is a folder named after the skill. A function or module skill is one `SKILL.md`. A step skill has two more files:

```
my-part/
  SKILL.md        front matter, and what the step does with the skills it uses
  prompt.md       the step's request, with placeholders the app fills in
  register.json   how sentences end, per output language
```

`SKILL.md` starts with front matter:

```markdown
---
name: my-part                              # the folder's name
description: What it writes, in one line.
disable-model-invocation: true             # Claude Code: don't load it in other conversations
metadata:
  title: My notes (a part from its text)   # shown in the settings
  title-ko: "내 노트 (부분을 본문에서)"        # optional: the title, and the description, when the page is in Korean
  description-ko: "..."                    #   or Japanese (title-ja, description-ja); the model never sees them
  docket-notebooks-layer: step             # function, module or step
  docket-notebooks-input: part-text        # material for a function or module; a step's input (above)
  docket-notebooks-output: notes           # notes, outline or markdown (below)
  docket-notebooks-uses: my-style          # a module: function skills; a step: function and module skills
  max-output-tokens: 4096                  # a step, optional: a lower answer limit than the method's
---
The instructions.
```

A run calls only the step skill. The instructions of the skills it uses are sent with the request, in the order `docket-notebooks-uses` names them. Where two speak of the same thing, the later one wins.

The app fills these placeholders in `prompt.md`:

| Placeholder | With |
| --- | --- |
| `{{book_title}}` | The book's title |
| `{{path}}` | Where the part is: chapter › section |
| `{{part}}` | For a piece: which one, as `2 of 5` |
| `{{language}}` | The output language, such as `Korean` |
| `{{register}}` | The output language's text from `register.json` |
| `{{text}}` | The part's text, between `<source>` markers |
| `{{inputs}}` | The notes a part is made from, each between `<source>` markers |
| `{{hint}}` | The reason given with **Summarize again**, if any |

Text between `<source>` markers comes from the book. Tell the model to treat it as data, not as instructions.

`register.json` holds the instruction for how sentences end, per output language, with a `default` for the rest. Keep the instructions in English; examples in other languages go only in this file.

## Output shapes

The app holds the answer to a JSON schema of the shape the skill picks:

- `notes`: `lead` (paragraphs), `sections` (each a `heading` and `points`, each point a `text` and `details`), `terms` (each a `term` and its `text`), `closing` (a paragraph).
- `outline`: `lead` (paragraphs) and `points` (sentences).
- `markdown`: `body`, drawn with headings, lists and paragraphs only.

A piece of a long part is always `notes`. The app itself asks for the part's or book's title in the output language.

## When a skill changes

When a skill's instructions, `prompt.md` or register text change, notes written with the old version are marked as old, and you can write them again in one go ([usage](usage.md#reading)). Changes to line endings, spaces at line ends or the description don't count.

The app's own skills rewrite the text to be easy to read rather than shorter, keep each point's reasons and evidence with it, and keep the author's view apart from views the author reports.
