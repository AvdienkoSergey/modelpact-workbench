/**
 * Замер проверки ссылок (`wb bench --cites`): насколько верно модель отвечает «есть ли это на
 * странице».
 *
 * Зачем: обычный `wb bench` меряет ответ чата, а проверка ссылок в /review и /squeeze — отдельный
 * служебный шаг. Чтобы понять, помог ли ей строгий формат ответа (JSON-схема с цитатой), нужно
 * сравнить его со старым вопросом «да или нет» на одних и тех же страницах.
 *
 * Как: задания строятся из библиотеки без участия человека. Утверждение — предложение со страницы
 * книги. «Да» — та же страница; «нет» — соседняя страница той же книги: тема та же, а утверждения
 * там нет, это и есть трудный случай (стеклянная палочка под чужой страницей). Каждое задание
 * спрашивается двумя способами. Здесь только чистые функции: страницы читает и модель спрашивает
 * вызывающий.
 */
import {
  buildCheckPrompt,
  CHECK_SCHEMA,
  type CheckVerdict,
  type PageText,
  parseCheckVerdict,
} from "../citation-check.js";

/** Книга библиотеки и тексты её страниц по порядку. */
export interface BookText {
  readonly path: string;
  readonly pages: readonly PageText[];
}

/** Одно задание: утверждение, страница и какой ответ верный. */
export interface CiteCase {
  readonly claim: string;
  readonly page: PageText;
  readonly expected: "confirmed" | "rejected";
}

/** Утверждение короче — почти пустое; длиннее — уже абзац, а в выжимке утверждение в одну строку. */
const MIN_CLAIM_CHARS = 60;
const MAX_CLAIM_CHARS = 220;
/** Через сколько страниц брать страницу «нет»: на соседней часто продолжение того же абзаца. */
const OTHER_PAGE_STEP = 2;

const listSentences = (text: string): string[] =>
  text
    .replace(/-\s*\n\s*/g, "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim());

/** Самое длинное предложение страницы подходящей длины; null — такого нет (таблица, формулы). */
export function findClaimSentence(text: string): string | null {
  const sentences = listSentences(text);
  const fitting = sentences.filter(
    (s) => s.length >= MIN_CLAIM_CHARS && s.length <= MAX_CLAIM_CHARS,
  );
  const longestFirst = fitting.sort((a, b) => b.length - a.length);
  return longestFirst[0] ?? null;
}

/** Номера страниц книги через равные промежутки: задания не только из начала книги. */
function pickSpreadIndexes(count: number, wanted: number): number[] {
  if (count <= wanted) return Array.from({ length: count }, (_, i) => i);
  const step = count / wanted;
  return Array.from({ length: wanted }, (_, i) => Math.floor(i * step));
}

/** Пара заданий со страницы `index` книги: «да» на ней и «нет» на странице через OTHER_PAGE_STEP. */
function buildPagePair(book: BookText, index: number): CiteCase[] {
  const page = book.pages[index];
  if (page === undefined) return [];
  const claim = findClaimSentence(page.text);
  if (claim === null) return [];
  const forward = book.pages[index + OTHER_PAGE_STEP];
  const other = forward ?? book.pages[index - OTHER_PAGE_STEP];
  if (other === undefined) return [];
  return [
    { claim, page, expected: "confirmed" },
    { claim, page: other, expected: "rejected" },
  ];
}

/** Задания поровну из каждой книги, не больше `pairs` пар «да»/«нет». */
export function buildCiteCases(
  books: readonly BookText[],
  pairs: number,
): CiteCase[] {
  if (books.length === 0) return [];
  const perBook = Math.ceil(pairs / books.length);
  const bookCases = books.map((book) => {
    const indexes = pickSpreadIndexes(book.pages.length, perBook);
    return indexes.flatMap((index) => buildPagePair(book, index));
  });
  const all = bookCases.flat();
  return all.slice(0, pairs * 2);
}

// ── Два способа спросить ────────────────────────────────────────────────────

/**
 * Способ спросить модель: как строится вопрос, нужна ли схема и как читается ответ.
 * `words` — вопрос до JSON-схемы (релиз 1.11.0), оставлен здесь только как точка отсчёта.
 */
export interface CiteAskMode {
  readonly name: "words" | "json";
  readonly label: string;
  readonly buildPrompt: (claim: string, page: PageText) => string;
  readonly schema: typeof CHECK_SCHEMA | null;
  readonly parse: (answer: string, page: PageText) => CheckVerdict;
}

const buildWordsPrompt = (claim: string, page: PageText): string =>
  "Проверь ссылку на книгу. Ниже текст страницы и утверждение. " +
  "Есть ли на этой странице это утверждение или то же по смыслу? " +
  "Ответь одним словом: да или нет.\n\n" +
  `Страница: ${page.path}, стр. ${page.page}\n${page.text.trim().slice(0, 6000)}\n\n` +
  `Утверждение: ${claim}`;

export const CITE_ASK_MODES: readonly CiteAskMode[] = [
  {
    name: "words",
    label: "словами «да/нет» (как в 1.11.0)",
    buildPrompt: buildWordsPrompt,
    schema: null,
    // Пустой список страниц: ответ словами читается по первому слову.
    parse: (answer) => parseCheckVerdict(answer, []),
  },
  {
    name: "json",
    label: "JSON-схема с цитатой",
    buildPrompt: (claim, page) => buildCheckPrompt(claim, [page]),
    schema: CHECK_SCHEMA,
    parse: (answer, page) => parseCheckVerdict(answer, [page]),
  },
];

// ── Итог ────────────────────────────────────────────────────────────────────

/** Ответ на одно задание одним способом; `verdict: null` — модель не ответила. */
export interface CiteRun {
  readonly mode: CiteAskMode["name"];
  readonly expected: CiteCase["expected"];
  readonly verdict: CheckVerdict | null;
  readonly seconds: number;
}

export interface CiteModeSummary {
  readonly mode: CiteAskMode["name"];
  readonly total: number;
  readonly right: number;
  /** «Да» там, где утверждения нет: так неверная ссылка остаётся в тексте. */
  readonly falseConfirmed: number;
  /** «Нет» или неясно там, где утверждение есть: так верная ссылка пропадает. */
  readonly missed: number;
  readonly unclear: number;
  readonly failed: number;
  readonly averageSeconds: number;
}

const isRight = (run: CiteRun): boolean => run.verdict === run.expected;

export function summarizeCiteMode(
  mode: CiteAskMode["name"],
  runs: readonly CiteRun[],
): CiteModeSummary {
  const own = runs.filter((run) => run.mode === mode);
  const answered = own.filter((run) => run.verdict !== null);
  const positives = answered.filter((run) => run.expected === "confirmed");
  const negatives = answered.filter((run) => run.expected === "rejected");
  const seconds = own.reduce((sum, run) => sum + run.seconds, 0);
  return {
    mode,
    total: own.length,
    right: answered.filter(isRight).length,
    falseConfirmed: negatives.filter((run) => run.verdict === "confirmed")
      .length,
    missed: positives.filter((run) => run.verdict !== "confirmed").length,
    unclear: answered.filter((run) => run.verdict === "unclear").length,
    failed: own.length - answered.length,
    averageSeconds: own.length === 0 ? 0 : seconds / own.length,
  };
}

export function describeCiteSummary(
  summary: CiteModeSummary,
  label: string,
): string {
  const seconds = summary.averageSeconds.toFixed(1).replace(".", ",");
  const failed = summary.failed === 0 ? "" : `, без ответа ${summary.failed}`;
  return (
    `${label}: верно ${summary.right}/${summary.total}, ` +
    `ложных «да» ${summary.falseConfirmed}, пропущенных верных ${summary.missed}, ` +
    `неясных ${summary.unclear}${failed}, ~${seconds} с на вопрос`
  );
}
