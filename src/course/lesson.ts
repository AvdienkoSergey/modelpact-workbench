/**
 * Урок курса: текст с шагами (lesson.md) и проверка (test.json). К предмету не привязан.
 *
 * Зачем: уроки пишет облачная модель, а показывает код. Поэтому формат строгий: ошибка в файле видна
 * сразу и с местом, а не посреди урока.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { parseList, parseObject, parseOrdinal, parseText } from "./json.js";
import { parseTaskCheck, type TaskCheck } from "./task-check.js";
import { parseLessonText, type LessonText } from "./lesson-text.js";

/** Задание лабораторной. */
export interface LessonTask {
  readonly text: string;
  readonly check: TaskCheck;
  /** Решение для пробы урока, ученику не показывается. null — его может выполнить только человек. */
  readonly solution: string | null;
  /** Типичное неверное решение: проверка обязана его не засчитать. */
  readonly wrong: string | null;
}

export interface LessonQuestion {
  readonly text: string;
  readonly options: readonly string[];
  /** Номер верного варианта, с 1. */
  readonly correct: number;
  /** Шаг, который стоит повторить при ошибке, с 1. */
  readonly step: number;
}

export interface LessonTest {
  readonly tasks: readonly LessonTask[];
  readonly questions: readonly LessonQuestion[];
}

export interface Lesson extends LessonText {
  readonly id: string;
  /** Папка урока: предмет берёт оттуда свои файлы (setup.sql). */
  readonly dir: string;
  readonly test: LessonTest;
}

function parseTask(value: unknown, where: string): LessonTask {
  const task = parseObject(value, where);
  const text = parseText(task.text, `${where}.text`);
  // Либо код для программы в `check`, либо строка «Сверить: …» или «Оценить: …» в `accept`.
  const check =
    task.accept === undefined
      ? {
          kind: "program" as const,
          code: parseText(task.check, `${where}.check`),
        }
      : parseTaskCheck(
          parseText(task.accept, `${where}.accept`),
          `${where}.accept`,
        );
  const parseCode = (field: "solution" | "wrong"): string | null =>
    task[field] === undefined
      ? null
      : parseText(task[field], `${where}.${field}`);
  return {
    text,
    check,
    solution: parseCode("solution"),
    wrong: parseCode("wrong"),
  };
}

function parseQuestion(
  value: unknown,
  stepCount: number,
  where: string,
): LessonQuestion {
  const question = parseObject(value, where);
  const options = parseList(question.options, `${where}.options`, parseText);
  return {
    text: parseText(question.text, `${where}.text`),
    options,
    correct: parseOrdinal(question.correct, options.length, `${where}.correct`),
    step: parseOrdinal(question.step, stepCount, `${where}.step`),
  };
}

export function parseLessonTest(source: string, stepCount: number): LessonTest {
  const test = parseObject(JSON.parse(source), "test.json");
  return {
    tasks: parseList(test.tasks, "tasks", parseTask),
    questions: parseList(test.questions, "questions", (item, where) =>
      parseQuestion(item, stepCount, where),
    ),
  };
}

export async function readLesson(
  lessonsDir: string,
  id: string,
): Promise<Lesson> {
  const dir = join(lessonsDir, id);
  const { goal, context, steps } = parseLessonText(
    await readFile(join(dir, "lesson.md"), "utf8"),
  );
  const test = parseLessonTest(
    await readFile(join(dir, "test.json"), "utf8"),
    steps.length,
  );
  return { id, dir, goal, context, steps, test };
}
