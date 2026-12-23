/**
 * Проверяет выводы ответа словами: «сила больше веса», «втрое больше заряд — втрое больше угол».
 *
 * Зачем: формулы, счёт и итог могут быть верны, а вывод под ними — нет, и запоминает человек
 * именно вывод (2026-12-23: сила «преодолела вес», который был в 11 раз больше неё).
 *
 * Как: тот же принцип, что у формул, — модель переводит, судит код. Слой записывает вывод
 * отношением двух выражений, при тех же данных или при изменённых, и не решает, верен ли он.
 * Код считает обе стороны по формулам ответа. Что отношением величин не записать (названия,
 * определения), сюда не попадает.
 */
import {
  evaluateExpression,
  formatNumber,
  type Scope,
} from "../math/expression.js";
import {
  countFormulas,
  evaluateInUnit,
  type Formula,
} from "../math/formula.js";
import {
  buildScope,
  describeExpression,
  describeVariation,
  isQuoted,
  textOf,
  type Solution,
  type Variation,
} from "./solved.js";

const RELATIONS = ["больше", "меньше", "равно"] as const;
type Relation = (typeof RELATIONS)[number];

/** Данные, которые вывод меняет: «если увеличить массу вдвое». */
interface ChangeOfGiven {
  readonly symbols: readonly string[];
  /** Во сколько раз, выражением. */
  readonly factor: string;
}

export interface Conclusion {
  /** Дословный кусок ответа. */
  readonly quote: string;
  /** null — вывод о данных задачи: `left` сравнивается с `right`. Иначе `right` — во сколько раз изменится `left`. */
  readonly change: ChangeOfGiven | null;
  readonly left: string;
  readonly relation: Relation | null;
  readonly right: string;
}

export interface WrongConclusion {
  readonly quote: string;
  /** Что выходит на самом деле. */
  readonly actual: string;
}

// ── Запрос слою ────────────────────────────────────────────────────────────

const TEXT = { type: "string" };

export const CONCLUSION_SHAPE = {
  type: "array",
  items: {
    type: "object",
    properties: {
      quote: TEXT,
      changed: TEXT,
      factor: TEXT,
      left: TEXT,
      relation: { type: "string", enum: [...RELATIONS] },
      right: TEXT,
    },
    required: ["quote", "changed", "factor", "left", "relation", "right"],
  },
};

export const CONCLUSION_RULES: readonly string[] = [
  "conclusions — выводы решения СЛОВАМИ о величинах: какая больше и что станет с одной, если изменить другую. Верен ли вывод, не решай; неверный запиши неверным. Вопросы ученику, определения и то, что буквами не записать, пропусти. Нет выводов — пустой список.",
  "quote — дословная фраза вывода. left и right — выражения из букв данных и букв symbol; relation — как left относится к right по словам решения.",
  "Вывод о данных задачи («A перевешивает B»): changed и factor пустые, left — A, right — B.",
  "Вывод об изменении («если x увеличить в 3 раза, y вырастет в 9 раз»): changed — x (несколько букв через запятую), factor — 3, left — y, right — во сколько раз изменится y: 9. «Просто вырастет» — relation «больше», right 1; «просто уменьшится» — «меньше», right 1; «пропорционально» — «равно», right как factor. Число раз не названо — factor 2 для «увеличить» и 0.5 для «уменьшить».",
];

// ── Разбор ─────────────────────────────────────────────────────────────────

function parseChange(item: Record<string, unknown>): ChangeOfGiven | null {
  const symbols = textOf(item.changed)
    .split(/[,;\s]+/)
    .filter((symbol) => symbol !== "");
  return symbols.length === 0 ? null : { symbols, factor: textOf(item.factor) };
}

export const parseConclusion = (item: Record<string, unknown>): Conclusion => ({
  quote: textOf(item.quote),
  change: parseChange(item),
  left: textOf(item.left),
  relation: RELATIONS.find((r) => r === item.relation) ?? null,
  right: textOf(item.right),
});

// ── Сверка ─────────────────────────────────────────────────────────────────

/** Слова грубее чисел: «в 4 раза» говорят и про 3,8. */
const EQUAL_TOLERANCE = 0.15;
/** Величины, почти равные, словами называют и так и так. */
const ORDER_TOLERANCE = 0.03;

function holds(left: number, relation: Relation, right: number): boolean {
  const size = Math.max(Math.abs(left), Math.abs(right));
  const margin = size * ORDER_TOLERANCE;
  if (relation === "больше") return left > right - margin;
  if (relation === "меньше") return left < right + margin;
  return Math.abs(left - right) <= size * EQUAL_TOLERANCE;
}

const evaluateIn = (expression: string, scope: Scope): number | null => {
  const result = evaluateInUnit(expression, "", scope);
  return result.kind === "value" ? result.value : null;
};

/** Значение выражения для человека: угол — в градусах. */
function describeSide(expression: string, scope: Scope): string {
  const result = evaluateInUnit(expression, "", scope);
  const isAngle = result.kind === "value" && result.angle === 1;
  const shown = isAngle ? evaluateInUnit(expression, "°", scope) : result;
  const value = shown.kind === "value" ? formatNumber(shown.value) : "?";
  return `${describeExpression(expression)} = ${value}${isAngle ? "°" : ""}`;
}

/** Буквы данных и результатов формул; null — при таких данных формулы не считаются. */
function countScope(
  formulas: readonly Formula[],
  solution: Solution,
  variation: Variation | null,
): Scope | null {
  const counted = countFormulas(formulas, buildScope(solution, variation));
  return counted.kind === "counted" ? counted.scope : null;
}

/** Какие данные меняет вывод; null — таких букв в условии нет или множитель не читается. */
function readVariation(
  change: ChangeOfGiven,
  solution: Solution,
): Variation | null {
  const given = solution.given.filter((q) => change.symbols.includes(q.symbol));
  const factor = evaluateExpression(change.factor);
  const isKnown = given.length === change.symbols.length;
  if (!isKnown || factor.kind !== "value" || factor.value <= 0) return null;
  return { given, factor: factor.value };
}

/** Вывод о данных задачи: сравнить две величины. Не сходится — что на самом деле. */
function checkComparison(
  { left, right }: Conclusion,
  relation: Relation,
  scope: Scope,
): string | null {
  const a = evaluateIn(left, scope);
  const b = evaluateIn(right, scope);
  if (a === null || b === null || holds(a, relation, b)) return null;
  return `на самом деле ${describeSide(left, scope)}, ${describeSide(right, scope)}`;
}

/** Вывод об изменении: во сколько раз `left` меняется при других данных. */
function checkChange(
  { left, right }: Conclusion,
  relation: Relation,
  before: Scope,
  after: Scope,
  variation: Variation,
): string | null {
  const old = evaluateIn(left, before);
  const changed = evaluateIn(left, after);
  const expected = evaluateIn(right, before);
  if (old === null || old === 0 || changed === null || expected === null)
    return null;
  const ratio = changed / old;
  if (holds(ratio, relation, expected)) return null;
  return `при ${describeVariation(variation)} ${describeExpression(left)} умножается на ${formatNumber(ratio)}`;
}

/** Что не так с выводом; null — верен, или проверить его нельзя. */
function checkConclusion(
  conclusion: Conclusion,
  formulas: readonly Formula[],
  solution: Solution,
): string | null {
  const { change, relation } = conclusion;
  const before = countScope(formulas, solution, null);
  if (before === null || relation === null) return null;
  if (change === null) return checkComparison(conclusion, relation, before);
  const variation = readVariation(change, solution);
  if (variation === null) return null;
  const after = countScope(formulas, solution, variation);
  return after === null
    ? null
    : checkChange(conclusion, relation, before, after, variation);
}

/** Выводы, которые не следуют из формул; `formulas` — формулы ответа, уже сверенные с верными. */
export function findWrongConclusions(
  conclusions: readonly Conclusion[],
  formulas: readonly Formula[],
  solution: Solution,
  answer: string,
): WrongConclusion[] {
  return conclusions.flatMap((conclusion): WrongConclusion[] => {
    const { quote } = conclusion;
    if (!isQuoted(quote, answer)) return [];
    const actual = checkConclusion(conclusion, formulas, solution);
    return actual === null ? [] : [{ quote, actual }];
  });
}

export const describeWrongConclusion = (wrong: WrongConclusion): string =>
  `вывод «${wrong.quote}» неверен: ${wrong.actual}`;
