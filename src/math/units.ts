/**
 * Единицы СИ и их приставки: во сколько раз «мА» меньше «А».
 *
 * Зачем: сверка счёта (chat/arithmetic.ts, chat/solution.ts) идёт по любой физике, а не только по
 * единицам предмета (chat/check.ts → QuantityRules): в электронике нет ньютонов, и ошибка в силе
 * Кулона прошла незамеченной. Здесь нужна только приставка, а не смысл величины.
 */

export type Unit =
  | { readonly kind: "none" }
  | { readonly kind: "known"; readonly base: string; readonly factor: number }
  /** Слово или составная единица (Н·м²/Кл²): о множителе ничего сказать нельзя. */
  | { readonly kind: "unknown" };

/** Русские и латинские написания → одно имя: «В» и «V» — одна единица; радианы и градусы — один угол. */
const BASES: Readonly<Record<string, string>> = {
  Н: "N",
  N: "N",
  дин: "dyn",
  дины: "dyn",
  дина: "dyn",
  Дж: "J",
  J: "J",
  эрг: "erg",
  Вт: "W",
  W: "W",
  В: "V",
  V: "V",
  А: "A",
  A: "A",
  Ом: "Ω",
  Ω: "Ω",
  Ф: "F",
  F: "F",
  Кл: "C",
  C: "C",
  Гц: "Hz",
  Hz: "Hz",
  Тл: "T",
  T: "T",
  Гн: "H",
  H: "H",
  Вб: "Wb",
  Wb: "Wb",
  Па: "Pa",
  Pa: "Pa",
  м: "m",
  m: "m",
  с: "s",
  s: "s",
  г: "g",
  g: "g",
  рад: "°",
  rad: "°",
};

const PREFIXES: Readonly<Record<string, number>> = {
  п: 1e-12,
  p: 1e-12,
  н: 1e-9,
  n: 1e-9,
  мк: 1e-6,
  µ: 1e-6,
  μ: 1e-6,
  u: 1e-6,
  м: 1e-3,
  m: 1e-3,
  с: 1e-2,
  c: 1e-2,
  к: 1e3,
  k: 1e3,
  М: 1e6,
  M: 1e6,
  Г: 1e9,
  G: 1e9,
};

const NO_UNIT: Unit = { kind: "none" };
const UNKNOWN_UNIT: Unit = { kind: "unknown" };

/** Не единицы: «в 100 раз», «= 5 и…». */
const NO_UNIT_WORDS = new Set(["", "раз", "раза", "и", "а", "то", "при"]);

const isDegreeWord = (word: string): boolean => /^(°|градус)/.test(word);

/** Угол: множитель такой единицы переводит её в радианы. */
export const isAngleUnit = (
  unit: Unit,
): unit is Extract<Unit, { readonly kind: "known" }> =>
  unit.kind === "known" && unit.base === "°";

/** Единица по её написанию рядом с числом. */
export function parseUnit(written: string): Unit {
  const word = written.trim();
  if (NO_UNIT_WORDS.has(word)) return NO_UNIT;
  if (isDegreeWord(word))
    return { kind: "known", base: "°", factor: Math.PI / 180 };
  if (word === "%") return { kind: "known", base: "%", factor: 0.01 };
  const base = Object.hasOwn(BASES, word) ? BASES[word] : undefined;
  if (base !== undefined) return { kind: "known", base, factor: 1 };
  return parsePrefixed(word) ?? UNKNOWN_UNIT;
}

function parsePrefixed(word: string): Unit | null {
  for (const [prefix, factor] of Object.entries(PREFIXES)) {
    const rest = word.slice(prefix.length);
    if (word.startsWith(prefix) && Object.hasOwn(BASES, rest))
      return { kind: "known", base: BASES[rest]!, factor };
  }
  return null;
}
