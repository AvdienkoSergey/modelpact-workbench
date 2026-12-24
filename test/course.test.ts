/** Формат уроков и прогресс, без сервера. */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { findWrongAnswers, parseAnswers } from "../src/course/exam.js";
import { parseLessonTest } from "../src/course/lesson.js";
import { parseLessonText } from "../src/course/lesson-text.js";
import {
  markPassed,
  NO_PROGRESS,
  parseProgress,
  readProgress,
  saveProgress,
} from "../src/course/progress.js";
import {
  endsWithQuestion,
  formatEntry,
  hasSpokenOnStage,
  NO_NOTES,
  type JournalEntry,
} from "../src/course/journal.js";
import { recallConversation, recallMistakes } from "../src/course/memory.js";
import {
  showExplanation,
  type ExperimentOutcome,
} from "../src/course/show-step.js";
import {
  FIRST_STAGE,
  findNextStage,
  isStepStage,
  type Stage,
} from "../src/course/stage.js";
import { hasRightNumber, parseTaskCheck } from "../src/course/task-check.js";

const question = { text: "?", options: ["да", "нет"], correct: 2, step: 1 };

const step = (
  number: number,
  parts: string,
): string => `## Шаг ${number}. Имя ${number}

### Чтение
Рогов, стр. 5
На что смотреть: на суть?

### Объяснение
${parts}

### Вопрос
почему?

### Ответ
потому.

### Практика
Сделайте.
${number === 1 ? "```check\ncode\n```\n```solution\nsolve\n```" : "Сверить: 3.3 ± 0.1 В"}

### Подводные камни
- Кажется: а.
  На деле: б.${number === 1 ? "\n  Опыт: SELECT 1\n  Видно: 1" : ""}
- Кажется: в.
  На деле: г.
`;

const EXPLANATION = `Текст.
\`\`\`sql
SELECT 1;
\`\`\`
Ещё.
\`\`\`sql error=23505
INSERT 1;
\`\`\``;

const LESSON = `Цель: понять.\n\nЗачем.\n\nИ ещё.\n\n${step(1, EXPLANATION)}\n${step(2, "Просто текст.")}`;

test("parseLessonText: every part of a step, with and without experiments the program can run", () => {
  const { goal, context, steps } = parseLessonText(LESSON);
  assert.equal(goal, "Цель: понять.");
  assert.equal(context, "Зачем.\n\nИ ещё.");
  assert.throws(
    () => parseLessonText(LESSON.replace("Зачем.\n\nИ ещё.\n\n", "")),
    /вступление/,
  );
  assert.deepEqual(steps[0], {
    title: "Имя 1",
    reading: { pages: "Рогов, стр. 5", focus: "на суть?" },
    parts: [
      { kind: "text", text: "Текст." },
      {
        kind: "experiment",
        language: "sql",
        expectedError: null,
        code: "SELECT 1;",
      },
      { kind: "text", text: "Ещё." },
      {
        kind: "experiment",
        language: "sql",
        expectedError: "23505",
        code: "INSERT 1;",
      },
    ],
    question: "почему?",
    answer: "потому.",
    safety: null,
    practice: {
      task: "Сделайте.",
      check: { kind: "program", code: "code" },
      solution: "solve",
      wrong: null,
    },
    pitfalls: [
      { belief: "а.", fact: "б.", proof: { query: "SELECT 1", shows: "1" } },
      { belief: "в.", fact: "г.", proof: null },
    ],
  });
  assert.deepEqual(steps[1]?.practice, {
    task: "Сделайте.",
    check: { kind: "number", expected: 3.3, tolerance: 0.1, unit: "В" },
    solution: null,
    wrong: null,
  });
});

test("parseLessonText: a mistake is an error with its step", () => {
  assert.throws(() => parseLessonText("без шагов"), /ни одного заголовка/);
  assert.throws(
    () => parseLessonText(LESSON.replace("### Ответ\n", "")),
    /шаг «Имя 1»: нет раздела «### Ответ»/,
  );
  assert.throws(
    () => parseLessonText(LESSON.replace("INSERT 1;\n```", "INSERT 1;")),
    /шаг «Имя 1»: блок ``` не закрыт/,
  );
  assert.throws(
    () => parseLessonText(LESSON.replace("Сверить: ", "")),
    /шаг «Имя 2»: .*не сказано, как проверить/,
  );
  assert.throws(
    () => parseLessonText(LESSON.replace("  На деле: г.", "")),
    /шаг «Имя 2»|шаг «Имя 1»/,
  );
});

test("showExplanation: real results, a warning only when the experiment went another way, no answer", async () => {
  const lessonStep = parseLessonText(LESSON).steps[0]!;
  const show = (insert: ExperimentOutcome): Promise<string> =>
    showExplanation(lessonStep, async ({ expectedError }) =>
      expectedError === null ? { errorCode: null, text: "a\nb" } : insert,
    );

  const shown = await show({ errorCode: "23505", text: "повтор" });
  assert.match(shown, /Уже выполнено, результат:\n\n```\na\nb\n```\n\nЕщё\./);
  assert.match(
    shown,
    /Уже выполнено, ошибка:\n\n```\nповтор\n```\n\n\*\*Вопрос:\*\* почему\?$/,
  );
  assert.doesNotMatch(shown, /потому|Урок ждал/);
  assert.match(
    await show({ errorCode: null, text: "INSERT 1" }),
    /Урок ждал другого: ошибка 23505/,
  );
});

test("the way through a lesson: read, explain, practice for each step, then the test", () => {
  const visited: Stage[] = [FIRST_STAGE];
  for (
    let next = findNextStage(FIRST_STAGE, 2);
    next !== null;
    next = findNextStage(next, 2)
  )
    visited.push(next);
  const names = visited.map((stage) =>
    isStepStage(stage) ? `${stage.kind} ${stage.step}` : stage.kind,
  );
  assert.deepEqual(names, [
    "read 1",
    "explain 1",
    "practice 1",
    "read 2",
    "explain 2",
    "practice 2",
    "test",
  ]);
});

test("hasRightNumber: units, commas and fractions; a number without its unit does not count", () => {
  const volts = parseTaskCheck("Сверить: 3.3 ± 0.1 В", "тест");
  assert.ok(hasRightNumber(volts, "на выводе 3,31 В, ток 5 мА"));
  assert.ok(!hasRightNumber(volts, "3,31 мВ"));
  assert.ok(!hasRightNumber(volts, "получил 3.3"));
  const half = parseTaskCheck("Сверить: 0.5 ± 0.001", "тест");
  assert.ok(hasRightNumber(half, "sin 30° = 1/2"));
  assert.ok(hasRightNumber(half, "sin 30° = 0,5"));
  assert.ok(!hasRightNumber(half, "sin 30° = 0,86"));
});

test("recallConversation: talk outside the lesson stays, what the journal has is not repeated", () => {
  const history = [
    { role: "user", text: "что такое WAL?" },
    { role: "assistant", text: "журнал" },
    { role: "user", text: "номера совпали" },
    { role: "assistant", text: "да, и вот почему" },
  ] as const;
  const recalled = recallConversation(
    history,
    "**Ученик**: номера совпали\n\n**Наставник**: да, и вот почему",
  );
  assert.equal(recalled.match(/и вот почему/g)?.length, 1);
  assert.match(
    recalled,
    /^\*\*Ученик:\*\* что такое WAL\?[\s\S]*журнал[\s\S]*номера совпали/,
  );
});

test("parseLessonTest: an answer or a step that does not exist is an error with its place", () => {
  const parse = (changes: object) =>
    parseLessonTest(
      JSON.stringify({
        tasks: [{ text: "t", check: "c" }],
        questions: [{ ...question, ...changes }],
      }),
      1,
    );
  assert.equal(parse({}).questions.length, 1);
  assert.throws(
    () => parse({ correct: 3 }),
    /questions\[0\]\.correct: ожидалось целое от 1 до 2/,
  );
  assert.throws(() => parse({ step: 2 }), /questions\[0\]\.step/);
});

test("parseAnswers and findWrongAnswers", () => {
  const questions = [question, question];
  assert.deepEqual(parseAnswers("", questions), { kind: "none" });
  assert.deepEqual(parseAnswers("2, 1", questions), {
    kind: "ok",
    answers: [2, 1],
  });
  assert.equal(parseAnswers("2", questions).kind, "invalid");
  assert.equal(parseAnswers("2 3", questions).kind, "invalid");
  assert.deepEqual(findWrongAnswers(questions, [2, 1]), [1]);
});

test("progress: save and read back; no file is a new course, a broken file is an error", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "course-")), "progress.json");
  assert.deepEqual(await readProgress(file), NO_PROGRESS);
  const progress = {
    ...markPassed(NO_PROGRESS, "01-tables", "2026-01-01"),
    open: {
      id: "02-select",
      stage: { kind: "practice" as const, step: 1 },
      screens: ["шаг 1"],
      accepted: [],
    },
  };
  await saveProgress(file, progress);
  assert.deepEqual(await readProgress(file), progress);
  assert.equal(
    markPassed(progress, "01-tables", "2026-02-02").passed["01-tables"],
    "2026-01-01",
  );
  assert.throws(() => parseProgress('{"version":3}'), /неизвестный формат/);
  await writeFile(file, "{");
  await assert.rejects(readProgress(file));
});

test("progress of the first version: the lesson goes on at the question of the last shown step", () => {
  const saved = {
    version: 1,
    passed: {},
    open: { id: "01-tables", shown: ["один", "два"] },
  };
  const { open } = parseProgress(JSON.stringify(saved));
  assert.deepEqual(open, {
    id: "01-tables",
    stage: { kind: "explain", step: 2 },
    screens: ["один", "два"],
    accepted: [],
  });
});

const writeJournal = (...entries: readonly JournalEntry[]): string =>
  entries.map((entry) => `${formatEntry(entry, "10:00")}\n\n`).join("");

const stageEntry = (title: string): JournalEntry => ({ kind: "stage", title });

const talkEntry = (reply: string, notes = NO_NOTES): JournalEntry => ({
  kind: "talk",
  message: "мысль",
  reply,
  by: "sonnet",
  notes,
});

test("past steps come back as the teacher's notes, the current step word for word", () => {
  const journal = writeJournal(
    stageEntry("Шаг 1. Ключи: чтение"),
    talkEntry("ДОСЛОВНО ОДИН", {
      note: "понял\nключ",
      mistake: "думал, что ключ меняется; на деле нет",
    }),
    stageEntry("Шаг 1. Ключи: практика"),
    talkEntry("ДОСЛОВНО ДВА\n\n## Заголовок в ответе", {
      note: "сделал практику",
      mistake: "",
    }),
    stageEntry("Шаг 2. Связи: чтение"),
    talkEntry("ДОСЛОВНО ТРИ", { note: "прочитал", mistake: "" }),
    stageEntry("Шаг 2. Связи: практика"),
  );
  const recalled = recallConversation([], journal);
  assert.match(
    recalled,
    /^## Шаг 1\. Ключи: чтение\n\n\*\*Заметка\*\*: понял ключ\n\n\*\*Ошибка\*\*: думал/,
  );
  assert.doesNotMatch(recalled, /ДОСЛОВНО ОДИН/);
  assert.equal(recalled.match(/сделал практику/g)?.length, 1);
  // Последний обмен прошлого шага остаётся: о нём могут спросить сразу после перехода.
  assert.match(
    recalled,
    /перед этим шагом:[\s\S]*ДОСЛОВНО ДВА[\s\S]*Шаг 2\. Связи: чтение[\s\S]*ДОСЛОВНО ТРИ/,
  );
});

test("a journal without notes is not shortened, and the exam stays whole in the lab", () => {
  const old = writeJournal(
    stageEntry("Шаг 1. Ключи: чтение"),
    talkEntry("ДОСЛОВНО ОДИН"),
    stageEntry("Шаг 2. Связи: чтение"),
  );
  assert.equal(recallConversation([], old), old.trim());
  const exam = writeJournal(
    stageEntry("Проверка"),
    { kind: "result", text: "Верно 1 из 2" },
    talkEntry("РАЗБОР", { note: "разобрали", mistake: "" }),
    stageEntry("Лабораторная"),
  );
  assert.equal(recallConversation([], exam), exam.trim());
});

test("recallMistakes: only mistakes, by lesson, lessons without them are left out", () => {
  const journal = writeJournal(
    talkEntry("ОТВЕТ", { note: "понял", mistake: "думал так; на деле иначе" }),
  );
  assert.equal(
    recallMistakes([
      { title: "Ключи", journal },
      { title: "Пусто", journal: "" },
    ]),
    "Урок «Ключи»:\n- думал так; на деле иначе",
  );
});

test("the journal tells whether a question is still open on the current stage", () => {
  const stage = stageEntry("Шаг 1");
  const run: JournalEntry = { kind: "run", command: "SELECT 1", output: "1" };

  assert.equal(hasSpokenOnStage(writeJournal(talkEntry("Да."))), true);
  assert.equal(
    hasSpokenOnStage(writeJournal(talkEntry("Да."), stage, run)),
    false,
  );
  assert.equal(
    endsWithQuestion(writeJournal(stage, talkEntry("Верно. **А почему?**"))),
    true,
  );
  assert.equal(
    endsWithQuestion(writeJournal(stage, talkEntry("Почему?"), run)),
    true,
  );
  assert.equal(
    endsWithQuestion(
      writeJournal(
        stage,
        talkEntry("Почему?", { note: "спросил причину", mistake: "" }),
      ),
    ),
    true,
  );
  assert.equal(
    endsWithQuestion(
      writeJournal(
        stage,
        talkEntry("Почему?"),
        talkEntry("Потому что ключ один."),
      ),
    ),
    false,
  );
  assert.equal(
    endsWithQuestion(writeJournal(talkEntry("Почему?"), stage)),
    false,
  );
});
