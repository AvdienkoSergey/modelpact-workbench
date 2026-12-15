/**
 * Проверка ссылок выжимки: есть ли на странице книги то, что выжимка ей приписывает.
 *
 * Зачем: модель выжимки ставит ссылку «на глаз» (прогон 2026-12-15: стеклянная палочка
 * и Si, Ge под [Borisov, стр. 10]). Сверить смысл всей выжимки 12B-модели трудно, а узкий
 * вопрос «есть ли это на этой странице — да или нет» она решает надёжно.
 *
 * Как: каждая строка выжимки со ссылкой `[книга, стр. N]` — одна проверка: утверждение строки
 * без ссылок и текст страницы из библиотеки. Модель отвечает «да» или «нет»; ссылка без «да»
 * получает пометку «⚠ не подтверждено». Здесь только чистые функции: читает страницы и
 * спрашивает модель вызывающий.
 */
import {
  type BookCite,
  type BookPages,
  findBookCites,
  findBookPath,
} from "./book-ref.js";

const UNCONFIRMED_MARK = "⚠ не подтверждено";

/** Короче — в строке нет утверждения, только ссылка или подпись: проверять нечего. */
const MIN_CLAIM_LENGTH = 15;

/** Больше страница не нужна: модели хватает начала, а окно не резиновое. */
const MAX_PAGE_TEXT = 6000;

/** Одна проверка: ссылка строки, утверждение этой строки и файл книги. */
export interface CitationCheck {
  /** Номер строки выжимки (с 0): туда ставится пометка. */
  readonly line: number;
  readonly cite: BookCite;
  readonly claim: string;
  readonly path: string;
}

/** Страница книги для проверки: номер и текст из библиотеки (пусто — её там нет). */
export interface PageText {
  readonly page: number;
  readonly text: string;
}

/** Ответ модели на «есть ли это на странице». */
export type CheckVerdict = "confirmed" | "rejected" | "unclear";

/** Утверждение строки: без ссылок, разметки пункта и жирного. */
const buildClaim = (line: string, cites: readonly BookCite[]): string => {
  const withoutCites = cites.reduce(
    (text, cite) => text.replace(cite.raw, ""),
    line,
  );
  return withoutCites
    .replace(/^\s*([-*•]|\d+\.)\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
};

/** Проверки одной строки: по одной на ссылку, книга которой узнана. */
function findLineChecks(
  line: string,
  index: number,
  libraryPaths: readonly string[],
  known: readonly BookPages[],
): CitationCheck[] {
  const cites = findBookCites(line);
  const claim = buildClaim(line, cites);
  if (claim.length < MIN_CLAIM_LENGTH) return [];
  const uniqueCites = cites.filter(
    (cite, i) => cites.findIndex((other) => other.raw === cite.raw) === i,
  );
  return uniqueCites.flatMap((cite): CitationCheck[] => {
    const firstPage = cite.pages[0];
    if (firstPage === undefined) return [];
    const path = findBookPath(cite.book, firstPage, libraryPaths, known);
    return path === null ? [] : [{ line: index, cite, claim, path }];
  });
}

/**
 * Что проверить в тексте выжимки. `libraryPaths` — файлы библиотеки (по ним узнаётся имя книги),
 * `known` — найденное и процитированное в сжатых ходах (книга по странице, если имя не узнать).
 */
export function findCitationChecks(
  text: string,
  libraryPaths: readonly string[],
  known: readonly BookPages[],
): CitationCheck[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) =>
    findLineChecks(line, index, libraryPaths, known),
  );
}

const describePage = (path: string, page: PageText): string => {
  const text = page.text.trim().slice(0, MAX_PAGE_TEXT);
  const body = text === "" ? "(этой страницы нет в библиотеке)" : text;
  return `Страница: ${path}, стр. ${page.page}\n${body}`;
};

/** Узкий вопрос модели: есть ли утверждение на этих страницах, одним словом. */
export function buildCheckPrompt(
  check: CitationCheck,
  pages: readonly PageText[],
): string {
  const pagesText = pages
    .map((page) => describePage(check.path, page))
    .join("\n\n");
  return (
    "Проверь ссылку на книгу. Ниже текст страницы и утверждение. " +
    "Есть ли на этой странице это утверждение или то же по смыслу? " +
    "Ответь одним словом: да или нет.\n\n" +
    `${pagesText}\n\nУтверждение: ${check.claim}`
  );
}

/** «Да.» → подтверждено, «Нет» → нет; остальное — неясно. */
export function parseCheckVerdict(answer: string): CheckVerdict {
  const firstWord =
    answer
      .trim()
      .toLowerCase()
      .split(/[^а-яёa-z]/)[0] ?? "";
  if (firstWord === "да" || firstWord === "yes") return "confirmed";
  if (firstWord === "нет" || firstWord === "no") return "rejected";
  return "unclear";
}

/** Пометка «⚠ не подтверждено» после каждой ссылки, которую проверка не подтвердила. */
export function markUnconfirmed(
  text: string,
  unconfirmed: readonly CitationCheck[],
): string {
  const lines = text.split("\n");
  const marked = lines.map((line, index) => {
    const cites = unconfirmed.filter((check) => check.line === index);
    return cites.reduce(
      (current, check) =>
        current.replace(
          check.cite.raw,
          `${check.cite.raw} ${UNCONFIRMED_MARK}`,
        ),
      line,
    );
  });
  return marked.join("\n");
}
