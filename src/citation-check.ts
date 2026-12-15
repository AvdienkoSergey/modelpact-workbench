/**
 * Ссылки выжимки: есть ли на странице книги то, что выжимка ей приписывает, и какая ссылка верна.
 *
 * Зачем: модель выжимки ставит ссылку «на глаз» (прогон 2026-12-15: стеклянная палочка
 * под [Borisov, стр. 10]). Сверить смысл всей выжимки 12B-модели трудно, а узкий вопрос
 * «есть ли это на этой странице — да или нет» она решает надёжно. Неверную ссылку человек хочет
 * не видеть с пометкой, а получить исправленной: верную страницу — или никакой.
 *
 * Как: каждая строка выжимки со ссылкой `[книга, стр. N]` — одна проверка: утверждение строки
 * без ссылок и файл книги. Вызывающий спрашивает модель про страницу ссылки, а если «нет» —
 * про лучшие страницы поиска по утверждению. Итог проверки — оставить, заменить или убрать
 * ссылку. Здесь только чистые функции: читает страницы, ищет и спрашивает вызывающий.
 */
import { basename } from "node:path";

import { jsonSchema, type JsonSchema } from "modelpact";

import {
  type BookCite,
  type BookPages,
  findBookCites,
  findBookPath,
} from "./book-ref.js";

/** Короче — в строке нет утверждения, только ссылка или подпись: проверять нечего. */
const MIN_CLAIM_LENGTH = 15;

/** Больше страница не нужна: модели хватает начала, а окно не резиновое. */
const MAX_PAGE_TEXT = 6000;

/** Одна проверка: ссылка строки, утверждение этой строки и файл книги (null — книгу не узнать). */
export interface CitationCheck {
  /** Номер строки выжимки (с 0): там ссылка меняется. */
  readonly line: number;
  readonly cite: BookCite;
  readonly claim: string;
  readonly path: string | null;
}

/** Страница книги: файл и номер. */
export interface PageRef {
  readonly path: string;
  readonly page: number;
}

/** Страница книги с текстом из библиотеки (пусто — её там нет). */
export interface PageText extends PageRef {
  readonly text: string;
}

/** Ответ модели на «есть ли это на странице». */
export type CheckVerdict = "confirmed" | "rejected" | "unclear";

/** Что сделать со ссылкой: оставить, заменить верной страницей или убрать. */
export type CiteFix =
  | { readonly kind: "keep" }
  | { readonly kind: "replace"; readonly page: PageRef }
  | { readonly kind: "drop" };

/** Проверка и её итог. */
export interface FixedCite {
  readonly check: CitationCheck;
  readonly fix: CiteFix;
}

// ── Что проверить ───────────────────────────────────────────────────────────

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

const uniqueCites = (cites: readonly BookCite[]): BookCite[] =>
  cites.filter(
    (cite, i) => cites.findIndex((other) => other.raw === cite.raw) === i,
  );

/** Проверки одной строки: по одной на ссылку. */
function findLineChecks(
  line: string,
  index: number,
  libraryPaths: readonly string[],
  known: readonly BookPages[],
): CitationCheck[] {
  const cites = findBookCites(line);
  const claim = buildClaim(line, cites);
  if (claim.length < MIN_CLAIM_LENGTH) return [];
  return uniqueCites(cites).map((cite) => {
    const firstPage = cite.pages[0] ?? 0;
    const path = findBookPath(cite.book, firstPage, libraryPaths, known);
    return { line: index, cite, claim, path };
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

/** Страницы самой ссылки; книгу не узнать — спрашивать не о чем. */
export const findCitedPages = (check: CitationCheck): PageRef[] => {
  const { path } = check;
  if (path === null) return [];
  return check.cite.pages.map((page) => ({ path, page }));
};

const pageKey = (page: PageRef): string => `${page.path}#${page.page}`;

/** Страницы поиска без повторов и без страниц самой ссылки (их уже спросили), не больше `limit`. */
export function findCandidatePages(
  hits: readonly { readonly path: string; readonly page: number | null }[],
  check: CitationCheck,
  limit: number,
): PageRef[] {
  const asked = new Set(findCitedPages(check).map(pageKey));
  const pages = hits.flatMap(({ path, page }): PageRef[] =>
    page === null ? [] : [{ path, page }],
  );
  const fresh = pages.filter((page) => !asked.has(pageKey(page)));
  const unique = fresh.filter(
    (page, i) => fresh.findIndex((o) => pageKey(o) === pageKey(page)) === i,
  );
  return unique.slice(0, limit);
}

// ── Ссылки ответа чата ──────────────────────────────────────────────────────

/** Фрагмент библиотеки, который модель видела в ходе под номером [n]. */
export interface NumberedFragment {
  readonly n: number;
  readonly path: string;
  readonly page: number | null;
}

/** Ссылка на фрагмент по номеру: `[2]` или `[2, стр. 40]`. */
const FRAGMENT_NUMBER = /\[(\d+)(?:,\s*стр\.?\s*(\d+))?\]/g;

/**
 * Номера фрагментов в ответе — ссылками на книгу: `[2]` → `[Platt, стр. 183]`. Страница — та, что
 * написала модель, иначе страница фрагмента. Номер без такого фрагмента или без страницы остаётся.
 */
export function replaceFragmentNumbers(
  text: string,
  fragments: readonly NumberedFragment[],
): string {
  return text.replace(
    FRAGMENT_NUMBER,
    (raw, n: string, page: string | undefined) => {
      const fragment = fragments.find((f) => f.n === Number(n));
      if (fragment === undefined) return raw;
      const shownPage = page === undefined ? fragment.page : Number(page);
      if (shownPage === null) return raw;
      return `[${formatBookName(fragment.path)}, стр. ${shownPage}]`;
    },
  );
}

/** Страницы, которые модель видела в ходе, по файлам: по ним узнаётся книга ссылки. */
export function findFragmentPages(
  fragments: readonly NumberedFragment[],
): BookPages[] {
  const paths = [...new Set(fragments.map((f) => f.path))];
  return paths.map((path) => {
    const own = fragments.filter((f) => f.path === path);
    const pages = own.flatMap((f) => (f.page === null ? [] : [f.page]));
    return { path, pages };
  });
}

// ── Вопрос модели ───────────────────────────────────────────────────────────

const describePage = (page: PageText): string => {
  const text = page.text.trim().slice(0, MAX_PAGE_TEXT);
  const body = text === "" ? "(этой страницы нет в библиотеке)" : text;
  return `Страница: ${page.path}, стр. ${page.page}\n${body}`;
};

/**
 * Опыт, не используется в чате: ответ JSON по этой схеме (`format` в Ollama), сначала дословная
 * цитата со страницы, потом вердикт. Замер `wb bench --cites` 2026-12-15: 16/18 против 17/18
 * у ответа словами и на 2 с дольше, поэтому чат спрашивает словами (buildCheckPrompt). Схема
 * осталась для сравнения в замере. Схема не даёт 12B-модели написать «скорее всего да», а цитата
 * сначала заставляет найти место на странице и только потом решать; код потом сам ищет её
 * на странице.
 */
const QUOTE_CHECK_SCHEMA_OBJECT = {
  type: "object",
  properties: {
    quote: { type: "string" },
    found: { type: "string", enum: ["да", "нет"] },
  },
  required: ["quote", "found"],
};

/** QUOTE_CHECK_SCHEMA_OBJECT — константа: если modelpact её не принимает, это ошибка в этом файле. */
function requireSchema(schema: JsonSchema | null): JsonSchema {
  if (schema === null)
    throw new Error(
      "citation-check.ts: QUOTE_CHECK_SCHEMA is not a valid JSON schema",
    );
  return schema;
}

export const QUOTE_CHECK_SCHEMA = requireSchema(
  jsonSchema(QUOTE_CHECK_SCHEMA_OBJECT),
);

/** Узкий вопрос модели: есть ли утверждение на этих страницах, одним словом. */
export function buildCheckPrompt(
  claim: string,
  pages: readonly PageText[],
): string {
  const pagesText = pages.map(describePage).join("\n\n");
  return (
    "Проверь ссылку на книгу. Ниже текст страницы и утверждение. " +
    "Есть ли на этой странице это утверждение или то же по смыслу? " +
    "Ответь одним словом: да или нет.\n\n" +
    `${pagesText}\n\nУтверждение: ${claim}`
  );
}

/** Тот же вопрос с ответом JSON по QUOTE_CHECK_SCHEMA: цитата и вердикт (опыт для замера). */
export function buildQuoteCheckPrompt(
  claim: string,
  pages: readonly PageText[],
): string {
  const pagesText = pages.map(describePage).join("\n\n");
  return (
    "Проверь ссылку на книгу. Ниже текст страницы и утверждение. " +
    "Есть ли на этой странице это утверждение или то же по смыслу?\n" +
    "Ответь JSON: в поле quote перепиши дословно одно предложение со страницы, где это сказано " +
    "(пустая строка, если такого нет), в поле found — «да» или «нет».\n\n" +
    `${pagesText}\n\nУтверждение: ${claim}`
  );
}

/** Ответ по QUOTE_CHECK_SCHEMA: цитата и вердикт; null — это не такой JSON. */
interface CheckAnswer {
  readonly quote: string;
  readonly found: boolean;
}

function parseCheckAnswer(answer: string): CheckAnswer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { quote, found } = parsed as Record<string, unknown>;
  if (typeof quote !== "string") return null;
  if (found !== "да" && found !== "нет") return null;
  return { quote, found: found === "да" };
}

/** «Да.» → подтверждено, «Нет» → нет; остальное — неясно. Ответ словами, без схемы. */
function parseWordVerdict(answer: string): CheckVerdict {
  const firstWord =
    answer
      .trim()
      .toLowerCase()
      .split(/[^а-яёa-z]/)[0] ?? "";
  if (firstWord === "да" || firstWord === "yes") return "confirmed";
  if (firstWord === "нет" || firstWord === "no") return "rejected";
  return "unclear";
}

/** Слова текста для сравнения: без регистра, «ё» как «е», перенос «-\n» склеен, короткие слова убраны. */
const listWords = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/-\s*\n\s*/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3);

/** Короче — цитата ничего не доказывает: «да, это» найдётся на любой странице. */
const MIN_QUOTE_WORDS = 3;
/** Доля слов цитаты, которые должны быть на странице: модель иногда правит окончание или OCR-опечатку. */
const QUOTE_WORDS_SHARE = 0.8;

/** Есть ли цитата модели на одной из страниц: почти все её слова — слова страницы. */
export function isQuoteOnPages(
  quote: string,
  pages: readonly PageText[],
): boolean {
  const quoteWords = listWords(quote);
  if (quoteWords.length < MIN_QUOTE_WORDS) return false;
  return pages.some((page) => {
    const pageWords = new Set(listWords(page.text));
    const present = quoteWords.filter((word) => pageWords.has(word));
    return present.length >= quoteWords.length * QUOTE_WORDS_SHARE;
  });
}

/**
 * Вердикт по ответу модели. «да» подтверждает, только если цитата правда есть на странице:
 * «да» с выдуманной цитатой — неясно. Ответ не по схеме (провайдер без `format`) читается
 * по первому слову, как раньше.
 */
export function parseCheckVerdict(
  answer: string,
  pages: readonly PageText[],
): CheckVerdict {
  const checked = parseCheckAnswer(answer);
  if (checked === null) return parseWordVerdict(answer);
  if (!checked.found) return "rejected";
  return isQuoteOnPages(checked.quote, pages) ? "confirmed" : "unclear";
}

// ── Итог ссылки ─────────────────────────────────────────────────────────────

/** Чем проверять ссылку: спросить модель про страницы и найти страницы по утверждению. */
export interface CiteFixDeps {
  /** null — модель недоступна. */
  readonly askVerdict: (
    claim: string,
    pages: readonly PageRef[],
  ) => Promise<CheckVerdict | null>;
  /** Страницы всей библиотеки, похожие на утверждение, без страниц самой ссылки. */
  readonly searchPages: (check: CitationCheck) => Promise<PageRef[]>;
}

/**
 * Итог одной ссылки: страница ссылки подтвердила — оставить; иначе — первая найденная страница
 * любой книги, на которую модель ответила твёрдым «да»; нет такой — убрать. «Нет» и неясный
 * ответ одинаково не подтверждают: лучше без ссылки, чем с неверной. null — модель недоступна.
 */
export async function findCiteFix(
  check: CitationCheck,
  deps: CiteFixDeps,
): Promise<CiteFix | null> {
  const cited = findCitedPages(check);
  if (cited.length > 0) {
    const verdict = await deps.askVerdict(check.claim, cited);
    if (verdict === null) return null;
    if (verdict === "confirmed") return { kind: "keep" };
  }
  const candidates = await deps.searchPages(check);
  for (const page of candidates) {
    const verdict = await deps.askVerdict(check.claim, [page]);
    if (verdict === null) return null;
    if (verdict === "confirmed") return { kind: "replace", page };
  }
  return { kind: "drop" };
}

// ── Исправленный текст ──────────────────────────────────────────────────────

/** Короткое имя книги по файлу: `library/borisov-yuny-….pdf` → `Borisov`. */
export function formatBookName(path: string): string {
  const first = basename(path).split(/[-_.\s]/)[0] ?? path;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/** Новая ссылка: в той же книге — тем же именем, в другой — именем файла. */
function formatReplacement(check: CitationCheck, page: PageRef): string {
  const sameBook = page.path === check.path;
  const book = sameBook ? check.cite.book : formatBookName(page.path);
  return `[${book}, стр. ${page.page}]`;
}

/** Одна ссылка в строке по итогу проверки. */
function applyFix(line: string, { check, fix }: FixedCite): string {
  switch (fix.kind) {
    case "keep":
      return line;
    case "replace": {
      const replacement = formatReplacement(check, fix.page);
      return line.replace(check.cite.raw, replacement);
    }
    case "drop": {
      const withoutSpaced = line.replace(` ${check.cite.raw}`, "");
      return withoutSpaced.replace(check.cite.raw, "");
    }
    default: {
      const unhandled: never = fix;
      return unhandled;
    }
  }
}

/** Текст со ссылками по итогам проверок: оставленные, заменённые верной страницей, убранные. */
export function applyCiteFixes(
  text: string,
  fixed: readonly FixedCite[],
): string {
  const lines = text.split("\n");
  const changed = lines.map((line, index) => {
    const own = fixed.filter((item) => item.check.line === index);
    return own.reduce(applyFix, line);
  });
  return changed.join("\n");
}

/** Итог проверки строкой для экрана: «оставил», «→ [Borisov, стр. 12]», «убрал». */
export function describeCiteFix(check: CitationCheck, fix: CiteFix): string {
  switch (fix.kind) {
    case "keep":
      return "подтверждена";
    case "replace":
      return `не подтвердилась, верная: ${formatReplacement(check, fix.page)}`;
    case "drop":
      return "не подтвердилась ни в одной книге — убрана";
    default: {
      const unhandled: never = fix;
      return unhandled;
    }
  }
}
