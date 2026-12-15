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
import { describeError } from "../errors.js";
import { estimateTokens } from "../skills.js";
import type { QuantityRules } from "../chat/check.js";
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
    }
  | {
      readonly kind: "failed";
      readonly benchCase: BenchCase;
      readonly error: string;
    };

/** Ход и сколько токенов было бы в запросе без кэша. */
export interface PromptRead {
  readonly cost: TurnCost;
  readonly promptEstimate: number;
}

/** Служебный запрос и следующий за ним ход чата. */
export interface SideRequest {
  readonly side: TurnCost;
  readonly next: PromptRead;
}

export type CacheProbe =
  | {
      readonly kind: "measured";
      /** Обычный следующий ход: так выглядит кэш, который сохранился. */
      readonly followUp: PromptRead;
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

/** Меньше этой доли запроса прочитано заново — начало взято из кэша. */
const CACHED_SHARE = 0.5;

const secondsSince = (start: number): number =>
  (performance.now() - start) / 1000;

const NO_SOURCES = { sources: false } as const;

/** Сколько токенов в запросе следующего хода без кэша: инструкция, инструменты и история. */
function estimatePrompt(bench: Workbench): number {
  const prefix = bench.chatPrefix();
  const head =
    prefix === null
      ? 0
      : estimateTokens(prefix.system) +
        estimateTokens(JSON.stringify(prefix.tools));
  const history = bench
    .history()
    .reduce((sum, message) => sum + estimateTokens(message.content), 0);
  return head + history;
}

export const isCacheKept = (read: PromptRead): boolean =>
  read.cost.timing.promptTokens < read.promptEstimate * CACHED_SHARE;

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
  const { value, cost } = await measure<TurnResult>(meter, (onDelta) =>
    bench.ask(text, onDelta, signal, options),
  );
  if (!value.ok) throw new Error(value.error);
  return cost;
}

async function readNextTurn(
  bench: Workbench,
  meter: ChatMeter,
  text: string,
  signal: AbortSignal,
): Promise<PromptRead> {
  const promptEstimate = estimatePrompt(bench);
  const cost = await askMeasured(bench, meter, text, signal, NO_SOURCES);
  return { cost, promptEstimate };
}

async function startChat(bench: Workbench): Promise<void> {
  const problem = await bench.start();
  if (problem !== null) throw new Error(problem);
}

export async function runCase(
  bench: Workbench,
  meter: ChatMeter,
  benchCase: BenchCase,
  rules: QuantityRules,
  signal: AbortSignal,
): Promise<CaseRun> {
  try {
    await startChat(bench);
    const cost = await askMeasured(bench, meter, caseText(benchCase), signal);
    const facts = bench.lastFacts();
    if (facts === null) throw new Error("ответа нет в истории");
    const verdict = judgeCase(benchCase, facts, rules);
    return { kind: "answered", benchCase, verdict, cost };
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
  await startChat(bench);
  await askMeasured(bench, meter, OPENING_TURN, signal, NO_SOURCES);
  const followUp = await readNextTurn(bench, meter, FOLLOW_UP_TURN, signal);
  const separateSide = await askSeparately(bench, meter);
  const separateNext = await readNextTurn(
    bench,
    meter,
    AFTER_SEPARATE_TURN,
    signal,
  );
  const sharedSide = await askOnSharedPrefix(bench, meter, signal);
  const sharedNext = await readNextTurn(
    bench,
    meter,
    AFTER_SHARED_TURN,
    signal,
  );
  return {
    kind: "measured",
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
