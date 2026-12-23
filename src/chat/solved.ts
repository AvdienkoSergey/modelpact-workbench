/**
 * Решение задачи, посчитанное кодом: данные, шаги и ответы, и сравнение их значений.
 *
 * Зачем: общие понятия для двух проверок — итога (chat/solution.ts) и формул (chat/formulas.ts).
 */
import { formatNumber, type Operand, type Scope } from "../math/expression.js";
import { toOperand, type CountedFormula } from "../math/formula.js";
import { parseUnit, type Unit } from "../math/units.js";
import { describeCalculation } from "../tools/calculate.js";
import type { StatedNumber } from "./arithmetic.js";

/** Откуда данное: из условия, постоянная (g, k) или следует из других данных условия. */
export type GivenOrigin = "task" | "constant" | "derived";

export interface GivenQuantity extends CountedFormula {
  readonly origin: GivenOrigin;
}

/** Формулы составил слой, значения посчитал код. */
export interface Solution {
  /** Каким законом решено, одной-двумя фразами. */
  readonly method: string;
  readonly given: readonly GivenQuantity[];
  readonly steps: readonly CountedFormula[];
  /** То, что спросили в задаче; хотя бы одна величина. */
  readonly answers: readonly [CountedFormula, ...CountedFormula[]];
}

// ── Сравнение значений ─────────────────────────────────────────────────────

/** Округление g и k: 9,8 или 10 м/с² дают разницу 2%. */
const VALUE_TOLERANCE = 0.03;
/** «Примерно 5°» вместо 5,24° — тот же ответ, а «0» вместо 0,4 — уже нет. */
const ROUNDED_TOLERANCE = 0.1;

export type Measured = Pick<StatedNumber, "value" | "rounding" | "unit">;

export const measure = (quantity: {
  readonly value: number;
  readonly unit: string;
}): Measured => ({
  value: quantity.value,
  rounding: 0,
  unit: parseUnit(quantity.unit),
});

const factorOf = (unit: Unit): number =>
  unit.kind === "known" ? unit.factor : 1;

const isDifferentKind = (a: Unit, b: Unit): boolean =>
  a.kind === "known" && b.kind === "known" && a.base !== b.base;

/** Одно ли это значение: в пределах 3% или написанного округления, с учётом приставок (30 мА и 0,03 А). */
export function isSameValue(expected: Measured, stated: Measured): boolean {
  if (isDifferentKind(expected.unit, stated.unit)) return false;
  const bothKnown =
    expected.unit.kind === "known" && stated.unit.kind === "known";
  const scale = bothKnown ? factorOf(stated.unit) / factorOf(expected.unit) : 1;
  const difference = Math.abs(expected.value - stated.value * scale);
  const size = Math.abs(expected.value);
  const rounding = Math.min(stated.rounding * scale, size * ROUNDED_TOLERANCE);
  return difference <= Math.max(size * VALUE_TOLERANCE, rounding);
}

// ── Другие данные ──────────────────────────────────────────────────────────

/** Данные, которые меняются вместе, и во сколько раз. */
export interface Variation {
  readonly given: readonly GivenQuantity[];
  readonly factor: number;
}

export const operandOf = (q: GivenQuantity): Operand =>
  toOperand(q.value, q.unit);

/** Буквы данных с их значениями; `variation` меняет часть из них. */
export function buildScope(
  solution: Solution,
  variation: Variation | null,
): Scope {
  const entries = solution.given.map((q): [string, Operand] => {
    const operand = operandOf(q);
    const isVaried = variation?.given.includes(q) === true;
    const factor = isVaried ? variation.factor : 1;
    return [q.symbol, { ...operand, value: operand.value * factor }];
  });
  return new Map(entries);
}

// ── Текст для человека ─────────────────────────────────────────────────────

/** В конспекте «*» — разметка Markdown, поэтому умножение пишется точкой. */
export const describeExpression = (expression: string): string =>
  expression.replaceAll("*", "·");

export const describeFormula = (q: CountedFormula): string => {
  const letter = q.symbol === "" ? "" : `${q.symbol} = `;
  const expression = describeExpression(q.expression);
  return `${q.name}: ${letter}${describeCalculation(expression, q.value, q.unit)}`;
};

export const describeAmount = (value: number, unit: string): string =>
  unit === "" ? formatNumber(value) : `${formatNumber(value)} ${unit}`;

export const describeValue = (q: CountedFormula): string =>
  `${q.name} = ${describeAmount(q.value, q.unit)}`;

/** Данное с буквой: по ней читаются формулы решения. */
export const describeGiven = (q: GivenQuantity): string =>
  `${q.symbol} = ${describeAmount(q.value, q.unit)}`;

export const describeVariation = ({ given, factor }: Variation): string =>
  given.map((q) => describeGiven({ ...q, value: q.value * factor })).join(", ");

// ── Чтение JSON слоя ───────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

export function parseRecord(answer: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(answer);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Записи списка; null — это не список. */
export const parseRecords = (
  items: unknown,
): readonly Record<string, unknown>[] | null =>
  Array.isArray(items) ? items.filter(isRecord) : null;

/** Буквы и цифры без разметки: слой передаёт LaTeX то с «\», то без. */
const flatten = (text: string): string =>
  text.replace(/\\[a-zA-Z]+/g, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Есть ли цитата в ответе: пересказ и выдумка слоя не считаются. */
export function isQuoted(quote: string, answer: string): boolean {
  const wanted = flatten(quote);
  return wanted !== "" && flatten(answer).includes(wanted);
}
