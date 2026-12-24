/** Что читать: «Рогов, стр. 212–234, 524–536» → книга и страницы. К предмету не привязан. */

export interface PageRange {
  readonly first: number;
  readonly last: number;
}

export interface Reading {
  /** Имя книги, как его пишет человек: «Рогов». */
  readonly book: string;
  readonly ranges: readonly PageRange[];
}

/** Запятая и «стр.» не обязательны: в команде пишут и «рогов 81». */
const READING = /^(\S+?),?\s+(?:стр\.\s*)?(\d[\d\s,–-]*)$/u;
const RANGE = /^(\d+)(?:\s*[–-]\s*(\d+))?$/;

function parseRange(text: string): PageRange | null {
  const range = RANGE.exec(text.trim());
  if (range === null) return null;
  const first = Number(range[1]);
  const last = Number(range[2] ?? range[1]);
  return first >= 1 && last >= first ? { first, last } : null;
}

/** null — это не «книга, страницы». */
export function parseReading(text: string): Reading | null {
  const reading = READING.exec(text.trim());
  if (reading === null) return null;
  const ranges = reading[2]!.split(",").map(parseRange);
  const isValid = ranges.every((range) => range !== null);
  return isValid ? { book: reading[1]!, ranges } : null;
}

export const listPages = ({ first, last }: PageRange): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** «81–85», а одна страница просто «81». */
export const formatRange = (
  { first, last }: PageRange,
  dash: "-" | "–",
): string => (first === last ? `${first}` : `${first}${dash}${last}`);

/** «Рогов, стр. 212–234, 524–536» → «/book рогов 212-234,524-536». */
export const formatBookCommand = (text: string): string =>
  `/book ${text
    .toLowerCase()
    .replace(/,\s*стр\.\s*/, " ")
    .replaceAll("–", "-")
    .replaceAll(", ", ",")}`;
