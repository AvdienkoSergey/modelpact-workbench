/**
 * Тесты /del: удаление ходов и выжимок из конспекта по номерам.
 *
 * Зачем: если сломается, /del сотрёт лишнее, оставит след удалённого хода в выжимке или отдаст
 * его номер новому ходу.
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createChatCommands, type ChatContext } from "../src/commands/chat.js";
import {
  applyDeletion,
  parseDeletion,
  planDeletion,
} from "../src/delete-turns.js";
import {
  appendToNote,
  lastTurn,
  nextSummaryId,
  type Note,
  parseNote,
  renderNote,
} from "../src/notes.js";

// s1: ходы 1–2 пересказаны вместе, у 3 и 4 свои разделы; ходы 5 и 6 не сжаты.
const SOURCE = `# Электричество

<!-- wb:summary s1 1,2,3,4 2026-12-14T19:05:00.000Z 2026-12-14T19:27:00.000Z 2026-12-15T04:14:00.000Z -->
### [s1] Выжимка ходов 1–4

### Физика электризации
- электроны уходят на палочку [Landsberg, стр. 25]

### [3] Проводники
- металл проводит [Borisov, стр. 10] [Landsberg, стр. 25]

### [4] Диэлектрики
- стекло не проводит [Purcell, стр. 102]

### Открытые вопросы

- почему ионы неподвижны

#### Мои вопросы

- [1] что такое заряд?
- [3] что проводит ток?
- [4] а стекло?

#### Источники

- library/borisov.pdf: стр. 10
- library/landsberg.pdf: стр. 19, 25
- library/purcell.pdf: стр. 102

#### Схемы

Из хода [3]:

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

![Схема s1.1](assets/a.png)

Из хода [4]:

\`\`\`mermaid
flowchart LR
  C --> D
\`\`\`

<!-- wb:turn 5 user 2026-12-15T05:00:00.000Z -->
### [5] Я

вопрос пять

<!-- wb:turn 5 assistant 2026-12-15T05:01:00.000Z -->
### [5] Модель

ответ пять

<!-- wb:turn 6 user 2026-12-15T05:02:00.000Z -->
### [6] Я

вопрос шесть

<!-- wb:turn 6 assistant 2026-12-15T05:03:00.000Z -->
### [6] Модель

ответ шесть
`;

const source = (): Note => parseNote(SOURCE);

function planFor(arg: string, note = source()) {
  const selection = parseDeletion(arg, note);
  assert.ok(selection !== null);
  return planDeletion(note, selection);
}

const deleteFrom = (note: Note, arg: string): Note =>
  parseNote(renderNote(applyDeletion(note, planFor(arg, note))));

const addressesOf = (note: Note): string[] =>
  note.blocks.map((b) =>
    b.kind === "turn" ? `${b.n}${b.role[0]}` : `s${b.id}`,
  );

function summaryTextOf(note: Note): string {
  const summary = note.blocks.find((b) => b.kind === "summary");
  assert.ok(summary !== undefined);
  return summary.text;
}

test("a turn goes whole, question and answer, and the other blocks stay as they were", () => {
  const left = deleteFrom(source(), "[5]");
  assert.deepEqual(addressesOf(left), ["s1", "6u", "6a"]);
  assert.equal(summaryTextOf(left), summaryTextOf(source()));
});

test("numbers can be written with brackets, as ranges and lists", () => {
  for (const arg of ["5 6", "[5] [6]", "[5][6]", "5-6", "[5]-[6]", "5,6"])
    assert.deepEqual(addressesOf(deleteFrom(source(), arg)), ["s1"], arg);
});

test("without a named number nothing is chosen: /del never means the whole note", () => {
  for (const arg of ["", "  ", "all", "всё", "-5"])
    assert.equal(parseDeletion(arg, source()), null, arg);
});

test("the numbers of deleted turns and summaries are never given again", () => {
  const left = deleteFrom(source(), "6 s1");
  assert.deepEqual(addressesOf(left), ["5u", "5a"]);
  assert.equal(lastTurn(left), 6);
  assert.equal(nextSummaryId(left), 2);
  const again = deleteFrom(left, "5");
  assert.equal(lastTurn(again), 6);
  assert.equal(again.header.match(/wb:last/g)?.length, 1);
});

test("a new turn after deleting the last one gets the next number in the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-del-note-"));
  const path = join(dir, "note.md");
  await writeFile(path, renderNote(deleteFrom(source(), "6")));
  const added = await appendToNote(path, [{ role: "user", content: "новый" }]);
  assert.equal(added?.from, 7);
});

test("a squeezed turn leaves the summary with its section, question, diagram and own sources", () => {
  const left = deleteFrom(source(), "3");
  const summary = left.blocks[0]!;
  assert.ok(summary.kind === "summary");
  assert.deepEqual(summary.turns, [1, 2, 4]);
  assert.doesNotMatch(summary.text, /Проводники|\[3\]|A --> B|borisov|a\.png/);
  // Общая с другим ходом страница 25 и ничья 19 остаются.
  assert.match(summary.text, /- library\/landsberg\.pdf: стр\. 19, 25/);
  assert.match(summary.text, /### \[4\] Диэлектрики/);
  assert.match(summary.text, /- \[1\] что такое заряд\?\n- \[4\] а стекло\?/);
  assert.match(
    summary.text,
    /Из хода \[4\]:\n\n```mermaid\nflowchart LR\n {2}C/,
  );
  assert.match(summary.text, /почему ионы неподвижны/);
});

test("the last section of a kind takes its heading with it", () => {
  const text = summaryTextOf(deleteFrom(source(), "3-4"));
  assert.doesNotMatch(text, /#### Схемы|purcell/);
  assert.match(text, /### Физика электризации/);
});

test("a turn retold together with others is not deleted, only reported", () => {
  const plan = planFor("2 5");
  assert.deepEqual(plan.merged, [{ n: 2, summaryId: 1 }]);
  assert.deepEqual(
    plan.targets.map((t) => t.kind),
    ["turn"],
  );
});

test("a summary whose turns are all deleted goes away", () => {
  const only = parseNote(SOURCE.replace("s1 1,2,3,4 ", "s1 3,4 "));
  assert.deepEqual(addressesOf(deleteFrom(only, "3 4")), [
    "5u",
    "5a",
    "6u",
    "6a",
  ]);
});

test("a number the note does not have gives an empty plan", () => {
  assert.deepEqual(planFor("99 s7"), { targets: [], merged: [] });
});

/** Команда /del на настоящем файле; чат, экран и поиск — заглушки. */
async function runDel(
  arg: string,
  replies: readonly string[],
  indexing: "works" | "fails" = "works",
) {
  const dir = await mkdtemp(join(tmpdir(), "wb-del-"));
  const path = join(dir, "note.md");
  await writeFile(path, SOURCE);

  const answers = [...replies];
  const printed: string[] = [];
  const history: string[] = [];
  const removedFromIndex: string[] = [];
  const context = {
    bench: {
      note: { path, saved: 0 },
      historyBudget: () => 100_000,
      start: (messages: readonly { content: string }[]) => {
        history.length = 0;
        history.push(...messages.map((m) => m.content));
        return Promise.resolve(null);
      },
      linkNote: () => undefined,
    },
    store: {
      isFresh: () => {
        if (indexing === "fails") throw new Error("нет Ollama");
        return true;
      },
      remove: (key: string) => removedFromIndex.push(key),
    },
    screen: {
      line: (...parts: unknown[]) => printed.push(JSON.stringify(parts)),
      clear: () => undefined,
      ask: () => Promise.resolve(answers.shift() ?? null),
    },
    saveIfUnsaved: () => Promise.resolve(),
    status: () => Promise.resolve(),
    printMarkdown: (text: string) => printed.push(text),
  } as unknown as ChatContext;
  await createChatCommands(context).del!(arg);

  const historyDir = join(dir, ".history");
  const names = await readdir(historyDir).catch(() => []);
  const backups = await Promise.all(
    names.map((name) => readFile(join(historyDir, name), "utf8")),
  );
  return {
    backups,
    saved: await readFile(path, "utf8"),
    screen: printed.join("\n"),
    history: history.join("\n"),
    removedFromIndex,
  };
}

test("/del asks first: «n» leaves the file as it was", async () => {
  const result = await runDel("5", [""]);
  assert.equal(result.saved, SOURCE);
  assert.deepEqual(result.backups, []);
  assert.match(result.screen, /вопрос пять/);
  assert.match(result.screen, /ничего не удалено/);
});

test("/del after «y»: the turn is gone from the file and from the model's history", async () => {
  const result = await runDel("5", ["y"]);
  assert.doesNotMatch(result.saved, /вопрос пять|ответ пять/);
  assert.doesNotMatch(result.history, /вопрос пять|ответ пять/);
  assert.match(result.history, /ответ шесть/);
  assert.deepEqual(result.backups, [SOURCE]);
  assert.deepEqual(result.removedFromIndex, []);
});

test("/del without embeddings takes the note out of search instead of leaving the deleted turn there", async () => {
  const result = await runDel("5", ["y"], "fails");
  assert.equal(result.removedFromIndex.length, 1);
  assert.match(result.screen, /убран из поиска/);
});

test("/del prints the note without the deleted turn before asking to roll back", async () => {
  const { screen } = await runDel("5", ["y"]);
  const afterDeletion = screen.slice(screen.indexOf("› /del 5"));
  assert.match(afterDeletion, /ответ шесть/);
  assert.doesNotMatch(afterDeletion, /ответ пять/);
});

test("/del, then «y» to roll back: the file, the chat and the screen have the turn again", async () => {
  const result = await runDel("3 5", ["y", "y"]);
  assert.equal(result.saved, SOURCE);
  assert.match(result.history, /ответ пять/);
  assert.deepEqual(result.backups, []);
  const restored = result.screen.slice(result.screen.indexOf("отменено"));
  assert.match(restored, /Проводники[^]*ответ пять/);
  assert.doesNotMatch(restored, /ответ шесть/);
});

test("/del, then Enter: the deletion stays and the copy is gone", async () => {
  const result = await runDel("5", ["y", ""]);
  assert.doesNotMatch(result.saved, /ответ пять/);
  assert.deepEqual(result.backups, []);
});
