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

import type { LayerTally } from "../chat/layers.js";
import type { CaseVerdict } from "./cases.js";
import type {
  BookCheckResult,
  SourceGrading,
  CacheProbe,
  CaseRun,
  SideRequest,
  TurnCost,
} from "./run.js";
import { isCacheKept } from "./run.js";

/** Набор заданий по умолчанию: эталоны предмета (`modelCheck`). */
export const MAIN_BENCH_SET = "main";

/** Сколько чисел без источника слои подтвердили, опровергли и не подтвердили никак. */
export interface LayerCounts {
  readonly confirmed: number;
  readonly wrong: number;
  readonly imprecise: number;
  readonly unconfirmed: number;
}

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
  /** Числа без источника после слоёв цикла уточнений; null — слои не запускались. */
  readonly layers: LayerCounts | null;
  /** Числа со ссылкой, сверенные по фрагментам; null — сверка не запускалась или замер старый. */
  readonly book: BookCounts | null;
  /** Отбор находок поиска до ответа во всех ходах вместе; null — отбора не было или замер старый. */
  readonly sources: SourceCounts | null;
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

/** Сверка чисел со ссылкой во всех ответах вместе. */
export interface BookCounts {
  readonly confirmed: number;
  /** Фрагмент о другом, сказано на другой странице. */
  readonly elsewhere: number;
  /** Фрагмент о другом, в библиотеке не нашлось. */
  readonly unsupported: number;
  /** Ответов, исправленных по найденной странице. */
  readonly fixed: number;
}

/** Отбор находок поиска до ответа во всех ходах вместе. */
export interface SourceCounts {
  readonly graded: number;
  readonly dropped: number;
  /** Ходов, где все первые находки были не по вопросу и поиск брал следующие. */
  readonly retried: number;
}

/** Задание в файле замеров: без регулярных выражений эталона, только итог. */
export type SavedCase =
  | {
      readonly kind: "answered";
      readonly id: string;
      readonly verdict: CaseVerdict;
      readonly cost: TurnCost;
      readonly layers: LayerTally | null;
      readonly book: BookCheckResult | null;
      readonly grading: SourceGrading | null;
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
    layers: run.layers,
    book: run.book,
    grading: run.grading,
    ...answer,
  };
}

export interface BenchRecord {
  readonly at: string;
  /** Набор заданий (`wb bench --set`); у старых строк его нет — это основной. */
  readonly set: string;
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

/** Сумма итогов слоёв; null — ни один ответ слоями не сверялся. */
function countLayers(tallies: readonly LayerTally[]): LayerCounts | null {
  if (tallies.length === 0) return null;
  const sum = (pick: (t: LayerTally) => readonly string[]): number =>
    tallies.reduce((total, t) => total + pick(t).length, 0);
  return {
    confirmed: sum((t) => t.confirmed),
    wrong: sum((t) => t.wrong),
    imprecise: sum((t) => t.imprecise),
    unconfirmed: sum((t) => t.unconfirmed),
  };
}

function countBook(results: readonly BookCheckResult[]): BookCounts | null {
  if (results.length === 0) return null;
  const sum = (pick: (r: BookCheckResult) => number): number =>
    results.reduce((total, r) => total + pick(r), 0);
  return {
    confirmed: sum((r) => r.confirmed),
    elsewhere: sum((r) => r.elsewhere),
    unsupported: sum((r) => r.unsupported),
    fixed: results.filter((r) => r.fixed).length,
  };
}

function countSources(gradings: readonly SourceGrading[]): SourceCounts | null {
  if (gradings.length === 0) return null;
  return {
    graded: gradings.reduce((sum, g) => sum + g.graded, 0),
    dropped: gradings.reduce((sum, g) => sum + g.dropped, 0),
    retried: gradings.filter((g) => g.retried).length,
  };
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
    layers: countLayers(
      answered.flatMap((run) => (run.layers === null ? [] : [run.layers])),
    ),
    book: countBook(
      answered.flatMap((run) => (run.book === null ? [] : [run.book])),
    ),
    sources: countSources(
      answered.flatMap((run) => (run.grading === null ? [] : [run.grading])),
    ),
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
  const layers =
    summary.layers === null
      ? ""
      : ` (слои: подтверждено ${summary.layers.confirmed}, опровергнуто ${summary.layers.wrong}, неточно ${summary.layers.imprecise}, нужен источник ${summary.layers.unconfirmed})`;
  const book =
    summary.book === null
      ? ""
      : `числа со ссылкой: подтверждено ${summary.book.confirmed}, о другом ${summary.book.elsewhere + summary.book.unsupported} (найдено на другой странице ${summary.book.elsewhere}), исправлено ответов ${summary.book.fixed}; `;
  const sources =
    summary.sources === null
      ? ""
      : `фрагментов не по вопросу ${summary.sources.dropped} из ${summary.sources.graded} (искал дальше ${summary.sources.retried}); `;
  return (
    `калькулятор вызван ${formatShare(summary.calculatorCalled)}, ` +
    `расчёт верен ${formatShare(summary.calcRight)}, ` +
    `вопросы верны ${formatShare(summary.questionsRight)}, ` +
    `чисел без источника ${summary.unsourced}${layers}, ` +
    book +
    sources +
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
  const layers = run.layers === null ? "" : ` · ${describeTally(run.layers)}`;
  const book = run.book === null ? "" : describeBookResult(run.book);
  const sources =
    run.grading === null || run.grading.dropped === 0
      ? ""
      : ` · фрагментов не по вопросу: ${run.grading.dropped} (${run.grading.droppedCites.join("; ")})`;
  return `${mark} ${run.benchCase.id}${calculator}${unsourced}${layers}${book}${sources}${tail}`;
}

/** « · число со ссылкой о другом: 1, исправлено» — только если что-то не подтвердилось. */
function describeBookResult(result: BookCheckResult): string {
  const misplaced = result.elsewhere + result.unsupported;
  if (misplaced === 0) return "";
  const fixed = result.fixed ? ", ответ исправлен" : "";
  return ` · чисел со ссылкой о другом: ${misplaced}${fixed}`;
}

/** «слои: подтверждено 4.2 В; опровергнуто 4.35 В; нужен источник 50 кОм» — только непустые. */
export function describeTally(tally: LayerTally): string {
  // У опровергнутого — кто и что считает верным: по этому видно, прав ли слой.
  const wrong = tally.outcomes.flatMap((o) =>
    o.kind === "wrong"
      ? [`${o.claim.raw} (${o.layer}: верно ${o.correct})`]
      : [],
  );
  const parts = [
    ["подтверждено", tally.confirmed],
    ["опровергнуто", wrong],
    ["неточно", tally.imprecise],
    ["нужен источник", tally.unconfirmed],
  ] as const;
  const filled = parts.filter(([, raws]) => raws.length > 0);
  return `слои: ${filled.map(([label, raws]) => `${label} ${raws.join(", ")}`).join("; ")}`;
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

/** Итог слоёв из файла; у замера до слоёв поля нет — null. */
function parseLayerCounts(value: unknown): LayerCounts | null {
  const r = asRecord(value);
  if (r === null) return null;
  const confirmed = readNumber(r, "confirmed");
  const wrong = readNumber(r, "wrong");
  const unconfirmed = readNumber(r, "unconfirmed");
  // У замеров до вердикта «неточно» поля нет: там его не было.
  const imprecise = readNumber(r, "imprecise") ?? 0;
  if (confirmed === null || wrong === null || unconfirmed === null) return null;
  return { confirmed, wrong, imprecise, unconfirmed };
}

/** Итог сверки чисел со ссылкой из файла; у замера до неё поля нет — null. */
function parseBookCounts(value: unknown): BookCounts | null {
  const r = asRecord(value);
  if (r === null) return null;
  const confirmed = readNumber(r, "confirmed");
  const elsewhere = readNumber(r, "elsewhere");
  const unsupported = readNumber(r, "unsupported");
  const fixed = readNumber(r, "fixed");
  if (
    confirmed === null ||
    elsewhere === null ||
    unsupported === null ||
    fixed === null
  )
    return null;
  return { confirmed, elsewhere, unsupported, fixed };
}

/** Итог отбора из файла; у замера до отбора поля нет — null. */
function parseSourceCounts(value: unknown): SourceCounts | null {
  const r = asRecord(value);
  if (r === null) return null;
  const graded = readNumber(r, "graded");
  const dropped = readNumber(r, "dropped");
  const retried = readNumber(r, "retried");
  if (graded === null || dropped === null || retried === null) return null;
  return { graded, dropped, retried };
}

/** Итог из строки файла; строка старого или чужого вида — null. */
export function parseSummary(value: unknown): BenchSummary | null {
  const r = asRecord(value);
  if (r === null) return null;
  const calculatorCalled = parseShare(r.calculatorCalled);
  const calcRight = parseShare(r.calcRight);
  const questionsRight = parseShare(r.questionsRight);
  const unsourced = readNumber(r, "unsourced");
  const tails = readNumber(r, "tails");
  const layers = parseLayerCounts(r.layers);
  const book = parseBookCounts(r.book);
  const sources = parseSourceCounts(r.sources);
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
    layers,
    book,
    sources,
    failed,
    medianSeconds,
    medianReadSeconds,
    medianAnswerSeconds,
  };
}

/** Имя набора в строке файла; старые строки писались до наборов — это основной. */
const readSetName = (record: Record<string, unknown>): string =>
  typeof record.set === "string" ? record.set : MAIN_BENCH_SET;

function parseLine(line: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

/**
 * Прошлый замер того же набора: когда и с каким итогом. Файла нет, замера этого набора нет или его
 * строка испорчена — null: итоги разных наборов не сравнивают.
 */
export async function readLastRecord(
  file: string,
  set: string = MAIN_BENCH_SET,
): Promise<{ readonly at: string; readonly summary: BenchSummary } | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const records = text.trim().split("\n").map(parseLine).reverse();
  const last = records.find(
    (record) => record !== null && readSetName(record) === set,
  );
  if (last === undefined || last === null) return null;
  const summary = parseSummary(last.summary);
  if (summary === null || typeof last.at !== "string") return null;
  return { at: last.at, summary };
}
