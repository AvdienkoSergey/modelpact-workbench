/**
 * Тесты базы знаний: куски, хранилище SQLite и поиск.
 *
 * Зачем: если сломается, поиск потеряет текст или смешает конспекты с книгами.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chunkSentences, chunkText, joinChunks } from "../src/kb/chunk.js";
import { replaceNulls } from "../src/kb/pdf-text.js";
import { KnowledgeStore } from "../src/kb/store.js";
import { normalize, parseChatTiming } from "../src/ollama.js";

test("chunkText cuts by paragraphs and loses no text", () => {
  const paragraphs = Array.from(
    { length: 30 },
    (_, i) => `Абзац ${i}. ${"слово ".repeat(20)}`,
  );
  const chunks = chunkText(paragraphs.join("\n\n"), 400, 50);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks)
    assert.ok(chunk.length <= 400 + 60, `слишком длинный: ${chunk.length}`);
  for (let i = 0; i < 30; i++)
    assert.ok(chunks.some((c) => c.includes(`Абзац ${i}.`)));
  assert.deepEqual(chunkText("  \n ", 100, 10), []);
});

test("chunkText cuts a very long paragraph", () => {
  const chunks = chunkText("а".repeat(2500), 1000, 0);
  assert.equal(chunks.join("").length, 2500);
});

test("KnowledgeStore: replace, search, delete", () => {
  const store = new KnowledgeStore(":memory:");
  const meta = { mtime: 1, size: 10, model: "m", format: 1 };
  store.replace("library/a.md", meta, [
    { page: null, text: "резистор", vec: normalize([1, 0, 0]), service: false },
    {
      page: null,
      text: "конденсатор",
      vec: normalize([0, 1, 0]),
      service: false,
    },
  ]);
  store.replace("library/b.pdf", meta, [
    {
      page: 3,
      text: "транзистор",
      vec: normalize([0.9, 0.1, 0]),
      service: false,
    },
  ]);
  assert.ok(store.isFresh("library/a.md", meta));
  assert.ok(!store.isFresh("library/a.md", { ...meta, mtime: 2 }));
  const hits = store.search(normalize([1, 0, 0]), 2);
  assert.deepEqual(
    hits.map((h) => h.text),
    ["резистор", "транзистор"],
  );
  assert.equal(hits[1]!.page, 3);
  assert.equal(store.search(normalize([0, 0, 1]), 5, 0.5).length, 0);
  store.remove("library/a.md");
  assert.deepEqual(store.paths(), ["library/b.pdf"]);
  assert.deepEqual(store.stats(), { docs: 1, chunks: 1 });
  store.close();
});

test("KnowledgeStore.pages: page numbers in order, without service pages", () => {
  const store = new KnowledgeStore(":memory:");
  const meta = { mtime: 1, size: 10, model: "m", format: 1 };
  const chunk = (page: number, service = false) => ({
    page,
    text: `стр. ${page}`,
    vec: normalize([1, 0, 0]),
    service,
  });
  store.replace("library/b.pdf", meta, [
    chunk(5),
    chunk(1, true),
    chunk(3),
    chunk(3),
  ]);
  assert.deepEqual(store.pages("library/b.pdf"), [3, 5]);
  store.close();
});

test("notes differ from books by their path", async () => {
  const { isNote } = await import("../src/kb/search.js");
  assert.ok(isNote("journal/2026-12-07-svetodiody.md"));
  assert.ok(isNote("projects/relay/notes/2026-12-07-draft-1.md"));
  assert.ok(!isNote("library/platt.pdf"));
  assert.ok(!isNote("projects/relay/README.md"));
});

test("parseChatTiming: Ollama counters in seconds, a missing one is zero", () => {
  assert.deepEqual(
    parseChatTiming({
      load_duration: 6_300_000_000,
      prompt_eval_count: 3217,
      prompt_eval_duration: 15_800_000_000,
      eval_count: 40,
      eval_duration: 2_000_000_000,
    }),
    {
      loadSeconds: 6.3,
      promptTokens: 3217,
      promptSeconds: 15.8,
      answerTokens: 40,
      answerSeconds: 2,
    },
  );
  assert.deepEqual(parseChatTiming({}), {
    loadSeconds: 0,
    promptTokens: 0,
    promptSeconds: 0,
    answerTokens: 0,
    answerSeconds: 0,
  });
  assert.deepEqual(parseChatTiming(null), {
    loadSeconds: 0,
    promptTokens: 0,
    promptSeconds: 0,
    answerTokens: 0,
    answerSeconds: 0,
  });
});

test("a book hit becomes its whole page plus the start of the next one; a page comes once", async () => {
  const { expandToPages, NEXT_PAGE_CHARS } =
    await import("../src/kb/search.js");
  // Как в замере 2026-12-15: нашлись стр. 182 (таблица) и 185, а формула — в начале стр. 183.
  const pages: Record<string, string> = {
    "library/platt.pdf#182":
      "Таблица 4.2. Частота выходного сигнала. Таймер 555.",
    "library/platt.pdf#183":
      "частота = 1440 / ((R1 + (2 * R2)) * C1)\n" + "о диоде ".repeat(400),
    "library/platt.pdf#185":
      "Добавим диод: он пропускает ток в одном направлении.",
    "library/platt.pdf#186": "Делители напряжения.",
  };
  const hits = [
    { path: "library/platt.pdf", page: 182, text: "Таблица 4.2", score: 0.8 },
    { path: "journal/2026.md", page: null, text: "конспект", score: 0.7 },
    { path: "library/platt.pdf", page: 185, text: "Добавим диод", score: 0.6 },
    { path: "library/platt.pdf", page: 185, text: "он пропускает", score: 0.5 },
  ];
  const expanded = expandToPages(
    hits,
    (path, page) => pages[`${path}#${page}`] ?? "",
  );
  assert.deepEqual(
    expanded.map((h) => h.page),
    [182, 183, null, 185, 186],
  );
  assert.match(expanded[0]!.text, /Частота выходного сигнала/);
  assert.match(expanded[1]!.text, /^частота = 1440/);
  assert.equal(expanded[1]!.text.length, NEXT_PAGE_CHARS);
  assert.equal(expanded[2]!.text, "конспект");

  // Следующая страница, которая нашлась сама, идёт целиком, а не началом.
  const both = expandToPages(
    [hits[0]!, { ...hits[0]!, page: 183, score: 0.5 }],
    (path, page) => pages[`${path}#${page}`] ?? "",
  );
  assert.deepEqual(
    both.map((h) => h.page),
    [182, 183],
  );
  assert.ok(both[1]!.text.length > NEXT_PAGE_CHARS);
});

test("pageText: a page comes back once, without the overlap of its chunks", () => {
  const page =
    "Ток течёт по цепи. Напряжение толкает его. Сопротивление мешает.";
  const chunks = chunkSentences(page, 45, 25);
  assert.ok(chunks.length > 1);
  assert.equal(joinChunks(chunks), page);
  assert.equal(joinChunks([]), "");
  assert.equal(joinChunks(["а", "б"]), "а\nб");
});

test("replaceNulls: a glyph without a letter does not cut the text", () => {
  assert.equal(replaceNulls("5\u000012 В"), "5—12 В");
});
