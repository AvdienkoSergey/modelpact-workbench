/**
 * Замер сверки чисел со ссылкой (`wb bench --found`): кто вернее отвечает «сказано ли на странице то
 * же число про тот же предмет» — облачная модель из bookCheck, модель чата один раз или модель чата
 * трижды с голосованием (self-consistency).
 *
 * Зачем: в чате ошибка такая — поиск принёс страницу, где стоит то же число, но про другое
 * (0,22–1,0 мкФ у стабилизатора под вопросом о развязке), и проверка это подтвердила. Первая версия
 * брала для «нет» страницу почти без общих слов — все модели ответили 20 из 20, замер ничего не
 * различал. Теперь «нет» — та страница с тем же числом, которую поиск библиотеки ставит выше всех.
 *
 * Как: утверждение — предложение книги с числом. «Да» — его страница. «Нет» — первая из найденных
 * поиском по утверждению страниц, где стоит то же число и которая не рядом со своей. Страница, где то
 * же число стоит в предложении почти из тех же слов, пропускается: это скорее тот же факт. Это
 * выборка по поиску и совпадению чисел, а не правило под тему; изредка «нет» окажется тем же фактом
 * другими словами — такой шум одинаков для всех способов. Здесь только чистые функции: страницы
 * ищет и модели спрашивает вызывающий.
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
/** Доля общих слов, выше которой предложение с тем же числом скорее говорит тот же факт. */
const MAX_SAME_FACT_OVERLAP = 0.5;
/** Слова короче — служебные («для», «при»): по ним предмет не узнать. */
const MIN_WORD_CHARS = 4;

/** Предложение страницы с первым своим числом. */
export interface NumberedSentence {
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

/** По одному утверждению со страницы, по порядку книг и страниц. */
export function listNumberedSentences(
  books: readonly BookText[],
  rules: QuantityRules,
): NumberedSentence[] {
  const pages = books.flatMap((book) => book.pages);
  return pages.flatMap((page) => {
    const found = findNumberedSentence(page, rules);
    return found === null ? [] : [found];
  });
}

/** Ключ величины: то же число того же рода, с точностью до трёх знаков. */
const formatMeasureKey = (q: Quantity): string =>
  `${q.dim}:${q.value.toPrecision(3)}`;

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

/** Предложения страницы, где стоит то же число, что в утверждении. */
function listSameNumberSentences(
  page: PageText,
  sentence: NumberedSentence,
  rules: QuantityRules,
): string[] {
  const key = formatMeasureKey(sentence.quantity);
  return listSentences(page.text).filter((text) =>
    quantities(text, rules).some((q) => formatMeasureKey(q) === key),
  );
}

/** Годится ли страница для «нет»: не рядом, то же число есть, и сказано оно не теми же словами. */
function isLookalike(
  page: PageText,
  sentence: NumberedSentence,
  rules: QuantityRules,
): boolean {
  if (isNearPage(page, sentence.page)) return false;
  const same = listSameNumberSentences(page, sentence, rules);
  if (same.length === 0) return false;
  return same.every(
    (text) => measureWordOverlap(text, sentence.text) <= MAX_SAME_FACT_OVERLAP,
  );
}

/**
 * Страница для «нет»: первая из `ranked` (страницы поиска по утверждению, лучшие первыми), где то же
 * число стоит про другое. null — такой среди найденных нет.
 */
export function pickLookalikePage(
  sentence: NumberedSentence,
  ranked: readonly PageText[],
  rules: QuantityRules,
): PageText | null {
  return ranked.find((page) => isLookalike(page, sentence, rules)) ?? null;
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

/** Пара заданий: «да» — своя страница утверждения, «нет» — страница с тем же числом про другое. */
export function buildFoundPair(
  sentence: NumberedSentence,
  lookalike: PageText,
): FoundCase[] {
  const claim = toClaim(sentence);
  return [
    { claim, page: sentence.page, expected: "found" },
    { claim, page: lookalike, expected: "not-found" },
  ];
}

/** Каждый `step`-й элемент: утверждения со всей библиотеки, а не только из первой книги. */
export function pickSpread<T>(items: readonly T[], wanted: number): T[] {
  if (items.length <= wanted) return [...items];
  const step = items.length / wanted;
  return Array.from({ length: wanted }, (_, i) => items[Math.floor(i * step)]!);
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
