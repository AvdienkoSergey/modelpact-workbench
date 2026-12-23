/**
 * Тесты ответа предмета на реплику (Subject.respond, Workbench.askSubject).
 *
 * Зачем: если сломается, наставник урока забудет, о чём говорили, или его ответ не попадёт в разговор,
 * и модель чата с /save его не увидят.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { SubjectReply, SubjectTurn } from "../src/subject.js";
import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-subject-reply-"));
});

after(() => fake.close());

type Respond = (turn: SubjectTurn) => Promise<SubjectReply | null>;

async function makeBench(respond: Respond) {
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
    respond,
  });
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: () => {},
    endConversation: () => {},
  };
  const bench = new Workbench({} as never, io, subject);
  assert.equal(await bench.start(), null);
  return bench;
}

const noWaiting = (): void => undefined;
const never = (): AbortSignal => new AbortController().signal;

test("a subject's answer joins the conversation: the next message and the note see it", async () => {
  const seen: SubjectTurn[] = [];
  const bench = await makeBench((turn) => {
    seen.push(turn);
    const reply = { text: `ответ ${seen.length}`, by: "наставник" };
    return Promise.resolve(reply);
  });

  await bench.askSubject("первый", noWaiting, never());
  await bench.askSubject("второй", noWaiting, never());

  assert.deepEqual(seen[1]?.history, [
    { role: "user", text: "первый" },
    { role: "assistant", text: "ответ 1" },
  ]);
  const saved = bench.unsaved();
  assert.equal(saved.messages.length, 4);
  assert.equal(saved.times.length, 4);
  assert.equal(bench.lastFacts()?.question, "второй");
  assert.equal(bench.lastFacts()?.answer, "ответ 2");
  bench.close();
});

test("the chat model gets the subject's answers as history when the subject stays silent", async () => {
  const bench = await makeBench((turn) => {
    const reply = { text: "про индекс", by: "наставник" };
    return Promise.resolve(turn.question === "урок" ? reply : null);
  });

  await bench.askSubject("урок", noWaiting, never());
  const silent = await bench.askSubject("обычный", noWaiting, never());
  assert.equal(silent, null);
  await bench.ask("обычный", () => undefined, never(), { sources: false });

  const sent = JSON.stringify(fake.chats.at(-1));
  assert.match(sent, /про индекс/);
  bench.close();
});

test("an attached file reaches the subject and stays for the chat model when the subject is silent", async () => {
  const seen: SubjectTurn[] = [];
  const bench = await makeBench((turn) => {
    seen.push(turn);
    return Promise.resolve(null);
  });
  bench.attach({ kind: "text", name: "plan.txt", text: "Seq Scan" } as never);

  await bench.askSubject("что в плане?", noWaiting, never());

  assert.deepEqual(seen[0]?.attachments, ["Seq Scan"]);
  assert.equal(bench.pendingCount(), 1);
  bench.close();
});

test("an answer that comes after Ctrl+C is dropped", async () => {
  const stop = new AbortController();
  const bench = await makeBench(() => {
    stop.abort();
    return Promise.resolve({ text: "поздно", by: "наставник" });
  });
  const reply = await bench.askSubject("вопрос", noWaiting, stop.signal);
  assert.equal(reply, null);
  assert.deepEqual(bench.history(), []);
  bench.close();
});
