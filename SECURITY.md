# Security

## Supported versions

The latest release, and no branches behind it. A fix goes out as a new version
rather than as a backport.

| Version | Supported |
| ------- | --------- |
| 1.x     | yes       |
| 0.x     | no        |

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Use
[private vulnerability reporting](https://github.com/AvdienkoSergey/modelpact-workbench/security/advisories/new)
on this repository — it is private between you and the maintainer until a fix
exists. Expect an acknowledgement within a week; if the Security tab is closed
to you for any reason, open an ordinary issue saying only that you have
something to report, and it will be moved.

Useful in a report: the version, the OS and terminal, the model, what you
typed, what happened, and what you expected instead. A failing test against
the fake Ollama in `test/fake-ollama.ts` is the fastest possible bug report.

## What this package is, in security terms

The workbench runs on your machine, talks to a model and lets that model call
tools. The surface worth attention is where text from a model, a book or a
file turns into an action.

**Where your text goes.**

- **Ollama** — the chat itself, at `WB_OLLAMA_HOST` (`http://127.0.0.1:11434`
  unless you change it).
- **The cloud check** — on by default. When an answer needs a second opinion,
  the question, the answer and the facts behind it go to the links in
  `WB_CLOUD_CHAIN`: `claude -p` on your machine, or an OpenAI-compatible
  server at `WB_OPENAI_URL` with `WB_OPENAI_KEY`. `WB_CLOUD=off` sends
  nothing anywhere; `WB_CLOUD_MAX_USD` and `WB_CLOUD_BUDGET` cap the spend.

**What the model can touch.**

- **Project files** — read, write and search inside `projects/<name>/` only.
  A path with `..` or an absolute path is refused, and links are resolved
  before the check, so a symlink does not lead out of the folder either.
- **Notes and the library** — the notes in `journal/` and search over the
  indexed books; the books themselves are read, never changed.
- **A subject's own tools** — whatever the app built on this core adds. Those
  are the app's to review.

**What it runs.** `git`, the Mermaid CLI and a browser for diagrams, a
screenshot tool for `/attach`, Ghostty, tmux or another terminal for the side
panel, and `claude` for the cloud check. Each is found by name on `PATH` or
through the `WB_*` variable that names it, and gets its arguments as a list,
not as a shell line. Two exceptions, both on Windows: a `.cmd` or `.bat`
program that is not an npm shim for Node goes through `cmd.exe` with every
argument quoted for it, and a picture from the clipboard is saved by a fixed
PowerShell script whose only input is the file path.

**What it parses.** PDFs through `unpdf` (pdf.js), the model's JSON, and the
settings files `side-panel.ts` and `quality.ts` in the home folder. Those two
are TypeScript and are **executed** when they load: treat them as code, and
do not drop someone else's into your home folder unread.

**What to keep in mind.** A book, a web page pasted into the chat or a file in
a project can carry instructions aimed at the model. That is prompt
injection, and the guard against it here is the folder limit above, not the
model's judgement.

## How releases are published

Every version is published from CI by
[trusted publishing](https://docs.npmjs.com/trusted-publishers/): npm trusts
this repository and one workflow file by name, and the runner signs in with a
credential that lives for one publish. There is no long-lived npm token to
leak. Each version carries a
[provenance attestation](https://docs.npmjs.com/generating-provenance-statements)
naming the commit and the workflow that built it, which `npm audit signatures`
verifies.
