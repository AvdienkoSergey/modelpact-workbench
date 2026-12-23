/**
 * Сверяет счёт в ответе кодом: каждое равенство чисел «9·10^-7 / 0,01 = 0,09» считается заново.
 *
 * Зачем: check.ts ищет источник только у чисел с единицами предмета. В электронике нет ньютонов, и
 * сила Кулона, завышенная в 1000 раз, прошла без единого замечания (2026-12-23): ни пересчёта, ни
 * фоновой проверки. Равенство чисел проверяется в любой теме, без единиц, источников и модели.
 *
 * Как: формулы переводятся в обычный текст (latexToText), строка режется по «=» и «≈», у соседних
 * частей слева берётся хвост-выражение, справа — начало. Сомнение толкуется в пользу ответа: буквы,
 * незнакомая единица, непонятное начало — равенство пропускается. Ложное замечание дороже
 * пропуска: оно заставит модель портить верный ответ.
 */
import {
  evaluateTokens,
  expandSuperscripts,
  formatNumber,
  readTokens,
  type Token,
} from "../math/expression.js";
import { parseUnit, type Unit } from "../math/units.js";
import { latexToText } from "../ui/markdown.js";

/** Равенство ответа, которое не сходится. */
export interface ArithmeticError {
  /** Левая часть, как её прочитал код: «9·10^-7 / 0,01». */
  readonly expression: string;
  /** Что написано справа: «0,09 Н». */
  readonly written: string;
  /** Чему левая часть равна на самом деле. */
  readonly actual: number;
}

/** Число ответа с единицей при нём: «0,09 Н», «5,2°», «9·10^-5». */
export interface StatedNumber {
  readonly value: number;
  /** Половина последнего написанного знака: «5» — это от 4,5 до 5,5. */
  readonly rounding: number;
  readonly unit: Unit;
}

const TOLERANCE = 0.01;

/** Ответ обычным текстом: без блоков кода, выделения и LaTeX; степени — через «^». */
export function toPlainMath(answer: string): string {
  const withoutCode = answer.replace(/```[\s\S]*?```/g, "\n");
  const withoutMarks = withoutCode
    .replace(/(?<=\d)\*\*(?=\d)/g, "^")
    .replace(/\*\*|\$|`/g, "");
  const lines = withoutMarks.split("\n").map((line) => latexToText(line));
  return expandSuperscripts(lines.join("\n").replace(/\\/g, ""));
}

// ── Одна часть равенства ───────────────────────────────────────────────────

interface Side {
  readonly text: string;
  /** Значение; у записи с двумя чтениями — оба, первым — по порядку действий. */
  readonly values: readonly [number, ...number[]];
  readonly hasOperator: boolean;
}

type RightSide = Side & { readonly unit: Unit; readonly rounding: number };

const isUnknown = (token: Token): boolean => token.kind === "unknown";

function evaluateSide(text: string, tokens: readonly Token[]): Side | null {
  const first = tokens[0];
  const last = tokens.at(-1);
  if (first === undefined || last === undefined) return null;
  const result = evaluateTokens(tokens);
  if (result.kind === "invalid") return null;
  const values: Side["values"] =
    result.kind === "ambiguous"
      ? [result.readings[0].value, result.readings[1].value]
      : [result.value];
  const hasOperator = tokens.some(
    (t) => t.kind === "operator" || t.kind === "function",
  );
  const written = text.slice(first.start, last.end);
  return { text: written, values, hasOperator };
}

/** После этого выражение начинается заново: слово («получаем»), двоеточие, конец фразы, стрелка, «≥». */
const INTRODUCER = /^(?:[а-яё]{3,}|[:;,.→⇒•|≥≤<>])$/iu;

/** Числовое выражение в конце части: «Расчёт: 2·3» → 2·3; «k · 3» — не число, null. */
function readLeftSide(text: string): Side | null {
  const tokens = readTokens(text);
  const lastUnknown = tokens.findLastIndex(isUnknown);
  if (lastUnknown < 0) return evaluateSide(text, tokens);
  const before = tokens[lastUnknown]!;
  const introduces = before.kind === "unknown" && INTRODUCER.test(before.text);
  const tail = tokens.slice(lastUnknown + 1);
  // «x − 3·2»: хвост начинается со знака — слева осталась буква.
  if (!introduces || tail[0]?.kind === "operator") return null;
  return evaluateSide(text, tail);
}

const COMPOUND_UNIT = /^\s*[·⋅*/^×]/;
const TEXT_END = /^[.,;:!?…»)\]|]/;

/** Единица сразу после числа. Составная (Н·м²) — `unknown`. */
function readUnitAfter(text: string): Unit {
  const rest = text.trimStart();
  if (rest === "" || TEXT_END.test(rest)) return parseUnit("");
  const word = /^(?:°|%|[\p{L}]+)/u.exec(rest)?.[0];
  if (word === undefined) return { kind: "unknown" };
  const isCompound = COMPOUND_UNIT.test(rest.slice(word.length));
  return isCompound ? { kind: "unknown" } : parseUnit(word);
}

/** «0,09 (Н)», «5 (примерно)»: незакрытая скобка в конце — уже не выражение. */
function dropOpenParenthesis(tokens: readonly Token[]): readonly Token[] {
  const last = tokens.at(-1);
  return last?.kind === "open" && tokens.length > 1
    ? tokens.slice(0, -1)
    : tokens;
}

/** «°» — единица, а не часть выражения: «= 5,2°» сравнивается и как 5,2, и в радианах. */
function dropDegree(tokens: readonly Token[]): readonly Token[] {
  return tokens.at(-1)?.kind === "degree" ? tokens.slice(0, -1) : tokens;
}

/** Число без действий: «0,09» или «9·10^-5» — у него есть последний знак. */
const SINGLE_NUMBER =
  /^[-−–]?\s*\d[\d \u00a0\u202f]*(?:[.,](?<fraction>\d+))?(?:\s*[·⋅*×]\s*10\s*\^\s*\(?(?<exponent>[-−–+]?\d+)\)?)?$/u;

const toExponent = (written: string | undefined): number =>
  written === undefined ? 0 : Number(written.replace(/[−–]/, "-"));

function readRounding(text: string): number {
  const groups = SINGLE_NUMBER.exec(text)?.groups;
  if (groups === undefined) return 0;
  const decimals = groups.fraction?.length ?? 0;
  return 0.5 * 10 ** (toExponent(groups.exponent) - decimals);
}

/** Числовое выражение в начале части и единица за ним. */
function readRightSide(text: string): RightSide | null {
  const tokens = readTokens(text);
  const firstUnknown = tokens.findIndex(isUnknown);
  const head = firstUnknown < 0 ? tokens : tokens.slice(0, firstUnknown);
  const expression = dropDegree(dropOpenParenthesis(head));
  const side = evaluateSide(text, expression);
  if (side === null) return null;
  const unit = readUnitAfter(text.slice(expression.at(-1)!.end));
  return { ...side, unit, rounding: readRounding(side.text) };
}

// ── Сравнение ──────────────────────────────────────────────────────────────

const isNear = (actual: number, written: number, rounding: number): boolean =>
  Math.abs(actual - written) <=
  Math.max(Math.abs(actual) * TOLERANCE, rounding * 1.001);

/** Степени тысячи: сколько приставок могло потеряться в «5 / 10 = 500 мкА» (омы и килоомы). */
const THOUSANDS = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((n) => 1000 ** n);

/**
 * Во сколько раз правая часть может законно отличаться от левой из-за единицы: «0,03 = 30 мА»,
 * «arctg(0,092) = 5,3°». У единицы без приставки такого оправдания нет.
 */
function listUnitScales(unit: Unit): readonly number[] {
  if (unit.kind !== "known" || unit.factor === 1) return [1];
  const isPrefix = Number.isInteger(Math.log10(unit.factor) / 3);
  return isPrefix ? THOUSANDS : [1, unit.factor];
}

function compareSides(left: Side, right: RightSide): ArithmeticError | null {
  if (!left.hasOperator && !right.hasOperator) return null;
  if (right.unit.kind === "unknown") return null;
  const agrees = listUnitScales(right.unit).some((scale) =>
    left.values.some((actual) =>
      right.values.some((written) =>
        isNear(actual, written * scale, right.rounding * scale),
      ),
    ),
  );
  if (agrees) return null;
  return {
    expression: left.text,
    written: right.text,
    actual: left.values[0],
  };
}

const EQUALITY_SIGN = /[=≈≃]/;

function findErrorsInLine(line: string): ArithmeticError[] {
  const parts = line.split(EQUALITY_SIGN);
  const pairs = parts.slice(1).map((part, i) => ({
    left: readLeftSide(parts[i]!),
    right: readRightSide(part),
  }));
  return pairs.flatMap(({ left, right }) => {
    if (left === null || right === null) return [];
    const error = compareSides(left, right);
    return error === null ? [] : [error];
  });
}

const squeeze = (text: string): string => text.replace(/\s+/g, "");

/** Все равенства ответа, которые не сходятся. Равенство из вопроса — цитата человека, а не счёт модели. */
export function findArithmeticErrors(
  answer: string,
  question = "",
): ArithmeticError[] {
  const errors = toPlainMath(answer).split("\n").flatMap(findErrorsInLine);
  const asked = squeeze(toPlainMath(question));
  const own = errors.filter(
    (e) => !asked.includes(squeeze(`${e.expression}=${e.written}`)),
  );
  const isFirst = (error: ArithmeticError, i: number): boolean =>
    own.findIndex(
      (e) => e.expression === error.expression && e.written === error.written,
    ) === i;
  return own.filter(isFirst);
}

export const describeArithmeticError = (error: ArithmeticError): string =>
  `${error.expression} = ${formatNumber(error.actual)}, а не ${error.written}`;

// ── Числа ответа ───────────────────────────────────────────────────────────

const STATED_RE =
  /(?<![\p{L}\d.,^]|\^[-−–])[-−–]?\d[\d\u00a0\u202f]*(?: \d{3}(?!\d))*(?:[.,]\d+)?(?:(?:\s*[·⋅*×]\s*10)?\s*\^\s*\(?[-−–+]?\d+\)?)?/gu;
const LIST_MARKER = /^(\s*)\d+[.)](?=\s)/gm;

/** Все числа текста с единицами: по ним видно, назвал ли ответ нужную величину. */
export function readStatedNumbers(answer: string): StatedNumber[] {
  const text = toPlainMath(answer).replace(LIST_MARKER, "$1");
  return [...text.matchAll(STATED_RE)].flatMap((match) => {
    const result = evaluateTokens(readTokens(match[0]));
    if (result.kind !== "value") return [];
    const unit = readUnitAfter(text.slice(match.index + match[0].length));
    return [
      { value: result.value, rounding: readRounding(match[0].trim()), unit },
    ];
  });
}
