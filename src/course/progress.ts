/**
 * Прогресс ученика: какие темы сданы и какой урок открыт. Хранится в progress.json, его можно
 * держать в git.
 */
import { readFile, rename, writeFile } from "node:fs/promises";

import { nullIfMissing } from "./files.js";
import type { Program, Topic } from "./program.js";
import type { Stage } from "./stage.js";

export interface OpenLesson {
  readonly id: string;
  readonly stage: Stage;
  /**
   * Объяснения пройденных шагов с результатами опытов, по порядку. Хранятся, потому что показать шаг ещё
   * раз нельзя: его опыты уже изменили таблицы.
   */
  readonly screens: readonly string[];
  /** Номера зачтённых заданий лабораторной, с 1. */
  readonly accepted: readonly number[];
}

export interface Progress {
  readonly version: 2;
  /** id темы → дата сдачи, YYYY-MM-DD. */
  readonly passed: Readonly<Record<string, string>>;
  readonly open: OpenLesson | null;
}

export const NO_PROGRESS: Progress = { version: 2, passed: {}, open: null };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTextList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((text) => typeof text === "string");

const isNumberList = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.every(Number.isInteger);

function parseStage(value: unknown): Stage {
  const { kind, step } = isRecord(value) ? value : {};
  if (kind === "test" || kind === "lab") return { kind };
  const isStep = kind === "read" || kind === "explain" || kind === "practice";
  if (isStep && typeof step === "number" && Number.isInteger(step) && step >= 1)
    return { kind, step };
  throw new Error("progress.json, open.stage: неизвестный этап урока");
}

function parseOpenLesson(value: unknown): OpenLesson | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !isTextList(value.screens) ||
    !isNumberList(value.accepted)
  )
    throw new Error(
      "progress.json, open: ожидались id, stage, screens и accepted",
    );
  return {
    id: value.id,
    stage: parseStage(value.stage),
    screens: value.screens,
    accepted: value.accepted,
  };
}

/** Версия 1 хранила только показанные шаги: последний из них и есть текущий, на его вопросе урок и продолжится. */
function migrateOpenLesson(value: unknown): OpenLesson | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !isTextList(value.shown) ||
    value.shown.length === 0
  )
    return null;
  return {
    id: value.id,
    stage: { kind: "explain", step: value.shown.length },
    screens: value.shown,
    accepted: [],
  };
}

export function parseProgress(source: string): Progress {
  const saved: unknown = JSON.parse(source);
  if (
    !isRecord(saved) ||
    (saved.version !== 1 && saved.version !== 2) ||
    !isRecord(saved.passed)
  )
    throw new Error(
      "progress.json: неизвестный формат, ожидалась версия 1 или 2",
    );
  const passed = Object.entries(saved.passed).map(
    ([id, date]) => [id, String(date)] as const,
  );
  const open =
    saved.version === 1
      ? migrateOpenLesson(saved.open)
      : parseOpenLesson(saved.open);
  return { version: 2, passed: Object.fromEntries(passed), open };
}

/** Файла ещё нет — курс не начат; испорченный файл — ошибка, иначе прогресс молча бы стёрся. */
export async function readProgress(file: string): Promise<Progress> {
  const saved = await readFile(file, "utf8").catch(nullIfMissing);
  return saved === null ? NO_PROGRESS : parseProgress(saved);
}

export async function saveProgress(
  file: string,
  progress: Progress,
): Promise<void> {
  const partial = `${file}.part`;
  await writeFile(partial, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
  await rename(partial, file);
}

export const isPassed = (progress: Progress, topic: Topic): boolean =>
  Object.hasOwn(progress.passed, topic.id);

/** Первая несданная тема: к ней и ведёт курс. null — всё сдано. */
export const findNextTopic = (
  program: Program,
  progress: Progress,
): Topic | null =>
  program.topics.find((topic) => !isPassed(progress, topic)) ?? null;

export const markPassed = (
  progress: Progress,
  id: string,
  date: string,
): Progress => ({
  ...progress,
  passed: { ...progress.passed, [id]: progress.passed[id] ?? date },
});
