/**
 * Учёт запросов к моделям: какой слой, какая модель, в каком состоянии, сколько токенов и времени.
 *
 * Зачем: за один ход чат спрашивает модель много раз — признаки вопроса, оценка каждой находки
 * (CRAG), ответ, сверка чисел, слои, фоновая проверка в облаке. Человек видит только ответ и не
 * понимает, на что ушли полминуты. Боковая панель показывает очередь этих запросов в моменте.
 *
 * Как: слой — метка, которую ставит код, запускающий работу (`withLayer`); через AsyncLocalStorage
 * она доходит до каждого запроса внутри, и сигнатуры функций не меняются. Запросы к Ollama
 * учитывает обёртка `fetch` (`trackOllama`), к облаку — cloud.ts по отчёту claude о вызове.
 * Сам учёт ничего не печатает и не пишет: файл для панели пишет ui/requests.ts.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** Где работает модель: локально в Ollama или в облаке (звено WB_CLOUD_CHAIN). */
export type RequestPlace = "local" | "cloud";

/**
 * Состояние запроса. «Ждёт» — отправлен, а модель ещё не начала писать: снаружи нельзя отличить
 * очередь Ollama от чтения длинного промпта, поэтому это одно состояние.
 */
export type RequestState =
  | { readonly kind: "waiting" }
  | { readonly kind: "writing"; readonly firstAt: number }
  | { readonly kind: "done"; readonly endedAt: number }
  | { readonly kind: "aborted"; readonly endedAt: number }
  | {
      readonly kind: "failed";
      readonly endedAt: number;
      readonly reason: string;
    };

export type FinishedState = Extract<RequestState, { readonly endedAt: number }>;

export interface TrackedRequest {
  readonly id: number;
  /** Слой: «ответ», «CRAG», «сверка чисел»; вложенные — через « › ». */
  readonly layer: string;
  readonly model: string;
  readonly place: RequestPlace;
  /** Когда отправлен, мс с эпохи. */
  readonly startedAt: number;
  readonly state: RequestState;
  /** Сколько токенов модель прочитала: у Ollama — без начала, взятого из кэша. */
  readonly read: number;
  /** Сколько написала; пока пишет — счёт по кускам потока. */
  readonly wrote: number;
  readonly costUsd: number;
}

/** Итог по модели за сессию. */
export interface ModelTotal {
  readonly model: string;
  readonly place: RequestPlace;
  readonly requests: number;
  readonly read: number;
  readonly wrote: number;
  readonly costUsd: number;
}

/** Что ушло к модели и что вернулось: то, что запрос сообщает о себе по ходу. */
export interface RequestHandle {
  /** Пришёл кусок ответа; `wrote` — сколько написано к этому моменту. */
  readonly progress: (wrote: number) => void;
  /** Модель отчиталась о вызове (claude — после каждого своего хода): прибавить. */
  readonly add: (usage: {
    read: number;
    wrote: number;
    costUsd: number;
  }) => void;
  /** Модель сменилась (облако передало ход следующему звену). */
  readonly rename: (model: string) => void;
  /** Ответ пришёл; счётчики — итоговые, если модель их дала. */
  readonly finish: (counters?: { read: number; wrote: number }) => void;
  readonly abort: () => void;
  readonly fail: (reason: string) => void;
}

const layers = new AsyncLocalStorage<readonly string[]>();

/** Слой без метки: кто-то спросил модель, не назвав, зачем. */
const UNNAMED = "служебный";

/** Выполнить работу под меткой слоя; запросы внутри получат её. Вложенная метка дописывается. */
export function withLayer<T>(name: string, work: () => T): T {
  const outer = layers.getStore() ?? [];
  return layers.run([...outer, name], work);
}

/** Метка только для работы без метки: главный ответ — «ответ», а пересчёт по просьбе проверки остаётся пересчётом. */
export function withDefaultLayer<T>(name: string, work: () => T): T {
  const outer = layers.getStore() ?? [];
  return outer.length === 0 ? layers.run([name], work) : work();
}

/** Метка слоя, в котором идёт этот код; `fallback` — если метки нет. */
export function currentLayer(fallback = UNNAMED): string {
  const path = layers.getStore();
  return path === undefined || path.length === 0 ? fallback : path.join(" › ");
}

/** Сколько завершённых запросов помнить: панели нужны последние, итог по моделям считается отдельно. */
const KEEP_FINISHED = 20;

export class RequestLedger {
  #next = 1;
  readonly #active = new Map<number, TrackedRequest>();
  #finished: TrackedRequest[] = [];
  readonly #totals = new Map<string, ModelTotal>();
  readonly #listeners = new Set<() => void>();
  readonly #clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.#clock = clock;
  }

  /** Подписка на изменения; возвращает отписку. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Идущие — в порядке отправки. */
  active(): readonly TrackedRequest[] {
    return [...this.#active.values()];
  }

  /** Завершённые — сначала последние. */
  finished(): readonly TrackedRequest[] {
    return this.#finished;
  }

  totals(): readonly ModelTotal[] {
    return [...this.#totals.values()];
  }

  /** Начать учёт запроса; слой — из метки, под которой идёт вызывающий код. */
  begin(start: {
    readonly model: string;
    readonly place: RequestPlace;
    readonly layer?: string;
  }): RequestHandle {
    const id = this.#next++;
    this.#active.set(id, {
      id,
      layer: start.layer ?? currentLayer(),
      model: start.model,
      place: start.place,
      startedAt: this.#clock(),
      state: { kind: "waiting" },
      read: 0,
      wrote: 0,
      costUsd: 0,
    });
    this.#emit();
    return this.#handle(id);
  }

  #handle(id: number): RequestHandle {
    const update = (
      change: (request: TrackedRequest) => TrackedRequest,
    ): void => {
      const request = this.#active.get(id);
      if (request === undefined) return;
      this.#active.set(id, change(request));
      this.#emit();
    };
    const end = (state: FinishedState): void => {
      const request = this.#active.get(id);
      if (request === undefined) return;
      this.#active.delete(id);
      this.#settle({ ...request, state });
    };
    return {
      progress: (wrote) =>
        update((r) => ({
          ...r,
          wrote: Math.max(r.wrote, wrote),
          state:
            r.state.kind === "waiting"
              ? { kind: "writing", firstAt: this.#clock() }
              : r.state,
        })),
      add: (usage) =>
        update((r) => ({
          ...r,
          read: r.read + usage.read,
          wrote: r.wrote + usage.wrote,
          costUsd: r.costUsd + usage.costUsd,
        })),
      rename: (model) => update((r) => ({ ...r, model })),
      finish: (counters) => {
        if (counters !== undefined)
          update((r) => ({ ...r, read: counters.read, wrote: counters.wrote }));
        end({ kind: "done", endedAt: this.#clock() });
      },
      abort: () => end({ kind: "aborted", endedAt: this.#clock() }),
      fail: (reason) => end({ kind: "failed", endedAt: this.#clock(), reason }),
    };
  }

  #settle(request: TrackedRequest): void {
    this.#finished = [request, ...this.#finished].slice(0, KEEP_FINISHED);
    const key = `${request.place}:${request.model}`;
    const total = this.#totals.get(key) ?? {
      model: request.model,
      place: request.place,
      requests: 0,
      read: 0,
      wrote: 0,
      costUsd: 0,
    };
    this.#totals.set(key, {
      ...total,
      requests: total.requests + 1,
      read: total.read + request.read,
      wrote: total.wrote + request.wrote,
      costUsd: total.costUsd + request.costUsd,
    });
    this.#emit();
  }

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}

/** Один учёт на процесс: его видят и обёртка fetch, и облако, и файл для панели. */
export const requests = new RequestLedger();

// ── Ollama ──────────────────────────────────────────────────────────────────

const requestUrl = (input: Parameters<typeof globalThis.fetch>[0]): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

/** Запросы, в которых модель читает и пишет; эмбеддинги и список моделей не учитываются. */
const isGeneration = (url: string): boolean =>
  url.endsWith("/api/chat") || url.endsWith("/api/generate");

function readModel(body: unknown): string {
  if (typeof body !== "string") return "?";
  try {
    const model = (JSON.parse(body) as { model?: unknown }).model;
    return typeof model === "string" ? model : "?";
  } catch {
    return "?";
  }
}

/** Строка потока Ollama: кусок ответа, итог со счётчиками или ошибка. */
type StreamLine =
  | { readonly kind: "piece" }
  | { readonly kind: "done"; readonly data: unknown }
  | { readonly kind: "error"; readonly reason: string }
  | { readonly kind: "other" };

export function readStreamLine(line: string): StreamLine {
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    return { kind: "other" };
  }
  if (typeof data !== "object" || data === null) return { kind: "other" };
  const record = data as Record<string, unknown>;
  if (typeof record.error === "string")
    return { kind: "error", reason: record.error };
  if (record.done === true) return { kind: "done", data };
  return { kind: "piece" };
}

const countOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Итоговые счётчики Ollama: прочитано заново (без кэша) и написано. */
function readCounters(data: unknown): { read: number; wrote: number } {
  const record = data as Record<string, unknown>;
  return {
    read: countOf(record.prompt_eval_count),
    wrote: countOf(record.eval_count),
  };
}

/** Дочитать копию ответа: куски — счёт написанного, последняя строка — итоговые счётчики. */
async function followStream(
  response: Response,
  handle: RequestHandle,
): Promise<void> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let pieces = 0;
  const take = (line: string): boolean => {
    if (line.trim() === "") return false;
    const read = readStreamLine(line);
    if (read.kind === "piece") handle.progress(++pieces);
    if (read.kind === "error") handle.fail(read.reason);
    if (read.kind !== "done") return read.kind === "error";
    handle.finish(readCounters(read.data));
    return true;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      if (lines.some(take)) return;
    }
    if (!take(buffer)) handle.abort();
  } catch {
    handle.abort();
  }
}

/**
 * `fetch`, который учитывает каждый запрос /api/chat и /api/generate: модель из тела запроса,
 * слой из метки, по ходу — сколько написано, в конце — счётчики Ollama. Ответ отдаётся как есть,
 * учёт читает его копию.
 */
export function trackOllama(
  base: typeof globalThis.fetch = globalThis.fetch,
  ledger: RequestLedger = requests,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (!isGeneration(requestUrl(input))) return base(input, init);
    const handle = ledger.begin({
      model: readModel(init?.body),
      place: "local",
    });
    let response: Response;
    try {
      response = await base(input, init);
    } catch (error) {
      if (init?.signal?.aborted === true) handle.abort();
      else handle.fail(error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (!response.ok || response.body === null) {
      handle.fail(`Ollama: ${response.status}`);
      return response;
    }
    void followStream(response.clone(), handle);
    return response;
  };
}
