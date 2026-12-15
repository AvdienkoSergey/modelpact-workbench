/**
 * `wb bench` — замер харнеса чата: качество ответов, время хода и цена служебных запросов.
 *
 * Зачем: перед тем как дробить ход на шаги (bench/run.ts объясняет, что меряется), нужна точка
 * отсчёта, а после каждой правки — сравнение с ней. Итог дописывается в data/harness-bench.jsonl.
 *
 * Как: задания из эталонов предмета идут через настоящий Workbench, каждое в новом разговоре;
 * затем проверка кэша Ollama. Модель отвечает на один запрос за раз, поэтому всё по очереди.
 */
import { resolve } from "node:path";

import { Workbench } from "../chat/workbench.js";
import { config } from "../config.js";
import { out } from "../console.js";
import { createChatMeter, type ChatMeter } from "../bench/meter.js";
import { listBenchCases, type BenchCase } from "../bench/cases.js";
import {
  appendRecord,
  describeCache,
  describeCase,
  describeSummary,
  readLastRecord,
  summarize,
  toSavedCase,
  type BenchRecord,
  type BenchSummary,
  type CacheReport,
} from "../bench/report.js";
import { probeCache, runCase, type CaseRun } from "../bench/run.js";
import type { KnowledgeStore } from "../kb/store.js";
import { estimateTokens } from "../skills.js";
import type { Subject } from "../subject.js";
import { bad, muted, strong, warn } from "../ui/index.js";

export const BENCH_FILE = resolve(config.paths.data, "harness-bench.jsonl");

export interface BenchOptions {
  /** Сколько раз прогнать весь набор: у модели есть разброс, один прогон может обмануть. */
  readonly runs: number;
  readonly cache: boolean;
}

/** `--runs 3`, `--no-cache`; неверное число прогонов — один прогон. */
export function parseBenchOptions(args: readonly string[]): BenchOptions {
  const at = args.indexOf("--runs");
  const asked = at < 0 ? 1 : Number(args[at + 1]);
  const runs = Number.isInteger(asked) && asked > 0 ? asked : 1;
  return { runs, cache: !args.includes("--no-cache") };
}

/** Чат без человека: файлы не пишет, о вызовах не рассказывает, предупреждения печатает. */
function openQuietBench(
  store: KnowledgeStore,
  subject: Subject,
  fetch: typeof globalThis.fetch,
): Workbench {
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: (text: string) => out(warn(`  ! ${text}`)),
  };
  return new Workbench(store, io, subject, { fetch });
}

function estimatePrefix(bench: Workbench): number {
  const prefix = bench.chatPrefix();
  if (prefix === null) return 0;
  const tools = JSON.stringify(prefix.tools);
  return estimateTokens(prefix.system) + estimateTokens(tools);
}

/** Все задания по кругу `runs` раз; каждая строка печатается, как только готова. */
async function runAllCases(
  bench: Workbench,
  meter: ChatMeter,
  subject: Subject,
  cases: readonly BenchCase[],
  runs: number,
): Promise<CaseRun[]> {
  const signal = new AbortController().signal;
  const results: CaseRun[] = [];
  for (let round = 1; round <= runs; round++) {
    if (runs > 1) out(muted(`  прогон ${round} из ${runs}`));
    for (const benchCase of cases) {
      const run = await runCase(
        bench,
        meter,
        benchCase,
        subject.quantities,
        signal,
      );
      results.push(run);
      out(`  ${describeCase(run)}`);
    }
  }
  return results;
}

async function printSummary(summary: BenchSummary): Promise<void> {
  out(strong("Итог: "), describeSummary(summary));
  const previous = await readLastRecord(BENCH_FILE);
  if (previous === null) return;
  const when = previous.at.slice(0, 16).replace("T", " ");
  out(muted(`  прошлый замер ${when}: ${describeSummary(previous.summary)}`));
}

async function checkCache(
  bench: Workbench,
  meter: ChatMeter,
  wanted: boolean,
): Promise<CacheReport> {
  if (!wanted) return { kind: "skipped" };
  out(muted("  … проверяю кэш Ollama"));
  return probeCache(bench, meter, new AbortController().signal);
}

/** true — замер прошёл и записан. */
export async function benchCommand(
  store: KnowledgeStore,
  subject: Subject,
  options: BenchOptions,
): Promise<boolean> {
  const set = subject.modelCheck;
  if (set === undefined) {
    out(bad("у предмета нет эталонных заданий (modelCheck) — мерить нечем"));
    return false;
  }
  const meter = createChatMeter();
  const bench = openQuietBench(store, subject, meter.fetch);
  out(strong(`Замер чата: ${config.models.main}`));
  const problem = await bench.start();
  if (problem !== null) {
    out(bad(`✗ ${problem}`));
    return false;
  }
  const promptTokens = estimatePrefix(bench);
  out(muted(`  инструкция и инструменты: ~${promptTokens} ток.`));

  const cases = listBenchCases(set);
  const runs = await runAllCases(bench, meter, subject, cases, options.runs);
  const summary = summarize(runs);
  await printSummary(summary);

  const cache = await checkCache(bench, meter, options.cache);
  bench.close();
  out(strong("Кэш Ollama"));
  for (const line of describeCache(cache)) out(`  ${line}`);

  const record: BenchRecord = {
    at: new Date().toISOString(),
    model: config.models.main,
    contextWindow: config.contextWindow,
    promptTokens,
    summary,
    cases: runs.map(toSavedCase),
    cache,
  };
  await appendRecord(BENCH_FILE, record);
  out(muted(`  записано: ${BENCH_FILE}`));
  return true;
}
