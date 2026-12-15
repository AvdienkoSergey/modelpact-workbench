/**
 * Находит фрагменты библиотеки, близкие по смыслу к вопросу.
 *
 * Зачем: модель отвечает по фрагментам книг, а не по памяти; так их находят чат и сборка графа.
 * Старые конспекты чата в выдачу не попадают, пока человек не попросит.
 *
 * Как: вопрос идёт в bge-m3, вектор сравнивается с индексом из store.ts. Фрагменты-мусор
 * отсекает фильтр из quality.ts, служебные страницы книг опускаются ниже.
 */
import { embed } from "../ollama.js";
import { isJunk, type JunkFilter, loadQuality } from "../quality/config.js";
import type { ChunkView, Hit, KnowledgeStore } from "./store.js";

/** Где искать: книги и даташиты (по умолчанию), конспекты чата или всё. */
export type Scope = "library" | "notes" | "all";

/**
 * Конспекты (journal/, projects/<проект>/notes/) — прошлые ответы модели, а не источники. Когда их
 * подкладывали к вопросу, модель получала свои старые ошибки как «материал библиотеки», поэтому
 * в них ищут только по просьбе человека: /search notes, wb search notes.
 */
export const isNote = (path: string): boolean =>
  path.startsWith("journal/") || /^projects\/[^/]+\/notes\//.test(path);

/** Путь в области поиска: конспекты — только в notes, источники — только в library. */
const isInScope = (scope: Scope, path: string): boolean =>
  scope === "all" || (scope === "notes") === isNote(path);

/**
 * Вердикт «мусор» по тексту фрагмента, запомненный для этих настроек фильтра: регулярки по 8 тыс.
 * страниц книг на каждом вопросе стоили ~0,25 с. Новые настройки (правка quality.ts) — новый объект
 * фильтра и чистая память.
 */
const junkVerdicts = new WeakMap<JunkFilter, Map<string, boolean>>();

function isJunkRemembered(text: string, filter: JunkFilter): boolean {
  let verdicts = junkVerdicts.get(filter);
  if (verdicts === undefined) {
    verdicts = new Map();
    junkVerdicts.set(filter, verdicts);
  }
  const known = verdicts.get(text);
  if (known !== undefined) return known;
  const verdict = isJunk(text, filter);
  verdicts.set(text, verdict);
  return verdict;
}

export async function searchKnowledge(
  store: KnowledgeStore,
  query: string,
  topK: number,
  minScore = 0,
  scope: Scope = "library",
): Promise<Hit[]> {
  if (store.stats().chunks === 0) return [];
  const [vector] = await embed([query]);
  if (vector === undefined) return [];
  const { quality } = await loadQuality();
  const junk = quality.junk;
  // Фильтруются только страницы книг: у конспекта в Markdown короткие строки нарочно.
  const isBookJunk = (chunk: ChunkView): boolean =>
    junk.kind === "on" &&
    chunk.path.toLowerCase().endsWith(".pdf") &&
    isJunkRemembered(chunk.text, junk);
  const keep = (chunk: ChunkView): boolean =>
    isInScope(scope, chunk.path) && !isBookJunk(chunk);
  return store.search(vector, topK, minScore, keep, weighService);
}

/**
 * Оглавление и указатель похожи на любой вопрос — в них те же слова, но ответа там нет. Они
 * остаются в выдаче (бывает, что нужна именно страница указателя), но ниже текста книги.
 */
const SERVICE_WEIGHT = 0.9;

const weighService = (chunk: ChunkView): number =>
  chunk.service ? SERVICE_WEIGHT : 1;

/** Сколько знаков страницы отдавать модели: страница книги — 2–4 тыс., скан с мусором бывает длиннее. */
export const MAX_PAGE_CHARS = 5_000;

/**
 * Сколько знаков следующей страницы добавлять: книга объясняет, а вывод (формула, число) часто
 * стоит сразу за переносом страницы. Замер 2026-12-15: у Платта и у Ревича формула частоты 555
 * в начале страницы, следующей за найденной; сама эта страница в пятёрку поиска не попала.
 */
export const NEXT_PAGE_CHARS = 1_500;

type ReadPage = (path: string, page: number) => string;

const pageKey = (hit: Pick<Hit, "path" | "page">): string =>
  `${hit.path}#${hit.page ?? ""}`;

/** Находка книги → её страница целиком; без страницы или если страница не длиннее — как была. */
function readWholePage(hit: Hit, readPage: ReadPage): Hit {
  if (hit.page === null) return hit;
  const page = readPage(hit.path, hit.page);
  if (page.length <= hit.text.length) return hit;
  return { ...hit, text: page.slice(0, MAX_PAGE_CHARS) };
}

/** Начало следующей страницы отдельной находкой — со своим номером, чтобы ссылка была верной. */
function readNextPageStart(hit: Hit, readPage: ReadPage): Hit | null {
  if (hit.page === null) return null;
  const next = hit.page + 1;
  const text = readPage(hit.path, next).slice(0, NEXT_PAGE_CHARS);
  if (text.trim() === "") return null;
  return { ...hit, page: next, text };
}

/** Одна страница — один раз, на месте первого появления. */
const dropRepeatedPages = (hits: readonly Hit[]): Hit[] =>
  hits.filter(
    (hit, i) => hits.findIndex((h) => pageKey(h) === pageKey(hit)) === i,
  );

/**
 * Фрагменты книги → их страницы целиком и начало следующей страницы: ответ часто в соседнем
 * фрагменте или сразу за переносом. Страница, которая нашлась сама, идёт целиком, а не началом.
 * Конспекты и файлы без страниц остаются как были.
 */
export function expandToPages(hits: readonly Hit[], readPage: ReadPage): Hit[] {
  const foundPages = new Set(hits.map(pageKey));
  const expanded = hits.flatMap((hit) => {
    const whole = readWholePage(hit, readPage);
    const start = readNextPageStart(hit, readPage);
    const startIsNew = start !== null && !foundPages.has(pageKey(start));
    return startIsNew ? [whole, start] : [whole];
  });
  return dropRepeatedPages(expanded);
}

/** Как фрагмент выглядит для модели и человека: `library/platt.pdf, стр. 42`. */
export const cite = (hit: Pick<Hit, "path" | "page">): string =>
  hit.page === null ? hit.path : `${hit.path}, стр. ${hit.page}`;

export const formatHits = (hits: readonly Hit[]): string =>
  hits
    .map(
      (hit, i) =>
        `[${i + 1}] (${cite(hit)}; похожесть ${hit.score.toFixed(2)})\n${hit.text}`,
    )
    .join("\n\n");
