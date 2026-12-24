/**
 * Урок словами для наставника: где ученик, что он уже видел, какой ответ верный и что будет дальше.
 * К предмету не привязан.
 */
import { formatQuestions, formatTasks, type TaskVerdict } from "./exam.js";
import type { Lesson, LessonTask } from "./lesson.js";
import type { LessonStep, Pitfall } from "./lesson-text.js";
import type { Stage } from "./stage.js";
import { describeCheck } from "./task-check.js";

/** Опыты из подводных камней показанных шагов. Место в списке — номер, под которым опыт знает наставник. */
export const listProofs = (
  { steps }: Lesson,
  seenCount: number,
): readonly string[] =>
  steps
    .slice(0, seenCount)
    .flatMap(({ pitfalls }) =>
      pitfalls.flatMap(({ proof }) => (proof === null ? [] : [proof.query])),
    );

const formatPitfall = (
  { belief, fact, proof }: Pitfall,
  proofs: readonly string[],
): string => {
  const experiment =
    proof === null
      ? ""
      : ` Опыт ${proofs.indexOf(proof.query) + 1}: ${proof.query} (в результате: ${proof.shows})`;
  return `- Кажется: ${belief} На деле: ${fact}${experiment}`;
};

/** `screen` null — шаг давно пройден: хватит его сути, экран занял бы место в запросе. */
const describeSeenStep = (
  step: LessonStep,
  screen: string | null,
  number: number,
  proofs: readonly string[],
): string =>
  [
    `Шаг ${number}. ${step.title}. ${screen === null ? "Уже разобран." : `На экране у ученика было:\n${screen}`}`,
    `Верный ответ на вопрос: ${step.answer}`,
    `Подводные камни:\n${step.pitfalls.map((pitfall) => formatPitfall(pitfall, proofs)).join("\n")}`,
  ].join("\n");

const describePractice = (
  { practice, safety }: LessonStep,
  verdict: TaskVerdict | null,
): string => {
  const state =
    verdict === null
      ? ""
      : `\nПроверка программой сейчас: ${verdict.kind === "done" ? "выполнено" : "ещё не выполнено"}.`;
  const danger = safety === null ? "" : `\nБезопасность: ${safety}`;
  const solution =
    practice.solution === null
      ? ""
      : `\nОдно из решений (ученик его не видел): ${practice.solution}`;
  return `Этап: практика. Задание: ${practice.task}\nКак проверяется: ${describeCheck(practice.check)}.${state}${solution}${danger}`;
};

const describeTask = ({ text, check }: LessonTask, index: number): string =>
  `${index + 1}. ${text} (${describeCheck(check)})`;

/** Результаты проверок, которые программа сделала перед ответом наставника. */
export interface StageChecks {
  readonly practice: TaskVerdict | null;
  readonly lab: readonly TaskVerdict[];
}

/** Что происходит сейчас: этап и проверки. */
export function describeCurrentStage(
  { steps, test }: Lesson,
  stage: Stage,
  checks: StageChecks,
): string {
  switch (stage.kind) {
    case "read": {
      const { title, reading } = steps[stage.step - 1]!;
      return `Этап: чтение, шаг ${stage.step} «${title}». Ученика попросили прочитать: ${reading.pages}. На что смотреть: ${reading.focus} Объяснения этого шага он ещё не видел.`;
    }
    case "explain":
      return `Этап: объяснение показано, ученик отвечает на вопрос шага ${stage.step}: ${steps[stage.step - 1]!.question} Верного ответа он ещё не видел.`;
    case "practice":
      return describePractice(steps[stage.step - 1]!, checks.practice);
    case "test":
      return `Этап: проверка. Ученик отвечает номерами вариантов одним сообщением («2 1 3»), верность проверяет программа. Вопросы:\n${formatQuestions(test)}`;
    case "lab":
      return `Этап: лабораторная. Задания:\n${test.tasks.map(describeTask).join("\n")}\nСейчас:\n${formatTasks(test.tasks, checks.lab)}`;
  }
}

/** Урок и всё, что ученик в нём видел; от реплики к реплике на одном шаге не меняется. */
export function describeLesson(
  lesson: Lesson,
  title: string,
  screens: readonly string[],
): string {
  const proofs = listProofs(lesson, screens.length);
  const seen = screens.map((screen, index) =>
    describeSeenStep(
      lesson.steps[index]!,
      index === screens.length - 1 ? screen : null,
      index + 1,
      proofs,
    ),
  );
  return [
    `Урок «${title}», шагов ${lesson.steps.length}. ${lesson.goal}`,
    `Вступление, с которого начался урок:\n${lesson.context}`,
    ...seen,
  ].join("\n\n");
}

const describeParts = ({ parts }: LessonStep): string =>
  parts
    .map((part) => (part.kind === "text" ? part.text : part.code))
    .join("\n");

/** Коротко о следующем этапе: по нему наставник делает переход. */
export function describeUpcoming(
  { steps, test }: Lesson,
  next: Stage | null,
): string | null {
  switch (next?.kind) {
    case undefined:
      return null;
    case "read": {
      const { title, reading } = steps[next.step - 1]!;
      return `next: новый шаг «${title}», ученик получит страницы для чтения (${reading.pages}; на что смотреть: ${reading.focus})`;
    }
    case "explain":
      return `next: программа покажет объяснение прочитанного с опытами и задаст вопрос. Вот оно, без результатов:\n${describeParts(steps[next.step - 1]!)}`;
    case "practice":
      return `next: программа даст небольшое задание: ${steps[next.step - 1]!.practice.task}`;
    case "test":
      return `next: шаги закончились, программа задаст вопросы проверки (${test.questions.length}).`;
    case "lab":
      return "next: программа даст лабораторную.";
  }
}
