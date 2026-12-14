/**
 * Уточнённые типы интерфейса: числа и строки, которые уже проверены.
 *
 * Зачем — «разбирать, а не проверять»: значение такого типа можно получить только через парсер
 * или конструктор ниже, поэтому код, который его принимает, не проверяет его снова. `Count` — уже
 * «целое ≥ 0», а не «число, которое кто-то где-то однажды проверил».
 */
declare const brand: unique symbol;
export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type Result<T, E = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const fail = <E = string>(error: E): Result<never, E> => ({
  ok: false,
  error,
});

/** Целое ≥ 0: количество чего-то. */
export type Count = Brand<number, "Count">;
/** Целое ≥ 1: номер в списке, как его видит человек (`/open 3`). */
export type Ordinal = Brand<number, "Ordinal">;
/** Целое ≥ 1: ширина в колонках терминала. */
export type Columns = Brand<number, "Columns">;
/** Доля от 0 до 1 включительно. */
export type Ratio = Brand<number, "Ratio">;
/** id живого или прошлого процесса: целое > 0. */
export type Pid = Brand<number, "Pid">;
/** Одна строка текста: без переносов и управляющих символов, не пустая после trim. */
export type Label = Brand<string, "Label">;
/** Момент в ISO 8601, который `Date` точно разберёт. */
export type Instant = Brand<string, "Instant">;

const isInt = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n);

export const parseCount = (n: unknown): Result<Count> =>
  isInt(n) && n >= 0
    ? ok(n as Count)
    : fail(`ожидалось целое ≥ 0, а не ${JSON.stringify(n)}`);
export const parseOrdinal = (n: unknown): Result<Ordinal> =>
  isInt(n) && n >= 1
    ? ok(n as Ordinal)
    : fail(`ожидался номер ≥ 1, а не ${JSON.stringify(n)}`);
export const parseColumns = (n: unknown): Result<Columns> =>
  isInt(n) && n >= 1
    ? ok(n as Columns)
    : fail(`ожидалась ширина ≥ 1, а не ${JSON.stringify(n)}`);
export const parsePid = (n: unknown): Result<Pid> =>
  isInt(n) && n > 0
    ? ok(n as Pid)
    : fail(`ожидался pid > 0, а не ${JSON.stringify(n)}`);
export const parseInstant = (s: unknown): Result<Instant> =>
  typeof s === "string" && !Number.isNaN(Date.parse(s))
    ? ok(new Date(s).toISOString() as Instant)
    : fail(`ожидалась дата ISO, а не ${JSON.stringify(s)}`);

// Управляющие символы (в том числе ESC от цветов ANSI) в подписи сломали бы ширину строки.

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
export const parseLabel = (s: unknown): Result<Label> => {
  if (typeof s !== "string")
    return fail(`ожидалась строка, а не ${JSON.stringify(s)}`);
  const clean = s.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return clean === "" ? fail("пустая строка") : ok(clean as Label);
};

/**
 * Полные конструкторы для значений, верных по построению.
 * Длина массива — всегда Count; если ширины терминала нет, берётся запасное значение.
 */
export const countOf = (items: { readonly length: number }): Count =>
  items.length as Count;
export const clampCount = (n: number): Count =>
  Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)) as Count;
export const columnsOr = (n: number | undefined, fallback: number): Columns =>
  Math.max(1, Math.floor(n !== undefined && n > 0 ? n : fallback)) as Columns;
export const ratio = (part: number, whole: number): Ratio =>
  Math.min(1, Math.max(0, whole > 0 ? part / whole : 0)) as Ratio;
export const now = (): Instant => new Date().toISOString() as Instant;
/** Подпись из строки, которая может быть пустой: тогда берётся запасная. */
export const labelOr = (s: string, fallback: string): Label => {
  const parsed = parseLabel(s);
  return parsed.ok ? parsed.value : (fallback as Label);
};

export type NonEmptyArray<T> = readonly [T, ...T[]];
export const nonEmpty = <T>(items: readonly T[]): NonEmptyArray<T> | null =>
  items.length > 0 ? (items as NonEmptyArray<T>) : null;
