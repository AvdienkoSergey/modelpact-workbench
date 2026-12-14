/**
 * `wb tune` подбирает размер окна контекста для этого компьютера замером, а не на глаз.
 *
 * Зачем: чем больше окно (num_ctx), тем больше памяти берёт KV-кэш модели. Пока модель целиком в
 * памяти GPU (на Mac память общая, но у Metal есть предел), она быстрая. Когда не помещается, Ollama
 * уносит часть слоёв на CPU, и ответы становятся в разы медленнее.
 *
 * Как:
 *   1) грузим модель с окнами 8k, 16k, 32k, 64k… и генерируем один токен, чтобы раннер выделил
 *      буферы;
 *   2) после каждой загрузки меряем, сколько памяти заняла вся машина по сравнению с моментом до
 *      загрузки и вырос ли своп (platform/memory.ts). /api/ps — только нижняя граница и доля GPU:
 *      в Ollama 0.31 она показала 1.6 ГБ для модели в 8 ГБ;
 *   3) берём самое большое окно, при котором модель целиком на GPU, занимает не больше 60% памяти
 *      Mac — остальное системе, bge-m3, браузеру, KiCad — и своп не вырос.
 * Модель не в GGUF (safetensors, раннер MLX) берёт память под окно только по мере заполнения чата,
 * так что загрузка ничего не показывает; результат об этом говорит.
 * Результат сохраняется в data/settings.json, и wb берёт его по умолчанию.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { dirname } from "node:path";

import { config, SETTINGS_FILE } from "./config.js";
import { readMemory, type MemoryUse } from "./platform/memory.js";

export interface Measurement {
  readonly window: number;
  /** Сколько байт занимает загруженная модель: прирост машины или /api/ps, если там больше или машина не говорит. */
  readonly size: number;
  /** Сколько байт /api/ps кладёт на GPU. */
  readonly sizeVram: number;
  readonly onGpu: boolean;
  readonly withinBudget: boolean;
  /** На сколько байт вырос своп, пока модель грузилась. */
  readonly swapGrowth: number;
  /** Откуда взят `size`. */
  readonly source: "system" | "ollama";
}

/** Своп, выросший больше этого, значит модель что-то вытеснила из памяти. */
const SWAP_TOLERANCE = 512 * 1024 ** 2;

export interface TuneResult {
  readonly maxWindow: number;
  readonly budgetBytes: number;
  readonly measurements: readonly Measurement[];
  readonly chosen: number | null;
  /** Модель берёт память под окно по мере заполнения чата: замер этого не видит. */
  readonly growsWhileChatting: boolean;
}

const CANDIDATES = [8_192, 16_384, 32_768, 49_152, 65_536, 98_304, 131_072];

const postJson = async (path: string, body: unknown): Promise<unknown> => {
  const response = await fetch(`${config.host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`Ollama ${path}: ${response.status} ${text}`);
  return text === "" ? {} : JSON.parse(text.trim().split("\n").pop()!);
};

interface ModelFacts {
  /** Наибольшее окно, на котором модель обучена: `*.context_length` в model_info. */
  readonly maxWindow: number;
  readonly growsWhileChatting: boolean;
}

async function readModelFacts(model: string): Promise<ModelFacts> {
  const info = await postJson("/api/show", { model });
  const format = (info as { details?: { format?: unknown } }).details?.format;
  return {
    maxWindow: findContextLength(info) ?? 8_192,
    growsWhileChatting: typeof format === "string" && format !== "gguf",
  };
}

/** Наибольшее окно, на котором модель обучена: `*.context_length` в model_info. */
export async function modelMaxWindow(model: string): Promise<number> {
  return (await readModelFacts(model)).maxWindow;
}

function findContextLength(info: unknown): number | undefined {
  const modelInfo =
    typeof info === "object" && info !== null
      ? (info as { model_info?: unknown }).model_info
      : undefined;
  if (typeof modelInfo !== "object" || modelInfo === null) return undefined;
  for (const [key, value] of Object.entries(modelInfo))
    if (key.endsWith(".context_length") && typeof value === "number")
      return value;
  return undefined;
}

interface LoadedSize {
  readonly size: number;
  readonly sizeVram: number;
}

/** Размер `model` из ответа /api/ps или null, если её там нет. */
function findLoadedSize(ps: unknown, model: string): LoadedSize | null {
  const models =
    typeof ps === "object" && ps !== null
      ? (ps as { models?: unknown }).models
      : undefined;
  if (!Array.isArray(models)) return null;
  const entry = (
    models as {
      name?: unknown;
      model?: unknown;
      size?: unknown;
      size_vram?: unknown;
    }[]
  ).find((m) => m.model === model || m.name === model);
  if (entry === undefined || typeof entry.size !== "number") return null;
  return {
    size: entry.size,
    sizeVram: typeof entry.size_vram === "number" ? entry.size_vram : 0,
  };
}

type MemoryReader = () => Promise<MemoryUse | null>;

const pause = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/** Ollama освобождает память чуть позже, чем отвечает на выгрузку. */
const UNLOAD_PAUSE_MS = 2_000;

/** Выгружает модель, чтобы следующий замер начинался с машины без неё. */
async function unload(model: string, pauseMs: number): Promise<void> {
  await postJson("/api/generate", { model, keep_alive: 0 });
  await pause(pauseMs);
}

/** Грузит модель с окном `window` и генерирует один токен, чтобы раннер выделил буферы. */
async function load(model: string, window: number): Promise<LoadedSize> {
  await postJson("/api/generate", {
    model,
    prompt: ".",
    stream: false,
    think: false,
    keep_alive: "5m",
    options: { num_ctx: window, num_predict: 1 },
  });
  const response = await fetch(`${config.host}/api/ps`);
  const ps: unknown = await response.json();
  const loaded = findLoadedSize(ps, model);
  if (loaded === null)
    throw new Error("Ollama не показала загруженную модель в /api/ps");
  return loaded;
}

interface Load {
  readonly loaded: LoadedSize;
  readonly before: MemoryUse | null;
  readonly after: MemoryUse | null;
}

/** Как читается машина: занятая память и пауза после выгрузки (тесты передают 0). */
interface Probe {
  readonly memory: MemoryReader;
  readonly pauseMs: number;
}

async function measure(
  model: string,
  window: number,
  probe: Probe,
): Promise<Load> {
  await unload(model, probe.pauseMs);
  const memory = probe.memory;
  const before = await memory();
  const loaded = await load(model, window);
  const after = await memory();
  return { loaded, before, after };
}

/** Мелкие расхождения в байтах бывают; «на GPU» — это 99% и больше. */
function toMeasurement(
  window: number,
  { loaded, before, after }: Load,
  budgetBytes: number,
): Measurement {
  const grown =
    before !== null && after !== null
      ? after.usedBytes - before.usedBytes
      : null;
  const size = grown === null ? loaded.size : Math.max(loaded.size, grown);
  const swapGrowth =
    before !== null && after !== null
      ? Math.max(0, after.swapBytes - before.swapBytes)
      : 0;
  return {
    window,
    size,
    sizeVram: loaded.sizeVram,
    onGpu: loaded.sizeVram >= loaded.size * 0.99,
    withinBudget: size <= budgetBytes,
    swapGrowth,
    source: grown !== null && grown >= loaded.size ? "system" : "ollama",
  };
}

export const pushesToSwap = (m: Measurement): boolean =>
  m.swapGrowth > SWAP_TOLERANCE;

const fits = (m: Measurement): boolean =>
  m.onGpu && m.withinBudget && !pushesToSwap(m);

/** Окна от малого к большому, пока модель помещается; первое, где не поместилась, — последний замер. */
async function measureWindows(
  model: string,
  maxWindow: number,
  budgetBytes: number,
  probe: Probe,
  log: (m: Measurement) => void,
): Promise<Measurement[]> {
  const measurements: Measurement[] = [];
  const windows = CANDIDATES.filter((w) => w <= maxWindow);
  for (const window of windows) {
    const load = await measure(model, window, probe);
    const measurement = toMeasurement(window, load, budgetBytes);
    measurements.push(measurement);
    log(measurement);
    if (!fits(measurement)) break;
  }
  return measurements;
}

/** Самое большое окно, при котором модель поместилась, или null. */
const pickWindow = (measurements: readonly Measurement[]): number | null =>
  measurements.filter(fits).at(-1)?.window ?? null;

async function saveSettings(
  model: string,
  chosen: number,
  measurements: readonly Measurement[],
  measuredAt: string,
): Promise<void> {
  const settings = { model, contextWindow: chosen, measuredAt, measurements };
  await mkdir(dirname(SETTINGS_FILE), { recursive: true });
  await writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2), "utf8");
}

export async function tune(
  log: (m: Measurement) => void = () => {},
  options: {
    budgetShare?: number;
    totalMemory?: number;
    memory?: MemoryReader;
    unloadPauseMs?: number;
  } = {},
): Promise<TuneResult> {
  const model = config.models.main;
  const { maxWindow, growsWhileChatting } = await readModelFacts(model);
  const budgetBytes =
    (options.totalMemory ?? totalmem()) * (options.budgetShare ?? 0.6);
  const probe: Probe = {
    memory: options.memory ?? (() => readMemory()),
    pauseMs: options.unloadPauseMs ?? UNLOAD_PAUSE_MS,
  };
  const measurements = await measureWindows(
    model,
    maxWindow,
    budgetBytes,
    probe,
    log,
  );
  const chosen = pickWindow(measurements);
  if (chosen === null)
    return { maxWindow, budgetBytes, measurements, chosen, growsWhileChatting };

  // Оставляем модель загруженной с выбранным окном: первый ответ чата будет быстрым.
  const lastWindow = measurements.at(-1)?.window;
  if (chosen !== lastWindow) await measure(model, chosen, probe);
  await saveSettings(model, chosen, measurements, new Date().toISOString());
  return { maxWindow, budgetBytes, measurements, chosen, growsWhileChatting };
}
