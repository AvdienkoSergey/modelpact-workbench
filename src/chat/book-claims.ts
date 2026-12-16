/**
 * Числа со ссылкой на книгу: говорит ли фрагмент то же самое, что ответ.
 *
 * Зачем: проверка чисел (check.ts) считает число подтверждённым, если оно есть во фрагменте, на
 * который ссылается ответ. Но фрагмент бывает о другом. Контрольный прогон 2026-12-15: ответ про
 * развязывающий конденсатор взял «0,22–1,0 мкФ» у Ревича со стр. 210, где это конденсаторы у
 * стабилизатора, а нужная страница — 178. Число совпало, смысл — нет. Правило под тему тут не
 * поможет, нужен общий шаг: узкий вопрос «да/нет» по фрагменту для каждого такого утверждения.
 *
 * Как: утверждения с числами из фрагмента (findBookBackedClaims) по одному спрашиваются у модели
 * проверки (quality.ts → bookCheck: haiku, без облака — модель чата) с JSON-схемой «да/нет». «Нет» —
 * поиск страниц библиотеки по утверждению и тот же вопрос про каждую. Итог: подтверждено, сказано
 * на другой странице (её текст идёт модели чата в просьбе исправить ответ) или не подтверждено
 * нигде. Здесь чистые функции и обход утверждений; модель и библиотеку даёт вызывающий.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import type { Cloud, CloudLink } from "../cloud.js";
import { formatBookName, type PageText } from "../citation-check.js";
import { isNote, searchKnowledge } from "../kb/search.js";
import type { KnowledgeStore } from "../kb/store.js";
import type {
  BookBackedClaim,
  Fragment,
  RecomputeVerdict,
  TurnFacts,
} from "./check.js";

/** Больше утверждений за ход не спрашиваем: каждое — запрос к модели, а ход и так ~40 с. */
export const MAX_BOOK_CLAIMS = 4;
/** Сколько фрагментов поиска брать для утверждения, которое фрагмент хода не подтвердил. */
const SEARCH_HITS = 10;
/** Сколько разных страниц из них спросить у модели. */
const CANDIDATE_PAGES = 3;
/** Сколько знаков страницы уходит модели: и в вопрос проверки, и в просьбу исправить ответ. */
const MAX_PAGE_CHARS = 3000;

/** Ответ модели проверки про одну страницу. */
export type FoundVerdict = "found" | "not-found";

/** Итог одного утверждения. */
export type BookClaimOutcome =
  | { readonly kind: "confirmed"; readonly claim: BookBackedClaim }
  /** Фрагмент хода о другом, а сказано это на `page`. */
  | {
      readonly kind: "elsewhere";
      readonly claim: BookBackedClaim;
      readonly page: PageText;
    }
  /** Фрагмент хода о другом, и в библиотеке этого не нашлось. */
  | { readonly kind: "unsupported"; readonly claim: BookBackedClaim };

/** Фрагмент хода не подтвердил утверждение: его число надо исправить. */
export type MisplacedOutcome = Exclude<
  BookClaimOutcome,
  { readonly kind: "confirmed" }
>;

export const isMisplaced = (
  outcome: BookClaimOutcome,
): outcome is MisplacedOutcome => outcome.kind !== "confirmed";

// ── Вопрос модели ───────────────────────────────────────────────────────────

const FOUND_SCHEMA_OBJECT = {
  type: "object",
  properties: { found: { type: "string", enum: ["да", "нет"] } },
  required: ["found"],
};

function requireSchema(schema: JsonSchema | null): JsonSchema {
  if (schema === null)
    throw new Error("book-claims.ts: FOUND_SCHEMA is not a valid JSON schema");
  return schema;
}

/** «да/нет» схемой: короче ответа не бывает, и «скорее всего да» модель не напишет. */
export const FOUND_SCHEMA = requireSchema(jsonSchema(FOUND_SCHEMA_OBJECT));

const FOUND_SYSTEM =
  "Ты сверяешь утверждение с текстом книги. Отвечай только по этому тексту, не из своих знаний.";

/** Строка с вопросом человека; у замера вопроса нет — строки тоже. */
const describeAsked = (question: string): string =>
  question === "" ? "" : `Вопрос человека: ${question}\n`;

/**
 * Узкий вопрос: сказано ли в тексте то же самое — то же число про тот же предмет. Предмет задаёт
 * вопрос человека: «эти», «таких» в утверждении относятся к тому, о чём он спросил.
 */
export function buildFoundPrompt(
  claim: BookBackedClaim,
  page: PageText,
): string {
  const text = page.text.trim().slice(0, MAX_PAGE_CHARS);
  return (
    "Человек задал вопрос, в ответе есть утверждение. Говорит ли текст книги то же, что " +
    "утверждение: то же число или диапазон про тот же предмет? Предмет утверждения — то, о чём " +
    "спросил человек. Если число в тексте относится к другому предмету — ответ «нет».\n" +
    'Ответь JSON: {"found": "да"} или {"found": "нет"}.\n\n' +
    `Текст (${formatBookName(page.path)}, стр. ${page.page}):\n${text}\n\n` +
    describeAsked(claim.question) +
    `Утверждение из ответа: ${claim.sentence}`
  );
}

/** Ответ по FOUND_SCHEMA; что-то другое — null (модель не ответила по схеме). */
export function parseFound(answer: string): FoundVerdict | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { found } = parsed as Record<string, unknown>;
  if (found === "да") return "found";
  if (found === "нет") return "not-found";
  return null;
}

// ── Обход утверждений ───────────────────────────────────────────────────────

export interface BookClaimDeps {
  /** null — модель проверки недоступна или ответила не по схеме. */
  readonly askFound: (
    claim: BookBackedClaim,
    page: PageText,
  ) => Promise<FoundVerdict | null>;
  /** Страницы библиотеки, похожие на утверждение, без страницы его фрагмента. */
  readonly searchPages: (claim: BookBackedClaim) => Promise<PageText[]>;
}

/** Фрагмент хода как страница для вопроса: модель видела именно этот текст. */
const toPageText = (fragment: Fragment): PageText => ({
  path: fragment.path,
  page: fragment.page ?? 0,
  text: fragment.text,
});

/** Первая страница поиска, где модель нашла утверждение; null — ни одной. Неясный ответ — не «да». */
async function findPageWithClaim(
  claim: BookBackedClaim,
  deps: BookClaimDeps,
): Promise<PageText | null> {
  const pages = await deps.searchPages(claim);
  for (const page of pages) {
    const verdict = await deps.askFound(claim, page);
    if (verdict === "found") return page;
  }
  return null;
}

async function checkOneClaim(
  claim: BookBackedClaim,
  deps: BookClaimDeps,
): Promise<BookClaimOutcome | null> {
  const verdict = await deps.askFound(claim, toPageText(claim.fragment));
  if (verdict === null) return null;
  if (verdict === "found") return { kind: "confirmed", claim };
  const page = await findPageWithClaim(claim, deps);
  return page === null
    ? { kind: "unsupported", claim }
    : { kind: "elsewhere", claim, page };
}

/**
 * Итог первых MAX_BOOK_CLAIMS утверждений. null — модель проверки не ответила на первый же вопрос
 * о фрагменте: проверка не сделана, и это не то же, что «всё подтверждено».
 */
export async function checkBookClaims(
  claims: readonly BookBackedClaim[],
  deps: BookClaimDeps,
): Promise<BookClaimOutcome[] | null> {
  const outcomes: BookClaimOutcome[] = [];
  for (const claim of claims.slice(0, MAX_BOOK_CLAIMS)) {
    const outcome = await checkOneClaim(claim, deps);
    if (outcome === null) return null;
    outcomes.push(outcome);
  }
  return outcomes;
}

// ── Просьба исправить ответ ─────────────────────────────────────────────────

const describeFragment = (fragment: Fragment): string =>
  `фрагмент [${fragment.n}], ${formatBookName(fragment.path)}, стр. ${fragment.page ?? "?"}`;

const formatPageCite = (page: PageText): string =>
  `[${formatBookName(page.path)}, стр. ${page.page}]`;

function describeMisplaced(outcome: MisplacedOutcome): string {
  const numbers = outcome.claim.raws.join(", ");
  const where = describeFragment(outcome.claim.fragment);
  if (outcome.kind === "unsupported")
    return (
      `- ${numbers} (${where}): там это сказано о другом, и в библиотеке подтверждения нет. ` +
      "Убери это число или прямо скажи, что оно из общих знаний."
    );
  const text = outcome.page.text.trim().slice(0, MAX_PAGE_CHARS);
  return (
    `- ${numbers} (${where}): там это сказано о другом. Об этом самом сказано на ` +
    `${formatPageCite(outcome.page)}:\n«${text}»\nВозьми число отсюда и сошлись так: ${formatPageCite(outcome.page)}.`
  );
}

/**
 * Отдельный запрос модели: вопрос, её ответ и какие числа взяты не из того места. Ответ правится
 * на месте, а не новым ходом: в истории и конспекте остаётся один исправленный ответ. null — править
 * нечего.
 */
export function buildRelocatePrompt(
  question: string,
  answer: string,
  outcomes: readonly BookClaimOutcome[],
): string | null {
  const misplaced = outcomes.filter(isMisplaced);
  if (misplaced.length === 0) return null;
  return (
    `Вопрос человека:\n${question}\n\nТвой ответ:\n${answer}\n\n` +
    "Проверка нашла, что числа из книги в этом ответе взяты не из того места:\n" +
    misplaced.map(describeMisplaced).join("\n") +
    "\n\nИсправь в ответе только эти числа и их ссылки, остальной текст оставь как есть. " +
    "Напиши исправленный ответ целиком, без пояснений и извинений."
  );
}

/**
 * Страницы, найденные взамен, как фрагменты хода: на них ссылается исправленный ответ, и проверка
 * чисел должна считать их источником. Номера — после фрагментов хода.
 */
export function buildFoundFragments(
  outcomes: readonly BookClaimOutcome[],
  fragments: readonly Fragment[],
): Fragment[] {
  const pages = outcomes.flatMap((o) =>
    o.kind === "elsewhere" ? [o.page] : [],
  );
  const last = Math.max(0, ...fragments.map((f) => f.n));
  return pages.map((page, i) => ({
    n: last + i + 1,
    cite: `${formatBookName(page.path)}, стр. ${page.page}`,
    path: page.path,
    page: page.page,
    text: page.text,
  }));
}

/** Исправлено ли утверждение: его чисел больше нет или ответ ссылается на найденную страницу. */
function isResolved(outcome: MisplacedOutcome, answer: string): boolean {
  const numbersGone = outcome.claim.raws.every((raw) => !answer.includes(raw));
  if (numbersGone) return true;
  return (
    outcome.kind === "elsewhere" && answer.includes(`стр. ${outcome.page.page}`)
  );
}

/** Исправление остаётся, если неверно привязанных чисел стало меньше. */
export function judgeRelocation(
  outcomes: readonly BookClaimOutcome[],
  answer: string,
): RecomputeVerdict {
  const misplaced = outcomes.filter(isMisplaced);
  const left = misplaced.filter((o) => !isResolved(o, answer)).length;
  if (left >= misplaced.length)
    return { kind: "not-better", before: misplaced.length, after: left };
  return { kind: "keep" };
}

/** Итог для замера и строки на экране. */
export interface BookClaimTally {
  readonly confirmed: number;
  readonly elsewhere: number;
  readonly unsupported: number;
}

export function tallyBookClaims(
  outcomes: readonly BookClaimOutcome[],
): BookClaimTally {
  const count = (kind: BookClaimOutcome["kind"]): number =>
    outcomes.filter((o) => o.kind === kind).length;
  return {
    confirmed: count("confirmed"),
    elsewhere: count("elsewhere"),
    unsupported: count("unsupported"),
  };
}

/** Строка для человека: что проверено и что не подтвердилось. */
export function describeBookClaims(
  outcomes: readonly BookClaimOutcome[],
): string {
  const misplaced = outcomes.filter(isMisplaced);
  const confirmed = outcomes.length - misplaced.length;
  const parts = misplaced.map((o) =>
    o.kind === "elsewhere"
      ? `${o.claim.raws.join(", ")} — фрагмент о другом, сказано на ${formatPageCite(o.page)}`
      : `${o.claim.raws.join(", ")} — фрагмент о другом, в библиотеке не нашлось`,
  );
  return [`числа со ссылкой: подтверждено ${confirmed}`, ...parts].join("; ");
}

// ── Модель и библиотека ─────────────────────────────────────────────────────

/** Как спросить модель проверки: модель чата — через её сессию, другая — звеном облака или Ollama. */
export interface FoundTransport {
  readonly chatModel: string;
  readonly askChat: (
    prompt: string,
    schema: JsonSchema,
  ) => Promise<string | null>;
  readonly cloud: Cloud;
  readonly signal?: AbortSignal;
}

/**
 * Как задать вопрос модели проверки. Общий — по-русски с JSON «да/нет». MiniCheck (bespoke-minicheck,
 * arXiv 2404.10774) обучен ровно на этот вопрос в своём формате: `Document:` и `Claim:`, ответ Yes/No.
 * Это протокол модели, а не правило под тему: другой запрос она понимает хуже.
 */
interface FoundProtocol {
  readonly system: string;
  readonly buildPrompt: (claim: BookBackedClaim, page: PageText) => string;
  readonly schema: JsonSchema;
  readonly parse: (answer: string) => FoundVerdict | null;
}

const GENERAL_PROTOCOL: FoundProtocol = {
  system: FOUND_SYSTEM,
  buildPrompt: buildFoundPrompt,
  schema: FOUND_SCHEMA,
  parse: parseFound,
};

/** Ответ MiniCheck схемой — JSON-строка "Yes" или "No": декодер не даст написать ничего другого. */
const MINICHECK_SCHEMA = requireSchema(
  jsonSchema({ type: "string", enum: ["Yes", "No"] }),
);

const describeMiniCheckClaim = (claim: BookBackedClaim): string =>
  claim.question === ""
    ? claim.sentence
    : `${claim.sentence} (ответ на вопрос: ${claim.question})`;

/** MiniCheck знает только `Document:` и `Claim:`: вопрос идёт в утверждение, чтобы предмет был в нём. */
export const buildMiniCheckPrompt = (
  claim: BookBackedClaim,
  page: PageText,
): string =>
  `Document: ${page.text.trim().slice(0, MAX_PAGE_CHARS)}\n` +
  `Claim: ${describeMiniCheckClaim(claim)}`;

export function parseMiniCheck(answer: string): FoundVerdict | null {
  const word = answer.replace(/"/g, "").trim().toLowerCase();
  if (word.startsWith("yes")) return "found";
  if (word.startsWith("no")) return "not-found";
  return null;
}

const MINICHECK_PROTOCOL: FoundProtocol = {
  system: "",
  buildPrompt: buildMiniCheckPrompt,
  schema: MINICHECK_SCHEMA,
  parse: parseMiniCheck,
};

const isMiniCheck = (link: CloudLink): boolean =>
  link.kind === "ollama" && /minicheck/i.test(link.model);

export const pickFoundProtocol = (link: CloudLink): FoundProtocol =>
  isMiniCheck(link) ? MINICHECK_PROTOCOL : GENERAL_PROTOCOL;

/** Одна модель проверки: модель чата — через её сессию, другая — звеном облака или Ollama. */
function makeAskOneLink(
  link: CloudLink,
  transport: FoundTransport,
): BookClaimDeps["askFound"] {
  const protocol = pickFoundProtocol(link);
  const isChatModel =
    link.kind === "ollama" && link.model === transport.chatModel;
  const accept = (answer: string): boolean => protocol.parse(answer) !== null;
  return async (claim, page) => {
    const prompt = protocol.buildPrompt(claim, page);
    if (isChatModel) {
      const text = await transport.askChat(
        `${protocol.system}\n\n${prompt}`,
        protocol.schema,
      );
      return text === null ? null : protocol.parse(text);
    }
    const answer = await transport.cloud.askLink(link, {
      system: protocol.system,
      prompt,
      schema: protocol.schema,
      accept,
      ...(transport.signal === undefined ? {} : { signal: transport.signal }),
    });
    return answer.kind === "answered" ? protocol.parse(answer.text) : null;
  };
}

/** Модели проверки по порядку: отвечает первая, что смогла (облако выключено — следующая). */
export function makeAskFound(
  links: readonly CloudLink[],
  transport: FoundTransport,
): BookClaimDeps["askFound"] {
  const askers = links.map((link) => makeAskOneLink(link, transport));
  return async (claim, page) => {
    for (const ask of askers) {
      const verdict = await ask(claim, page);
      if (verdict !== null) return verdict;
    }
    return null;
  };
}

const pageKey = (path: string, page: number): string => `${path}#${page}`;

/**
 * Поиск страниц по утверждению вместе с вопросом: одно предложение без предмета («номинал для таких
 * целей») находит ту же страницу о другом. Книги, без страницы самого фрагмента, без повторов.
 */
export function makeSearchPages(
  store: KnowledgeStore,
  minScore: number,
): BookClaimDeps["searchPages"] {
  return async (claim) => {
    const query = `${claim.question}\n${claim.sentence}`;
    const hits = await searchKnowledge(store, query, SEARCH_HITS, minScore);
    const own = pageKey(claim.fragment.path, claim.fragment.page ?? -1);
    const keys = hits.flatMap((hit) =>
      hit.page === null || isNote(hit.path)
        ? []
        : [{ path: hit.path, page: hit.page }],
    );
    const fresh = keys.filter((k) => pageKey(k.path, k.page) !== own);
    const unique = fresh.filter(
      (k, i) =>
        fresh.findIndex(
          (o) => pageKey(o.path, o.page) === pageKey(k.path, k.page),
        ) === i,
    );
    return unique.slice(0, CANDIDATE_PAGES).map((k) => ({
      ...k,
      text: store.pageText(k.path, k.page),
    }));
  };
}

// ── Шаг после ответа: сверить и, если нужно, исправить ─────────────────────

export interface SettleBookDeps extends BookClaimDeps {
  /** Отдельный запрос к модели чата; null — не ответила. */
  readonly askOnce: (prompt: string) => Promise<string | null>;
  /** Заменить последний ответ исправленным и добавить фрагменты хода. */
  readonly replaceAnswer: (
    answer: string,
    fragments: readonly Fragment[],
  ) => Promise<void>;
}

/** Что сделала сверка: ничего не проверяла, проверила, проверила и исправила ответ. */
export type BookSettlement =
  | { readonly kind: "nothing" }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "checked";
      readonly outcomes: readonly BookClaimOutcome[];
      readonly fix: BookFix;
    };

export type BookFix =
  | { readonly kind: "not-needed" }
  | { readonly kind: "kept"; readonly answer: string }
  | { readonly kind: "rejected"; readonly reason: string };

/** Исправление модели, если оно лучше; иначе почему нет. */
async function fixMisplaced(
  facts: TurnFacts,
  outcomes: readonly BookClaimOutcome[],
  deps: SettleBookDeps,
): Promise<BookFix> {
  const prompt = buildRelocatePrompt(facts.question, facts.answer, outcomes);
  if (prompt === null) return { kind: "not-needed" };
  const fixed = await deps.askOnce(prompt);
  if (fixed === null) return { kind: "rejected", reason: "модель не ответила" };
  const answer = fixed.trim();
  const verdict = judgeRelocation(outcomes, answer);
  if (verdict.kind !== "keep")
    return { kind: "rejected", reason: "числа остались прежними" };
  const found = buildFoundFragments(outcomes, facts.fragments);
  await deps.replaceAnswer(answer, found);
  return { kind: "kept", answer };
}

/**
 * Сверить числа со ссылкой в последнем ответе и исправить неверно привязанные. `fixWanted: false` —
 * только сверить (WB_CHECK_RETRY=off).
 */
export async function settleBookClaims(
  facts: TurnFacts,
  claims: readonly BookBackedClaim[],
  deps: SettleBookDeps,
  fixWanted: boolean,
): Promise<BookSettlement> {
  if (claims.length === 0) return { kind: "nothing" };
  const outcomes = await checkBookClaims(claims, deps);
  if (outcomes === null) return { kind: "unavailable" };
  const fix = fixWanted
    ? await fixMisplaced(facts, outcomes, deps)
    : { kind: "not-needed" as const };
  return { kind: "checked", outcomes, fix };
}
