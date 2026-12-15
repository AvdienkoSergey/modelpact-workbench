/**
 * Итоги `wb bench`: строки для экрана и запись в data/harness-bench.jsonl.
 *
 * Зачем: замер ценен в сравнении. Каждый запуск дописывает строку в файл, а следующий показывает
 * рядом прошлый итог: видно, что изменила правка харнеса.
 *
 * Как: всё, кроме чтения и записи файла, — чистые функции над результатами прогона.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { CaseVerdict } from "./cases.js";
import type {
  CacheProbe,
  CaseRun,
  PromptRead,
  SideRequest,
  TurnCost,
} from "./run.js";
import { isCacheKept } from "./run.js";

export interface Share {
  readonly passed: number;
  readonly total: number;
}

export interface BenchSummary {
  readonly calculatorCalled: Share;
  readonly calcRight: Share;
  readonly questionsRight: Share;
  /** Числа без источника во всех ответах вместе. */
  readonly unsourced: number;
  readonly failed: number;
  readonly meanSeconds: number;
  readonly meanPromptTokens: number;
}

/** Задание в файле замеров: без регулярных выражений эталона, только итог. */
export type SavedCase =
  | {
      readonly kind: "answered";
      readonly id: string;
      readonly verdict: CaseVerdict;
      readonly cost: TurnCost;
    }
  | { readonly kind: "failed"; readonly id: string; readonly error: string };

export const toSavedCase = (run: CaseRun): SavedCase =>
  run.kind === "answered"
    ? {
        kind: "answered",
        id: run.benchCase.id,
        verdict: run.verdict,
        cost: run.cost,
      }
    : { kind: "failed", id: run.benchCase.id, error: run.error };

export interface BenchRecord {
  readonly at: string;
  readonly model: string;
  readonly contextWindow: number;
  /** Инструкция и описания инструментов чата (оценка в токенах). */
  readonly promptTokens: number;
  readonly summary: BenchSummary;
  readonly cases: readonly SavedCase[];
  readonly cache: CacheReport;
}

/** Проверка кэша или отметка, что её не делали (`wb bench --no-cache`). */
export type CacheReport = CacheProbe | { readonly kind: "skipped" };

const share = (flags: readonly boolean[]): Share => ({
  passed: flags.filter(Boolean).length,
  total: flags.length,
});

const mean = (values: readonly number[]): number =>
  values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;

export function summarize(runs: readonly CaseRun[]): BenchSummary {
  const answered = runs.flatMap((run) =>
    run.kind === "answered" ? [run] : [],
  );
  const calcs = answered.flatMap((run) =>
    run.verdict.kind === "calc" ? [run.verdict] : [],
  );
  const questions = answered.filter((run) => run.verdict.kind === "question");
  return {
    calculatorCalled: share(calcs.map((v) => v.calculator === "called")),
    calcRight: share(calcs.map((v) => v.right)),
    questionsRight: share(questions.map((run) => run.verdict.right)),
    unsourced: answered.reduce((sum, run) => sum + run.verdict.unsourced, 0),
    failed: runs.length - answered.length,
    meanSeconds: mean(answered.map((run) => run.cost.seconds)),
    meanPromptTokens: mean(answered.map((run) => run.cost.timing.promptTokens)),
  };
}

const formatShare = (s: Share): string => `${s.passed}/${s.total}`;

const formatSeconds = (seconds: number): string =>
  `${seconds.toFixed(1).replace(".", ",")} с`;

export function describeSummary(summary: BenchSummary): string {
  const failed = summary.failed === 0 ? "" : `, сбоев ${summary.failed}`;
  return (
    `калькулятор вызван ${formatShare(summary.calculatorCalled)}, ` +
    `расчёт верен ${formatShare(summary.calcRight)}, ` +
    `вопросы верны ${formatShare(summary.questionsRight)}, ` +
    `чисел без источника ${summary.unsourced}, ` +
    `ход в среднем ${formatSeconds(summary.meanSeconds)}, ` +
    `прочитано ${Math.round(summary.meanPromptTokens)} ток.${failed}`
  );
}

function describeVerdict(run: Extract<CaseRun, { kind: "answered" }>): string {
  const { verdict } = run;
  const mark = verdict.right ? "✓" : "✗";
  const calculator =
    verdict.kind === "calc"
      ? verdict.calculator === "called"
        ? " · калькулятор"
        : " · без калькулятора"
      : "";
  const unsourced =
    verdict.unsourced === 0 ? "" : ` · без источника: ${verdict.unsourced}`;
  return `${mark} ${run.benchCase.id}${calculator}${unsourced}`;
}

export function describeCase(run: CaseRun): string {
  if (run.kind === "failed") return `✗ ${run.benchCase.id}: ${run.error}`;
  const { cost } = run;
  const first =
    cost.firstTokenSeconds === null
      ? ""
      : `, первый текст через ${formatSeconds(cost.firstTokenSeconds)}`;
  return (
    `${describeVerdict(run)} — ${formatSeconds(cost.seconds)}${first}, ` +
    `запросов ${cost.requests}, прочитано ${cost.timing.promptTokens} ток.`
  );
}

function describeRead(read: PromptRead): string {
  const kept = isCacheKept(read) ? "кэш цел" : "кэш сброшен";
  const { promptTokens, promptSeconds } = read.cost.timing;
  return `${kept}: прочитано ${promptTokens} из ~${read.promptEstimate} ток. за ${formatSeconds(promptSeconds)}`;
}

function describeSide(label: string, request: SideRequest): string {
  return (
    `${label}: сам ${formatSeconds(request.side.seconds)}; ` +
    `следующий ход — ${describeRead(request.next)}`
  );
}

export function describeCache(probe: CacheReport): string[] {
  if (probe.kind === "skipped") return ["не проверялся (--no-cache)"];
  if (probe.kind === "failed")
    return [`проверка кэша не прошла: ${probe.error}`];
  return [
    `обычный следующий ход — ${describeRead(probe.followUp)}`,
    describeSide("отдельный служебный запрос (как /squeeze)", probe.separate),
    describeSide("служебный вопрос в том же разговоре", probe.shared),
  ];
}

// ── Файл замеров ──

export async function appendRecord(
  file: string,
  record: BenchRecord,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;

function parseShare(value: unknown): Share | null {
  const r = asRecord(value);
  if (r === null) return null;
  if (typeof r.passed !== "number" || typeof r.total !== "number") return null;
  return { passed: r.passed, total: r.total };
}

const readNumber = (
  r: Record<string, unknown>,
  field: string,
): number | null => (typeof r[field] === "number" ? r[field] : null);

/** Итог из строки файла; строка старого или чужого вида — null. */
export function parseSummary(value: unknown): BenchSummary | null {
  const r = asRecord(value);
  if (r === null) return null;
  const calculatorCalled = parseShare(r.calculatorCalled);
  const calcRight = parseShare(r.calcRight);
  const questionsRight = parseShare(r.questionsRight);
  const unsourced = readNumber(r, "unsourced");
  const failed = readNumber(r, "failed");
  const meanSeconds = readNumber(r, "meanSeconds");
  const meanPromptTokens = readNumber(r, "meanPromptTokens");
  if (
    calculatorCalled === null ||
    calcRight === null ||
    questionsRight === null ||
    unsourced === null ||
    failed === null ||
    meanSeconds === null ||
    meanPromptTokens === null
  )
    return null;
  return {
    calculatorCalled,
    calcRight,
    questionsRight,
    unsourced,
    failed,
    meanSeconds,
    meanPromptTokens,
  };
}

/** Прошлый замер: когда и с каким итогом; файла нет или он испорчен — null. */
export async function readLastRecord(
  file: string,
): Promise<{ readonly at: string; readonly summary: BenchSummary } | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const last = text.trim().split("\n").at(-1) ?? "";
  try {
    const record = asRecord(JSON.parse(last));
    const summary = parseSummary(record?.summary);
    if (summary === null || typeof record?.at !== "string") return null;
    return { at: record.at, summary };
  } catch {
    return null;
  }
}
