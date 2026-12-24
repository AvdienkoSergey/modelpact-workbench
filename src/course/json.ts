/** Разбор JSON-файлов курса: ошибка называет место, например `questions[0].correct`. */

export type Json = Readonly<Record<string, unknown>>;

export function parseObject(value: unknown, where: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${where}: ожидался объект`);
  return value as Json;
}

export function parseText(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${where}: ожидалась непустая строка`);
  return value;
}

export function parseList<T>(
  value: unknown,
  where: string,
  parseItem: (item: unknown, where: string) => T,
): T[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error(`${where}: ожидался непустой список`);
  return value.map((item, index) => parseItem(item, `${where}[${index}]`));
}

/** Целое от 1 до `max`. */
export function parseOrdinal(
  value: unknown,
  max: number,
  where: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > max
  )
    throw new Error(
      `${where}: ожидалось целое от 1 до ${max}, получено ${String(value)}`,
    );
  return value;
}
