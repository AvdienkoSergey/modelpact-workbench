/**
 * Прогон `wb bench` через настоящий чат: задания предмета и проверка кэша Ollama.
 *
 * Зачем: прежде чем дробить ход на шаги (отдельный запрос на расчёт, проверку ссылок), нужно знать
 * две вещи. Помогает ли шаг качеству — это меряют задания. И сколько стоит лишний запрос к модели:
 * если он вытесняет из кэша Ollama начало разговора, следующий ход перечитывает всю историю.
 *
 * Как: каждое задание — новый разговор в Workbench, как у человека. Кэш проверяется так: обычный
 * следующий ход; ход после отдельного служебного запроса (askOnce, без истории); ход после
 * служебного запроса в той же сессии, который потом убирается из истории.
 */
import { cite } from "../kb/search.js";
import type { GradedSearch } from "../chat/grade.js";
import { describeError } from "../errors.js";
import type { QuantityRules, TurnFacts } from "../chat/check.js";
import type { BookClaimTally } from "../chat/book-claims.js";
import type { LayerTally } from "../chat/layers.js";
import type { TurnResult, Workbench } from "../chat/workbench.js";
import type { ChatTiming } from "../ollama.js";
import {
  caseText,
  judgeCase,
  type BenchCase,
  type CaseVerdict,
} from "./cases.js";
import { sumTimings, type ChatMeter } from "./meter.js";

/** Цена одного хода: время на часах и счётчики Ollama всех его запросов. */
export interface TurnCost {
  readonly seconds: number;
  /** Через сколько секунд пришёл первый кусок ответа; null — ответа потоком не было. */
  readonly firstTokenSeconds: number | null;
  readonly requests: number;
  readonly timing: ChatTiming;
}

export type CaseRun =
  | {
      readonly kind: "answered";
      readonly benchCase: BenchCase;
      readonly verdict: CaseVerdict;
      readonly cost: TurnCost;
      /** Текст ответа без служебных вставок: по неверному видно, в чём ошибка. */
      readonly answer: string;
      /** Что слои цикла уточнений сказали о числах без источника; null — не сверяли. */
      readonly layers: LayerTally | null;
      /** Сверка чисел со ссылкой по фрагментам (chat/book-claims.ts); null — не сверяли. */
      readonly book: BookCheckResult | null;
      /** Отбор находок поиска до ответа (chat/grade.ts); null — поиска или отбора не было. */
      readonly grading: SourceGrading | null;
    }
  | {
      readonly kind: "failed";
      readonly benchCase: BenchCase;
      readonly error: string;
    };

/** Служебный запрос и следующий за ним ход чата. */
export interface SideRequest {
  readonly side: TurnCost;
  readonly next: TurnCost;
}

/**
 * Ollama считает в `prompt_eval_count` и токены, взятые из кэша (замер 2026-12-15: 4067 токенов
 * за 0,5 с при чтении ~210 ток/с). Поэтому о кэше судим по времени чтения, сравнивая с двумя
 * образцами: новый разговор (инструкция читается заново) и обычный следующий ход.
 */
export type CacheProbe =
  | {
      readonly kind: "measured";
      /** Первый ход нового разговора: так выглядит чтение без кэша. */
      readonly opening: TurnCost;
      /** Обычный следующий ход: так выглядит кэш, который сохранился. */
      readonly followUp: TurnCost;
      /** Отдельная сессия без истории, как у /squeeze. */
      readonly separate: SideRequest;
      /** Тот же разговор плюс служебный вопрос, который потом убирается. */
      readonly shared: SideRequest;
    }
  | { readonly kind: "failed"; readonly error: string };

/** Ходы проверки кэша: короткие, чтобы время ушло на чтение запроса, а не на ответ. */
const OPENING_TURN =
  "Ответь одним коротким предложением: чем ты можешь помочь?";
const FOLLOW_UP_TURN =
  "Назови одну вещь, с которой стоит начать новичку. Одним предложением.";
const AFTER_SEPARATE_TURN =
  "А что стоит сделать следующим? Одним предложением.";
const AFTER_SHARED_TURN = "И ещё один совет, одним предложением.";

/** Служебный вопрос: короткий, как будущие узкие шаги (да/нет, JSON). */
const SIDE_PROMPT = "Ответь одним словом: да или нет. Небо синее?";

/** Во сколько раз дольше обычного следующего хода ещё можно читать, чтобы кэш считался целым. */
const CACHED_SLOWDOWN = 2;
/** Запас на разброс: доли секунды на коротком чтении не говорят о сброшенном кэше. */
const CACHED_SLACK_SECONDS = 1;

const secondsSince = (start: number): number =>
  (performance.now() - start) / 1000;

const NO_SOURCES = { sources: false } as const;

/** Кэш цел, если ход после служебного запроса читается почти так же быстро, как обычный следующий. */
export const isCacheKept = (next: TurnCost, followUp: TurnCost): boolean =>
  next.timing.promptSeconds <=
  followUp.timing.promptSeconds * CACHED_SLOWDOWN + CACHED_SLACK_SECONDS;

async function measure<T>(
  meter: ChatMeter,
  run: (onDelta: () => void) => Promise<T>,
): Promise<{ readonly value: T; readonly cost: TurnCost }> {
  await meter.take();
  const start = performance.now();
  let firstTokenSeconds: number | null = null;
  const value = await run(() => {
    firstTokenSeconds ??= secondsSince(start);
  });
  const seconds = secondsSince(start);
  const timings = await meter.take();
  const cost: TurnCost = {
    seconds,
    firstTokenSeconds,
    requests: timings.length,
    timing: sumTimings(timings),
  };
  return { value, cost };
}

/** Ход чата с замером; неудачный ход — ошибка с текстом Workbench. */
async function askMeasured(
  bench: Workbench,
  meter: ChatMeter,
  text: string,
  signal: AbortSignal,
  options: { readonly sources?: boolean } = {},
): Promise<TurnCost> {
  const turn = await askTurnMeasured(bench, meter, text, signal, options);
  return turn.cost;
}

/** Ход чата с замером и срезанным хвостом «Хочешь…?»; неудачный ход — ошибка с текстом Workbench. */
async function askTurnMeasured(
  bench: Workbench,
  meter: ChatMeter,
  text: string,
  signal: AbortSignal,
  options: { readonly sources?: boolean } = {},
): Promise<{ readonly cost: TurnCost; readonly cutTail: string | null }> {
  const { value, cost } = await measure<TurnResult>(meter, (onDelta) =>
    bench.ask(text, onDelta, signal, options),
  );
  if (!value.ok) throw new Error(value.error);
  return { cost, cutTail: value.cutTail };
}

async function startChat(bench: Workbench): Promise<void> {
  const problem = await bench.start();
  if (problem !== null) throw new Error(problem);
}

/** Сверка чисел без источника слоями после ответа; null — сверять нечего или нечем. */
export type SettleNumbers = (
  facts: TurnFacts,
  unsourced: readonly string[],
) => Promise<LayerTally | null>;

/** Итог сверки чисел со ссылкой в одном ответе: что сказала модель проверки и исправлен ли ответ. */
export interface BookCheckResult extends BookClaimTally {
  readonly fixed: boolean;
}

/** Сколько находок поиска оценено и сколько убрано как не по вопросу. */
export interface SourceGrading {
  readonly graded: number;
  readonly dropped: number;
  readonly retried: boolean;
  /** Ссылки на убранные находки («Revich, стр. 210»): по ним видно, не потерял ли отбор нужное. */
  readonly droppedCites: readonly string[];
}

const readSourceGrading = (
  graded: GradedSearch | null,
): SourceGrading | null =>
  graded === null
    ? null
    : {
        graded: graded.graded,
        dropped: graded.dropped,
        retried: graded.retried,
        droppedCites: graded.droppedHits.map(cite),
      };

/** Сверка чисел со ссылкой после ответа, как в чате; null — сверять нечего или модель не ответила. */
export type SettleBook = (facts: TurnFacts) => Promise<BookCheckResult | null>;

export async function runCase(
  bench: Workbench,
  meter: ChatMeter,
  benchCase: BenchCase,
  rules: QuantityRules,
  signal: AbortSignal,
  settle: SettleNumbers | null = null,
  settleBook: SettleBook | null = null,
): Promise<CaseRun> {
  try {
    await startChat(bench);
    const { cost, cutTail } = await askTurnMeasured(
      bench,
      meter,
      caseText(benchCase),
      signal,
    );
    const answered = bench.lastFacts();
    if (answered === null) throw new Error("ответа нет в истории");
    const grading = readSourceGrading(bench.lastGrading());
    // Сверка может заменить ответ исправленным: судим уже его, как увидел бы человек.
    const book = settleBook === null ? null : await settleBook(answered);
    const facts = bench.lastFacts() ?? answered;
    const verdict = judgeCase(benchCase, facts, rules, cutTail);
    const hasNumbers = verdict.unsourced.length > 0;
    const layers =
      settle !== null && hasNumbers
        ? await settle(facts, verdict.unsourced)
        : null;
    return {
      kind: "answered",
      benchCase,
      verdict,
      cost,
      answer: facts.answer,
      layers,
      book,
      grading,
    };
  } catch (error) {
    return { kind: "failed", benchCase, error: describeError(error) };
  }
}

async function askSeparately(
  bench: Workbench,
  meter: ChatMeter,
): Promise<TurnCost> {
  const { value, cost } = await measure(meter, () =>
    bench.askOnce(SIDE_PROMPT),
  );
  if (value === null) throw new Error("служебный запрос не прошёл");
  return cost;
}

/** Служебный вопрос в том же разговоре; после него история возвращается к прежней. */
async function askOnSharedPrefix(
  bench: Workbench,
  meter: ChatMeter,
  signal: AbortSignal,
): Promise<TurnCost> {
  const previous = bench.lastFacts();
  if (previous === null) throw new Error("в разговоре ещё нет ответа");
  const cost = await askMeasured(bench, meter, SIDE_PROMPT, signal, NO_SOURCES);
  const problem = await bench.undoLastTurn(previous);
  if (problem !== null) throw new Error(problem);
  return cost;
}

async function measureCache(
  bench: Workbench,
  meter: ChatMeter,
  signal: AbortSignal,
): Promise<CacheProbe> {
  const ask = (text: string): Promise<TurnCost> =>
    askMeasured(bench, meter, text, signal, NO_SOURCES);
  await startChat(bench);
  const opening = await ask(OPENING_TURN);
  const followUp = await ask(FOLLOW_UP_TURN);
  const separateSide = await askSeparately(bench, meter);
  const separateNext = await ask(AFTER_SEPARATE_TURN);
  const sharedSide = await askOnSharedPrefix(bench, meter, signal);
  const sharedNext = await ask(AFTER_SHARED_TURN);
  return {
    kind: "measured",
    opening,
    followUp,
    separate: { side: separateSide, next: separateNext },
    shared: { side: sharedSide, next: sharedNext },
  };
}

export async function probeCache(
  bench: Workbench,
  meter: ChatMeter,
  signal: AbortSignal,
): Promise<CacheProbe> {
  try {
    return await measureCache(bench, meter, signal);
  } catch (error) {
    return { kind: "failed", error: describeError(error) };
  }
}
