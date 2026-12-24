/** Файлы курса, которых может ещё не быть. */

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** Для `catch`: нет файла — null, любая другая ошибка остаётся ошибкой. */
export function nullIfMissing(error: unknown): null {
  if (isMissing(error)) return null;
  throw error;
}
