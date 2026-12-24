/**
 * Этап урока → Markdown на экран: что прочитать, объяснение с настоящими результатами опытов,
 * практика, проверка, лабораторная.
 *
 * Зачем: опыты выполняет код. Модель пишет результат запроса, не выполнив его.
 */
import { formatQuestions, formatTasks, type TaskVerdict } from "./exam.js";
import type { LessonTest } from "./lesson.js";
import type { Experiment, LessonStep, Pitfall } from "./lesson-text.js";
import { formatBookCommand } from "./reading.js";
import type { Trial } from "./teacher.js";

export interface ExperimentOutcome {
  /** Код ошибки; null — опыт выполнился. */
  readonly errorCode: string | null;
  /** Результат или текст ошибки. */
  readonly text: string;
}

export type RunExperiment = (
  experiment: Experiment,
) => Promise<ExperimentOutcome>;

export const formatCode = (code: string, language = ""): string =>
  `\`\`\`${language}\n${code}\n\`\`\``;

function describeSurprise(
  { expectedError }: Experiment,
  { errorCode }: ExperimentOutcome,
): readonly string[] {
  if (errorCode === expectedError) return [];
  const expected = expectedError === null ? "успех" : `ошибка ${expectedError}`;
  return [
    `! Урок ждал другого: ${expected}. Если вы меняли то, на чём он стоит, начните заново: /lesson reset`,
  ];
}

async function showExperiment(
  experiment: Experiment,
  run: RunExperiment,
): Promise<string> {
  const { language, code } = experiment;
  const outcome = await run(experiment);
  const heading =
    outcome.errorCode === null
      ? "Уже выполнено, результат:"
      : "Уже выполнено, ошибка:";
  return [
    formatCode(code, language),
    heading,
    formatCode(outcome.text),
    ...describeSurprise(experiment, outcome),
  ].join("\n\n");
}

/** Опыт, на который наставник опирается в ответе. */
export const showTrial = ({ experiment, result }: Trial): string =>
  [formatCode(experiment), "Результат:", formatCode(result)].join("\n\n");

/** Чего программа не знает о предмете: как в нём ставят опыты и как продолжить после сбоя. */
export interface PracticeHints {
  /** Как ученику делать практику: «Запросы выполняйте командой /sql». */
  readonly practice: string;
  readonly lab: string;
}

const formatTitle = (
  step: LessonStep,
  number: number,
  stepCount: number,
): string => `**${step.title}** (${number} из ${stepCount})`;

export function showReading(
  step: LessonStep,
  number: number,
  stepCount: number,
): string {
  const { pages, focus } = step.reading;
  return [
    formatTitle(step, number, stepCount),
    `Прочитайте: ${pages}. Открыть: \`${formatBookCommand(pages)}\` или просто \`/book\`.`,
    `Пока читаете, ищите ответ: ${focus}`,
    "Прочитаете, напишите, что показалось важным или странным. Спрашивать можно и по ходу чтения.",
  ].join("\n\n");
}

/** Выполняет опыты шага по порядку и собирает объяснение, которое увидит ученик. */
export async function showExplanation(
  step: LessonStep,
  run: RunExperiment,
): Promise<string> {
  const shown: string[] = [];
  for (const part of step.parts)
    shown.push(
      part.kind === "text" ? part.text : await showExperiment(part, run),
    );
  return [...shown, `**Вопрос:** ${step.question}`].join("\n\n");
}

export const showPractice = (
  { practice, safety }: LessonStep,
  hints: PracticeHints,
): string =>
  [
    ...(safety === null ? [] : [`**Безопасность.** ${safety}`]),
    `**Попробуйте сами.** ${practice.task}`,
    practice.check.kind === "program"
      ? hints.practice
      : "Напишите, что получилось.",
  ].join("\n\n");

const formatPitfall = ({ belief, fact, proof }: Pitfall): string =>
  [
    `Кажется: ${belief}`,
    `На деле: ${fact}`,
    ...(proof === null ? [] : [`Проверить: \`${proof.query}\``]),
  ].join("\n\n");

/** Верный ответ и подводные камни: когда ученик идёт дальше без разговора или перечитывает шаг. */
export const showAnswer = ({ answer, pitfalls }: LessonStep): string =>
  [
    `**Ответ:** ${answer}`,
    "**Где легко ошибиться**",
    ...pitfalls.map(formatPitfall),
  ].join("\n\n");

export const showTest = (test: LessonTest): string =>
  [
    "**Проверка.** Ответьте номерами вариантов по порядку, например `" +
      test.questions.map(() => 1).join(" ") +
      "`.",
    formatQuestions(test),
  ].join("\n\n");

export const showLab = (
  { tasks }: LessonTest,
  verdicts: readonly TaskVerdict[],
  hints: PracticeHints,
): string =>
  [
    "**Лабораторная.** Теперь всё вместе, без подсказок в тексте.",
    formatTasks(tasks, verdicts),
    `${hints.lab} Застряли или хотите обсудить решение, пишите.`,
  ].join("\n\n");
