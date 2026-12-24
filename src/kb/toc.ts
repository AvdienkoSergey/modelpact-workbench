/**
 * Оглавления книг библиотеки со страницами PDF — каркас графа знаний.
 *
 * Зачем: по трём похожим фрагментам модель не видит, как устроена книга, и выдумывает страницы.
 * Здесь структура берётся из самой книги.
 *
 * Как: закладки PDF (Ландсберг, Платт, Борисов); где их нет — печатное оглавление (Парселл, Ревич).
 * Его печатные номера переводятся в страницы PDF: ищем заголовок раздела в тексте страниц.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { replaceNulls } from "./pdf-text.js";
import { findKnownBook, NO_LIBRARY, type SubjectLibrary } from "./catalog.js";

export interface TocEntry {
  readonly title: string;
  /** 0 — часть, 1 — глава, 2 — раздел или эксперимент. */
  readonly level: number;
  /** Страницы PDF (как в цитатах «стр. N»). */
  readonly from: number;
  readonly to: number;
}

/** Откуда оглавление; для печатного — как печатные номера переведены в страницы PDF. */
export type TocSource =
  | { readonly source: "outline" }
  | { readonly source: "text"; readonly note: string }
  | { readonly source: "none"; readonly note: string };

export type BookToc = {
  /** Короткое имя: первое слово имени файла — platt, landsberg, purcell… */
  readonly id: string;
  readonly file: string;
  readonly title: string;
  readonly pages: number;
  readonly entries: readonly TocEntry[];
} & TocSource;

/** Запись оглавления, у которой известна только первая страница. */
interface TocHeading {
  readonly title: string;
  readonly level: number;
  readonly from: number;
}

export const bookId = (file: string): string =>
  basename(file)
    .replace(/\.[^.]+$/, "")
    .split(/[-_ ]/)[0]!
    .toLowerCase();

/** Как norm из slug.ts, но ещё склеивает слова, перенесённые через дефис в конце строки, — так они выглядят в тексте страниц. */
const normalizePageText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/-\s*\n\s*/g, "")
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();

/** Каждая запись кончается на странице перед следующей записью того же или более высокого уровня. */
function withEnds(headings: readonly TocHeading[], pages: number): TocEntry[] {
  const inBook = headings.filter((e) => e.from >= 1 && e.from <= pages);
  return inBook.map((e, i) => {
    const next = inBook
      .slice(i + 1)
      .find((n) => n.level <= e.level && n.from >= e.from);
    return { ...e, to: Math.max(e.from, (next?.from ?? pages + 1) - 1) };
  });
}

// ── Печатное оглавление ──

export interface PrintedEntry {
  readonly title: string;
  readonly level: number;
  readonly printed: number;
}

// \b в JS не видит границу кириллического слова — поэтому пробел или точка.
const CHAPTER = /^(?:глава|часть|раздел|приложение)(?=[\s.]|$)/i;
const PART = /^часть(?=[\s.]|$)/i;
/** Раздел с номером в скобках: «4.3. Проводимость и закон Ома (126).»; OCR пишет и «9.10 .Поле…», «9.10 „Поле…». */
const INLINE_SECTION = /(\d+\.\d+)\s?[.„,]\s*([^()]+?)\s*\((\d{1,4})\)/g;
/** Начало раздела без номера страницы — продолжение в следующей строке. */
const SECTION_START = /\d+\.\d+\s?[.„,](?:\s*\S|\s*$)/;
/** Заголовок предметного указателя: после него идёт алфавитный список, а не оглавление. */
const INDEX_HEADING =
  /^(?:(?:предметный|именной|алфавитный)\s+)?указатель(?=[\s.…]|$)/i;
/** Начало главы внутри строки: «Задачи (93). Глава 3. …» — хвост предыдущих разделов отрезается. */
const BEFORE_CHAPTER =
  /^.*?(?=(?:Глава|ГЛАВА|Часть|ЧАСТЬ|Приложение|ПРИЛОЖЕНИЕ)\s)/;

/**
 * Разбирает печатное оглавление. Строки двух видов:
 * - «Глава 4. Электрические токи 122» / «Связь тока и напряжения 28» — название и номер в конце;
 * - «4.1. Перенос заряда и плотность тока (122). 4.2. …» — несколько разделов в строке, номера в скобках.
 * Строка без номера — начало длинного названия, она склеивается со следующей.
 */
export function parsePrintedToc(text: string): PrintedEntry[] {
  const lines = splitTocLines(text);
  const { contents, indexHeading } = splitAtIndex(lines);
  const entries = parseTocLines(contents);
  const heading =
    indexHeading === null ? null : parseNumberedLine(indexHeading);
  return keepAscending(heading === null ? entries : [...entries, heading]);
}

/** Строки до заголовка предметного указателя и сам заголовок. */
function splitAtIndex(lines: readonly string[]): {
  contents: readonly string[];
  indexHeading: string | null;
} {
  const at = lines.findIndex((line) => INDEX_HEADING.test(line));
  if (at < 0) return { contents: lines, indexHeading: null };
  return { contents: lines.slice(0, at), indexHeading: lines[at]! };
}

/** Строки без пустых, с одиночными пробелами; слова, перенесённые через дефис, склеены. */
const splitTocLines = (text: string): string[] =>
  text
    .replace(/-\n(?=\p{Ll})/gu, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

function parseTocLines(lines: readonly string[]): PrintedEntry[] {
  const out: PrintedEntry[] = [];
  let carry = "";
  for (const line of lines) {
    const joined = `${carry} ${line}`.trim();
    const inline = parseInlineSections(joined);
    if (inline !== null) {
      out.push(...inline.entries);
      carry = inline.carry;
      continue;
    }
    const numbered = parseNumberedLine(joined);
    if (numbered !== null) {
      out.push(numbered);
      carry = "";
    } else {
      carry = joined.length > 200 ? "" : joined;
    }
  }
  return out;
}

/**
 * Разделы с номерами в скобках; carry — раздел, который начался, но не кончился в этой строке.
 * Глава без номера страницы перед разделами («Глава 10. Магнитные поля в веществе» — OCR унёс
 * номер в отдельную колонку) начинается там же, где её первый раздел.
 */
function parseInlineSections(
  line: string,
): { entries: PrintedEntry[]; carry: string } | null {
  const matches = [...line.matchAll(INLINE_SECTION)];
  const first = matches[0];
  const last = matches.at(-1);
  if (first === undefined || last === undefined) return null;
  const sections = matches.map((m) => ({
    title: `${m[1]}. ${m[2]!.trim()}`,
    level: 2,
    printed: Number(m[3]),
  }));
  const chapter = chapterBefore(
    line.slice(0, first.index),
    sections[0]!.printed,
  );
  const rest = line.slice(last.index + last[0].length);
  const carry = SECTION_START.test(rest) ? rest.trim() : "";
  return {
    entries: chapter === null ? sections : [chapter, ...sections],
    carry,
  };
}

function chapterBefore(head: string, printed: number): PrintedEntry | null {
  const title = head.replace(BEFORE_CHAPTER, "").trim();
  return levelOfTitle(title) === 1 ? { title, level: 1, printed } : null;
}

/** «Глава 4. Электрические токи 122»: название и печатный номер в конце строки. */
function parseNumberedLine(line: string): PrintedEntry | null {
  const tail = /^(.*\p{L}.*?)[\s.…]+(\d{1,4})$/u.exec(line);
  if (tail === null) return null;
  const title = tail[1]!.replace(BEFORE_CHAPTER, "").trim();
  return { title, level: levelOfTitle(title), printed: Number(tail[2]) };
}

const levelOfTitle = (title: string): number =>
  PART.test(title) ? 0 : CHAPTER.test(title) ? 1 : 2;

/** Оглавление идёт по возрастанию страниц: всё не по порядку (предметный указатель) отбрасывается. */
function keepAscending(entries: readonly PrintedEntry[]): PrintedEntry[] {
  const ascending: PrintedEntry[] = [];
  for (const e of entries)
    if (ascending.length === 0 || e.printed >= ascending.at(-1)!.printed)
      ascending.push(e);
  return ascending;
}

/** Сдвиги d (страница PDF = печатная + d) от lo до hi, при которых заголовок записи есть на странице. */
type ShiftFinder = (entry: PrintedEntry, lo: number, hi: number) => number[];

function makeShiftFinder(
  pageTexts: readonly string[],
  skip: ReadonlySet<number>,
): ShiftFinder {
  const pages = pageTexts.map(normalizePageText);
  return (entry, lo, hi) => {
    const key = titleKey(entry.title);
    if (key.length < 10) return [];
    const found: number[] = [];
    for (let d = lo; d <= hi; d++) {
      const page = entry.printed + d;
      const onPage =
        page >= 1 &&
        page <= pages.length &&
        !skip.has(page) &&
        pages[page - 1]!.includes(key);
      if (onPage) found.push(d);
    }
    return found;
  };
}

/** Первые пять слов названия без «Глава N.» и номера раздела — так оно выглядит в тексте страницы. */
const titleKey = (title: string): string => {
  const bare = title
    .replace(/^(?:глава|часть)\s+[\divxlc]+\.?\s*/i, "")
    .replace(/^\d+\.\d+\.\s*/, "");
  return normalizePageText(bare).split(" ").slice(0, 5).join(" ");
};

/** Главный сдвиг: самое частое первое совпадение заголовка в широком окне. */
function dominantShift(
  entries: readonly PrintedEntry[],
  findShifts: ShiftFinder,
): number {
  const counts = new Map<number, number>();
  for (const e of entries) {
    const first = findShifts(e, -10, 40)[0];
    if (first !== undefined) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

interface PendingShift {
  readonly delta: number;
  readonly streak: number;
}

const confirmShift = (
  pending: PendingShift | null,
  delta: number,
): PendingShift =>
  pending?.delta === delta
    ? { delta, streak: pending.streak + 1 }
    : { delta, streak: 1 };

const closestTo = (target: number, values: readonly number[]): number =>
  values.reduce((a, b) =>
    Math.abs(b - target) < Math.abs(a - target) ? b : a,
  );

/** Каждая запись получает текущий сдвиг; новый сдвиг принимается после трёх совпадений подряд. */
function trackShifts(
  entries: readonly PrintedEntry[],
  findShifts: ShiftFinder,
  start: number,
): { mapped: TocHeading[]; used: Set<number>; checked: number } {
  let active = start;
  let pending: PendingShift | null = null;
  let checked = 0;
  const used = new Set<number>([start]);
  const mapped: TocHeading[] = [];
  for (const e of entries) {
    const near = findShifts(e, active - 3, active + 3);
    if (near.length > 0) {
      checked++;
      const best = closestTo(active, near);
      if (best === active) pending = null;
      else {
        pending = confirmShift(pending, best);
        if (pending.streak >= 3) {
          active = best;
          used.add(best);
          pending = null;
        }
      }
    }
    mapped.push({ title: e.title, level: e.level, from: e.printed + active });
  }
  return { mapped, used, checked };
}

/** Печатное оглавление, переведённое в страницы PDF, — или почему перевести не удалось. */
export type MappedToc =
  | {
      readonly kind: "mapped";
      readonly mapped: TocHeading[];
      readonly note: string;
    }
  | { readonly kind: "unmatched"; readonly note: string };

/**
 * Меньше стольких найденных заголовков — сдвигу не верим: у скана без OCR текст есть только на
 * паре страниц (аннотация, оглавление), и «сдвиг» по двум совпадениям ставил все главы не туда.
 */
const minFoundTitles = (entries: number): number =>
  Math.max(3, Math.ceil(entries * 0.1));

/**
 * Печатная страница → страница PDF. Ищем заголовок каждой записи в тексте страниц (кроме самого
 * оглавления): первый проход находит главный сдвиг, второй — сдвиг каждой записи в узком окне вокруг
 * текущего. Новый сдвиг принимается, только если согласны три записи подряд: вклейки сдвигают номера,
 * а одиночное совпадение — скорее колонтитул или упоминание на другой странице.
 */
export function mapPrinted(
  entries: readonly PrintedEntry[],
  pageTexts: readonly string[],
  skip: ReadonlySet<number> = new Set(),
): MappedToc {
  const findShifts = makeShiftFinder(pageTexts, skip);
  const mode = dominantShift(entries, findShifts);
  const { mapped, used, checked } = trackShifts(entries, findShifts, mode);
  const found = `заголовки найдены в тексте у ${checked} записей из ${entries.length}`;
  if (checked < minFoundTitles(entries.length))
    return {
      kind: "unmatched",
      note: `печатное оглавление не сопоставлено со страницами (скан без OCR?): ${found}`,
    };
  const shifts = [...used].map((d) => (d >= 0 ? `+${d}` : `${d}`)).join(", ");
  return {
    kind: "mapped",
    mapped,
    note: `печатные страницы → PDF: сдвиг ${shifts}; ${found}`,
  };
}

/** Страницы с печатным оглавлением: от заголовка «Оглавление/Содержание» в первых 20 страницах, пока идут записи. */
export function findTocPages(pageTexts: readonly string[]): number[] {
  const start = pageTexts
    .slice(0, 20)
    .findIndex((t) => /(^|\n)\s*(оглавление|содержание)\s*(\n|$)/i.test(t));
  if (start < 0) return [];
  const result = [start + 1];
  for (let i = start + 1; i < Math.min(pageTexts.length, start + 15); i++) {
    const page = pageTexts[i]!;
    const entries = parsePrintedToc(page);
    const lines = page.split("\n").filter((l) => l.trim() !== "").length;
    if (entries.length < Math.max(3, lines * 0.25)) break;
    result.push(i + 1);
  }
  return result;
}

/** Оглавление из текста страниц, если у книги нет закладок. */
function tocFromText(
  pageTexts: readonly string[],
  pages: number,
): TocSource & { entries: TocEntry[] } {
  const tocPages = findTocPages(pageTexts);
  if (tocPages.length === 0)
    return { source: "none", note: "оглавление не найдено", entries: [] };
  // На первой странице оглавления перед заголовком может быть аннотация — её не разбираем.
  const tocText = tocPages
    .map((p, i) =>
      i === 0
        ? pageTexts[p - 1]!.replace(
            /^[\s\S]*?(?:^|\n)\s*(?:оглавление|содержание)\s*\n/i,
            "",
          )
        : pageTexts[p - 1]!,
    )
    .join("\n");
  const printed = parsePrintedToc(tocText);
  const result = mapPrinted(printed, pageTexts, new Set(tocPages));
  if (result.kind === "unmatched")
    return { source: "none", note: result.note, entries: [] };
  return {
    source: "text",
    entries: withEnds(result.mapped, pages),
    note: result.note,
  };
}

/** У закладок некоторых книг (Платт) корень — «название книги»: сдвигаем уровни под ним, чтобы главы были уровнем 1. */
function alignOutlineLevels(headings: readonly TocHeading[]): TocHeading[] {
  const hasSingleRoot =
    headings.filter((r) => r.level === 0).length <= 1 &&
    headings.some((r) => r.level === 1);
  const shift = hasSingleRoot ? 0 : 1;
  return headings.map((r) => ({ ...r, level: r.level + shift }));
}

/**
 * Название книги: из каталога предмета (в PDF его нет или там серия), иначе из метаданных.
 * В метаданных бывает мусор («МАССОВАЯ» — серия, а не книга): тогда берём первую строку текста.
 */
function chooseTitle(
  id: string,
  metaTitle: string,
  pageTexts: readonly string[],
  library: SubjectLibrary,
): string {
  const known = findKnownBook(library, id);
  if (known !== undefined) return known.title;
  // Kuphaldt: «"Lessons In Electric Circuits, Volume I – DC"» — кавычки в самих метаданных.
  const unquoted = metaTitle.replace(/^["'«“]+|["'»”]+$/g, "").trim();
  if (/\s/.test(unquoted)) return unquoted;
  const firstLine = pageTexts[0]
    ?.split("\n")
    .find((l) => l.trim().length > 3)
    ?.trim();
  return firstLine ?? id;
}

// ── Чтение PDF ──

type PdfDocument = Awaited<
  ReturnType<(typeof import("unpdf"))["getDocumentProxy"]>
>;
type OutlineItem = Awaited<ReturnType<PdfDocument["getOutline"]>>[number];

/** pdf.js отдаёт null вместо закладок у книги без оглавления, хотя типы обещают массив. */
const listOrEmpty = <T>(items: readonly T[] | null | undefined): readonly T[] =>
  items ?? [];

async function readMetaTitle(pdf: PdfDocument): Promise<string> {
  const meta = await pdf.getMetadata().catch(() => null);
  const info: object | undefined = meta?.info;
  const title: unknown =
    info !== undefined && "Title" in info ? info.Title : undefined;
  return typeof title === "string" ? title.trim() : "";
}

/** Закладки в порядке книги: закладка, затем вложенные в неё. */
async function readOutline(
  pdf: PdfDocument,
  items: readonly OutlineItem[],
  depth: number,
): Promise<TocHeading[]> {
  const headings: TocHeading[] = [];
  for (const item of items) {
    const from = await findOutlinePage(pdf, item);
    if (from !== null)
      headings.push({
        title: replaceNulls(item.title.trim()),
        level: depth,
        from,
      });
    const nested = await readOutline(
      pdf,
      listOrEmpty(item.items as OutlineItem[] | null),
      depth + 1,
    );
    headings.push(...nested);
  }
  return headings;
}

/** Страница PDF, на которую указывает закладка; битая закладка даёт null. */
async function findOutlinePage(
  pdf: PdfDocument,
  item: OutlineItem,
): Promise<number | null> {
  try {
    const dest =
      typeof item.dest === "string"
        ? await pdf.getDestination(item.dest)
        : item.dest;
    if (!Array.isArray(dest) || dest[0] === undefined) return null;
    const index = await pdf.getPageIndex(
      dest[0] as Parameters<PdfDocument["getPageIndex"]>[0],
    );
    return index + 1;
  } catch {
    return null;
  }
}

/** Оглавление одной книги. */
export async function buildToc(
  file: string,
  pathKey: string,
  library: SubjectLibrary = NO_LIBRARY,
): Promise<BookToc> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const bytes = await readFile(file);
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages = pdf.numPages;
  const id = bookId(file);
  const metaTitle = await readMetaTitle(pdf);
  const outlineItems = listOrEmpty(await pdf.getOutline());
  const outline = await readOutline(pdf, outlineItems, 0);
  const { text } = await extractText(pdf, { mergePages: false });
  const pageTexts = text.map(replaceNulls);
  const book = {
    id,
    file: pathKey,
    title: chooseTitle(id, metaTitle, pageTexts, library),
    pages,
  };
  if (outline.length >= 5)
    return {
      ...book,
      source: "outline",
      entries: withEnds(alignOutlineLevels(outline), pages),
    };
  return { ...book, ...tocFromText(pageTexts, pages) };
}

/** Откуда оглавление — для человека. */
export function describeTocSource(toc: TocSource): string {
  switch (toc.source) {
    case "outline":
      return "закладки PDF";
    case "text":
      return `текстовое оглавление; ${toc.note}`;
    case "none":
      return toc.note;
  }
}

const describeTocEntry = (e: TocEntry): string =>
  `${"  ".repeat(Math.max(0, e.level - 1))}- ${e.title} — стр. ${e.from}${e.to > e.from ? `–${e.to}` : ""}`;

/** Оглавления для человека: раздел на книгу, записи с отступом по уровню. */
export function renderTocs(books: readonly BookToc[]): string {
  const parts = [
    "# Оглавления книг библиотеки",
    "",
    "_Собрано командой `wb toc` из закладок PDF и текстовых оглавлений; страницы — страницы PDF, как в цитатах «стр. N»._",
    "",
  ];
  for (const b of books) {
    parts.push(
      `## ${b.id} — ${b.title}`,
      "",
      `\`${b.file}\`, ${b.pages} стр. · ${describeTocSource(b)}`,
      "",
    );
    parts.push(...b.entries.map(describeTocEntry));
    parts.push("");
  }
  return parts.join("\n");
}
