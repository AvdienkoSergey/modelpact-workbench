# modelpact-workbench

[![npm](https://img.shields.io/npm/v/modelpact-workbench)](https://www.npmjs.com/package/modelpact-workbench)
[![ci](https://github.com/AvdienkoSergey/modelpact-workbench/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/AvdienkoSergey/modelpact-workbench/actions/workflows/ci.yml)
![types: TypeScript](https://img.shields.io/badge/types-TypeScript-3178c6)
![node: ≥22.13](https://img.shields.io/badge/node-%E2%89%A522.13-339933)
![OS: macOS · Linux · Windows](https://img.shields.io/badge/OS-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555)
[![license: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

📖 Есть версия на русском: [README.ru.md](README.ru.md)

A terminal workbench that runs on a local [Ollama](https://ollama.com) model: a chat that
teaches a subject, a library of your books and datasheets with search, notes, projects,
a side panel and checks of the model's answers. The core knows nothing about the subject:
electronics, chemistry or music plug in as a **subject** object.

Built on [modelpact](https://github.com/AvdienkoSergey/modelpact),
[modelpact-providers](https://github.com/AvdienkoSergey/modelpact-providers),
[modelpact-tools](https://github.com/AvdienkoSergey/modelpact-tools) and
[modelpact-orchestrator](https://github.com/AvdienkoSergey/modelpact-orchestrator).

> The interface, prompts and messages are in Russian for now.

## What the core does

- Chat with a local model, with native tool calls, streaming and a context counter.
- A knowledge base: PDF and text files → chunks → `bge-m3` embeddings → SQLite
  (`node:sqlite`) → cosine search. Tables of contents of the books.
- Notes and projects: `/save`, `/squeeze`, `/del`, a project folder with a README template.
- A `calculate` tool for any formula, so the model does not count in its head.
- Answer checks: every number with a unit needs a source and every equality must add up (layer 1, code); a second model
  looks for errors in meaning (layer 2, local or cloud through `claude -p` or an
  OpenAI-compatible server).
- A side panel in tmux, Ghostty, WezTerm, kitty or Windows Terminal, and a manual hint
  everywhere else.
- Multi-line questions: Shift+Enter, Alt+Enter or Ctrl+J start a new line, a trailing `\`
  does too, and pasted text stays one question (see [Multi-line input](#multi-line-input)).
- `wb doctor`: Node, Ollama, models, helper programs, with the install command for this OS.

Works on macOS, Linux and Windows. Needs Node.js 22.13 or newer and Ollama.

## Multi-line input

Enter sends the question. Shift+Enter, Alt+Enter, Ctrl+J or a `\` at the end of the line
start a new line instead, and text pasted from the clipboard stays one question.
Backspace at the start of a line goes back to the end of the previous one, and Ctrl+C clears
the whole unsent question.

Shift+Enter needs a terminal that tells it apart from Enter. The chat asks for that itself
(the kitty keyboard protocol and xterm `modifyOtherKeys`):

- Ghostty, kitty, WezTerm, foot: works as is.
- tmux 3.2 or newer: add to `~/.tmux.conf`, then restart tmux (`tmux kill-server`):

  ```
  set -s extended-keys on
  set -as terminal-features 'xterm*:extkeys'
  ```

  Inside Ghostty, `TERM` is `xterm-ghostty`, which the `xterm*` pattern covers.

- Any other terminal: map Shift+Enter to send `ESC` + `Return` (the same as Alt+Enter), for
  example in iTerm2: Settings → Profiles → Keys → Key Mappings → `+`, Shift+Return, "Send Hex
  Codes", `0x1b 0x0d`. Ctrl+J works everywhere without setup, tmux included.

## Install

```sh
npm install modelpact-workbench
```

## Make an app

An app is a small package: a subject, an entry script and a `bin`.

```ts
// src/subject.ts
import { defineSubject } from "modelpact-workbench";

export const chemistry = defineSubject({
  id: "chemistry",
  title: "⚗ Chemistry lab",
  persona: "You teach school chemistry. Every formula comes with units.",
  summaryFocus: "Keep the reactions and the numbers.",
  project: {
    noun: { one: "experiment", of: "experiment", many: "experiments" },
    template: "# {{name}}\n\nDate: {{date}}\n\n{{goal}}\n",
    example: "titration",
    files: "notes, measurements",
    sampleFile: "measurements.csv",
  },
  quantities: {
    units: [],
    argUnit: () => undefined,
    definitions: () => [],
    known: [],
    unsummable: [],
  },
  reviewer: {
    topic: "chemistry",
    rules: ["Flag any mixing of acids and bleach."],
  },
  tools: () => [],
});
```

```ts
// src/main.ts
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runWorkbench } from "modelpact-workbench";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

process.exitCode = await runWorkbench({
  root, // package.json, node_modules, and by default library/, journal/, projects/
  entry: resolve(root, "bin", "wb.js"), // opens the side panel and the Ghostty window
  subject: async () => (await import("./subject.js")).chemistry,
  argv: process.argv.slice(2),
});
```

The subject is passed as a loader: settings are read from environment variables once, when
the core loads, and `runWorkbench` sets them first. For the same reason a subject imports
the rest of the core through subpaths, for example
`modelpact-workbench/tools/define.js` for `defineTool`.

A full example is the electronics workshop the core was extracted from.

## Subject

| Field                                      | What it gives the core                                                                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `persona`, `summaryFocus`                  | The subject part of the system prompt and of `/squeeze`.                                                                                                                                                                                                           |
| `rules`                                    | The text of rules.md: model rules that go into the instruction always or into a turn when the question has their signal (a yes/no answer about the question); a rule replaces the core rule of the same name; mistakes in the file are shown when the chat starts. |
| `project`                                  | How a project is named, its README template and sample files.                                                                                                                                                                                                      |
| `quantities`                               | Units and known numbers for the answer check.                                                                                                                                                                                                                      |
| `reviewer`                                 | The topic and the rules for the cloud check of answers.                                                                                                                                                                                                            |
| `tools`                                    | Your own tools (calculators); the core adds search, notes and project files.                                                                                                                                                                                       |
| `library`                                  | Known books and their roles in a course program.                                                                                                                                                                                                                   |
| `diagramRules`, `reviewWords`              | How to draw the subject's diagrams; words that send an answer to the cloud check.                                                                                                                                                                                  |
| `modelCheck`, `commands`, `help`, `doctor` | Reference tasks for `wb doctor --models` and `wb bench` (the chat harness benchmark), slash commands, a `/help` section, `wb doctor` sections.                                                                                                                     |
| `respond`                                  | Answer a message instead of the chat model, for example as the teacher of an open lesson: it gets the whole conversation, and the answer joins it (memory, `/save`). Return `null` to leave the message to the chat model.                                         |
| `course`                                   | The course: its own folder, teacher rules, practice hints and `lab`, the experiments and checks a program can run. Optional, see "Course".                                                                                                                         |
| `benchSets`                                | More named task sets for `wb bench --set <name>`, such as a control set with questions no rule was written for. Each set is compared only with its own last run.                                                                                                   |

## Course

Any workbench with books in `library/` can teach by a program:

- `/course new <goal>`: Claude reads the tables of contents and proposes a program from simple to complex. A ready plan can be attached: drag the file into the window after the command. Change the draft in plain words; "да" saves it to `course/program.json`. If there was a course already, its program, lessons, progress and journals move to `course/archive/<date>`; use `/course edit` to change it instead. Code checks the pages against the books.
- `/lesson`: the next lesson. If it does not exist yet, Claude writes it from the pages of the topic and the mistakes of past lessons, reviews it in a second pass and puts it into `course/lessons/`. This takes a few minutes.
- From there it is an ordinary conversation: the teacher explains, asks and discusses the answers, while code keeps the order of steps, the test and the result. Progress is in `progress.json`, lesson notes are in `lesson-journal/`.
- `/course` shows where you stopped, `/course edit <what>` changes the program. During a course `/help` is short; `/help all` shows every command.

Only Claude (`WB_CLOUD_CHAIN`) writes programs and lessons. Without the cloud the local model stands in for the teacher. Budgets per session: `WB_TEACHER_BUDGET` ($5) for the teacher and `WB_AUTHOR_BUDGET` ($10) for programs and lessons, one author call is capped by `WB_AUTHOR_MAX_USD` ($2). `WB_TEACHER=cloud` keeps simple messages away from the local model.

A subject that runs experiments and checks tasks itself (databases, code) passes them in `course.lab`. Claude writes its lessons too when `lab` has `authoring`:

- `rules`: how the subject writes the setup, experiments and checks: block languages, what a check returns, what is not allowed;
- `setupFile`: the lesson file `prepare` sets the experiments up from, for example `setup.sql`;
- `mustBeReady`: throws with a hint when experiments cannot run now (the server is down), so Claude is not called;
- `runSolution`: run a solution the way the learner would.

Before a lesson is saved, the program goes through all of it: every experiment has to give what was promised, and a task check has to reject the task before the solution and with a typical mistake, and accept the right solution. Claude fixes what does not hold, up to three attempts, and the reviewer sees the real results. The trial runs where the lesson does, so it replaces the data of the previous lesson. Without `authoring` lessons are written in advance by hand.

## Settings files

`side-panel.ts` and `quality.ts` in the home folder are typed by the package:

```ts
import { defineSidePanel } from "modelpact-workbench/side-panel";
import { defineQuality } from "modelpact-workbench/quality";
```

`quality.ts` also sets the clarification layers: the models that check numbers an answer gives
without a source, in order. Each layer gets only the numbers the layers before it could not
confirm or refute with a named source; a number no layer confirms is marked "needs a source".
Only a local layer (`ollama:`) sees the turn's facts; for each number it cannot settle it writes
a narrow request (what to check and a verbatim quote of up to 300 characters), and cloud layers
get only these requests, without the books or the chat.

A calculation task is checked as a whole as well. Code recounts every equality in the answer
(`9·10^-7 / 0.01 = 0.09` is wrong in any subject, no units needed). Then each layer solves the
task on its own, without seeing the answer: it writes expressions, the code counts them, and the
answer must contain the resulting value. The first layer that gets the same value confirms it; two
layers that agree with each other refute it, and so does a single one when no other layer answers.

When the question is a calculation task (the `расчётная_задача` signal: quantities are given and
another one must be found by a formula), the check is stricter: the formulas, the counting and the
result must all be right. Once the result agrees, the same layer rewrites the answer's formulas in
the letters of the task, with verbatim quotes, and the code compares them: it counts the answer's
formula and the independent one with other data (ten times smaller, twice as large and so on). This
finds a wrong formula whose number fits by chance. The code also checks that every result the answer
states follows from its own formula. An approximate formula is accepted when the answer itself calls
it approximate. If the formulas could not be read, the note under the answer says so.
In the same request the layer writes the answer's conclusions in words ("the force is greater than
the weight", "twice the mass, twice the time") as a relation of quantities, and the code counts
whether they hold. A wrong one goes under the answer as a correction; the solution is not redone.

The chat model solves a wrong task again once, with the `calculate` tool; if it fails, the layers'
solution goes under the answer. The chat model is asked as a layer only when no other layer solved
the task. A cloud layer gets the task (up to 2000 characters, attached text included) and the two
previous questions, not the books or the answer; to compare the formulas of a calculation task it
also gets the answer (up to 6000 characters).

A number that does have a book reference is checked too: the number being in the cited fragment
is not enough, the fragment must say it about the same thing (a capacitor value from a page about
a voltage regulator is not a decoupling capacitor value). `bookCheck` models answer a narrow
yes/no per claim; on "no" the library is searched for the page that says it, and the answer is
fixed in place from that page. The first model that answers is used: the chat model by default
(on `wb bench --found` it matched `haiku` and was faster). `ollama:bespoke-minicheck` is asked in its own Document/Claim
format. The checker also sees the person's question, since the claim's subject is often only
there. `wb bench --found` compares the other model from `bookCheck` (`haiku` if there is none) with the chat model (once, and
three times with a majority vote) on cases built from the library, where "no" is the top search hit
for the claim that has the same number about something else; results go to `data/found-bench.jsonl`.

```ts
export default defineQuality({
  layers: ["ollama:gemma4:12b", "sonnet", "opus"], // [] — only mark such numbers
  bookCheck: ["ollama:gemma4:12b"], // ["haiku", …] — cloud first; [] — do not check numbers with a reference
});
```

Before answering, the chat model grades the library search hits: one narrow question per hit,
"will this fragment help answer": yes, partly or no (CRAG). Only "no", a fragment about a
neighbouring subject, is dropped; if none fits, the search takes the next hits, and if those do not fit either, the
model answers without the books and says so. It costs one request per hit, a few seconds per turn;
`WB_RAG_GRADE=off` turns it off. `wb bench` reports how many fragments were dropped and which pages.

The side panel's "Запросы" (requests) block shows the queue of model requests as it happens: which
layer is asking (the answer, question signals, CRAG, the number checks, a background review, a slash
command such as `/squeeze › ход 2`), which model (☁ for the cloud), whether it is still waiting or
already writing, how many tokens it read and wrote, and how long it took; below are the last finished
requests and the session totals per model. "Waiting" means sent but not writing yet: from outside,
Ollama's queue and reading a long prompt look the same. The chat writes the queue to
`data/requests.json`. Turn the block off or tune it in `side-panel.ts`:

```ts
export default defineSidePanel({
  requests: { count: 6 }, // finished requests to show (default 4); false turns the block off
});
```

Environment variables (`WB_HOME`, `WB_MAIN_MODEL`, `WB_CONTEXT`, `WB_CLOUD` and others)
are listed in `src/config.ts`.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test     # node:test through tsx, against a fake Ollama
npm run build
```

## Contributing

The best gift is an app on another subject, and a note of what the core did not
give you. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md).

- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — how we treat each other.
- [`SECURITY.md`](SECURITY.md) — what leaves your machine, and how to report a
  vulnerability privately.

## License

[MIT](LICENSE)
