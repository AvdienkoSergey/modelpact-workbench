/**
 * Маленькие декодеры: из `unknown` (JSON с диска) в точный тип или в ошибку с путём к полю
 * (`notes.items[2].turns: ожидалось целое ≥ 0`).
 *
 * Зачем: файл на диске может быть битым или написанным руками. Без `as`: что не разобрано, то не
 * принято, и ошибка говорит, какое поле не так.
 */
import { fail, ok, type Result } from "./refine.js";

export type Decoder<T> = (input: unknown, path: string) => Result<T>;

const at = (path: string, error: string): Result<never> =>
  fail(path === "" ? error : `${path}: ${error}`);

export const refined =
  <T>(parse: (input: unknown) => Result<T>): Decoder<T> =>
  (input, path) => {
    const result = parse(input);
    return result.ok ? result : at(path, result.error);
  };

export const boolean: Decoder<boolean> = (input, path) =>
  typeof input === "boolean"
    ? ok(input)
    : at(path, `ожидалось true/false, а не ${JSON.stringify(input)}`);
export const string: Decoder<string> = (input, path) =>
  typeof input === "string"
    ? ok(input)
    : at(path, `ожидалась строка, а не ${JSON.stringify(input)}`);

export const literal =
  <const L extends string | number>(...allowed: readonly L[]): Decoder<L> =>
  (input, path) =>
    allowed.includes(input as L)
      ? ok(input as L)
      : at(
          path,
          `ожидалось ${allowed.map((a) => JSON.stringify(a)).join(" | ")}, а не ${JSON.stringify(input)}`,
        );

export const nullable =
  <T>(decoder: Decoder<T>): Decoder<T | null> =>
  (input, path) =>
    input === null ? ok(null) : decoder(input, path);

export const array =
  <T>(decoder: Decoder<T>): Decoder<readonly T[]> =>
  (input, path) => {
    if (!Array.isArray(input)) return at(path, "ожидался массив");
    const out: T[] = [];
    for (const [i, item] of input.entries()) {
      const result = decoder(item, `${path}[${i}]`);
      if (!result.ok) return result;
      out.push(result.value);
    }
    return ok(out);
  };

type Shape = Record<string, Decoder<unknown>>;
type Decoded<S extends Shape> = {
  readonly [K in keyof S]: S[K] extends Decoder<infer T> ? T : never;
};

export const object =
  <S extends Shape>(shape: S): Decoder<Decoded<S>> =>
  (input, path) => {
    if (typeof input !== "object" || input === null || Array.isArray(input))
      return at(path, "ожидался объект");
    const record = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, decoder] of Object.entries(shape)) {
      const result = decoder(record[key], path === "" ? key : `${path}.${key}`);
      if (!result.ok) return result;
      out[key] = result.value;
    }
    return ok(out as Decoded<S>);
  };

/** Размеченное объединение по полю `kind`: у каждого варианта свой декодер. */
export const tagged =
  <V extends Record<string, Decoder<unknown>>>(
    variants: V,
  ): Decoder<
    { [K in keyof V]: V[K] extends Decoder<infer T> ? T : never }[keyof V]
  > =>
  (input, path) => {
    const kind =
      typeof input === "object" && input !== null
        ? (input as { kind?: unknown }).kind
        : undefined;
    const decoder = typeof kind === "string" ? variants[kind] : undefined;
    if (decoder === undefined)
      return at(
        path === "" ? "kind" : `${path}.kind`,
        `ожидалось ${Object.keys(variants)
          .map((k) => JSON.stringify(k))
          .join(" | ")}, а не ${JSON.stringify(kind)}`,
      );
    return decoder(input, path) as Result<never>;
  };

/** Проверка, которую форма не выражает: связь между полями. */
export const where =
  <T>(decoder: Decoder<T>, check: (value: T) => string | null): Decoder<T> =>
  (input, path) => {
    const result = decoder(input, path);
    if (!result.ok) return result;
    const problem = check(result.value);
    return problem === null ? result : at(path, problem);
  };

/** Поле, которого может не быть: тогда значение по умолчанию. `null` — не «нет поля», а ошибка формы. */
export const optional =
  <T>(decoder: Decoder<T>, fallback: T): Decoder<T> =>
  (input, path) =>
    input === undefined ? ok(fallback) : decoder(input, path);

/** Разобранное значение → другой тип; этот шаг всегда удаётся, ошибки здесь нет. */
export const map =
  <A, B>(decoder: Decoder<A>, convert: (value: A) => B): Decoder<B> =>
  (input, path) => {
    const result = decoder(input, path);
    return result.ok ? ok(convert(result.value)) : result;
  };

/**
 * Объект ровно с этими полями: лишнее поле — ошибка, а не тишина.
 * Для файлов, которые пишут руками: иначе опечатка вроде `limt` пропала бы молча.
 */
export const exact = <S extends Shape>(shape: S): Decoder<Decoded<S>> => {
  const known = Object.keys(shape);
  const decode = object(shape);
  return (input, path) => {
    const shaped = decode(input, path);
    if (!shaped.ok) return shaped;
    const extra = Object.keys(input as object).find(
      (key) => !known.includes(key),
    );
    return extra === undefined
      ? shaped
      : at(
          path,
          `лишнее поле ${JSON.stringify(extra)}; можно: ${known.join(", ")}`,
        );
  };
};
