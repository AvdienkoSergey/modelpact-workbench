/**
 * Тесты файла конспекта: номера ходов, обратное чтение, выбор ходов, выжимки.
 *
 * Зачем: если сломается, конспект потеряет текст или номера ходов сдвинутся.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { askNoteTitle, askToAppend } from "../src/commands/chat.js";
import {
  backupNote,
  dropBackup,
  formatTurns,
  isSelected,
  lastTurn,
  parseNote,
  parseSelection,
  parseSqueezeRequest,
  renderNote,
  replaceWithSummary,
  restoreBackup,
  appendToNote,
  findNoteLesson,
  readNote,
  suggestNoteTitle,
  toScreenText,
  formatSpan,
  toBlocks,
  toHistory,
} from "../src/notes.js";

const T = (minute: number) =>
  new Date(Date.UTC(2026, 11, 6, 15, minute)).toISOString();

const sample = () => ({
  header: "# Реле\n\n_создан сегодня_",
  blocks: toBlocks(
    [
      { role: "user" as const, content: "вопрос 1" },
      {
        role: "assistant" as const,
        content: "ответ 1\n\n### заголовок внутри ответа",
      },
      { role: "user" as const, content: "вопрос 2" },
      { role: "assistant" as const, content: "ответ 2" },
      { role: "user" as const, content: "вопрос 3" },
      { role: "assistant" as const, content: "ответ 3" },
    ],
    1,
    [T(0), T(1), T(2), T(3), T(4), T(5)],
  ),
});

test("turns are numbered as question-answer pairs", () => {
  assert.deepEqual(
    sample().blocks.map((b) => `${b.n}${b.role[0]}`),
    ["1u", "1a", "2u", "2a", "3u", "3a"],
  );
  assert.equal(lastTurn(sample()), 3);
  assert.deepEqual(
    toBlocks([{ role: "user", content: "x" }], 8).map((b) => b.n),
    [8],
  );
});

test("the file reads back with no loss, even with ### inside an answer", () => {
  const note = sample();
  const text = renderNote(note);
  assert.match(text, /### \[1\] Я · 6 декабря 2026, \d\d:00/);
  const parsed = parseNote(text);
  assert.equal(parsed.header, note.header);
  assert.deepEqual(parsed.blocks, note.blocks);
});

test("choosing: ranges, exceptions, summaries, all", () => {
  const note = sample();
  const pick = (arg: string) =>
    note.blocks
      .filter((b) => isSelected(b, parseSelection(arg, note)))
      .map((b) => b.n);
  assert.deepEqual(pick("1-3 -2"), [1, 1, 3, 3]);
  assert.deepEqual(pick("2"), [2, 2]);
  assert.deepEqual(pick(""), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(pick("-1"), [2, 2, 3, 3]);
  assert.throws(() => parseSelection("abc", note));
});

test("a summary takes the place of the first squeezed turn, the numbers do not move", () => {
  const note = sample();
  const selected = note.blocks.filter((b) =>
    isSelected(b, parseSelection("1 3", note)),
  );
  const squeezed = replaceWithSummary(note, selected, "суть", T(30));
  assert.deepEqual(
    squeezed.blocks.map((b) =>
      b.kind === "turn" ? `${b.n}${b.role[0]}` : `s${b.id}`,
    ),
    ["s1", "2u", "2a"],
  );
  const summary = squeezed.blocks[0]!;
  assert.ok(summary.kind === "summary");
  assert.deepEqual(summary.turns, [1, 3]);
  assert.equal(summary.from, T(0));
  assert.equal(summary.to, T(5));
  assert.equal(lastTurn(squeezed), 3);
  // Выжимку можно сжать ещё раз вместе с другими ходами.
  const again = replaceWithSummary(
    squeezed,
    squeezed.blocks.filter((b) =>
      isSelected(b, parseSelection("s1 2", squeezed)),
    ),
    "всё",
    T(40),
  );
  assert.equal(again.blocks.length, 1);
  assert.ok(again.blocks[0]!.kind === "summary" && again.blocks[0]!.id === 2);
  assert.deepEqual(parseNote(renderNote(again)).blocks, again.blocks);
  assert.equal(toHistory(again).messages.length, 2);
});

test("captions", () => {
  assert.equal(formatTurns([5, 2, 3, 4, 8]), "2–5, 8");
  assert.match(formatSpan(T(1), T(15)), /^6 декабря 2026, \d\d:01 – \d\d:15$/);
});

test("check remarks under an answer: fixes, clarifications, «checked» — and the mark in the heading", async () => {
  const { renderRemarks, verdictMark, blockLabel } =
    await import("../src/notes.js");
  const both = renderRemarks([
    { kind: "fix", text: "насыщение не греет" },
    { kind: "note", text: "это закон Ленца" },
    { kind: "checked", by: "☁ sonnet" },
  ]);
  assert.equal(
    both,
    "> **⚠ Поправка проверки:**\n> насыщение не греет\n\n> **ℹ Уточнения проверки:**\n> это закон Ленца",
  );
  assert.equal(
    renderRemarks([{ kind: "checked", by: "☁ sonnet" }]),
    "> ✓ Проверено (☁ sonnet): ошибок нет",
  );
  assert.equal(renderRemarks([]), "");
  assert.equal(verdictMark(`ответ\n\n${both}`), "⚠ поправка");
  assert.equal(
    verdictMark("ответ\n\n> **ℹ Уточнения проверки:**\n> x"),
    "ℹ уточнения",
  );
  const answer = {
    kind: "turn" as const,
    n: 2,
    role: "assistant" as const,
    at: "2026-12-09T10:00:00Z",
    text: "ответ\n\n> ✓ Проверено (☁ sonnet): ошибок нет",
  };
  assert.match(blockLabel(answer), /^\[2\] Модель · .* · ✓ проверено$/);
  assert.doesNotMatch(blockLabel({ ...answer, role: "user" }), /проверено/);
});

test("a notes search fragment is traced back to its turn; the search shows the whole turn", async () => {
  const { parseNote, findTurnOf, turnText, noteTitle } =
    await import("../src/notes.js");
  const note = parseNote(
    [
      "# Сервы",
      "",
      "<!-- wb:turn 1 user 2026-12-09T10:21:00Z -->",
      "### [1] Я · 9 декабря",
      "",
      "Можно ли питать четыре сервопривода SG90 прямо от пина 5V?",
      "",
      "<!-- wb:turn 1 assistant 2026-12-09T10:22:00Z -->",
      "### [1] Модель · 9 декабря",
      "",
      "Нет. **Отдельный источник питания** для моторов, общая земля с Arduino.",
      "",
      "<details><summary>Расчёты и источники</summary>\n\n- 📚 [1] library/revich.pdf, стр. 122\n</details>",
      "",
      "<!-- wb:turn 2 user 2026-12-09T10:23:00Z -->",
      "### [2] Я · 9 декабря",
      "",
      "Почему греется транзистор BC547 с мотором вентилятора?",
    ].join("\n"),
  );
  // Фрагмент индекса — как его режет ingest: с заголовками ### и разметкой.
  assert.equal(
    findTurnOf(
      note,
      "### [1] Модель · 9 декабря Нет. **Отдельный источник питания** для моторов, общая земля с Arduino.",
    ),
    1,
  );
  assert.equal(
    findTurnOf(note, "Почему греется транзистор BC547 с мотором вентилятора?"),
    2,
  );
  assert.equal(findTurnOf(note, "# Сервы"), null);
  assert.equal(
    turnText(note, 1),
    "Я: Можно ли питать четыре сервопривода SG90 прямо от пина 5V?\n\nМодель: Нет. **Отдельный источник питания** для моторов, общая земля с Arduino.",
  );
  assert.equal(noteTitle(note, "x.md"), "Сервы");
});

test("/squeeze: the turn numbers come first, the wish is the rest of the line", () => {
  assert.deepEqual(parseSqueezeRequest(""), { selection: "", wish: "" });
  assert.deepEqual(parseSqueezeRequest("1-6 -3 s1"), {
    selection: "1-6 -3 s1",
    wish: "",
  });
  assert.deepEqual(parseSqueezeRequest("всё"), { selection: "всё", wish: "" });
  assert.deepEqual(parseSqueezeRequest("оставь мои вопросы"), {
    selection: "",
    wish: "оставь мои вопросы",
  });
  // Число внутри пожелания — уже часть пожелания, а не ход.
  assert.deepEqual(parseSqueezeRequest("1,2  убери стр. 19 и ссылки"), {
    selection: "1,2",
    wish: "убери стр. 19 и ссылки",
  });
});

test("roll back after /squeeze: the note is byte for byte as before and its copy is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-notes-"));
  const path = join(dir, "rele.md");
  await writeFile(path, "оригинал\n");
  const backup = await backupNote(path, 5);
  await writeFile(path, "выжимка\n");

  await restoreBackup(path, backup);

  assert.equal(await readFile(path, "utf8"), "оригинал\n");
  assert.deepEqual(await readdir(join(dir, ".history")), []);
});

test("keep after /squeeze: the summary stays and the copy of the original is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-notes-"));
  const path = join(dir, "rele.md");
  await writeFile(path, "оригинал\n");
  const backup = await backupNote(path, 5);
  await writeFile(path, "выжимка\n");

  await dropBackup(backup);

  assert.equal(await readFile(path, "utf8"), "выжимка\n");
  assert.deepEqual(await readdir(join(dir, ".history")), []);
});

test("a notes block on screen: the «Расчёты и источники» HTML becomes a plain heading line", () => {
  const text =
    "Ответ.\n\n<details><summary>Расчёты и источники</summary>\n\n- 📚 [1] library/led.md\n</details>";
  assert.equal(
    toScreenText(text),
    "Ответ.\n\n_Расчёты и источники:_\n\n- 📚 [1] library/led.md\n",
  );
});

test("a note is named after the first line that says something, not after «да»", () => {
  const say = (...lines: string[]) =>
    suggestNoteTitle(lines.map((content) => ({ role: "user", content })));

  assert.equal(
    say("да", "почему Seq Scan быстрее индекса на маленькой таблице?"),
    "почему Seq Scan быстрее индекса на",
  );
  assert.equal(say("Да, всё нравится!", "MVCC"), "MVCC");
  assert.equal(say("да", "ок"), "Разговор");
  assert.equal(say(), "Разговор");
});

test("the title of a note is the person's answer, and Enter takes the suggestion", async () => {
  const answer = (reply: string | null) =>
    askNoteTitle(async () => reply, "Закон Ома");

  assert.equal(await answer("  Мой конспект "), "Мой конспект");
  assert.equal(await answer(""), "Закон Ома");
  assert.equal(await answer(null), "Закон Ома");
});

test("a note keeps the lesson it was written in, an ordinary note has none", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "note-lesson-")), "note.md");
  await writeFile(path, "# Диод\n\n_создан сегодня_\n");
  const append = (lesson: string | null) =>
    appendToNote(
      path,
      [{ role: "user", content: "вопрос" }],
      [],
      undefined,
      lesson,
    );

  await append(null);
  assert.equal(findNoteLesson(await readNote(path)), null);
  await append("01-tok");
  await append("02-diod");
  await append(null);
  const note = await readNote(path);
  assert.equal(findNoteLesson(note), "02-diod");
  assert.equal(note.header.match(/wb:lesson/g)?.length, 1);
  assert.equal(note.blocks.length, 4);
});

test("leaving a chat adds nothing to the open note unless the person says yes or the input is over", async () => {
  const answers = ["", "n", "нет", "/q", "y", "Да", null];
  const wanted: boolean[] = [];
  for (const reply of answers)
    wanted.push(await askToAppend(async () => reply, 2, "journal/a.md"));
  assert.deepEqual(wanted, [false, false, false, false, true, true, true]);
});
