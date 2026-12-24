/**
 * Последняя проверка модели чата в data/model-check.json.
 *
 * Зачем: полная проверка идёт минуты, а `wb doctor` должен отвечать сразу. Поэтому doctor
 * показывает сохранённый итог и говорит, когда он устарел: модель другая или её обновили.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { CheckLine, Mark } from "./judge.js";

/** Итог проверки модели. */
export interface ModelReport {
  readonly model: string;
  /** digest из /api/tags; null — Ollama его не дала (облачная модель). */
  readonly digest: string | null;
  readonly checkedAt: string;
  readonly mark: Mark;
  readonly lines: readonly CheckLine[];
}

const isMark = (value: unknown): value is Mark =>
  value === "pass" || value === "warn" || value === "fail" || value === "skip";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;

/** Одна строка из файла; без имени, отметки или текста — не строка. */
function parseLine(value: unknown): CheckLine | null {
  const r = asRecord(value);
  if (r === null) return null;
  if (
    typeof r.name !== "string" ||
    !isMark(r.mark) ||
    typeof r.text !== "string"
  )
    return null;
  const fix = typeof r.fix === "string" ? { fix: r.fix } : {};
  return { name: r.name, mark: r.mark, text: r.text, ...fix };
}

function parseLines(value: unknown): CheckLine[] | null {
  if (!Array.isArray(value)) return null;
  const lines = value.map(parseLine);
  const parsed = lines.filter((line): line is CheckLine => line !== null);
  return parsed.length === lines.length ? parsed : null;
}

function parseReport(value: unknown): ModelReport | undefined {
  const r = asRecord(value);
  if (r === null) return undefined;
  const lines = parseLines(r.lines);
  if (
    typeof r.model !== "string" ||
    typeof r.checkedAt !== "string" ||
    !isMark(r.mark) ||
    lines === null
  )
    return undefined;
  const digest = typeof r.digest === "string" ? r.digest : null;
  return {
    model: r.model,
    digest,
    checkedAt: r.checkedAt,
    mark: r.mark,
    lines,
  };
}

/** Последняя проверка из файла; нет файла или он битый — undefined: doctor предложит проверить заново. */
export async function readSavedCheck(
  file: string,
): Promise<ModelReport | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  return parseReport(asRecord(parseJson(text))?.main);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function saveCheck(
  file: string,
  main: ModelReport,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ main }, null, 2)}\n`, "utf8");
}

/** Сохранённая проверка ещё про эту модель: то же имя и та же версия. */
export type Freshness =
  | { readonly kind: "fresh"; readonly report: ModelReport }
  | { readonly kind: "none" }
  /** Проверялась другая модель: сменили WB_MAIN_MODEL. */
  | { readonly kind: "other-model"; readonly report: ModelReport }
  /** Та же модель, но после проверки её обновили (`ollama pull`). */
  | { readonly kind: "updated"; readonly report: ModelReport };

export function judgeFreshness(
  report: ModelReport | undefined,
  model: string,
  digest: string | null,
): Freshness {
  if (report === undefined) return { kind: "none" };
  if (report.model !== model) return { kind: "other-model", report };
  if (report.digest !== null && digest !== null && report.digest !== digest)
    return { kind: "updated", report };
  return { kind: "fresh", report };
}
