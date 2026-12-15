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
import type { CacheProbe, CaseRun, SideRequest, TurnCost } from "./run.js";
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
  /** Ответы с хвостом «Хочешь…?»; null — замер старой версии, хвосты не считал. */
  readonly tails: number | null;
  readonly failed: number;
  /**
   * Медианы, а не средние: один ход, на котором Mac ушёл в своп (замер 2026-12-15: 720 с вместо
   * 50), не должен решать итог.
   */
  readonly medianSeconds: number;
  /** Чтение запроса: инструкция, инструменты, история, вопрос. */
  readonly medianReadSeconds: number;
  /** Написание ответа. */
  readonly medianAnswerSeconds: number;
}

/** Задание в файле замеров: без регулярных выражений эталона, только итог. */
export type SavedCase =
  | {
      readonly kind: "answered";
      readonly id: string;
      readonly verdict: CaseVerdict;
      readonly cost: TurnCost;
      /** Только у неверного ответа: верные файл не раздувают. */
      readonly answer?: string;
    }
  | { readonly kind: "failed"; readonly id: string; readonly error: string };

export function toSavedCase(run: CaseRun): SavedCase {
  if (run.kind === "failed")
    return { kind: "failed", id: run.benchCase.id, error: run.error };
  const answer = run.verdict.right ? {} : { answer: run.answer };
  return {
    kind: "answered",
    id: run.benchCase.id,
    verdict: run.verdict,
    cost: run.cost,
    ...answer,
  };
}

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

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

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
    unsourced: answered.reduce(
      (sum, run) => sum + run.verdict.unsourced.length,
      0,
    ),
    tails: answered.filter((run) => run.verdict.tail).length,
    failed: runs.length - answered.length,
    medianSeconds: median(answered.map((run) => run.cost.seconds)),
    medianReadSeconds: median(
      answered.map((run) => run.cost.timing.promptSeconds),
    ),
    medianAnswerSeconds: median(
      answered.map((run) => run.cost.timing.answerSeconds),
    ),
  };
}

const formatShare = (s: Share): string => `${s.passed}/${s.total}`;

const formatSeconds = (seconds: number): string =>
  `${seconds.toFixed(1).replace(".", ",")} с`;

export function describeSummary(summary: BenchSummary): string {
  const failed = summary.failed === 0 ? "" : `, сбоев ${summary.failed}`;
  const tails =
    summary.tails === null ? "" : `хвостов «Хочешь…?» ${summary.tails}, `;
  return (
    `калькулятор вызван ${formatShare(summary.calculatorCalled)}, ` +
    `расчёт верен ${formatShare(summary.calcRight)}, ` +
    `вопросы верны ${formatShare(summary.questionsRight)}, ` +
    `чисел без источника ${summary.unsourced}, ` +
    tails +
    `ход (медиана) ${formatSeconds(summary.medianSeconds)}: ` +
    `чтение ${formatSeconds(summary.medianReadSeconds)}, ` +
    `ответ ${formatSeconds(summary.medianAnswerSeconds)}${failed}`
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
    verdict.unsourced.length === 0
      ? ""
      : ` · без источника: ${verdict.unsourced.join(", ")}`;
  const tail = verdict.tail ? " · хвост «Хочешь…?»" : "";
  return `${mark} ${run.benchCase.id}${calculator}${unsourced}${tail}`;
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
    `запросов ${cost.requests}, чтение ${describeReading(cost)}, ` +
    `ответ ${cost.timing.answerTokens} ток. за ${formatSeconds(cost.timing.answerSeconds)}`
  );
}

/** «4067 ток. за 0,5 с»: сколько токенов в запросе (с кэшем вместе) и сколько секунд их читали. */
const describeReading = (cost: TurnCost): string =>
  `${cost.timing.promptTokens} ток. за ${formatSeconds(cost.timing.promptSeconds)}`;

function describeSide(
  label: string,
  request: SideRequest,
  followUp: TurnCost,
): string {
  const kept = isCacheKept(request.next, followUp) ? "кэш цел" : "кэш сброшен";
  return (
    `${label}: сам ${formatSeconds(request.side.seconds)}; ` +
    `следующий ход — ${kept}, чтение ${describeReading(request.next)}`
  );
}

export function describeCache(probe: CacheReport): string[] {
  if (probe.kind === "skipped") return ["не проверялся (--no-cache)"];
  if (probe.kind === "failed")
    return [`проверка кэша не прошла: ${probe.error}`];
  return [
    `новый разговор — чтение ${describeReading(probe.opening)}`,
    `обычный следующий ход — чтение ${describeReading(probe.followUp)}`,
    describeSide(
      "отдельный служебный запрос (как /squeeze)",
      probe.separate,
      probe.followUp,
    ),
    describeSide(
      "служебный вопрос в том же разговоре",
      probe.shared,
      probe.followUp,
    ),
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
  const tails = readNumber(r, "tails");
  const failed = readNumber(r, "failed");
  const medianSeconds = readNumber(r, "medianSeconds");
  const medianReadSeconds = readNumber(r, "medianReadSeconds");
  const medianAnswerSeconds = readNumber(r, "medianAnswerSeconds");
  if (
    calculatorCalled === null ||
    calcRight === null ||
    questionsRight === null ||
    unsourced === null ||
    failed === null ||
    medianSeconds === null ||
    medianReadSeconds === null ||
    medianAnswerSeconds === null
  )
    return null;
  return {
    calculatorCalled,
    calcRight,
    questionsRight,
    unsourced,
    tails,
    failed,
    medianSeconds,
    medianReadSeconds,
    medianAnswerSeconds,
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
