/**
 * Тесты адресной доставки фоновых проверок (chat/conversation.ts, chat/jobs.ts, Workbench.remark).
 *
 * Зачем: если сломается, поправка к ответу из прошлого конспекта снова появится в новом конспекте
 * и уйдёт модели со следующим вопросом не к тому ответу.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { Conversation } from "../src/chat/conversation.js";
import { BackgroundJobs } from "../src/chat/jobs.js";
import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-conversation-"));
});

after(() => fake.close());

/** Задача, которую тест заканчивает сам; видит, отменили ли её. */
function holdJob(): {
  readonly run: (signal: AbortSignal) => Promise<void>;
  readonly finish: () => void;
  readonly aborted: () => boolean;
} {
  let finish = (): void => undefined;
  let signal: AbortSignal | null = null;
  const run = (given: AbortSignal): Promise<void> => {
    signal = given;
    return new Promise<void>((resolve) => {
      finish = resolve;
      given.addEventListener("abort", () => resolve());
    });
  };
  return {
    run,
    finish: () => finish(),
    aborted: () => signal?.aborted ?? false,
  };
}

test("a conversation finds where a saved message went in the note", () => {
  const conversation = new Conversation();
  conversation.placeSaved(4, "/notes/a.md", [3, 3, 4, 4]);
  assert.deepEqual(conversation.findPlace(5), { path: "/notes/a.md", n: 3 });
  assert.deepEqual(conversation.findPlace(7), { path: "/notes/a.md", n: 4 });
  assert.equal(conversation.findPlace(8), null);
});

test("settle waits only for the jobs of its own conversation", async () => {
  const jobs = new BackgroundJobs();
  const old = new Conversation();
  const current = new Conversation();
  const oldJob = holdJob();
  void jobs.start({ conversation: old, index: 1 }, oldJob.run);

  assert.equal(jobs.countRunning(current), 0);
  await jobs.settle(current);
  assert.equal(jobs.countRunning(old), 1);

  oldJob.finish();
  await jobs.drain();
  assert.equal(jobs.countAll(), 0);
});

test("an ended conversation aborts only the jobs whose answers were never saved", async () => {
  const jobs = new BackgroundJobs();
  const conversation = new Conversation();
  conversation.placeSaved(0, "/notes/a.md", [1, 1]);
  const saved = holdJob();
  const unsaved = holdJob();
  void jobs.start({ conversation, index: 1 }, saved.run);
  void jobs.start({ conversation, index: 3 }, unsaved.run);

  assert.equal(jobs.abandonUnsaved(conversation), 1);
  assert.equal(unsaved.aborted(), true);
  assert.equal(saved.aborted(), false);

  jobs.abortAll();
  await jobs.drain();
  assert.equal(saved.aborted(), true);
});

test("remarks go under the answer and before the facts block", async () => {
  const { insertRemarks } = await import("../src/notes.js");
  const text =
    "Ответ.\n\n<details><summary>Расчёты и источники</summary>\n\n- 📚 [1] книга\n\n</details>";
  const result = insertRemarks(text, [{ kind: "fix", text: "ошибка" }]);
  assert.equal(
    result,
    "Ответ.\n\n> **⚠ Поправка проверки:**\n> ошибка\n\n<details><summary>Расчёты и источники</summary>\n\n- 📚 [1] книга\n\n</details>",
  );
  assert.equal(insertRemarks(text, []), text);
});

async function makeBench(ended: Conversation[]) {
  const { Workbench } = await import("../src/chat/workbench.js");
  const { defineSubject } = await import("../src/subject.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
  const subject = defineSubject({
    id: "test",
    title: "Тест",
    persona: "Ты помощник.",
    summaryFocus: "Сожми.",
    project: {
      noun: { one: "проект", of: "проекта", many: "проектов" },
      template: "# {{name}}",
      example: "пример",
      files: "заметки",
      sampleFile: "notes.md",
    },
    quantities: NO_QUANTITIES,
    reviewer: NO_REVIEWER_BRIEF,
    tools: () => [],
  });
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: () => {},
    endConversation: (conversation: Conversation) => ended.push(conversation),
  };
  return new Workbench({} as never, io, subject);
}

async function answerOnce(
  bench: Awaited<ReturnType<typeof makeBench>>,
): Promise<void> {
  const result = await bench.ask(
    "Предложи помощь в конце",
    () => undefined,
    new AbortController().signal,
    { sources: false },
  );
  assert.ok(result.ok);
}

test("a late verdict after /open lands in the old note, not in the new conversation", async () => {
  const { appendToNote, createNote, parseNote } =
    await import("../src/notes.js");
  const ended: Conversation[] = [];
  const bench = await makeBench(ended);
  assert.equal(await bench.start(), null);
  await answerOnce(bench);
  const facts = bench.lastFacts();
  assert.ok(facts !== null);

  const path = await createNote(null, "Реле");
  bench.linkNote(path);
  const { messages } = bench.unsaved();
  const added = await appendToNote(path, messages);
  bench.markSaved(path, added?.turns ?? []);
  assert.equal(await bench.start(), null);
  assert.deepEqual(ended.at(-1), facts.conversation);

  const place = await bench.remark(facts, [{ kind: "fix", text: "ошибка" }]);
  assert.deepEqual(place, { kind: "note", path });
  const note = parseNote(await readFile(path, "utf8"));
  const answer = note.blocks.find(
    (b) => b.kind === "turn" && b.role === "assistant",
  );
  assert.match(answer?.text ?? "", /Поправка проверки:\*\*\n> ошибка/);
  // В новом разговоре от поправки ничего: ни пометок, ни поправки к вопросу.
  assert.deepEqual(bench.unsaved().messages, []);
  bench.close();
});

test("a late verdict for an answer that was never saved, or whose note is gone, is lost and says why", async () => {
  const { appendToNote, createNote } = await import("../src/notes.js");
  const bench = await makeBench([]);
  assert.equal(await bench.start(), null);
  await answerOnce(bench);
  const unsaved = bench.lastFacts();
  assert.ok(unsaved !== null);
  assert.equal(await bench.start(), null);
  const lost = await bench.remark(unsaved, [{ kind: "note", text: "x" }]);
  assert.equal(lost.kind, "lost");

  await answerOnce(bench);
  const saved = bench.lastFacts();
  assert.ok(saved !== null);
  const path = await createNote(null, "Удалённый");
  const added = await appendToNote(path, bench.unsaved().messages);
  bench.markSaved(path, added?.turns ?? []);
  await rm(path);
  const gone = await bench.remark(saved, [{ kind: "note", text: "x" }]);
  assert.deepEqual(gone, { kind: "lost", reason: "конспекта больше нет" });

  await writeFile(path, "# Пусто\n", "utf8");
  const squeezed = await bench.remark(saved, [{ kind: "note", text: "x" }]);
  assert.equal(squeezed.kind, "lost");
  bench.close();
});

test("a verdict for the current unsaved answer stays in memory and goes to the note on save", async () => {
  const bench = await makeBench([]);
  assert.equal(await bench.start(), null);
  await answerOnce(bench);
  const facts = bench.lastFacts();
  assert.ok(facts !== null);
  const place = await bench.remark(facts, [
    { kind: "note", text: "уточнение" },
  ]);
  assert.deepEqual(place, { kind: "memory" });
  assert.match(bench.unsaved().messages.at(-1)?.content ?? "", /уточнение/);
  bench.close();
});
