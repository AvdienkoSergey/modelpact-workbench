/**
 * Замер сверки чисел со ссылкой (`wb bench --found`): кто вернее отвечает «сказано ли на странице то
 * же число про тот же предмет» — облачная модель из bookCheck, модель чата один раз или модель чата
 * трижды с голосованием (self-consistency).
 *
 * Зачем: в `--cites` «нет» — соседняя страница, где числа просто нет; с этим справится любая модель.
 * Ошибка в чате другая: на странице то же число, но про другое (0,22–1,0 мкФ у стабилизатора под
 * вопросом о развязке). Здесь «нет» — именно такая страница.
 *
 * Как: задания строятся из библиотеки без участия человека. Утверждение — предложение книги с числом.
 * «Да» — его страница; «нет» — страница другого места библиотеки, где стоит то же число, а слова
 * предложения почти не совпадают. Это выборка по совпадению чисел, а не правило под тему; изредка
 * «нет» окажется тем же фактом другими словами — такой шум одинаков для всех способов. Здесь только
 * чистые функции: страницы читает и модели спрашивает вызывающий.
 */
import type { FoundVerdict } from "../chat/book-claims.js";
import {
  quantities,
  type BookBackedClaim,
  type Quantity,
  type QuantityRules,
} from "../chat/check.js";
import type { PageText } from "../citation-check.js";
import { listSentences, type BookText } from "./cites.js";

/** Одно задание: утверждение со своей страницы, страница для сверки и верный ответ. */
export interface FoundCase {
  readonly claim: BookBackedClaim;
  readonly page: PageText;
  readonly expected: FoundVerdict;
}

/** Предложение короче — почти без предмета; длиннее — уже абзац. */
const MIN_CLAIM_CHARS = 40;
const MAX_CLAIM_CHARS = 220;
/** Страницы ближе этого в той же книге — часто продолжение той же темы, для «нет» не годятся. */
const NEAR_PAGES = 2;
/** Доля общих слов, выше которой страница «нет» скорее говорит о том же. */
const MAX_WORD_OVERLAP = 0.15;
/** Слова короче — служебные («для», «при»): по ним предмет не узнать. */
const MIN_WORD_CHARS = 4;

/** Предложение страницы с первым своим числом. */
interface NumberedSentence {
  readonly page: PageText;
  readonly text: string;
  readonly quantity: Quantity;
}

const hasClaimLength = (text: string): boolean =>
  text.length >= MIN_CLAIM_CHARS && text.length <= MAX_CLAIM_CHARS;

/** Первое предложение страницы подходящей длины, где есть число с единицей; null — нет такого. */
function findNumberedSentence(
  page: PageText,
  rules: QuantityRules,
): NumberedSentence | null {
  const fitting = listSentences(page.text).filter(hasClaimLength);
  for (const text of fitting) {
    const [quantity] = quantities(text, rules);
    if (quantity !== undefined) return { page, text, quantity };
  }
  return null;
}

/** Ключ величины: то же число того же рода, с точностью до трёх знаков. */
const formatMeasureKey = (q: Quantity): string =>
  `${q.dim}:${q.value.toPrecision(3)}`;

function groupByMeasure(
  sentences: readonly NumberedSentence[],
): Map<string, NumberedSentence[]> {
  const groups = new Map<string, NumberedSentence[]>();
  for (const sentence of sentences) {
    const key = formatMeasureKey(sentence.quantity);
    groups.set(key, [...(groups.get(key) ?? []), sentence]);
  }
  return groups;
}

const listWords = (text: string): Set<string> => {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return new Set(words.filter((w) => w.length >= MIN_WORD_CHARS));
};

/** Доля общих слов двух предложений (Жаккар): 0 — ни одного общего, 1 — те же слова. */
function measureWordOverlap(a: string, b: string): number {
  const wordsA = listWords(a);
  const wordsB = listWords(b);
  const shared = [...wordsA].filter((w) => wordsB.has(w)).length;
  const all = new Set([...wordsA, ...wordsB]).size;
  return all === 0 ? 1 : shared / all;
}

const isNearPage = (a: PageText, b: PageText): boolean =>
  a.path === b.path && Math.abs(a.page - b.page) <= NEAR_PAGES;

/** Место библиотеки с тем же числом про другое: дальняя страница, меньше всего общих слов. */
function findUnrelatedTwin(
  sentence: NumberedSentence,
  group: readonly NumberedSentence[],
): NumberedSentence | null {
  const far = group.filter((other) => !isNearPage(other.page, sentence.page));
  const scored = far.map((other) => ({
    other,
    overlap: measureWordOverlap(sentence.text, other.text),
  }));
  const unrelated = scored.filter((s) => s.overlap <= MAX_WORD_OVERLAP);
  const leastFirst = unrelated.sort((a, b) => a.overlap - b.overlap);
  return leastFirst[0]?.other ?? null;
}

/** Утверждение так, как его видит сверка в чате: предложение, его число и его страница. */
const toClaim = (sentence: NumberedSentence): BookBackedClaim => ({
  sentence: sentence.text,
  // Вопроса человека у задания нет: сверка судит по одному предложению — так строже, чем в чате.
  question: "",
  raws: [sentence.quantity.raw],
  fragment: {
    n: 1,
    cite: `${sentence.page.path}, стр. ${sentence.page.page}`,
    path: sentence.page.path,
    page: sentence.page.page,
    text: sentence.page.text,
  },
});

/** Каждый `step`-й элемент: задания со всей библиотеки, а не только из первой книги. */
function pickSpread<T>(items: readonly T[], wanted: number): T[] {
  if (items.length <= wanted) return [...items];
  const step = items.length / wanted;
  return Array.from({ length: wanted }, (_, i) => items[Math.floor(i * step)]!);
}

/** Не больше `pairs` пар «да»/«нет»: «да» — своя страница, «нет» — то же число про другое. */
export function buildFoundCases(
  books: readonly BookText[],
  rules: QuantityRules,
  pairs: number,
): FoundCase[] {
  const pages = books.flatMap((book) => book.pages);
  const sentences = pages.flatMap((page) => {
    const found = findNumberedSentence(page, rules);
    return found === null ? [] : [found];
  });
  const groups = groupByMeasure(sentences);
  const matched = sentences.flatMap((sentence) => {
    const group = groups.get(formatMeasureKey(sentence.quantity)) ?? [];
    const twin = findUnrelatedTwin(sentence, group);
    return twin === null ? [] : [{ sentence, twin }];
  });
  const picked = pickSpread(matched, pairs);
  return picked.flatMap(({ sentence, twin }): FoundCase[] => [
    { claim: toClaim(sentence), page: sentence.page, expected: "found" },
    { claim: toClaim(sentence), page: twin.page, expected: "not-found" },
  ]);
}

// ── Голосование ─────────────────────────────────────────────────────────────

/**
 * Решение большинства (self-consistency): ответ, который дали больше половины спрошенных. Нет
 * большинства или все молчали — null: неясное не считается ни «да», ни «нет».
 */
export function tallyVotes(
  verdicts: readonly (FoundVerdict | null)[],
): FoundVerdict | null {
  const half = verdicts.length / 2;
  const found = verdicts.filter((v) => v === "found").length;
  const notFound = verdicts.filter((v) => v === "not-found").length;
  if (found > half) return "found";
  if (notFound > half) return "not-found";
  return null;
}

// ── Итог ────────────────────────────────────────────────────────────────────

/** Кто отвечал: облачная модель, модель чата один раз, модель чата с голосованием. */
export type FoundAsker = "cloud" | "chat" | "chat-vote";

/** Ответ на одно задание одним способом; `verdict: null` — нет ответа или нет большинства. */
export interface FoundRun {
  readonly asker: FoundAsker;
  readonly expected: FoundVerdict;
  readonly verdict: FoundVerdict | null;
  readonly seconds: number;
}

export interface FoundSummary {
  readonly asker: FoundAsker;
  readonly total: number;
  readonly right: number;
  /** «Да» там, где число про другое: так ошибка из чата проходит как подтверждённая книгой. */
  readonly falseFound: number;
  /** «Нет» там, где сказано то же: так верный ответ уйдёт на исправление. */
  readonly missed: number;
  readonly unanswered: number;
  readonly averageSeconds: number;
}

export function summarizeFound(
  asker: FoundAsker,
  runs: readonly FoundRun[],
): FoundSummary {
  const own = runs.filter((run) => run.asker === asker);
  const answered = own.filter((run) => run.verdict !== null);
  const negatives = answered.filter((run) => run.expected === "not-found");
  const positives = answered.filter((run) => run.expected === "found");
  const seconds = own.reduce((sum, run) => sum + run.seconds, 0);
  return {
    asker,
    total: own.length,
    right: answered.filter((run) => run.verdict === run.expected).length,
    falseFound: negatives.filter((run) => run.verdict === "found").length,
    missed: positives.filter((run) => run.verdict === "not-found").length,
    unanswered: own.length - answered.length,
    averageSeconds: own.length === 0 ? 0 : seconds / own.length,
  };
}

export function describeFoundSummary(
  summary: FoundSummary,
  label: string,
): string {
  const seconds = summary.averageSeconds.toFixed(1).replace(".", ",");
  const unanswered =
    summary.unanswered === 0 ? "" : `, без ответа ${summary.unanswered}`;
  return (
    `${label}: верно ${summary.right}/${summary.total}, ` +
    `ложных «да» ${summary.falseFound}, пропущенных верных ${summary.missed}` +
    `${unanswered}, ~${seconds} с на задание`
  );
}
