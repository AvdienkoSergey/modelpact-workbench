/**
 * Что за страницы в книге: служебные (оглавление, указатель, ответы) и есть ли на них текст.
 *
 * Зачем: служебные страницы похожи на любой вопрос — в них те же слова, но ответа там нет, —
 * поэтому поиск ставит их ниже. А скан без OCR надо узнать сразу при индексации: иначе книга
 * молча «проиндексирована», но поиск по ней ничего не находит.
 *
 * Как: по сырому тексту страниц PDF (с переводами строк), чистые функции.
 */
import { findTocPages } from "./toc.js";

/** Страница с текстом, а не картинка: столько букв набирает даже страница с большим рисунком. */
const MIN_PAGE_LETTERS = 200;
const LETTER = /\p{L}/gu;

/** Заголовок концовки книги в первых строках страницы; цифры перед ним — колонтитул («343Предметный указатель»). */
const BACK_MATTER =
  /^\d*\s*(?:(?:предметный|именной|алфавитный)\s+)?указатель|^\d*\s*ответы(?:\s|$)/i;
const HEAD_LINES = 2;

/** Сколько страниц с текстовым слоем; у скана без OCR их меньше половины. */
export interface TextLayer {
  readonly withText: number;
  readonly total: number;
}

export function measureTextLayer(pageTexts: readonly string[]): TextLayer {
  const withText = pageTexts.filter(
    (text) => countLetters(text) >= MIN_PAGE_LETTERS,
  ).length;
  return { withText, total: pageTexts.length };
}

export const isScanWithoutOcr = (layer: TextLayer): boolean =>
  layer.total > 0 && layer.withText < layer.total / 2;

const countLetters = (text: string): number =>
  (text.match(LETTER) ?? []).length;

/**
 * Номера служебных страниц (с 1): печатное оглавление и концовка — предметный указатель или ответы
 * от их первой страницы до конца книги. Концовку ищем только во второй половине: в начале книги
 * «указатель» — скорее строка оглавления.
 */
export function findServicePages(pageTexts: readonly string[]): Set<number> {
  const service = new Set(findTocPages(pageTexts));
  const backMatter = findBackMatterStart(pageTexts);
  if (backMatter === null) return service;
  for (let page = backMatter; page <= pageTexts.length; page++)
    service.add(page);
  return service;
}

function findBackMatterStart(pageTexts: readonly string[]): number | null {
  const half = Math.floor(pageTexts.length / 2);
  const index = pageTexts.findIndex(
    (text, i) => i >= half && startsBackMatter(text),
  );
  return index < 0 ? null : index + 1;
}

function startsBackMatter(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.slice(0, HEAD_LINES).some((line) => BACK_MATTER.test(line));
}
