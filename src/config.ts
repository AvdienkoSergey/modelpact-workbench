/**
 * Все настройки в одном месте.
 *
 * Зачем: любую настройку можно поменять переменной окружения, не трогая код, например
 * `WB_CONTEXT=32768 wb`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { CloudSettings } from "./cloud.js";

const env = process.env;

/**
 * Папка приложения, которое собрано на этом пакете (там его package.json и node_modules).
 * Её задаёт runWorkbench (WB_APP_ROOT); без него — текущая папка.
 */
export const ROOT = resolve(env.WB_APP_ROOT ?? process.cwd());

/** Скрипт, которым приложение запускается (`wb`): им открываются боковая панель и окно Ghostty. */
export const ENTRY = resolve(env.WB_APP_ENTRY ?? resolve(ROOT, "bin", "wb.js"));
/** Где лежат library/, journal/, projects/, data/. По умолчанию — папка проекта. */
export const HOME = env.WB_HOME === undefined ? ROOT : resolve(env.WB_HOME);

/** Положительное число из переменной окружения, иначе `fallback`. */
function parsePositive(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Температура чата по умолчанию. На 8 новых вопросах новичка (2026-12-09, gemma4:12b, облачная
 * проверка) 0.4 дала 7 из 8 ответов без серьёзных ошибок, а своя у модели 1.0 — 5 из 8.
 */
const DEFAULT_TEMPERATURE = 0.4;

/** WB_TEMPERATURE: 0–2; "model" — null, своя у модели; нет переменной или что-то другое — по умолчанию. */
const isTemperature = (n: number): boolean =>
  Number.isFinite(n) && n >= 0 && n <= 2;

function parseTemperature(value: string | undefined): number | null {
  const text = value?.trim() ?? "";
  if (text === "model") return null;
  if (text === "") return DEFAULT_TEMPERATURE;
  const parsed = Number(text);
  return isTemperature(parsed) ? parsed : DEFAULT_TEMPERATURE;
}

/** auto — по «Подумай», ключевым словам и длине вопроса; on — всегда; off — только по «Подумай». */
export type ThinkMode = "auto" | "on" | "off";

function parseThinkMode(value: string | undefined): ThinkMode {
  if (value === "on" || value === "auto") return value;
  return "off";
}

const MAIN_MODEL = env.WB_MAIN_MODEL ?? "gemma4:12b";

/** Облачная модель Ollama (`gpt-oss:120b-cloud`, `kimi-k2:1t-cloud`): считает не этот компьютер. */
export const isCloudModel = (name: string): boolean =>
  /[-:]cloud$/i.test(name.trim());

/** Проверка ответов (WB_REVIEW): auto — только у локальной основной модели; on — всегда; off — никогда. */
export type ReviewMode = "auto" | "on" | "off";

function parseReviewMode(value: string | undefined): ReviewMode {
  if (value === "on" || value === "off") return value;
  return "auto";
}

/**
 * Нужна ли автопроверка ответов. Она есть, потому что 12B-модель ошибается по смыслу; большая
 * облачная модель ошибается реже, чем её проверил бы локальный проверяющий, и платить второй раз
 * за каждый ответ незачем.
 */
export function decideAnswerReview(
  mode: ReviewMode,
  mainModel: string,
): { readonly enabled: boolean; readonly reason: string } {
  if (mode === "on")
    return { enabled: true, reason: "включена (WB_REVIEW=on)" };
  if (mode === "off")
    return { enabled: false, reason: "выключена (WB_REVIEW=off)" };
  if (isCloudModel(mainModel))
    return {
      enabled: false,
      reason: "выключена: основная модель облачная (WB_REVIEW=on — включить)",
    };
  return { enabled: true, reason: "включена: основная модель локальная" };
}

/** Окно, которое `wb tune` подобрал для этого компьютера (data/settings.json), если оно есть. */
export const SETTINGS_FILE = resolve(HOME, "data", "settings.json");

/** Замер годится только для модели, на которой он сделан. */
function readTunedWindow(model: string): number | undefined {
  try {
    const saved: unknown = JSON.parse(readFileSync(SETTINGS_FILE, "utf8"));
    if (typeof saved !== "object" || saved === null) return undefined;
    const { contextWindow, model: tunedModel } = saved as Record<
      string,
      unknown
    >;
    return typeof contextWindow === "number" && tunedModel === model
      ? contextWindow
      : undefined;
  } catch {
    return undefined;
  }
}

const tunedWindow = readTunedWindow(MAIN_MODEL);

/** Без замера — 32k: для 12B-модели на Mac с 24 ГБ это безопасно. */
const DEFAULT_WINDOW = 32_768;

function detectContextSource(): "WB_CONTEXT" | "wb tune" | "по умолчанию" {
  if (env.WB_CONTEXT !== undefined) return "WB_CONTEXT";
  if (tunedWindow !== undefined) return "wb tune";
  return "по умолчанию";
}

export const config = {
  host: env.WB_OLLAMA_HOST ?? "http://127.0.0.1:11434",
  models: {
    /** Основная модель: объясняет, отвечает, вызывает инструменты, смотрит на картинки. */
    main: MAIN_MODEL,
    /** Модель-помощник: короткие служебные задачи (названия конспектов). */
    /** Эмбеддинги для поиска по библиотеке. */
    embed: env.WB_EMBED_MODEL ?? "bge-m3:latest",
    /** Локальный проверяющий ответов (слой 2): по умолчанию та же основная модель — она уже в памяти. */
    check: env.WB_CHECK_MODEL ?? MAIN_MODEL,
  },
  /** Автопроверка ответов и нужна ли для неё модель check; /review по просьбе работает всегда. */
  answerReview: decideAnswerReview(parseReviewMode(env.WB_REVIEW), MAIN_MODEL),
  /** Окно контекста основной модели в токенах (num_ctx): WB_CONTEXT, иначе замер `wb tune`, иначе 32k. */
  contextWindow: parsePositive(env.WB_CONTEXT, tunedWindow ?? DEFAULT_WINDOW),
  contextSource: detectContextSource(),
  /** Рассуждения модели (WB_THINK): всё, что не "on" и не "auto", — "off". */
  think: parseThinkMode(env.WB_THINK),
  /** Температура чата (WB_TEMPERATURE); null — своя у модели. Проверка и сборка графа берут 0.2. */
  temperature: parseTemperature(env.WB_TEMPERATURE),
  /** Потолок длины одного ответа в токенах (num_predict, рассуждения включены): WB_MAX_TOKENS, 0 — без потолка. */
  maxTokens:
    env.WB_MAX_TOKENS === "0" ? 0 : parsePositive(env.WB_MAX_TOKENS, 8_192),
  /** Сколько копий конспекта держать в notes/.history (копия делается перед /squeeze, /del и правкой): WB_NOTE_BACKUPS. */
  noteBackups: parsePositive(env.WB_NOTE_BACKUPS, 5),
  /** Проверка конспекта облачной моделью (/review-note): какая модель и где claude. */
  review: {
    model: env.WB_REVIEW_MODEL ?? "sonnet",
    bin: env.WB_CLAUDE_BIN ?? "claude",
    /** Сколько минут ждать claude -p (проверка графа из 12 понятий шла 24 мин); потом остановка с сообщением. */
    timeoutMin: parsePositive(env.WB_REVIEW_TIMEOUT, 30),
  },
  /**
   * Облачные модели для проверки ответов через modelpact-orchestrator.
   * Цепочка пробуется по порядку; если упали все звенья, проверяет локальная модель.
   */
  cloud: {
    /** WB_CLOUD=off — ничего не отправлять в облако. */
    enabled: env.WB_CLOUD !== "off",
    /** WB_CLOUD_CHAIN: звенья через запятую — sonnet, haiku, opus (claude -p), openai:<модель>, ollama:<модель>. */
    chain: env.WB_CLOUD_CHAIN ?? "sonnet",
    /** Потолок одного вызова claude -p в долларах (WB_CLOUD_MAX_USD). */
    maxUsdPerCall: parsePositive(env.WB_CLOUD_MAX_USD, 0.5),
    /** Сколько одна сессия wb может потратить на облако, в долларах (WB_CLOUD_BUDGET); дальше проверяет только локальная модель. */
    budgetUsd: parsePositive(env.WB_CLOUD_BUDGET, 1),
    /** Сервер с протоколом OpenAI для звеньев openai:<модель>: OpenAI, OpenRouter, Groq, LM Studio. */
    openaiUrl: env.WB_OPENAI_URL ?? "https://api.openai.com/v1",
    openaiKey: env.WB_OPENAI_KEY,
  },
  /** Курс: наставник, программа и уроки (src/course). */
  course: {
    /** Простые реплики берёт локальная модель; WB_TEACHER=cloud — на все отвечает облако. */
    sharesWork: env.WB_TEACHER !== "cloud",
    /** Сколько наставник может потратить за сессию, в долларах (WB_TEACHER_BUDGET). */
    teacherBudgetUsd: parsePositive(env.WB_TEACHER_BUDGET, 5),
    /** Сколько можно потратить за сессию на составление программы и уроков (WB_AUTHOR_BUDGET). */
    authorBudgetUsd: parsePositive(env.WB_AUTHOR_BUDGET, 10),
    /** Потолок одного вызова автора: он читает десятки страниц и пишет урок целиком (WB_AUTHOR_MAX_USD). */
    authorMaxUsdPerCall: parsePositive(env.WB_AUTHOR_MAX_USD, 2),
  },
  /** Открывать боковую панель при старте чата, где терминал умеет открыть сплит командой; при WB_SIDE=off — только по /side. */
  side: env.WB_SIDE !== "off",
  /** При старте в другом терминале сказать, что Ghostty установлен и /ghostty переедет туда (WB_GHOSTTY_HINT=off — не говорить). */
  ghosttyHint: env.WB_GHOSTTY_HINT !== "off",
  /** /review: число без источника в ответе → один раз попросить модель пересчитать его калькулятором (WB_CHECK_RETRY=off — только предупредить). */
  checkRetry: env.WB_CHECK_RETRY !== "off",
  /**
   * Инструменты под вопрос (WB_TOOL_PICK=off — все в каждом ходе): модель видит самые похожие на
   * вопрос — из инструментов предмета (WB_TOOL_PICK_SUBJECT, 3) и ядра (WB_TOOL_PICK_CORE, 2) — и
   * вызванные в прошлом ходе.
   */
  toolPick: {
    enabled: env.WB_TOOL_PICK !== "off",
    subject: parsePositive(env.WB_TOOL_PICK_SUBJECT, 3),
    core: parsePositive(env.WB_TOOL_PICK_CORE, 2),
  },
  /** Прогрев при старте чата: модель, поиск и инструкция грузятся до первого вопроса (WB_WARMUP=off — без прогрева). */
  warmUp: env.WB_WARMUP !== "off",
  paths: {
    library: resolve(HOME, "library"),
    journal: resolve(HOME, "journal"),
    projects: resolve(HOME, "projects"),
    data: resolve(HOME, "data"),
    /** Оглавления книг и граф знаний: текст и JSON в git, правятся руками и через wb graph. */
    knowledge: resolve(HOME, "knowledge"),
  },
  rag: {
    /** Сколько фрагментов библиотеки подкладывать к вопросу автоматически. */
    autoTopK: parsePositive(env.WB_RAG_TOPK, 3),
    /** Порог похожести (косинус, 0..1): ниже него фрагмент не подкладывается. */
    minScore: parsePositive(env.WB_RAG_MIN, 0.5),
    /**
     * Отбор находок моделью до ответа (chat/grade.ts, WB_RAG_GRADE=off — без отбора): фрагмент о
     * другом предмете в ход не попадает. Цена — запрос на каждую находку, ~2–4 с.
     */
    grade: env.WB_RAG_GRADE !== "off",
    chunkChars: 1_000,
    overlapChars: 150,
  },
  /** Сколько знаков текстового вложения (PDF, txt) вставлять в сообщение. */
  maxAttachChars: parsePositive(env.WB_ATTACH_CHARS, 8_000),
  /** Сколько знаков результата инструмента отдавать модели. */
  maxToolChars: 4_000,
} as const;

/** Всё, что нужно createCloud: облачные настройки плюс программа claude и адрес Ollama. */
export const cloudSettings = (): CloudSettings => ({
  ...config.cloud,
  claudeBin: config.review.bin,
  ollamaHost: config.host,
});
