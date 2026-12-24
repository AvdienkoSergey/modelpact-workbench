/**
 * Проверка урока. Вопросы проверяет код. Задание лабораторной — предмет, число от ученика или
 * наставник: как именно, сказано в самом задании (task-check.ts).
 */
import type { LessonQuestion, LessonTask, LessonTest } from "./lesson.js";
import { hasRightNumber, type TaskCheck } from "./task-check.js";

export type TaskVerdict =
  | { readonly kind: "done" }
  /** `reason` — что помешало проверке: нет таблицы, ошибка в запросе. */
  | { readonly kind: "not-done"; readonly reason: string | null };

/** Проверить программой: код понимает предмет. `message` — реплика ученика, если проверяют её (выражение, код). */
export type RunCheck = (code: string, message: string) => Promise<TaskVerdict>;

export const DONE: TaskVerdict = { kind: "done" };
export const NOT_DONE: TaskVerdict = { kind: "not-done", reason: null };

/** `accepted` — номера уже зачтённых заданий, с 1: их не проверяют снова, реплики с ответом больше нет. */
export async function checkTasks(
  tasks: readonly LessonTask[],
  accepted: readonly number[],
  runCheck: (code: string) => Promise<TaskVerdict>,
): Promise<TaskVerdict[]> {
  const checkTask = async (
    { check }: LessonTask,
    number: number,
  ): Promise<TaskVerdict> => {
    if (accepted.includes(number)) return DONE;
    return check.kind === "program" ? runCheck(check.code) : NOT_DONE;
  };
  const verdicts: TaskVerdict[] = [];
  for (const [index, task] of tasks.entries())
    verdicts.push(await checkTask(task, index + 1));
  return verdicts;
}

/** Номера заданий, на которые в реплике есть верное число. */
export const findAnsweredTasks = (
  tasks: readonly LessonTask[],
  message: string,
): number[] =>
  tasks.flatMap(({ check }, index) =>
    hasRightNumber(check, message) ? [index + 1] : [],
  );

/** Наставник может зачесть только то, что поручено ему. */
export const keepReviewed = (
  tasks: readonly LessonTask[],
  accepted: readonly number[],
): number[] =>
  accepted.filter((number) => tasks[number - 1]?.check.kind === "review");

export type ParsedAnswers =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly answers: readonly number[] }
  | { readonly kind: "invalid"; readonly reason: string };

/** «2 1 3» — номера вариантов по порядку вопросов. */
export function parseAnswers(
  text: string,
  questions: readonly LessonQuestion[],
): ParsedAnswers {
  const words = text.split(/[\s,]+/).filter(Boolean);
  if (words.length === 0) return { kind: "none" };
  if (words.length !== questions.length)
    return {
      kind: "invalid",
      reason: `вопросов ${questions.length}, а ответов ${words.length}`,
    };
  const answers = words.map(Number);
  const wrong = answers.findIndex(
    (answer, index) =>
      !Number.isInteger(answer) ||
      answer < 1 ||
      answer > questions[index]!.options.length,
  );
  if (wrong !== -1)
    return {
      kind: "invalid",
      reason: `у вопроса ${wrong + 1} нет варианта «${words[wrong]}»`,
    };
  return { kind: "ok", answers };
}

/** Номера вопросов с неверным ответом, с 0. */
export const findWrongAnswers = (
  questions: readonly LessonQuestion[],
  answers: readonly number[],
): number[] =>
  questions.flatMap((question, index) =>
    answers[index] === question.correct ? [] : [index],
  );

/** Ученик видит, чему верит проверка: программе, числу от него самого или наставнику. */
const WHO_CHECKS: Readonly<Record<TaskCheck["kind"], string>> = {
  program: "",
  number: " (пришлите число сообщением)",
  review: " (расскажите, что получилось: оценит наставник)",
};

const formatTask = (
  task: LessonTask,
  verdict: TaskVerdict,
  index: number,
): string => {
  const mark = verdict.kind === "done" ? "✓" : "✗";
  const reason =
    verdict.kind === "not-done" && verdict.reason !== null
      ? `\n     ${verdict.reason.split("\n")[0]}`
      : "";
  return `  ${mark} ${index + 1}. ${task.text}${WHO_CHECKS[task.check.kind]}${reason}`;
};

export const formatTasks = (
  tasks: readonly LessonTask[],
  verdicts: readonly TaskVerdict[],
): string =>
  tasks
    .map((task, index) => formatTask(task, verdicts[index]!, index))
    .join("\n");

const formatQuestion = (question: LessonQuestion, index: number): string =>
  [
    `  ${index + 1}. ${question.text}`,
    ...question.options.map((option, at) => `     ${at + 1}) ${option}`),
  ].join("\n");

export const formatQuestions = ({ questions }: LessonTest): string =>
  questions.map(formatQuestion).join("\n");

/** Верный вариант не называется: ученик возвращается к шагу и отвечает снова. */
export const formatWrongAnswers = (
  questions: readonly LessonQuestion[],
  wrong: readonly number[],
): string =>
  wrong
    .map(
      (index) =>
        `  ✗ вопрос ${index + 1}: перечитайте шаг, /step ${questions[index]!.step}`,
    )
    .join("\n");
