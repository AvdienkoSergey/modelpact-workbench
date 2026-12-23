/**
 * Когда проверять ответ без /review и что модель получает от этой проверки.
 *
 * Зачем: человек не знает, какие ответы опасны, и маленькая локальная модель тоже не отличит
 * (granite4:350m сказала «проверить» на все 12 тестовых ответов). Правила отличают: на 12 ответах
 * из прогонов «число с единицей или “железное” слово» верно выбрало 11 из 12. Правила лежат
 * в quality.ts, чтобы человек их подстраивал; каждый вердикт пишется в data/reviews.jsonl —
 * база для такой подстройки.
 *
 * Как: чистые функции для причин проверки, поправки к следующему ходу и записи в журнал;
 * `saveVerdict` — единственная запись. Сама проверка и печать — в repl.ts.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
  quantities,
  type Finding,
  type QuantityRules,
  type ToolRun,
} from "./check.js";
import { findUnbackedFileClaim } from "./claims.js";
import type { AutoReview } from "../quality/config.js";
import type { Checker, Issue, Review } from "./review.js";

export interface CheckedTurn {
  readonly question: string;
  readonly answer: string;
  readonly tools: readonly ToolRun[];
}

/** «Ты ошибся», «проверка нашла», «а точно?» — человек спорит, ответ под вопросом. */
const OBJECTION_RE =
  /ошиб|неправ|неверно|не так|проверка (нашла|говорит)|противореч|уверен\??|точно\?|не согласен|разве/iu;

const hasWord = (text: string, word: string): boolean =>
  text.toLocaleLowerCase("ru").includes(word.toLocaleLowerCase("ru"));

/** Почему этот ответ стоит проверить; пусто — не нужно. */
export function findReviewReasons(
  turn: CheckedTurn,
  findings: readonly Finding[],
  rules: AutoReview,
  quantityRules: QuantityRules,
): readonly string[] {
  const reasons: string[] = [];
  if (findings.some((f) => f.kind === "arithmetic"))
    reasons.push("ошибка в счёте");
  if (findings.some((f) => f.kind !== "arithmetic"))
    reasons.push("числа без источника");
  if (findUnbackedFileClaim(turn.answer, turn.tools) !== null)
    reasons.push("«записал» без инструмента");
  if (rules.objections && OBJECTION_RE.test(turn.question))
    reasons.push("человек возражает");
  if (rules.numbers && quantities(turn.answer, quantityRules).length > 0)
    reasons.push("числа с единицами");
  const word = rules.words.find((w) =>
    hasWord(`${turn.question}\n${turn.answer}`, w),
  );
  if (word !== undefined) reasons.push(`слово «${word}»`);
  return reasons;
}

/** Замечания проверки; вырезаются из конспекта, как и другие служебные вставки. */
export const CORRECTION_TAG = /\n*<поправка>[\s\S]*?<\/поправка>/g;

/**
 * Что модель получает со следующим вопросом: серьёзные замечания к её прошлому ответу.
 * Замер на gemma: одно возражение человека не заставляло её пересчитать.
 */
export function formatCorrection(issues: readonly Issue[]): string | null {
  const serious = issues.filter((i) => i.severity !== "minor");
  if (serious.length === 0) return null;
  const lines = serious.map(
    (i) =>
      `- «${i.claim}» — ${i.problem}${i.correct.trim() === "" ? "" : ` Верно: ${i.correct}`}`,
  );
  return (
    "<поправка>\nПроверка твоего прошлого ответа нашла ошибки. Учти их в этом ответе и, если вопрос о том же, прямо скажи, что было неверно:\n" +
    `${lines.join("\n")}\n</поправка>`
  );
}

const checkerName = (checker: Checker): string =>
  checker.kind === "cloud" ? checker.side : checker.model;

/** Одна строка data/reviews.jsonl. */
export function verdictRecord(
  turn: CheckedTurn,
  reasons: readonly string[],
  review: Review,
  at: string,
): string {
  return JSON.stringify({
    at,
    question: turn.question,
    answer: turn.answer,
    reasons,
    checker: checkerName(review.checker),
    costUsd: review.checker.kind === "cloud" ? review.checker.costUsd : 0,
    verdict: review.verdict,
    issues: review.issues,
  });
}

export async function saveVerdict(file: string, record: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${record}\n`, "utf8");
}
