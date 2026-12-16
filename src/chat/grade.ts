/**
 * Отбор фрагментов библиотеки перед ответом (CRAG, arXiv 2401.15884): модель чата узким вопросом
 * «поможет ли этот фрагмент ответить» («да», «отчасти», «нет») оценивает каждую находку поиска,
 * находки с «нет» в ход не попадают; «нет» у всех — поиск берёт следующие и оценивает их.
 *
 * Зачем: поиск по смыслу приносит страницу о соседнем предмете с похожими словами и числами
 * (контрольный прогон 2026-12-15: «0,22–1,0 мкФ» у стабилизатора, Ревич стр. 210, под вопросом о
 * развязывающем конденсаторе), и модель берёт число оттуда. Сверка после ответа (chat/book-claims.ts)
 * лечит следствие; отбор до ответа убирает причину.
 *
 * Как: по запросу со схемой JSON на каждый фрагмент; убирается только «нет». Модель не ответила по
 * схеме — фрагмент остаётся: молчание не довод против него. Ни одного годного и после второй попытки — ход идёт без
 * фрагментов, и модель получает «поиск ничего не нашёл»: лучше ответ из общих знаний с пометкой, чем
 * ссылка на чужую страницу. Здесь только чистые функции и обход с переданными запросами.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import type { Hit } from "../kb/store.js";

/** Во сколько раз больше находок берёт второй поиск, когда первые все негодны. */
export const RETRY_SEARCH_FACTOR = 3;
/** Сколько новых находок второго поиска оценивать: каждая — отдельный запрос к модели. */
export const RETRY_GRADED_HITS = 3;
/** Длиннее фрагмент не нужен для оценки: предмет виден в начале, а каждый знак — время модели. */
const MAX_GRADED_CHARS = 1_500;

const GRADE_SCHEMA_OBJECT = {
  type: "object",
  properties: { годится: { type: "string", enum: ["да", "отчасти", "нет"] } },
  required: ["годится"],
};

function requireSchema(schema: JsonSchema | null): JsonSchema {
  if (schema === null)
    throw new Error("grade.ts: GRADE_SCHEMA is not a valid JSON schema");
  return schema;
}

export const GRADE_SCHEMA = requireSchema(jsonSchema(GRADE_SCHEMA_OBJECT));

/**
 * Три ответа, как в CRAG: «отчасти» остаётся в ходе. С двумя («да/нет») gemma4:12b на контрольном
 * прогоне 2026-12-16 отвергла 155 находок из 174 — вместе с полезными (ток вывода Arduino 3/3 → 0/3).
 */
export type Grade = "fits" | "partly" | "unfit";

/** Узкий вопрос: поможет ли фрагмент ответить; «нет» — только фрагмент о другом и бесполезный. */
export function buildGradePrompt(question: string, hit: Hit): string {
  const text = hit.text.trim().slice(0, MAX_GRADED_CHARS);
  return (
    "Человек задал вопрос, поиск по книгам нашёл фрагмент. Поможет ли этот фрагмент ответить?\n" +
    "«да» — говорит прямо о том, о чём спрашивают.\n" +
    "«отчасти» — о том же предмете или близкой теме: даёт полезный факт, число или общий принцип.\n" +
    "«нет» — только если фрагмент о другом устройстве или другой задаче и для ответа ничего не даёт; " +
    "похожие слова или числа про другое — тоже «нет».\n" +
    'Ответь JSON: {"годится": "да"}, {"годится": "отчасти"} или {"годится": "нет"}.\n\n' +
    `Вопрос человека: ${question}\n\nФрагмент:\n${text}`
  );
}

/** Ответ по GRADE_SCHEMA; что-то другое — null. */
export function parseGrade(answer: string): Grade | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { годится: fits } = parsed as Record<string, unknown>;
  if (fits === "да") return "fits";
  if (fits === "отчасти") return "partly";
  if (fits === "нет") return "unfit";
  return null;
}

// ── Обход ───────────────────────────────────────────────────────────────────

export interface GradeDeps {
  /** Поиск по вопросу: `topK` лучших находок. */
  readonly search: (topK: number) => Promise<readonly Hit[]>;
  /** Оценка одной находки; null — модель не ответила по схеме. */
  readonly grade: (hit: Hit) => Promise<Grade | null>;
}

/** Что сделал отбор: какие находки остались, какие убраны и сколько было оценено. */
export interface GradedSearch {
  readonly kept: readonly Hit[];
  /** Убранные находки: по ним видно, не потерял ли отбор нужное. */
  readonly droppedHits: readonly Hit[];
  readonly graded: number;
  readonly dropped: number;
  /** Первые находки все негодны, и поиск брал следующие. */
  readonly retried: boolean;
}

const hitKey = (hit: Hit): string =>
  `${hit.path}#${hit.page ?? ""}#${hit.text.slice(0, 80)}`;

interface Sorted {
  readonly kept: Hit[];
  readonly dropped: Hit[];
}

/** Находки по порядку: «да» и «отчасти» остаются, без ответа модели — тоже; «нет» — убраны. */
async function sortByGrade(
  hits: readonly Hit[],
  deps: GradeDeps,
): Promise<Sorted> {
  const kept: Hit[] = [];
  const dropped: Hit[] = [];
  for (const hit of hits) {
    const grade = await deps.grade(hit);
    if (grade === "unfit") dropped.push(hit);
    else kept.push(hit);
  }
  return { kept, dropped };
}

/** Находки второго поиска, которых не было в первом, не больше RETRY_GRADED_HITS. */
function listFreshHits(more: readonly Hit[], seen: readonly Hit[]): Hit[] {
  const seenKeys = new Set(seen.map(hitKey));
  const fresh = more.filter((hit) => !seenKeys.has(hitKey(hit)));
  return fresh.slice(0, RETRY_GRADED_HITS);
}

/** Поиск с отбором: `topK` находок, негодные убраны; все негодны — одна попытка со следующими. */
export async function searchGraded(
  topK: number,
  deps: GradeDeps,
): Promise<GradedSearch> {
  const first = await deps.search(topK);
  const sorted = await sortByGrade(first, deps);
  const allUnfit = first.length > 0 && sorted.kept.length === 0;
  if (!allUnfit)
    return {
      kept: sorted.kept,
      droppedHits: sorted.dropped,
      graded: first.length,
      dropped: sorted.dropped.length,
      retried: false,
    };

  const more = await deps.search(topK * RETRY_SEARCH_FACTOR);
  const fresh = listFreshHits(more, first);
  const sortedMore = await sortByGrade(fresh, deps);
  const droppedHits = [...sorted.dropped, ...sortedMore.dropped];
  return {
    kept: sortedMore.kept,
    droppedHits,
    graded: first.length + fresh.length,
    dropped: droppedHits.length,
    retried: true,
  };
}

/** Строка для человека: сколько фрагментов убрал отбор; null — ничего не убрал. */
export function describeGradedSearch(result: GradedSearch): string | null {
  if (result.dropped === 0) return null;
  const retried = result.retried ? ", искал дальше" : "";
  return `отбор фрагментов: не по вопросу ${result.dropped} из ${result.graded}${retried}`;
}
