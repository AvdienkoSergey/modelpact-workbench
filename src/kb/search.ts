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
 * Фрагменты книги → их страницы целиком: ответ часто в соседнем фрагменте той же страницы
 * (формула 555 у Платта стоит над абзацем про диод, который нашёлся). Две находки с одной
 * страницы дают одну, на месте первой. Конспекты и файлы без страниц остаются как были.
 */
export function expandToPages(
  hits: readonly Hit[],
  readPage: (path: string, page: number) => string,
): Hit[] {
  const pageKey = (hit: Hit): string => `${hit.path}#${hit.page ?? ""}`;
  const firstOfPage = hits.filter(
    (hit, i) => hits.findIndex((h) => pageKey(h) === pageKey(hit)) === i,
  );
  return firstOfPage.map((hit) => {
    if (hit.page === null) return hit;
    const page = readPage(hit.path, hit.page);
    if (page.length <= hit.text.length) return hit;
    return { ...hit, text: page.slice(0, MAX_PAGE_CHARS) };
  });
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
