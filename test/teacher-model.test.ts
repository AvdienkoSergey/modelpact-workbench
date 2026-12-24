/** Кто отвечает за наставника, когда облака нет. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { CloudAnswer } from "../src/cloud.js";

import {
  parseTeacherAnswer,
  TEACHER_SCHEMA,
  type TeacherRequest,
} from "../src/course/teacher.js";
import {
  CloudUnavailable,
  createAskTeacher,
} from "../src/course/teacher-model.js";

const request: TeacherRequest = {
  system: "СИСТЕМА",
  prompt: "ЗАПРОС",
  task: "ЗАДАЧА",
  simple: null,
  schema: TEACHER_SCHEMA,
  accept: () => true,
};

function makeTeacher(answer: CloudAnswer, localAllowed: boolean) {
  const calls: string[] = [];
  const cloud = {
    ask: async () => {
      calls.push("cloud");
      return answer;
    },
  };
  const askLocal = async (prompt: string): Promise<string> => {
    calls.push(prompt);
    return "местный";
  };
  const turn = {
    showWaiting: () => {},
    signal: new AbortController().signal,
    localAllowed,
  };
  return {
    calls,
    ask: createAskTeacher(
      { cloud, askLocal, localName: "gemma", localFirst: false },
      turn,
    ),
  };
}

test("the cloud answers when it can", async () => {
  const { ask } = makeTeacher(
    { kind: "answered", side: "sonnet", text: "облачный", costUsd: 0 },
    true,
  );
  assert.deepEqual(await ask(request), { text: "облачный", by: "sonnet" });
});

test("no cloud in a lesson: the local model gets the same request, the cloud is not asked twice", async () => {
  const { ask, calls } = makeTeacher(
    { kind: "unavailable", reason: "нет сети" },
    true,
  );
  const { text, by } = await ask(request);
  assert.equal(text, "местный");
  assert.match(by, /gemma.*нет сети/);
  await ask(request);
  assert.deepEqual(calls, [
    "cloud",
    "СИСТЕМА\n\nЗАПРОС\n\nЗАДАЧА",
    "СИСТЕМА\n\nЗАПРОС\n\nЗАДАЧА",
  ]);
});

test("no cloud outside a lesson: the chat model takes over", async () => {
  const { ask } = makeTeacher(
    { kind: "unavailable", reason: "нет сети" },
    false,
  );
  await assert.rejects(ask(request), CloudUnavailable);
});

const LONG_TALK = `НАЧАЛО РАЗГОВОРА ${"слово ".repeat(2_000)} ПОСЛЕДНИЙ ВОПРОС?`;

interface LocalFirstRun {
  readonly answered: string;
  readonly text: string;
  readonly localCalls: number;
  readonly prompts: readonly string[];
}

/** Что по очереди отвечает своя модель, и чем кончилось. */
async function askLocalFirst(
  awaitsAnswer: boolean,
  ...replies: readonly object[]
): Promise<LocalFirstRun> {
  const queue = [...replies];
  const prompts: string[] = [];
  const askLocal = async (prompt: string): Promise<string> => {
    prompts.push(prompt);
    return JSON.stringify(queue.shift());
  };
  const cloud = {
    ask: async (): Promise<CloudAnswer> => ({
      kind: "answered",
      side: "sonnet",
      text: "{}",
      costUsd: 0,
    }),
  };
  const turn = {
    showWaiting: () => {},
    signal: new AbortController().signal,
    localAllowed: true,
  };
  const ask = createAskTeacher(
    { cloud, askLocal, localName: "gemma", localFirst: true },
    turn,
  );
  const simple = {
    reading: "Это Платт, стр. 10.",
    awaitsAnswer,
    rules: "ПРАВИЛА",
    situation: "ЭТАП",
    conversation: LONG_TALK,
    message: "РЕПЛИКА",
  };
  const { text, by } = await ask({ ...request, simple });
  return { answered: by, text, localCalls: prompts.length, prompts };
}

const REPLY = { reply: "Тогда к практике.", move: "next" };

test("a nod and «what now» stay local, the pages come from the program", async () => {
  const nod = await askLocalFirst(false, { kind: "agrees" }, REPLY);
  assert.equal(nod.answered, "gemma");
  assert.deepEqual(parseTeacherAnswer(nod.text).move, "next");
  assert.equal(
    (await askLocalFirst(true, { kind: "what_now" }, REPLY)).answered,
    "gemma",
  );
  const where = await askLocalFirst(true, { kind: "where" });
  assert.equal(where.localCalls, 1);
  assert.equal(parseTeacherAnswer(where.text).reply, "Это Платт, стр. 10.");
});

test("the local model reads the stage and the end of the talk, not the whole lesson", async () => {
  const { prompts } = await askLocalFirst(false, { kind: "agrees" }, REPLY);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.match(prompt, /ЭТАП[\s\S]*ПОСЛЕДНИЙ ВОПРОС\?[\s\S]*РЕПЛИКА/);
    assert.doesNotMatch(prompt, /ЗАПРОС|СИСТЕМА|НАЧАЛО РАЗГОВОРА/);
  }
});

test("everything about the subject goes to the cloud at once, and so does a nod instead of an answer", async () => {
  const hard = [
    await askLocalFirst(false, { kind: "claims" }),
    await askLocalFirst(false, { kind: "other" }),
    await askLocalFirst(false, { kind: "неизвестный" }),
    await askLocalFirst(true, { kind: "agrees" }),
  ];
  for (const { answered, localCalls } of hard)
    assert.deepEqual(
      { answered, localCalls },
      { answered: "sonnet", localCalls: 1 },
    );
});

test("a broken local answer calls the cloud", async () => {
  assert.equal(
    (await askLocalFirst(false, { kind: "agrees" }, { нет: "ответа" }))
      .answered,
    "sonnet",
  );
});
