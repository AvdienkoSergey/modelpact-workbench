/**
 * Тест среза хвоста «Хочешь…?» в чате (src/chat/tail.ts, Workbench).
 *
 * Зачем: если сломается, предложения помощи снова пойдут в историю и конспект, и модель будет
 * дописывать их к каждому ответу.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-tail-"));
});

after(() => fake.close());

test("the chat cuts an offer tail from the history and the turn facts, and says what it cut", async () => {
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
  };
  const bench = new Workbench({} as never, io, subject);
  assert.equal(await bench.start(), null);
  let shown = "";
  const result = await bench.ask(
    "Предложи помощь в конце",
    (delta) => (shown += delta),
    new AbortController().signal,
    { sources: false },
  );
  assert.ok(result.ok);
  assert.equal(result.cutTail, "Хочешь, посчитаю мощность резистора?");
  // На экране ответ был целиком, в истории и фактах хода — без хвоста.
  assert.match(shown, /Хочешь/);
  assert.equal(bench.readLastAnswer(), "Резистор 150 Ом.");
  assert.equal(bench.lastFacts()?.answer, "Резистор 150 Ом.");
  bench.close();
});
