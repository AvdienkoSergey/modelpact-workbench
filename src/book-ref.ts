/**
 * Ссылки на книги в тексте модели: `[Landsberg, стр. 25, 26]` → книга, страницы и файл библиотеки.
 *
 * Зачем: модель пишет книгу коротким именем («Landsberg», «Борисов»), а библиотека знает файлы
 * (`library/landsberg-elektrichestvo-i-magnetizm-1972.pdf`). Чтобы сверить ссылку с процитированным
 * или прочитать страницу, имя нужно сопоставить с файлом.
 *
 * Как: имя переводится в латиницу и сравнивается с началом имени файла. Если имя не узнать
 * (Пёрселл ↔ purcell), файл выбирается по странице: среди известных файлов ровно один с ней.
 */
import { basename } from "node:path";

/** Ссылки в квадратных скобках `[кто угодно, стр. 25, 26]`: имя книги и запись страниц. */
export const BRACKET_CITE = /\[([^[\]]*?),\s*стр\.\s*([\d\s,–-]+)\]/g;

/** Диапазон длиннее — скорее опечатка или год, чем страницы: берём только первое число. */
const MAX_PAGE_RANGE = 50;

/** Страницы из записи `стр. 25`, `стр. 25, 26`, `стр. 25–27`. */
export function parsePages(text: string): number[] {
  const ranges = [...text.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?/g)];
  return ranges.flatMap((m) => {
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (to < from || to - from > MAX_PAGE_RANGE) return [from];
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
}

/** Одна ссылка в тексте: как записана, имя книги и страницы. */
export interface BookCite {
  readonly raw: string;
  readonly book: string;
  readonly pages: readonly number[];
}

/** Все ссылки `[книга, стр. …]` строки или текста по порядку. */
export const findBookCites = (text: string): BookCite[] =>
  [...text.matchAll(BRACKET_CITE)].map((m) => ({
    raw: m[0],
    book: m[1]!.trim(),
    pages: parsePages(m[2]!),
  }));

/** Файл библиотеки и страницы в нём, которые кто-то знает (процитированы или найдены). */
export interface BookPages {
  readonly path: string;
  readonly pages: readonly number[];
}

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ы: "y",
  э: "e",
  ю: "yu",
  я: "ya",
};

/** Имя латиницей, только буквы: «Ландсберг» → `landsberg`. */
const toLatinLetters = (text: string): string =>
  [...text.toLowerCase()]
    .map((char) => CYRILLIC_TO_LATIN[char] ?? char)
    .join("")
    .replace(/[^a-z]/g, "");

/** Сколько первых букв имени должно совпасть с началом имени файла. */
const NAME_PREFIX = 5;

/** Файл, имя которого начинается с имени книги: `Borisov` → `library/borisov-….pdf`. */
function findPathByName(book: string, paths: readonly string[]): string | null {
  const name = toLatinLetters(book).slice(0, NAME_PREFIX);
  if (name.length < 3) return null;
  const matches = paths.filter((path) =>
    toLatinLetters(basename(path)).startsWith(name),
  );
  return matches.length === 1 ? matches[0]! : null;
}

/** Единственный известный файл с этой страницей. */
function findPathByPage(
  page: number,
  known: readonly BookPages[],
): string | null {
  const matches = known.filter((file) => file.pages.includes(page));
  return matches.length === 1 ? matches[0]!.path : null;
}

/**
 * Файл библиотеки для ссылки: по имени книги среди `paths`, иначе — единственный из `known`
 * с этой страницей. null — не узнать.
 */
export function findBookPath(
  book: string,
  page: number,
  paths: readonly string[],
  known: readonly BookPages[],
): string | null {
  const byName = findPathByName(book, paths);
  if (byName !== null) return byName;
  return findPathByPage(page, known);
}
