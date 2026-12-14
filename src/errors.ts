/** Текст пойманной ошибки: `throw` в JS бросает что угодно, не только Error. */
export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
