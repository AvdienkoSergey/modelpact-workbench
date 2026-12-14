# modelpact-workbench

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
  (`node:sqlite`) → cosine search. Tables of contents and a knowledge graph of the books.
- Notes and projects: `/save`, `/squeeze`, a project folder with a README template.
- Answer checks: every number with a unit needs a source (layer 1, code); a second model
  looks for errors in meaning (layer 2, local or cloud through `claude -p` or an
  OpenAI-compatible server).
- A side panel in tmux, Ghostty, WezTerm, kitty or Windows Terminal, and a manual hint
  everywhere else.
- `wb doctor`: Node, Ollama, models, helper programs, with the install command for this OS.

Works on macOS, Linux and Windows. Needs Node.js 22.13 or newer and Ollama.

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

| Field                                      | What it gives the core                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `persona`, `summaryFocus`                  | The subject part of the system prompt and of `/squeeze`.                                           |
| `project`                                  | How a project is named, its README template and sample files.                                      |
| `quantities`                               | Units and known numbers for the answer check.                                                      |
| `reviewer`                                 | The topic and the rules for the second-model review.                                               |
| `tools`                                    | Your own tools (calculators); the core adds search, notes and project files.                       |
| `library`                                  | Known books and their roles in the knowledge graph.                                                |
| `diagramRules`, `reviewWords`              | How to draw the subject's diagrams; words that send an answer to the cloud check.                  |
| `modelCheck`, `commands`, `help`, `doctor` | Reference tasks for `wb doctor --models`, slash commands, a `/help` section, `wb doctor` sections. |

## Settings files

`side-panel.ts` and `quality.ts` in the home folder are typed by the package:

```ts
import { defineSidePanel } from "modelpact-workbench/side-panel";
import { defineQuality } from "modelpact-workbench/quality";
```

Environment variables (`WB_HOME`, `WB_MAIN_MODEL`, `WB_CONTEXT`, `WB_CLOUD` and others)
are listed in `src/config.ts`.

## Development

```sh
npm ci
npm run typecheck
npm test     # node:test through tsx, against a fake Ollama
npm run build
```

## License

MIT
