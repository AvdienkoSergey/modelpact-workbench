/**
 * Очередь запросов к моделям на диске: data/requests.json, который пишет чат и читает панель.
 *
 * Зачем: панель — отдельный процесс (см. snapshot.ts). Очередь меняется много раз в секунду,
 * пока модель пишет, поэтому она лежит в своём файле: большой снимок чата не переписывается на
 * каждый токен.
 *
 * Как: чат пишет файл не чаще раза в REQUESTS_WRITE_MS через временный файл и rename; панель
 * разбирает его тем же способом, что снимок, — неверный файл даёт причину, а не странную панель.
 */
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { config } from "../config.js";
import { describeError } from "../errors.js";
import type { ModelTotal, RequestLedger, TrackedRequest } from "../requests.js";
import {
  array,
  literal,
  object,
  refined,
  tagged,
  type Decoder,
} from "./decode.js";
import {
  type Count,
  type Label,
  type Pid,
  type Result,
  clampCount,
  fail,
  labelOr,
  ok,
  parseCount,
  parseLabel,
  parsePid,
} from "./refine.js";

export const REQUESTS_FILE = resolve(config.paths.data, "requests.json");
export const REQUESTS_VERSION = 1;
/** Чаще четырёх раз в секунду панель всё равно не перерисовывается. */
export const REQUESTS_WRITE_MS = 250;
/** Сколько завершённых запросов класть в файл: панель покажет не больше. */
const FINISHED_IN_FILE = 12;

/** Деньги: число ≥ 0, не обязательно целое. */
export type Usd = number & { readonly usd: true };
const parseUsd = (n: unknown): Result<Usd> =>
  typeof n === "number" && Number.isFinite(n) && n >= 0
    ? ok(n as Usd)
    : fail(`ожидалась сумма ≥ 0, а не ${JSON.stringify(n)}`);

/** Миллисекунды с эпохи. */
export type Millis = Count;

export type QueueState =
  | { readonly kind: "waiting" }
  | { readonly kind: "writing"; readonly firstAt: Millis }
  | { readonly kind: "done"; readonly endedAt: Millis }
  | { readonly kind: "aborted"; readonly endedAt: Millis }
  | {
      readonly kind: "failed";
      readonly endedAt: Millis;
      readonly reason: Label;
    };

export interface QueueItem {
  readonly layer: Label;
  readonly model: Label;
  readonly place: "local" | "cloud";
  readonly startedAt: Millis;
  readonly state: QueueState;
  readonly read: Count;
  readonly wrote: Count;
  readonly costUsd: Usd;
}

export interface QueueTotal {
  readonly model: Label;
  readonly place: "local" | "cloud";
  readonly requests: Count;
  readonly read: Count;
  readonly wrote: Count;
  readonly costUsd: Usd;
}

export interface RequestQueue {
  readonly version: typeof REQUESTS_VERSION;
  readonly pid: Pid;
  /** Когда записан, мс. */
  readonly at: Millis;
  /** Идущие, в порядке отправки. */
  readonly active: readonly QueueItem[];
  /** Завершённые, сначала последние. */
  readonly finished: readonly QueueItem[];
  readonly totals: readonly QueueTotal[];
}

// ── Сборка из учёта ────────────────────────────────────────────────────────

const usd = (n: number): Usd => (Number.isFinite(n) && n > 0 ? n : 0) as Usd;

function toState(state: TrackedRequest["state"]): QueueState {
  switch (state.kind) {
    case "waiting":
      return state;
    case "writing":
      return { kind: "writing", firstAt: clampCount(state.firstAt) };
    case "done":
    case "aborted":
      return { kind: state.kind, endedAt: clampCount(state.endedAt) };
    case "failed":
      return {
        kind: "failed",
        endedAt: clampCount(state.endedAt),
        reason: labelOr(state.reason, "ошибка"),
      };
  }
}

const toItem = (request: TrackedRequest): QueueItem => ({
  layer: labelOr(request.layer, "служебный"),
  model: labelOr(request.model, "модель"),
  place: request.place,
  startedAt: clampCount(request.startedAt),
  state: toState(request.state),
  read: clampCount(request.read),
  wrote: clampCount(request.wrote),
  costUsd: usd(request.costUsd),
});

const toTotal = (total: ModelTotal): QueueTotal => ({
  model: labelOr(total.model, "модель"),
  place: total.place,
  requests: clampCount(total.requests),
  read: clampCount(total.read),
  wrote: clampCount(total.wrote),
  costUsd: usd(total.costUsd),
});

export function buildQueue(
  ledger: RequestLedger,
  pid: number = process.pid,
  at: number = Date.now(),
): RequestQueue {
  return {
    version: REQUESTS_VERSION,
    pid: (pid > 0 ? pid : 1) as Pid,
    at: clampCount(at),
    active: ledger.active().map(toItem),
    finished: ledger.finished().slice(0, FINISHED_IN_FILE).map(toItem),
    totals: ledger.totals().map(toTotal),
  };
}

// ── Разбор с диска ─────────────────────────────────────────────────────────

const count = refined(parseCount);
const label = refined(parseLabel);
const place = literal("local", "cloud");
const money = refined(parseUsd);

const stateDecoder: Decoder<QueueState> = tagged({
  waiting: object({ kind: literal("waiting") }),
  writing: object({ kind: literal("writing"), firstAt: count }),
  done: object({ kind: literal("done"), endedAt: count }),
  aborted: object({ kind: literal("aborted"), endedAt: count }),
  failed: object({ kind: literal("failed"), endedAt: count, reason: label }),
});

const itemDecoder: Decoder<QueueItem> = object({
  layer: label,
  model: label,
  place,
  startedAt: count,
  state: stateDecoder,
  read: count,
  wrote: count,
  costUsd: money,
});

const queueDecoder: Decoder<RequestQueue> = object({
  version: literal(REQUESTS_VERSION),
  pid: refined(parsePid),
  at: count,
  active: array(itemDecoder),
  finished: array(itemDecoder),
  totals: array(
    object({
      model: label,
      place,
      requests: count,
      read: count,
      wrote: count,
      costUsd: money,
    }),
  ),
});

export const parseQueue = (input: unknown): Result<RequestQueue> =>
  queueDecoder(input, "");

/** Что на диске: файла нет (чат ещё ничего не спрашивал), файл не разобрать или очередь. */
export type StoredQueue =
  | { readonly kind: "missing" }
  | { readonly kind: "broken"; readonly reason: string }
  | { readonly kind: "ok"; readonly queue: RequestQueue };

export function readQueue(file = REQUESTS_FILE): StoredQueue {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { kind: "missing" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { kind: "broken", reason: `не JSON: ${describeError(error)}` };
  }
  const parsed = parseQueue(json);
  return parsed.ok
    ? { kind: "ok", queue: parsed.value }
    : { kind: "broken", reason: parsed.error };
}

export async function writeQueue(
  queue: RequestQueue,
  file = REQUESTS_FILE,
): Promise<void> {
  await mkdir(resolve(file, ".."), { recursive: true });
  // Через временный файл: панель никогда не видит наполовину записанный JSON.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(queue)}\n`);
  await rename(tmp, file);
}

/**
 * Писать очередь в файл, пока идёт чат: сразу при старте и после изменений, не чаще раза в
 * REQUESTS_WRITE_MS. Ошибка записи не мешает чату: панель покажет прошлое. Возвращает остановку.
 */
export function publishQueue(
  ledger: RequestLedger,
  file = REQUESTS_FILE,
): () => void {
  let timer: NodeJS.Timeout | null = null;
  let writing: Promise<void> = Promise.resolve();
  const write = (): void => {
    timer = null;
    writing = writing
      .then(() => writeQueue(buildQueue(ledger), file))
      .catch(() => undefined);
  };
  const soon = (): void => {
    timer ??= setTimeout(write, REQUESTS_WRITE_MS).unref();
  };
  const unsubscribe = ledger.onChange(soon);
  write();
  return () => {
    unsubscribe();
    if (timer !== null) clearTimeout(timer);
  };
}
