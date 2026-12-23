/**
 * Сверяет формулы ответа с формулами независимого решения: верен ли метод, а не только итог.
 *
 * Зачем: неверная формула иногда даёт почти верное число — sin вместо tg при малом угле, сумма
 * вместо произведения у чисел 2 и 2. Сверка одного итога подтверждала такое решение (2026-12-23).
 *
 * Как: слой только переписывает формулы ответа буквами условия и на каждую даёт дословную цитату;
 * верного решения он в запросе не видит и судить не должен. Судит код: считает обе цепочки при
 * других данных (одна величина в 10 раз меньше, вдвое больше…). Одинаковые формулы сходятся
 * всегда, разные — расходятся. Так же код сверяет каждый промежуточный результат: число ответа
 * должно следовать из его же формулы. О предмете задачи этот файл не знает ничего.
 *
 * Сомнение — не ошибка: не нашлась цитата, формула не прочитана — исход `unread`.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import { FUNCTION_HELP, type Operand, type Scope } from "../math/expression.js";
import {
  countFormulas,
  findLetters,
  findLiterals,
  toOperand,
  type CountedFormula,
  type Formula,
} from "../math/formula.js";
import { readStatedNumbers } from "./arithmetic.js";
import type { LayerRequest } from "./layers.js";
import {
  describeAmount,
  describeGiven,
  isSameValue,
  measure,
  parseRecord,
  parseRecords,
  textOf,
  type GivenQuantity,
  type Solution,
} from "./solved.js";

/** Формула ответа, переписанная буквами условия. */
export interface ReadFormula extends Formula {
  /** Дословный кусок ответа с этой формулой. */
  readonly quote: string;
  /** Буква величины, которую спросили в задаче; пусто — промежуточный шаг. */
  readonly asked: string;
  /** Результат, который назван в ответе; пусто — не назван. */
  readonly stated: string;
}

export interface Reading {
  readonly formulas: readonly ReadFormula[];
  /** Где ответ прямо говорит, что формула приближённая; null — не говорит. */
  readonly approximation: string | null;
}

export type FormulaIssue =
  /** При других данных формула ответа даёт не то, что верная. */
  | {
      readonly kind: "wrong-formula";
      readonly quote: string;
      readonly name: string;
      /** При чём разошлись: «q = 2·10^-8 Кл»; null — уже на данных задачи. */
      readonly condition: string | null;
      readonly actual: string;
      readonly expected: string;
    }
  /** Число ответа не следует из его же формулы. */
  | {
      readonly kind: "wrong-count";
      readonly quote: string;
      readonly name: string;
      readonly stated: string;
      readonly actual: string;
    };

export type FormulaReview =
  | { readonly kind: "same" }
  | {
      readonly kind: "approximate";
      readonly quote: string;
      readonly issues: readonly FormulaIssue[];
    }
  | {
      readonly kind: "different";
      readonly issues: readonly [FormulaIssue, ...FormulaIssue[]];
    }
  | { readonly kind: "unread"; readonly reason: string };

// ── Запрос слою ────────────────────────────────────────────────────────────

const TEXT = { type: "string" };

const READING_SCHEMA: JsonSchema = (() => {
  const schema = jsonSchema({
    type: "object",
    properties: {
      formulas: {
        type: "array",
        items: {
          type: "object",
          properties: {
            symbol: TEXT,
            name: TEXT,
            quote: TEXT,
            expression: TEXT,
            unit: TEXT,
            stated: TEXT,
            asked: TEXT,
          },
          required: [
            "symbol",
            "name",
            "quote",
            "expression",
            "unit",
            "stated",
            "asked",
          ],
        },
      },
      approximation: TEXT,
    },
    required: ["formulas", "approximation"],
  });
  if (schema === null) throw new Error("схема чтения формул не собралась");
  return schema;
})();

const READER_SYSTEM = [
  "Ты переписываешь формулы из чужого решения так, чтобы их посчитала программа. Отвечай строго по схеме.",
  "Не проверяй и не исправляй: если формула в решении неверна, перепиши её неверной.",
  "formulas — формулы решения по порядку, от данных до ответа. Каждую выпиши так, как она выражает искомую величину: из записи «A = B·x» для x получается A/B.",
  "expression — числовое выражение из букв ДАННЫХ и букв symbol формул выше. Данные бери буквой, а не числом, даже если в решении они округлены иначе; числом пиши только множители самой формулы и перевод единиц. " +
    `Можно: + - * / ^, скобки, ${FUNCTION_HELP}. Знак умножения пиши всегда. Буквы углов уже в радианах: sin(a), а не sin(rad(a)).`,
  "symbol — короткая буква результата, не занятая данными. unit — единица, в которой получается выражение.",
  "quote — ДОСЛОВНЫЙ кусок решения с этой формулой. Нет такого куска — не выдумывай формулу и не включай её.",
  "stated — число с единицей, которое решение называет результатом этой формулы, дословно; не названо — пусто.",
  "asked — буква величины из списка СПРОСИЛИ, если формула даёт её; иначе пусто.",
  "approximation — дословная фраза, где решение само предупреждает, что взяло приближённую формулу вместо точной; вопрос ученику и округление чисел не считаются. Нет такой фразы — пусто.",
].join("\n");

const MAX_ANSWER_CHARS = 6_000;

const describeGivenForReader = (q: GivenQuantity): string =>
  `- ${describeGiven(q)} — ${q.name}`;

/** Формул независимого решения в запросе нет: увидев их, слой «прочёл» бы в ответе верные. */
function buildReadingPrompt(answer: string, solution: Solution): string {
  const given = solution.given.map(describeGivenForReader).join("\n");
  const asked = solution.answers
    .map((q) => `- ${q.symbol}: ${q.name}, ${q.unit}`)
    .join("\n");
  return `ДАННЫЕ:\n${given}\n\nСПРОСИЛИ:\n${asked}\n\nРЕШЕНИЕ:\n${answer.slice(0, MAX_ANSWER_CHARS)}`;
}

export const buildReadingRequest = (
  answer: string,
  solution: Solution,
): LayerRequest => ({
  system: READER_SYSTEM,
  prompt: buildReadingPrompt(answer, solution),
  schema: READING_SCHEMA,
  accept: (text) => parseReading(text) !== null,
});

// ── Разбор ответа слоя ─────────────────────────────────────────────────────

const parseFormula = (item: Record<string, unknown>): ReadFormula => ({
  symbol: textOf(item.symbol),
  name: textOf(item.name),
  expression: textOf(item.expression),
  unit: textOf(item.unit),
  quote: textOf(item.quote),
  asked: textOf(item.asked),
  stated: textOf(item.stated),
});

/** null — ответ не по схеме. */
export function parseReading(text: string): Reading | null {
  const record = parseRecord(text);
  const items = parseRecords(record?.formulas);
  if (record === null || items === null) return null;
  const approximation = textOf(record.approximation);
  return {
    formulas: items.map(parseFormula),
    approximation: approximation === "" ? null : approximation,
  };
}

/** Буквы и цифры без разметки: слой передаёт LaTeX то с «\», то без. */
const flatten = (text: string): string =>
  text.replace(/\\[a-zA-Z]+/g, "").replace(/[^\p{L}\p{N}]/gu, "");

function isQuoted(quote: string, answer: string): boolean {
  const wanted = flatten(quote);
  return wanted !== "" && flatten(answer).includes(wanted);
}

// ── Счёт внутри ответа ─────────────────────────────────────────────────────

/** Числа ответа, которые не следуют из его же формул. */
function findWrongCounts(
  formulas: readonly ReadFormula[],
  counted: readonly CountedFormula[],
  answer: string,
): FormulaIssue[] {
  return formulas.flatMap((formula, i): FormulaIssue[] => {
    const own = counted[i]!;
    const [stated] = readStatedNumbers(formula.stated);
    if (stated === undefined || !isQuoted(formula.stated, answer)) return [];
    if (isSameValue(measure(own), stated)) return [];
    const { quote, name } = formula;
    const actual = describeAmount(own.value, own.unit);
    return [
      { kind: "wrong-count", quote, name, stated: formula.stated, actual },
    ];
  });
}

// ── Сравнение формул при других данных ─────────────────────────────────────

/** Данные, которые меняются вместе, и во сколько раз. */
interface Variation {
  readonly given: readonly GivenQuantity[];
  readonly factor: number;
}

const FACTORS = [0.1, 0.5, 2, 3, 10];
const RIGHT_ANGLE = Math.PI / 2;

const operandOf = (q: GivenQuantity): Operand => toOperand(q.value, q.unit);

const isSameOperand = (a: Operand, b: Operand): boolean =>
  a.angle === b.angle &&
  Math.abs(a.value - b.value) <= Math.abs(a.value) * 1e-9;

/**
 * Равные величины меняются вместе: при двух одинаковых зарядах в ответе законно стоит q², и по
 * отдельности q1 и q2 «разошлись» бы.
 */
function groupEqualGiven(given: readonly GivenQuantity[]): GivenQuantity[][] {
  const groups: GivenQuantity[][] = [];
  for (const quantity of given) {
    const twin = groups.find((g) =>
      isSameOperand(operandOf(g[0]!), operandOf(quantity)),
    );
    if (twin === undefined) groups.push([quantity]);
    else twin.push(quantity);
  }
  return groups;
}

/** Острый угол остаётся острым: дальше 90° тождества вроде sin = √(1 − cos²) теряют знак. */
const isAllowed = ({ given, factor }: Variation): boolean =>
  given.map(operandOf).every(({ value, angle }) => {
    const isAcute = angle === 1 && Math.abs(value) <= RIGHT_ANGLE;
    return !isAcute || Math.abs(value * factor) <= RIGHT_ANGLE;
  });

const listVariations = (given: readonly GivenQuantity[]): Variation[] =>
  FACTORS.map((factor) => ({ given, factor })).filter(isAllowed);

function buildScope(solution: Solution, variation: Variation | null): Scope {
  const entries = solution.given.map((q): [string, Operand] => {
    const operand = operandOf(q);
    const isVaried = variation?.given.includes(q) === true;
    const factor = isVaried ? variation.factor : 1;
    return [q.symbol, { ...operand, value: operand.value * factor }];
  });
  return new Map(entries);
}

const listSolutionFormulas = (solution: Solution): readonly Formula[] => [
  ...solution.steps,
  ...solution.answers,
];

/**
 * Можно ли менять эти данные: обе цепочки должны знать их буквой. Подставленное числом от буквы
 * не зависит, и сравнение нашло бы ложную разницу. Если же в ответе нет ни буквы, ни числа, которое
 * могло её заменить, — ответ эту величину забыл, и сравнивать нужно.
 */
function isComparable(
  group: readonly GivenQuantity[],
  solution: Solution,
  formulas: readonly ReadFormula[],
): boolean {
  const usesLetter = (chain: readonly Formula[]): boolean => {
    const letters = findLetters(chain);
    return group.some((q) => letters.has(q.symbol));
  };
  const right = listSolutionFormulas(solution);
  if (!usesLetter(right)) return false;
  if (usesLetter(formulas)) return true;

  const values = group.map((q) => q.value);
  const expected = findLiterals(right);
  const mayReplaceLetter = (literal: number): boolean =>
    values.includes(literal) || !expected.includes(literal);
  return !findLiterals(formulas).some(mayReplaceLetter);
}

type Comparison =
  | { readonly kind: "same" }
  | { readonly kind: "different"; readonly issue: FormulaIssue }
  /** При таких данных одна из цепочек не считается: сравнивать нечего. */
  | { readonly kind: "undefined" };

const describeVariation = ({ given, factor }: Variation): string =>
  given.map((q) => describeGiven({ ...q, value: q.value * factor })).join(", ");

/** Разность двух почти равных чисел — ноль с точностью до счёта. */
const isBothZero = (a: number, b: number, scale: number): boolean =>
  Math.max(Math.abs(a), Math.abs(b)) <= Math.abs(scale) * 1e-9;

function compareAt(
  solution: Solution,
  formulas: readonly ReadFormula[],
  variation: Variation | null,
): Comparison {
  const scope = buildScope(solution, variation);
  const right = countFormulas(listSolutionFormulas(solution), scope);
  const own = countFormulas(formulas, scope);
  if (right.kind === "invalid" || own.kind === "invalid")
    return { kind: "undefined" };

  const expected = right.formulas.slice(solution.steps.length);
  for (const [i, answer] of expected.entries()) {
    const at = formulas.findLastIndex((f) => f.asked === answer.symbol);
    const actual = own.formulas[at]!;
    const isSame =
      isSameValue(measure(answer), measure(actual)) ||
      isBothZero(answer.value, actual.value, solution.answers[i]!.value);
    if (isSame) continue;
    const issue: FormulaIssue = {
      kind: "wrong-formula",
      quote: formulas[at]!.quote,
      name: answer.name,
      condition: variation === null ? null : describeVariation(variation),
      actual: describeAmount(actual.value, actual.unit),
      expected: describeAmount(answer.value, answer.unit),
    };
    return { kind: "different", issue };
  }
  return { kind: "same" };
}

/** Первое расхождение формул; `undefined` — сравнить не удалось ни при одних данных. */
function compareFormulas(
  solution: Solution,
  formulas: readonly ReadFormula[],
): Comparison {
  const base = compareAt(solution, formulas, null);
  if (base.kind !== "same") return base;
  const fromTask = solution.given.filter((q) => q.origin === "task");
  const groups = groupEqualGiven(fromTask).filter((group) =>
    isComparable(group, solution, formulas),
  );
  const compared = groups
    .flatMap(listVariations)
    .map((variation) => compareAt(solution, formulas, variation));
  const different = compared.find((c) => c.kind === "different");
  const same = compared.find((c) => c.kind === "same");
  return different ?? same ?? { kind: "undefined" };
}

// ── Итог ───────────────────────────────────────────────────────────────────

const unread = (reason: string): FormulaReview => ({ kind: "unread", reason });

/** Верны ли формулы ответа; `reading` — как их переписал слой. */
export function reviewFormulas(
  reading: Reading,
  solution: Solution,
  answer: string,
): FormulaReview {
  const { approximation } = reading;
  // «r = 10 см = 0,1 м» — перевод данного, а не формула: r при сравнении меняется само.
  const isGiven = (f: ReadFormula): boolean =>
    f.asked === "" && solution.given.some((q) => q.symbol === f.symbol);
  const formulas = reading.formulas.filter((f) => !isGiven(f));
  if (solution.given.some((q) => q.origin === "derived"))
    return unread("данные условия зависят друг от друга");
  const lost = formulas.find((f) => !isQuoted(f.quote, answer));
  if (lost !== undefined) return unread(`в ответе нет строки «${lost.quote}»`);
  const missing = solution.answers.find(
    (q) => q.symbol === "" || !formulas.some((f) => f.asked === q.symbol),
  );
  if (missing !== undefined)
    return unread(`в ответе нет формулы для «${missing.name}»`);
  const counted = countFormulas(formulas, buildScope(solution, null));
  if (counted.kind === "invalid") return unread(counted.reason);

  const compared = compareFormulas(solution, formulas);
  if (compared.kind === "undefined")
    return unread("формулы не удалось посчитать при других данных");
  const wrong = compared.kind === "different" ? [compared.issue] : [];
  const miscounts = findWrongCounts(formulas, counted.formulas, answer);
  const [first, ...rest] = [...wrong, ...miscounts];
  if (first === undefined) return { kind: "same" };
  const isAllowedApproximation =
    miscounts.length === 0 &&
    approximation !== null &&
    isQuoted(approximation, answer);
  return isAllowedApproximation
    ? { kind: "approximate", quote: approximation, issues: wrong }
    : { kind: "different", issues: [first, ...rest] };
}

export function describeFormulaIssue(issue: FormulaIssue): string {
  if (issue.kind === "wrong-count")
    return `«${issue.quote}» (${issue.name}): по этой формуле выходит ${issue.actual}, а не ${issue.stated}`;
  const condition =
    issue.condition === null ? "на данных задачи" : `при ${issue.condition}`;
  return `формула «${issue.quote}» неверна: ${condition} ${issue.name} по ней ${issue.actual}, а по верной ${issue.expected}`;
}
