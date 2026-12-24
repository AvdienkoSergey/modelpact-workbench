/**
 * Прямые вызовы Ollama — только то, чего нет в контракте modelpact.
 *
 * Зачем: провайдер сам скачал бы недостающую модель, а это гигабайты. Поэтому `wb doctor` и поиск
 * сначала проверяют, что Ollama запущена и модели есть, и предлагают `ollama pull`. Здесь же
 * запросы прогрева.
 *
 * Как: картинки, `think`, потолок длины ответа и флаг обрыва идут через контракт (modelpact 2.3,
 * modelpact-providers 1.3): см. `chat/workbench.ts`. Эмбеддинги — через
 * `makeOllamaEmbeddingProvider`. Температуры в контракте нет: `withTemperature` добавляет её в
 * /api/chat через `fetch` провайдера.
 */
import type { Embedder } from "modelpact";
import { makeOllamaEmbeddingProvider } from "modelpact-providers";

import { config } from "./config.js";
import { trackOllama } from "./requests.js";

/** Загрузка модели и прогрев тоже видны в очереди боковой панели. */
const send = trackOllama();

const parseBody = (
  text: string,
): { options?: Record<string, unknown> } | null => {
  try {
    return JSON.parse(text) as { options?: Record<string, unknown> };
  } catch {
    return null;
  }
};

/** `fetch` для makeOllamaProvider, который кладёт `options.temperature` в каждое тело /api/chat; null — обычный fetch. */
export function withTemperature(
  temperature: number | null,
  base: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  if (temperature === null) return base;
  return (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (!url.endsWith("/api/chat") || typeof init?.body !== "string")
      return base(input, init);
    const body = parseBody(init.body);
    if (body === null) return base(input, init);
    const withOptions = { ...body, options: { ...body.options, temperature } };
    return base(input, { ...init, body: JSON.stringify(withOptions) });
  };
}

/** Один эмбеддер на процесс; неудачное открытие не запоминается — следующий вызов пробует снова. */
let embedder: Promise<Embedder> | null = null;

/** Нескачанная модель даёт ошибку с подсказкой, а не тихую загрузку гигабайтов. */
async function openEmbedder(): Promise<Embedder> {
  // Провайдер сравнивает имя с /api/tags побуквенно, а WB_EMBED_MODEL можно задать без `:latest`.
  const installed = (await listModels()) ?? [];
  const model =
    installed.find((name) => hasModel([name], config.models.embed)) ??
    config.models.embed;
  const provider = makeOllamaEmbeddingProvider({ model, host: config.host });
  const access = await provider.access();
  if (access.kind === "needs-download")
    throw new Error(
      `модель эмбеддингов ${config.models.embed} не скачана: выполните ollama pull ${config.models.embed}`,
    );
  if (access.kind === "unavailable")
    throw new Error(`Ollama не отвечает на ${config.host}`);
  const opened = await access.open();
  if (!opened.ok) throw new Error(`эмбеддинги: ${opened.error.kind}`);
  return opened.value;
}

async function readEmbedder(): Promise<Embedder> {
  embedder ??= openEmbedder();
  try {
    return await embedder;
  } catch (error) {
    embedder = null;
    throw error;
  }
}

/** Векторы текстов, нормированные (длина 1): похожесть — просто скалярное произведение. */
export async function embed(
  texts: readonly string[],
  signal?: AbortSignal,
): Promise<Float32Array[]> {
  const opened = await readEmbedder();
  const result = await opened.embed(
    texts,
    signal === undefined ? {} : { signal },
  );
  if (!result.ok) {
    const failure = result.error;
    const detail = "detail" in failure ? `: ${failure.detail}` : "";
    throw new Error(`Ollama /api/embed — ${failure.kind}${detail}`);
  }
  return result.value.map(normalize);
}

export const normalize = (values: ArrayLike<number>): Float32Array => {
  const vector = Float32Array.from(values);
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum) || 1;
  for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / length;
  return vector;
};

/** Имена моделей из ответа /api/tags; запись без имени пропускается. */
function parseModelNames(data: unknown): string[] {
  const models =
    typeof data === "object" && data !== null
      ? (data as { models?: unknown }).models
      : undefined;
  if (models === undefined) return [];
  if (!Array.isArray(models)) throw new Error("/api/tags: models — не массив");
  const names = models.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return "";
    const { model, name } = entry as { model?: unknown; name?: unknown };
    if (typeof model === "string") return model;
    return typeof name === "string" ? name : "";
  });
  return names.filter(Boolean);
}

/** Список скачанных моделей или null, если Ollama не отвечает. */
export async function listModels(): Promise<string[] | null> {
  try {
    const response = await fetch(`${config.host}/api/tags`);
    if (!response.ok) return null;
    const data: unknown = await response.json();
    return parseModelNames(data);
  } catch {
    return null;
  }
}

/** Имя в `ollama list` бывает с `:latest` и без. */
export const hasModel = (
  installed: readonly string[],
  wanted: string,
): boolean =>
  installed.some(
    (name) =>
      name === wanted ||
      name === `${wanted}:latest` ||
      `${name}:latest` === wanted,
  );

/** Какую работу модель делает в wb: ключи `config.models`. */
export type ModelRole = keyof typeof config.models;

/** Модель, которая нужна wb, но которой нет в Ollama. */
export interface MissingModel {
  readonly role: ModelRole;
  readonly name: string;
}

/** Что перестаёт работать без модели этой роли. */
export function describeModelRole(role: ModelRole): string {
  switch (role) {
    case "main":
      return "без неё чат не работает";
    case "embed":
      return "без неё не работает поиск по библиотеке";
    case "check":
      return "без неё числа ответа сверяет только облако";
  }
}

/** Ollama при старте: не отвечает, или отвечает, но каких-то моделей нет. */
export type OllamaHealth =
  | { readonly kind: "down" }
  | { readonly kind: "up"; readonly missing: readonly MissingModel[] };

/** Модели из `wanted`, которых нет в `installed`. Одно имя на две роли сообщается один раз. */
export function findMissingModels(
  installed: readonly string[],
  wanted: Readonly<Partial<Record<ModelRole, string>>>,
): MissingModel[] {
  const named = (
    Object.entries(wanted) as [ModelRole, string | undefined][]
  ).flatMap(([role, name]) => (name === undefined ? [] : [{ role, name }]));
  const missing = named.filter((model) => !hasModel(installed, model.name));
  return missing.filter(
    (model, index) =>
      missing.findIndex((other) => other.name === model.name) === index,
  );
}

/** Модели, которые нужны при этих настройках: без автопроверки ответов модель check не нужна. */
export function wantedModels(): Partial<Record<ModelRole, string>> {
  const { check, ...rest } = config.models;
  return config.answerReview.enabled ? { ...rest, check } : rest;
}

/** Запущена ли Ollama и каких моделей нет. */
export async function readOllamaHealth(): Promise<OllamaHealth> {
  const installed = await listModels();
  if (installed === null) return { kind: "down" };
  return { kind: "up", missing: findMissingModels(installed, wantedModels()) };
}

// ── Прогрев: модель в память и инструкция в кэш Ollama, пока человек не спросил ──

/** Сколько шли этапы запроса по счётчикам Ollama (секунды). */
export interface ChatTiming {
  readonly loadSeconds: number;
  /** Сколько токенов запроса Ollama прочитала заново: начало, взятое из кэша, сюда не входит. */
  readonly promptTokens: number;
  readonly promptSeconds: number;
  readonly answerTokens: number;
  readonly answerSeconds: number;
}

/** Инструмент так, как его видит Ollama в поле `tools`. */
export interface OllamaTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/** Что сессия чата шлёт до первого вопроса: модель, окно, рассуждения, инструкция, инструменты. */
export interface ChatPrefix {
  readonly model: string;
  readonly contextWindow: number;
  readonly reasoning: boolean;
  readonly system: string;
  readonly tools: readonly OllamaTool[];
}

const seconds = (nanoseconds: unknown): number =>
  typeof nanoseconds === "number" ? nanoseconds / 1e9 : 0;

const count = (value: unknown): number =>
  typeof value === "number" ? value : 0;

/** Счётчики из последней строки ответа Ollama; отсутствующий — ноль. */
export function parseChatTiming(data: unknown): ChatTiming {
  const record =
    typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : {};
  return {
    loadSeconds: seconds(record.load_duration),
    promptTokens: count(record.prompt_eval_count),
    promptSeconds: seconds(record.prompt_eval_duration),
    answerTokens: count(record.eval_count),
    answerSeconds: seconds(record.eval_duration),
  };
}

async function postChat(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await send(`${config.host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`Ollama ${path}: ${response.status} ${text}`);
  return text === "" ? {} : JSON.parse(text.trim().split("\n").pop()!);
}

/** Загрузить модель в память с окном чата: другой num_ctx заставил бы Ollama перезагрузить её на первом вопросе. */
export async function loadModel(
  model: string,
  contextWindow: number,
  signal: AbortSignal,
): Promise<ChatTiming> {
  const data = await postChat(
    "/api/generate",
    { model, prompt: "", options: { num_ctx: contextWindow } },
    signal,
  );
  return parseChatTiming(data);
}

/**
 * Прочитать инструкцию чата заранее: тот же запрос, что пошлёт modelpact-providers, но без вопроса
 * и с ответом в один токен. Ollama запоминает прочитанное начало, и первый вопрос читает только себя.
 * Тело повторяет `#chat` из modelpact-providers/dist/ollama.js: если они разойдутся, кэш не совпадёт
 * и прогрев молча перестанет помогать (чат не сломается).
 */
export async function prefillChat(
  prefix: ChatPrefix,
  signal: AbortSignal,
): Promise<ChatTiming> {
  const tools = prefix.tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
  const body = {
    model: prefix.model,
    messages: [{ role: "system", content: prefix.system }],
    stream: false,
    options: { num_ctx: prefix.contextWindow, num_predict: 1 },
    think: prefix.reasoning,
    ...(tools.length === 0 ? {} : { tools }),
  };
  const data = await postChat("/api/chat", body, signal);
  return parseChatTiming(data);
}
