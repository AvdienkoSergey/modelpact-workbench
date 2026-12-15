/**
 * Задания `wb bench` и как судить ответ на них.
 *
 * Зачем: замер должен идти на тех же заданиях, что `wb doctor --models`, но через настоящий чат:
 * с его инструкцией, инструментами, поиском по библиотеке и проверками. Тогда «до» и «после»
 * любой правки харнеса сравниваются на одном наборе.
 *
 * Как: задания берутся из эталонов предмета (ModelCheckSet). Здесь только чистые функции:
 * список заданий и вердикт по фактам хода.
 */
import {
  checkAnswer,
  isNumberFinding,
  type QuantityRules,
  type TurnFacts,
} from "../chat/check.js";
import type {
  KnowledgeQuestion,
  ModelCheckSet,
  ToolTask,
} from "../model-check/cases.js";
import { isAnswerRight } from "../model-check/probe.js";

export type BenchCase =
  | { readonly kind: "calc"; readonly id: string; readonly task: ToolTask }
  | {
      readonly kind: "question";
      readonly id: string;
      readonly question: KnowledgeQuestion;
    };

export const caseText = (benchCase: BenchCase): string =>
  benchCase.kind === "calc"
    ? benchCase.task.question
    : benchCase.question.question;

export function listBenchCases(set: ModelCheckSet): BenchCase[] {
  const calcs = set.toolTasks.map((task): BenchCase => ({
    kind: "calc",
    id: task.tool,
    task,
  }));
  const questions = set.questions.map((question): BenchCase => ({
    kind: "question",
    id: question.topic,
    question,
  }));
  return [...calcs, ...questions];
}

/** Что показал ответ на задание. `calculator` — только у задачи на расчёт. */
export type CaseVerdict =
  | {
      readonly kind: "calc";
      readonly right: boolean;
      readonly calculator: "called" | "skipped";
      /** Числа без источника, как они написаны в ответе. */
      readonly unsourced: readonly string[];
      /** Ответ кончается предложением помочь ещё («Хочешь…?»). */
      readonly tail: boolean;
    }
  | {
      readonly kind: "question";
      readonly right: boolean;
      readonly unsourced: readonly string[];
      readonly tail: boolean;
    };

/** Слова предложения помощи; проверочный вопрос «Понимаешь, почему…?» (правило «учёба») — не хвост. */
const OFFER_WORDS =
  /(^|[^\p{L}])(хочешь|хотите|могу|давай|давайте|помочь|подсказать)([^\p{L}]|$)/iu;

/** Последний абзац ответа — вопрос с предложением помощи: «Хочешь, посчитаю для своих номиналов?». */
export function hasOfferTail(answer: string): boolean {
  const paragraphs = answer
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const last = paragraphs.at(-1) ?? "";
  return last.endsWith("?") && OFFER_WORDS.test(last);
}

/** Числа без источника в ответе, как написаны («4,7 кОм»): по ним видно, что модель берёт из головы. */
const findUnsourced = (facts: TurnFacts, rules: QuantityRules): string[] =>
  checkAnswer(facts, rules)
    .filter(isNumberFinding)
    .map((finding) => finding.raw);

export function judgeCase(
  benchCase: BenchCase,
  facts: TurnFacts,
  rules: QuantityRules,
): CaseVerdict {
  const unsourced = findUnsourced(facts, rules);
  const tail = hasOfferTail(facts.answer);
  if (benchCase.kind === "question")
    return {
      kind: "question",
      right: isAnswerRight(benchCase.question, facts.answer),
      unsourced,
      tail,
    };
  const called = facts.tools.some((run) => run.name === benchCase.task.tool);
  return {
    kind: "calc",
    right: benchCase.task.answer.test(facts.answer),
    calculator: called ? "called" : "skipped",
    unsourced,
    tail,
  };
}
