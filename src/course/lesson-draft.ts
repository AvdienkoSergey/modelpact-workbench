/**
 * Урок, который написал Claude: форма ответа и запись в lesson.md и test.json.
 *
 * Зачем: разметку урока собирает код, а не модель. Иначе одна лишняя строка в разделе ломала бы урок,
 * и модель чинила бы запятые вместо смысла.
 *
 * Опыты, проверки программой и решения есть только там, где предмет умеет их выполнять: у схемы два вида.
 */
import type { JsonSchema } from "modelpact";

import { objectSchema } from "../tools/define.js";
import { parseList, parseObject, parseOrdinal, parseText } from "./json.js";
import type { Proof } from "./lesson-text.js";
import { formatCode } from "./show-step.js";
import { parseTaskCheck } from "./task-check.js";

type DraftCheck =
  /** Строка урока: «Сверить: 3.3 ± 0.1 В» или «Оценить: …». */
  | { readonly kind: "said"; readonly accept: string }
  | { readonly kind: "program"; readonly code: string };

interface DraftTask {
  readonly text: string;
  readonly check: DraftCheck;
  /** null — выполнить может только человек. */
  readonly solution: string | null;
  readonly wrong: string | null;
}

interface DraftPitfall {
  readonly belief: string;
  readonly fact: string;
  readonly proof: Proof | null;
}

interface DraftStep {
  readonly title: string;
  readonly pages: string;
  readonly focus: string;
  readonly explanation: string;
  readonly question: string;
  readonly answer: string;
  /** Пустая строка — опасного в практике нет. */
  readonly safety: string;
  readonly practice: DraftTask;
  readonly pitfalls: readonly DraftPitfall[];
}

interface DraftQuestion {
  readonly text: string;
  readonly options: readonly string[];
  readonly correct: number;
  readonly step: number;
}

export interface LessonDraft {
  /** Код, который готовит опыты; null — программа опытов не ставит. */
  readonly setup: string | null;
  readonly goal: string;
  readonly context: string;
  readonly steps: readonly DraftStep[];
  readonly questions: readonly DraftQuestion[];
  readonly tasks: readonly DraftTask[];
}

const TEXT = { type: "string" } as const;

const requireAll = (properties: Readonly<Record<string, object>>): JsonSchema =>
  objectSchema({ properties, required: Object.keys(properties) });

const listOf = (items: object): object => ({ type: "array", items });

const QUESTION_SCHEMA = requireAll({
  text: TEXT,
  options: listOf(TEXT),
  correct: { type: "integer" },
  step: { type: "integer" },
});

/** Поля для кода есть в схеме, только если предмет может его выполнить. */
function buildLessonSchema(hasLab: boolean): JsonSchema {
  const task = requireAll({
    text: TEXT,
    accept: TEXT,
    ...(hasLab ? { check: TEXT, solution: TEXT, wrong: TEXT } : {}),
  });
  const pitfall = requireAll({
    belief: TEXT,
    fact: TEXT,
    ...(hasLab ? { experiment: TEXT, shows: TEXT } : {}),
  });
  const step = requireAll({
    title: TEXT,
    pages: TEXT,
    focus: TEXT,
    explanation: TEXT,
    question: TEXT,
    answer: TEXT,
    safety: TEXT,
    practice: task,
    pitfalls: listOf(pitfall),
  });
  return requireAll({
    ...(hasLab ? { setup: TEXT } : {}),
    goal: TEXT,
    context: TEXT,
    steps: listOf(step),
    questions: listOf(QUESTION_SCHEMA),
    tasks: listOf(task),
  });
}

export const LESSON_SCHEMA = buildLessonSchema(false);
export const LAB_LESSON_SCHEMA = buildLessonSchema(true);

const joinLines = (text: string): string => text.trim().replace(/\s+/g, " ");

/** Разделы урока, где формат ждёт одну строку. */
const parseLine = (value: unknown, where: string): string =>
  joinLines(parseText(value, where));

const CODE_BLOCK = /(^```[\s\S]*?^```$)/m;

const hideHeadings = (text: string): string =>
  text.replace(/^#{1,6} +(.+)$/gm, "**$1**");

/** Заголовки внутри текста разрезали бы урок на лишние части. В коде решётка — это комментарий. */
const parseProse = (value: unknown, where: string): string =>
  parseText(value, where)
    .replace(/\r\n/g, "\n")
    .split(CODE_BLOCK)
    .map((part) => (part.startsWith("```") ? part : hideHeadings(part)))
    .join("")
    .trim();

/** Поле, которое автор может оставить пустым; в схеме без опытов его нет вовсе. */
function parseOptional(value: unknown, where: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error(`${where}: ожидалась строка`);
  const text = value.replace(/\r\n/g, "\n").trim();
  return text === "" ? null : text;
}

function parseCheck(task: Record<string, unknown>, where: string): DraftCheck {
  const code = parseOptional(task.check, `${where}.check`);
  if (code !== null) return { kind: "program", code };
  const accept = parseLine(task.accept, `${where}.accept`);
  parseTaskCheck(accept, `${where}.accept`);
  return { kind: "said", accept };
}

function parseProof(
  pitfall: Record<string, unknown>,
  where: string,
): Proof | null {
  const query = parseOptional(pitfall.experiment, `${where}.experiment`);
  if (query === null) return null;
  return {
    query: joinLines(query),
    shows: parseLine(pitfall.shows, `${where}.shows`),
  };
}

function parseTask(value: unknown, where: string): DraftTask {
  const task = parseObject(value, where);
  return {
    text: parseProse(task.text, `${where}.text`),
    check: parseCheck(task, where),
    solution: parseOptional(task.solution, `${where}.solution`),
    wrong: parseOptional(task.wrong, `${where}.wrong`),
  };
}

function parsePitfall(value: unknown, where: string): DraftPitfall {
  const pitfall = parseObject(value, where);
  return {
    belief: parseLine(pitfall.belief, `${where}.belief`),
    fact: parseLine(pitfall.fact, `${where}.fact`),
    proof: parseProof(pitfall, where),
  };
}

function parseStep(value: unknown, where: string): DraftStep {
  const step = parseObject(value, where);
  const { safety } = step;
  if (typeof safety !== "string")
    throw new Error(`${where}.safety: ожидалась строка`);
  return {
    title: parseLine(step.title, `${where}.title`),
    pages: parseLine(step.pages, `${where}.pages`),
    focus: parseLine(step.focus, `${where}.focus`),
    explanation: parseProse(step.explanation, `${where}.explanation`),
    question: parseLine(step.question, `${where}.question`),
    answer: parseLine(step.answer, `${where}.answer`),
    safety: joinLines(safety),
    practice: parseTask(step.practice, `${where}.practice`),
    pitfalls: parseList(step.pitfalls, `${where}.pitfalls`, parsePitfall),
  };
}

function parseQuestion(
  value: unknown,
  stepCount: number,
  where: string,
): DraftQuestion {
  const question = parseObject(value, where);
  const options = parseList(question.options, `${where}.options`, parseLine);
  return {
    text: parseLine(question.text, `${where}.text`),
    options,
    correct: parseOrdinal(question.correct, options.length, `${where}.correct`),
    step: parseOrdinal(question.step, stepCount, `${where}.step`),
  };
}

export function parseLessonDraft(value: unknown): LessonDraft {
  const lesson = parseObject(value, "урок");
  const steps = parseList(lesson.steps, "steps", parseStep);
  return {
    setup: parseOptional(lesson.setup, "setup"),
    goal: parseLine(lesson.goal, "goal"),
    context: parseProse(lesson.context, "context"),
    steps,
    questions: parseList(lesson.questions, "questions", (item, where) =>
      parseQuestion(item, steps.length, where),
    ),
    tasks: parseList(lesson.tasks, "tasks", parseTask),
  };
}

const formatPitfall = ({ belief, fact, proof }: DraftPitfall): string =>
  [
    `- Кажется: ${belief}`,
    `  На деле: ${fact}`,
    ...(proof === null
      ? []
      : [`  Опыт: ${proof.query}`, `  Видно: ${proof.shows}`]),
  ].join("\n");

const formatPractice = ({ text, check, solution, wrong }: DraftTask): string =>
  [
    check.kind === "said"
      ? `${text}\n${check.accept}`
      : `${text}\n\n${formatCode(check.code, "check")}`,
    ...(solution === null ? [] : [formatCode(solution, "solution")]),
    ...(wrong === null ? [] : [formatCode(wrong, "wrong")]),
  ].join("\n\n");

const formatStep = (step: DraftStep, index: number): string =>
  [
    `## Шаг ${index + 1}. ${step.title}`,
    `### Чтение\n\n${step.pages}\nНа что смотреть: ${step.focus}`,
    `### Объяснение\n\n${step.explanation}`,
    `### Вопрос\n\n${step.question}`,
    `### Ответ\n\n${step.answer}`,
    ...(step.safety === "" ? [] : [`### Безопасность\n\n${step.safety}`]),
    `### Практика\n\n${formatPractice(step.practice)}`,
    `### Подводные камни\n\n${step.pitfalls.map(formatPitfall).join("\n")}`,
  ].join("\n\n");

/** lesson.md в том же виде, в каком его пишут руками. */
export const formatLessonText = ({
  goal,
  context,
  steps,
}: LessonDraft): string =>
  `${[`Цель: ${goal.replace(/^Цель:\s*/i, "")}`, context, ...steps.map(formatStep)].join("\n\n")}\n`;

const formatTask = ({ text, check, solution, wrong }: DraftTask): object => ({
  text,
  ...(check.kind === "said" ? { accept: check.accept } : { check: check.code }),
  ...(solution === null ? {} : { solution }),
  ...(wrong === null ? {} : { wrong }),
});

/** test.json. */
export const formatLessonTest = ({ tasks, questions }: LessonDraft): string =>
  `${JSON.stringify({ tasks: tasks.map(formatTask), questions }, null, 2)}\n`;
