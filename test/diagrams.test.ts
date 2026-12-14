/**
 * Тесты схем Mermaid: разбор, починка моделью, картинки в конспекте и в терминале.
 *
 * Зачем: если сломается, схема потеряется, нарисуется дважды или сломанная заменит ответ.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  detectImageSupport,
  drawDiagramsInLastAnswer,
  appendMissingDiagrams,
  createDiagramSession,
  parseDiagramCommand,
  parseMermaidSource,
  runDiagramCommand,
  findMermaidBlocks,
  addImageLinks,
  type DiagramDeps,
  type Renderer,
} from "../src/diagrams/index.js";
import { parseRepairedSource } from "../src/diagrams/prompt.js";
import {
  findRequiredChromeVersion,
  parseSyntaxProblem,
  describeSetupProblem,
  type PngPath,
} from "../src/diagrams/render.js";
import { replaceMermaidBlock } from "../src/diagrams/source.js";
import { fitImageColumns, encodeKittyImage } from "../src/diagrams/terminal.js";
import { appendToNote, readNote, toHistory } from "../src/notes.js";

const answer =
  'Вот схема:\n\n```mermaid\nflowchart LR\n  A["ESP32"] --> B["Реле"]\n```\n\nИ ещё текст.';
const broken = 'flowchart LR\n  NO --- "Открыто по умолчанию"';
const fixedText = 'flowchart LR\n  NO["NO"] -->|"Открыто"| L["Лампа"]';

const drawsTo =
  (png: string): Renderer =>
  async () => ({ kind: "drawn", png: png as PngPath });
/** Рисовальщик, который отвергает стрелки к простому тексту, как настоящий mermaid. */
const strictRender =
  (png: string): Renderer =>
  async (source) =>
    source.text.includes('--- "')
      ? {
          kind: "syntax",
          problem: {
            message: "Parse error on line 2:",
            detail:
              "Parse error on line 2:\nExpecting 'NODE_STRING', got 'STR'",
          },
        }
      : { kind: "drawn", png: png as PngPath };

// ── Разбор ──────────────────────────────────────────────────────────────────

test("parseMermaidSource: diagram type from the first real line, the key does not depend on spaces", () => {
  const parsed = parseMermaidSource("%% комментарий\nflowchart LR\n  A --> B");
  assert.ok(parsed.ok);
  assert.equal(parsed.value.kind, "flowchart");
  const same = parseMermaidSource(
    "%% комментарий\nflowchart   LR\n  A  -->  B",
  );
  assert.ok(same.ok);
  assert.equal(same.value.key, parsed.value.key);
  assert.deepEqual(parseMermaidSource("  \n"), {
    ok: false,
    error: { kind: "empty" },
  });
  assert.deepEqual(parseMermaidSource('A["ESP32"] --> B'), {
    ok: false,
    error: { kind: "unknown-type", firstLine: 'A["ESP32"] --> B' },
  });
  const front = parseMermaidSource(
    "---\ntitle: Реле\n---\nsequenceDiagram\n  A->>B: hi",
  );
  assert.ok(front.ok && front.value.kind === "sequenceDiagram");
});

test("findMermaidBlocks: finds mermaid blocks and the link under them, not other code", () => {
  const text = `${answer}\n\n\`\`\`c\nint x;\n\`\`\`\n\n~~~mermaid\nsequenceDiagram\n  A->>B: hi\n~~~\n\n![Схема 1.2](assets/a-1-2.png)`;
  const found = findMermaidBlocks(text);
  assert.equal(found.length, 2);
  assert.equal(found[0]!.raw, 'flowchart LR\n  A["ESP32"] --> B["Реле"]');
  assert.equal(found[0]!.image, null);
  assert.deepEqual(found[1]!.image, {
    alt: "Схема 1.2",
    path: "assets/a-1-2.png",
  });
});

test("parseDiagramCommand: everything you can write after /diagram", () => {
  assert.deepEqual(parseDiagramCommand(""), {
    ok: true,
    value: { kind: "draw" },
  });
  assert.deepEqual(parseDiagramCommand("open"), {
    ok: true,
    value: { kind: "show", target: { kind: "last" }, where: "browser" },
  });
  assert.deepEqual(parseDiagramCommand("2 open"), {
    ok: true,
    value: { kind: "show", target: { kind: "number", n: 2 }, where: "browser" },
  });
  assert.deepEqual(parseDiagramCommand("list"), {
    ok: true,
    value: { kind: "list" },
  });
  assert.deepEqual(parseDiagramCommand("0"), { ok: false, error: "0" });
  assert.deepEqual(parseDiagramCommand("2 3"), { ok: false, error: "3" });
  assert.deepEqual(parseDiagramCommand("крупно"), {
    ok: false,
    error: "крупно",
  });
});

test("parseRepairedSource: a diagram from the model's answer, in a fence or plain", () => {
  const fenced = parseRepairedSource(
    "Вот:\n```mermaid\nflowchart LR\n  A --> B\n```",
  );
  assert.ok(fenced.ok && fenced.value.text === "flowchart LR\n  A --> B");
  const bare = parseRepairedSource("```\ngraph TD\n  A --> B\n```");
  assert.ok(bare.ok && bare.value.kind === "graph");
  assert.equal(parseRepairedSource("Не знаю, как исправить").ok, false);
});

test("mermaid-cli errors: syntax apart from installation", () => {
  const syntax = parseSyntaxProblem(
    "Error: Parse error on line 4:\n...K --- C\n----^\nExpecting 'AMP', got 'STR'\n    at stack",
  );
  assert.deepEqual(syntax, {
    message: "Error: Parse error on line 4:",
    detail:
      "Error: Parse error on line 4:\n...K --- C\n----^\nExpecting 'AMP', got 'STR'",
  });
  assert.equal(parseSyntaxProblem("Error: spawn ENOENT"), null);
  assert.equal(
    findRequiredChromeVersion(
      "Could not find chrome-headless-shell (ver. 156.0.8078.47). This",
    ),
    "156.0.8078.47",
  );
  assert.match(
    describeSetupProblem({
      kind: "no-browser",
      chromeVersion: "156.0.8078.47",
    }),
    /install chrome-headless-shell@156\.0\.8078\.47 --path ~\/\.cache\/puppeteer/,
  );
});

test("replaceMermaidBlock: the fixed diagram takes the place of the old one", () => {
  const next = parseMermaidSource(fixedText);
  assert.ok(next.ok);
  const raw = findMermaidBlocks(answer)[0]!.raw;
  const text = replaceMermaidBlock(answer, raw, next.value);
  assert.equal(findMermaidBlocks(text)[0]!.raw, fixedText);
  assert.match(text, /^Вот схема:\n\n```mermaid\n/);
  assert.match(text, /```\n\nИ ещё текст\.$/);
  assert.equal(replaceMermaidBlock(answer, "нет такой", next.value), answer);
});

// ── Конспект ────────────────────────────────────────────────────────────────

test("addImageLinks: the picture goes under the diagram once, a copy in notes/assets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-dia-"));
  const png = join(dir, "cache.png");
  await writeFile(png, "png");
  const note = join(dir, "урок.md");
  let calls = 0;
  const render: Renderer = async () => {
    calls += 1;
    return { kind: "drawn", png: png as PngPath };
  };
  const first = await addImageLinks(
    answer,
    { kind: "turn", n: 7 },
    note,
    render,
  );
  assert.match(
    first.text,
    /```\n\n!\[Схема 7\.1\]\(assets\/урок-7-1\.png\)\n\nИ ещё текст\.$/,
  );
  assert.ok((await stat(join(dir, "assets", "урок-7-1.png"))).isFile());
  const again = await addImageLinks(
    first.text,
    { kind: "turn", n: 7 },
    note,
    render,
  );
  assert.equal(again.text, first.text);
  assert.equal(calls, 1);
  const summary = await addImageLinks(
    answer,
    { kind: "summary", id: 2 },
    note,
    render,
  );
  assert.match(summary.text, /!\[Схема s2\.1\]\(assets\/урок-s2-1\.png\)/);
});

test("addImageLinks: a broken diagram and no mermaid-cli — the text stays, the problems are named", async () => {
  const text = `${answer}\n\n\`\`\`mermaid\nA --> B\n\`\`\``;
  const done = await addImageLinks(
    text,
    { kind: "turn", n: 3 },
    "/tmp/x.md",
    async () => ({ kind: "unavailable", problem: { kind: "no-mermaid-cli" } }),
  );
  assert.equal(done.text, text);
  assert.deepEqual(
    done.problems.map((p) => [p.index, p.failure.kind]),
    [
      [1, "unavailable"],
      [2, "syntax"],
    ],
  );
});

test("appendMissingDiagrams: a summary keeps the diagrams of squeezed turns whole, with no copies", () => {
  const withPic = `${answer.replace("\n\nИ ещё текст.", "")}\n\n![Схема 2.1](assets/a-2-1.png)`;
  const other = "```mermaid\nstateDiagram-v2\n  [*] --> Вкл\n```";
  const summary = appendMissingDiagrams("- реле через транзистор", [
    { label: { kind: "turn", n: 2 }, text: withPic },
    { label: { kind: "turn", n: 3 }, text: `повтор:\n${withPic}` },
    { label: { kind: "summary", id: 1 }, text: other },
  ]);
  assert.equal(findMermaidBlocks(summary).length, 2);
  assert.match(
    summary,
    /#### Схемы\n\nИз хода \[2\]:\n\n```mermaid[\s\S]*```\n\n!\[Схема 2\.1\]\(assets\/a-2-1\.png\)/,
  );
  assert.match(summary, /Из выжимки \[s1\]:/);
  assert.equal(
    appendMissingDiagrams("уже есть\n" + other, [
      { label: { kind: "turn", n: 4 }, text: other },
    ]),
    "уже есть\n" + other,
  );
});

test("notes: the picture is added under the answer's diagram, the diagram text stays for the model", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-note-"));
  const path = join(dir, "схемы.md");
  await writeFile(path, "# Схемы\n");
  const png = join(dir, "c.png");
  await writeFile(png, "png");
  await appendToNote(
    path,
    [
      { role: "user", content: "нарисуй" },
      { role: "assistant", content: answer },
    ],
    [],
    async (text, n, role) =>
      role === "assistant"
        ? (await addImageLinks(text, { kind: "turn", n }, path, drawsTo(png)))
            .text
        : text,
  );
  const saved = await readFile(path, "utf8");
  assert.match(saved, /```mermaid\nflowchart LR/);
  assert.match(saved, /!\[Схема 1\.1\]\(assets\/.*-1-1\.png\)/);
  const { messages } = toHistory(await readNote(path));
  assert.equal(findMermaidBlocks(messages[1]!.content).length, 1);
});

// ── Схемы в чате ────────────────────────────────────────────────────────────

const fakeDeps = (over: Partial<DiagramDeps> & { answer: string }) => {
  const log: string[] = [];
  let current: string | null = over.answer;
  const opened: string[] = [];
  const deps: DiagramDeps = {
    render: drawsTo("/tmp/none.png"),
    askModelOnce: async () => null,
    readLastAnswer: () => current,
    rewriteLastAnswer: async (text) => void (current = text),
    screen: {
      note: (t) => log.push(`note: ${t}`),
      warn: (t) => log.push(`warn: ${t}`),
      success: (t) => log.push(`ok: ${t}`),
      raw: () => log.push("raw"),
      eraseLastLine: () => log.push("erase"),
      columns: () => 80,
    },
    imageSupport: { kind: "unsupported", reason: "not-tty" },
    openInBrowser: async (text, title, name) => {
      opened.push(`${title} ${name}: ${text}`);
      return "/tmp/x.html" as never;
    },
    maxRepairAttempts: 2,
    ...over,
  };
  return { deps, log, opened, answer: () => current };
};

test("drawDiagramsInLastAnswer: the model fixes a broken diagram, the answer is replaced, the source is not lost", async () => {
  const prompts: string[] = [];
  const f = fakeDeps({
    answer: `Схема:\n\n\`\`\`mermaid\n${broken}\n\`\`\``,
    render: strictRender("/tmp/r.png"),
    askModelOnce: async (prompt) => {
      prompts.push(prompt);
      return `\`\`\`mermaid\n${fixedText}\n\`\`\``;
    },
  });
  const session = await drawDiagramsInLastAnswer(
    createDiagramSession(),
    f.deps,
  );
  assert.equal(session.diagrams.length, 1);
  const [d] = session.diagrams;
  assert.equal(d!.currentText, fixedText);
  assert.equal(d!.originalText, broken);
  assert.deepEqual(d!.state.kind === "drawn" && d!.state.png, "/tmp/r.png");
  assert.match(prompts[0]!, /Expecting 'NODE_STRING', got 'STR'/);
  assert.match(f.answer()!, /-->\|"Открыто"\| L\["Лампа"\]/);
  assert.ok(f.log.includes("ok: схема 1 исправлена"));
});

test("drawDiagramsInLastAnswer: without mermaid-cli — one hint per chat, the diagram stays as text", async () => {
  const f = fakeDeps({
    answer: `${answer}\n\n\`\`\`mermaid\ngraph TD\n  X --> Y\n\`\`\``,
    render: async () => ({
      kind: "unavailable",
      problem: { kind: "no-mermaid-cli" },
    }),
  });
  const session = await drawDiagramsInLastAnswer(
    createDiagramSession(),
    f.deps,
  );
  assert.deepEqual(
    session.diagrams.map((d) => d.state.kind),
    ["text-only", "text-only"],
  );
  assert.equal(session.setupHintShown, true);
  assert.equal(
    f.log.filter((l) => l.startsWith("warn: mermaid-cli не найден")).length,
    1,
  );
  const next = await drawDiagramsInLastAnswer(session, f.deps);
  assert.equal(next.diagrams.length, 4);
  assert.equal(next.diagrams[3]!.number, 4);
  assert.equal(
    f.log.filter((l) => l.startsWith("warn: mermaid-cli не найден")).length,
    1,
  );
});

test("runDiagramCommand: no argument asks to draw, text-only opens in the browser, a wrong number gives a clear error", async () => {
  const f = fakeDeps({
    answer: `\`\`\`mermaid\n${broken}\n\`\`\``,
    render: strictRender("/tmp/r.png"),
  });
  let requested = 0;
  const deps = {
    ...f.deps,
    requestDiagram: async () => {
      requested++;
    },
  };
  const session = await drawDiagramsInLastAnswer(
    createDiagramSession(),
    f.deps,
  );
  assert.equal(session.diagrams[0]!.state.kind, "text-only");
  await runDiagramCommand(session, "", deps);
  assert.equal(requested, 1);
  await runDiagramCommand(session, "1", deps);
  assert.deepEqual(f.opened, [`Схема 1 diagram-1: ${broken}`]);
  await runDiagramCommand(session, "5", deps);
  assert.match(f.log.at(-1)!, /warn: нет схемы №5 \(есть 1–1\)/);
  await runDiagramCommand(session, "крупно", deps);
  assert.match(f.log.at(-1)!, /не понимаю «крупно»/);
  await runDiagramCommand(session, "list", deps);
  assert.match(f.log.at(-1)!, /1\. flowchart LR .*\(только текст\)/);
});

// ── Терминал ────────────────────────────────────────────────────────────────

test("Kitty graphics protocol: pieces of 4096, no terminal replies", () => {
  const png = Buffer.alloc(5000, 1);
  const chunks = encodeKittyImage(png, 40).split("\x1b\\").filter(Boolean);
  assert.equal(chunks.length, 2);
  assert.match(chunks[0]!, /^\x1b_Ga=T,f=100,q=2,c=40,m=1;/);
  assert.match(chunks[1]!, /^\x1b_Gm=0;/);
  assert.equal(
    chunks.map((c) => c.split(";")[1]).join(""),
    png.toString("base64"),
  );
});

test("picture width and terminal detection", () => {
  const png = Buffer.alloc(24);
  png.write("\x89PNG", 0, "latin1");
  png.writeUInt32BE(800, 16);
  assert.equal(fitImageColumns(png, 200, "natural"), 50);
  assert.equal(fitImageColumns(png, 30, "natural"), 28);
  assert.equal(fitImageColumns(png, 200, "full"), 198);
  assert.deepEqual(detectImageSupport({ TERM_PROGRAM: "ghostty" }, true), {
    kind: "supported",
  });
  assert.deepEqual(detectImageSupport({ TERM_PROGRAM: "ghostty" }, false), {
    kind: "unsupported",
    reason: "not-tty",
  });
  assert.deepEqual(
    detectImageSupport({ TERM_PROGRAM: "Apple_Terminal" }, true),
    { kind: "unsupported", reason: "terminal" },
  );
  assert.deepEqual(
    detectImageSupport({ TERM_PROGRAM: "ghostty", WB_IMAGES: "off" }, true),
    { kind: "unsupported", reason: "disabled" },
  );
});
