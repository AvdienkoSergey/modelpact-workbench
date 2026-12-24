/**
 * Урок, который написал Claude: форма ответа и запись в lesson.md и test.json.
 *
 * Зачем: разметку урока собирает код, а не модель. Иначе одна лишняя строка в разделе ломала бы урок,
 * и модель чинила бы запятые вместо смысла.
 *
 * Опытов и проверок программой здесь нет: такие уроки пишут там, где предмет умеет их выполнять.
 */
import { objectSchema } from "../tools/define.js";
import { parseList, parseObject, parseOrdinal, parseText } from "./json.js";
import { parseTaskCheck } from "./task-check.js";

interface DraftTask {
  readonly text: string;
  /** Строка урока: «Сверить: 3.3 ± 0.1 В» или «Оценить: …». */
  readonly accept: string;
}

interface DraftPitfall {
  readonly belief: string;
  readonly fact: string;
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
  readonly goal: string;
  readonly context: string;
  readonly steps: readonly DraftStep[];
  readonly questions: readonly DraftQuestion[];
  readonly tasks: readonly DraftTask[];
}

const TEXT = { type: "string" } as const;

const TASK_SCHEMA = objectSchema({
  properties: { text: TEXT, accept: TEXT },
  required: ["text", "accept"],
});

const PITFALL_SCHEMA = objectSchema({
  properties: { belief: TEXT, fact: TEXT },
  required: ["belief", "fact"],
});

const STEP_SCHEMA = objectSchema({
  properties: {
    title: TEXT,
    pages: TEXT,
    focus: TEXT,
    explanation: TEXT,
    question: TEXT,
    answer: TEXT,
    safety: TEXT,
    practice: TASK_SCHEMA,
    pitfalls: { type: "array", items: PITFALL_SCHEMA },
  },
  required: [
    "title",
    "pages",
    "focus",
    "explanation",
    "question",
    "answer",
    "safety",
    "practice",
    "pitfalls",
  ],
});

const QUESTION_SCHEMA = objectSchema({
  properties: {
    text: TEXT,
    options: { type: "array", items: TEXT },
    correct: { type: "integer" },
    step: { type: "integer" },
  },
  required: ["text", "options", "correct", "step"],
});

export const LESSON_SCHEMA = objectSchema({
  properties: {
    goal: TEXT,
    context: TEXT,
    steps: { type: "array", items: STEP_SCHEMA },
    questions: { type: "array", items: QUESTION_SCHEMA },
    tasks: { type: "array", items: TASK_SCHEMA },
  },
  required: ["goal", "context", "steps", "questions", "tasks"],
});

const joinLines = (text: string): string => text.trim().replace(/\s+/g, " ");

/** Разделы урока, где формат ждёт одну строку. */
const parseLine = (value: unknown, where: string): string =>
  joinLines(parseText(value, where));

/** Заголовки и строка из чёрточек внутри текста разрезали бы урок на лишние части. */
const parseProse = (value: unknown, where: string): string =>
  parseText(value, where)
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6} +(.+)$/gm, "**$1**")
    .trim();

function parseTask(value: unknown, where: string): DraftTask {
  const task = parseObject(value, where);
  const accept = parseLine(task.accept, `${where}.accept`);
  parseTaskCheck(accept, `${where}.accept`);
  return { text: parseProse(task.text, `${where}.text`), accept };
}

function parsePitfall(value: unknown, where: string): DraftPitfall {
  const pitfall = parseObject(value, where);
  return {
    belief: parseLine(pitfall.belief, `${where}.belief`),
    fact: parseLine(pitfall.fact, `${where}.fact`),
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
    goal: parseLine(lesson.goal, "goal"),
    context: parseProse(lesson.context, "context"),
    steps,
    questions: parseList(lesson.questions, "questions", (item, where) =>
      parseQuestion(item, steps.length, where),
    ),
    tasks: parseList(lesson.tasks, "tasks", parseTask),
  };
}

const formatPitfall = ({ belief, fact }: DraftPitfall): string =>
  `- Кажется: ${belief}\n  На деле: ${fact}`;

const formatStep = (step: DraftStep, index: number): string =>
  [
    `## Шаг ${index + 1}. ${step.title}`,
    `### Чтение\n\n${step.pages}\nНа что смотреть: ${step.focus}`,
    `### Объяснение\n\n${step.explanation}`,
    `### Вопрос\n\n${step.question}`,
    `### Ответ\n\n${step.answer}`,
    ...(step.safety === "" ? [] : [`### Безопасность\n\n${step.safety}`]),
    `### Практика\n\n${step.practice.text}\n${step.practice.accept}`,
    `### Подводные камни\n\n${step.pitfalls.map(formatPitfall).join("\n")}`,
  ].join("\n\n");

/** lesson.md в том же виде, в каком его пишут руками. */
export const formatLessonText = ({
  goal,
  context,
  steps,
}: LessonDraft): string =>
  `${[`Цель: ${goal.replace(/^Цель:\s*/i, "")}`, context, ...steps.map(formatStep)].join("\n\n")}\n`;

/** test.json. */
export const formatLessonTest = ({ tasks, questions }: LessonDraft): string =>
  `${JSON.stringify({ tasks, questions }, null, 2)}\n`;
