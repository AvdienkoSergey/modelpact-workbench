/**
 * `wb bench` — замер харнеса чата: качество ответов, время хода и цена служебных запросов.
 *
 * Зачем: перед тем как дробить ход на шаги (bench/run.ts объясняет, что меряется), нужна точка
 * отсчёта, а после каждой правки — сравнение с ней. Итог дописывается в data/harness-bench.jsonl.
 *
 * Как: задания из эталонов предмета идут через настоящий Workbench, каждое в новом разговоре;
 * затем проверка кэша Ollama. Модель отвечает на один запрос за раз, поэтому всё по очереди.
 */
import { appendFile, mkdir } from "node:fs/promises";
import type { JsonSchema } from "modelpact";
import { dirname, resolve } from "node:path";

import {
  buildClaims,
  escalateClaims,
  makeAskLayer,
  tallyEscalation,
} from "../chat/layers.js";
import {
  makeAskFound,
  makeSearchPages,
  settleBookClaims,
  tallyBookClaims,
} from "../chat/book-claims.js";
import { findBookBackedClaims, type Fragment } from "../chat/check.js";
import { Workbench } from "../chat/workbench.js";
import { createCloud, describeLink } from "../cloud.js";
import { cloudSettings, config } from "../config.js";
import { loadQuality } from "../quality/config.js";
import { out } from "../console.js";
import { createChatMeter, type ChatMeter } from "../bench/meter.js";
import { listBenchCases, type BenchCase } from "../bench/cases.js";
import {
  buildCiteCases,
  CITE_ASK_MODES,
  describeCiteSummary,
  summarizeCiteMode,
  type BookText,
  type CiteAskMode,
  type CiteCase,
  type CiteRun,
} from "../bench/cites.js";
import {
  appendRecord,
  describeCache,
  describeCase,
  describeSummary,
  MAIN_BENCH_SET,
  readLastRecord,
  summarize,
  toSavedCase,
  type BenchRecord,
  type BenchSummary,
  type CacheReport,
} from "../bench/report.js";
import {
  type SettleBook,
  probeCache,
  runCase,
  type CaseRun,
  type SettleNumbers,
} from "../bench/run.js";
import { isNote } from "../kb/search.js";
import type { KnowledgeStore } from "../kb/store.js";
import { estimateTokens } from "../skills.js";
import type { ModelCheckSet } from "../model-check/cases.js";
import type { Subject } from "../subject.js";
import { bad, muted, strong, warn } from "../ui/index.js";

export const BENCH_FILE = resolve(config.paths.data, "harness-bench.jsonl");

export interface BenchOptions {
  /** Сколько раз прогнать весь набор: у модели есть разброс, один прогон может обмануть. */
  readonly runs: number;
  readonly cache: boolean;
  /** Вместо заданий чата — замер проверки ссылок (bench/cites.ts). */
  readonly cites: boolean;
  /** Сверять числа без источника слоями из quality.ts, как в чате (`--no-layers` — не сверять). */
  readonly layers: boolean;
  /** Набор заданий: основной (эталоны предмета) или из `benchSets` по имени (`--set control`). */
  readonly set: string;
}

/** Значение после флага (`--set control`); флага или значения нет — null. */
function readFlagValue(args: readonly string[], flag: string): string | null {
  const at = args.indexOf(flag);
  if (at < 0) return null;
  return args[at + 1] ?? null;
}

/** `--runs 3`, `--no-cache`, `--cites`, `--set control`; неверное число прогонов — один прогон. */
export function parseBenchOptions(args: readonly string[]): BenchOptions {
  const askedRuns = Number(readFlagValue(args, "--runs") ?? 1);
  const runs = Number.isInteger(askedRuns) && askedRuns > 0 ? askedRuns : 1;
  return {
    runs,
    cache: !args.includes("--no-cache"),
    cites: args.includes("--cites"),
    layers: !args.includes("--no-layers"),
    set: readFlagValue(args, "--set") ?? MAIN_BENCH_SET,
  };
}

/** Набор заданий по имени или имена тех, что есть. */
export type BenchSetLookup =
  | { readonly kind: "found"; readonly set: ModelCheckSet }
  | { readonly kind: "missing"; readonly known: readonly string[] };

export function findBenchSet(subject: Subject, name: string): BenchSetLookup {
  const main = subject.modelCheck;
  const sets: Record<string, ModelCheckSet> = {
    ...(main === undefined ? {} : { [MAIN_BENCH_SET]: main }),
    ...subject.benchSets,
  };
  const set = sets[name];
  return set === undefined
    ? { kind: "missing", known: Object.keys(sets) }
    : { kind: "found", set };
}

function describeMissingSet(name: string, known: readonly string[]): string {
  if (known.length === 0)
    return "у предмета нет эталонных заданий (modelCheck) — мерить нечем";
  return `набора «${name}» нет; есть: ${known.join(", ")}`;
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

/**
 * Сверка слоями, как в чате после ответа: слои из quality.ts, облачные — в пределах бюджета и при
 * WB_CLOUD≠off. null — слои выключены (`--no-layers` или `layers: []`).
 */
async function makeSettle(
  bench: Workbench,
  wanted: boolean,
): Promise<SettleNumbers | null> {
  if (!wanted) return null;
  const { quality } = await loadQuality();
  if (quality.layers.length === 0) return null;
  out(muted(`  слои: ${quality.layers.map(describeLink).join(" → ")}`));
  const cloud = createCloud(cloudSettings());
  const ask = makeAskLayer({
    chatModel: config.models.main,
    askChat: (prompt, schema) => bench.askOnce(prompt, schema),
    cloud,
  });
  return async (facts, unsourced) => {
    const claims = buildClaims(facts.answer, unsourced);
    const escalation = await escalateClaims(claims, facts, quality.layers, ask);
    for (const skipped of escalation.skipped)
      out(muted(`    ${skipped.layer} пропущен: ${skipped.reason}`));
    return tallyEscalation(escalation);
  };
}

/**
 * Сверка чисел со ссылкой, как в чате после ответа: модели из quality.ts (bookCheck), исправление по
 * найденной странице заменяет ответ, и задание судит уже его. null — сверка выключена (`bookCheck: []`).
 */
async function makeSettleBook(
  bench: Workbench,
  store: KnowledgeStore,
  subject: Subject,
): Promise<SettleBook | null> {
  const { quality } = await loadQuality();
  if (quality.bookCheck.length === 0) return null;
  out(
    muted(
      `  числа со ссылкой сверяет: ${quality.bookCheck.map(describeLink).join(" → ")}`,
    ),
  );
  const deps = {
    askFound: makeAskFound(quality.bookCheck, {
      chatModel: config.models.main,
      askChat: (prompt: string, schema: JsonSchema) =>
        bench.askOnce(prompt, schema),
      cloud: createCloud(cloudSettings()),
    }),
    searchPages: makeSearchPages(store, config.rag.minScore),
    askOnce: (prompt: string) => bench.askOnce(prompt),
    replaceAnswer: async (answer: string, fragments: readonly Fragment[]) => {
      await bench.replaceLastAnswer(answer, fragments);
    },
  };
  return async (facts) => {
    const claims = findBookBackedClaims(facts, subject.quantities);
    const settlement = await settleBookClaims(facts, claims, deps, true);
    if (settlement.kind !== "checked") return null;
    const tally = tallyBookClaims(settlement.outcomes);
    return { ...tally, fixed: settlement.fix.kind === "kept" };
  };
}

/** Все задания по кругу `runs` раз; каждая строка печатается, как только готова. */
async function runAllCases(
  bench: Workbench,
  meter: ChatMeter,
  subject: Subject,
  cases: readonly BenchCase[],
  runs: number,
  settle: SettleNumbers | null,
  settleBook: SettleBook | null,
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
        settle,
        settleBook,
      );
      results.push(run);
      out(`  ${describeCase(run)}`);
    }
  }
  return results;
}

async function printSummary(summary: BenchSummary, set: string): Promise<void> {
  out(strong("Итог: "), describeSummary(summary));
  const previous = await readLastRecord(BENCH_FILE, set);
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
  if (options.cites) return benchCitesCommand(store, subject);
  const lookup = findBenchSet(subject, options.set);
  if (lookup.kind === "missing") {
    out(bad(describeMissingSet(options.set, lookup.known)));
    return false;
  }
  const meter = createChatMeter();
  const bench = openQuietBench(store, subject, meter.fetch);
  out(strong(`Замер чата: ${config.models.main}, набор ${options.set}`));
  const problem = await bench.start();
  if (problem !== null) {
    out(bad(`✗ ${problem}`));
    return false;
  }
  const promptTokens = estimatePrefix(bench);
  out(muted(`  инструкция и инструменты: ~${promptTokens} ток.`));

  const cases = listBenchCases(lookup.set);
  const settle = await makeSettle(bench, options.layers);
  const settleBook = await makeSettleBook(bench, store, subject);
  const runs = await runAllCases(
    bench,
    meter,
    subject,
    cases,
    options.runs,
    settle,
    settleBook,
  );
  const summary = summarize(runs);
  await printSummary(summary, options.set);

  const cache = await checkCache(bench, meter, options.cache);
  bench.close();
  out(strong("Кэш Ollama"));
  for (const line of describeCache(cache)) out(`  ${line}`);

  const record: BenchRecord = {
    at: new Date().toISOString(),
    set: options.set,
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

// ── wb bench --cites ────────────────────────────────────────────────────────

export const CITES_BENCH_FILE = resolve(config.paths.data, "cites-bench.jsonl");

/** Пар «да»/«нет»: каждая — четыре запроса (два задания × два способа), ~10 с каждый на 12B. */
const CITE_PAIRS = 10;

/** Книги библиотеки (без конспектов) с текстами страниц. */
function readBookTexts(store: KnowledgeStore): BookText[] {
  const paths = store.paths().filter((path) => !isNote(path));
  return paths.map((path) => {
    const numbers = store.pages(path);
    const pages = numbers.map((page) => ({
      path,
      page,
      text: store.pageText(path, page),
    }));
    return { path, pages };
  });
}

/** Одно задание одним способом: вопрос модели, время и вердикт. */
async function askCiteCase(
  bench: Workbench,
  mode: CiteAskMode,
  citeCase: CiteCase,
): Promise<CiteRun> {
  const prompt = mode.buildPrompt(citeCase.claim, citeCase.page);
  const startedAt = Date.now();
  const answer = await bench.askOnce(prompt, mode.schema ?? undefined);
  const seconds = (Date.now() - startedAt) / 1000;
  const verdict = answer === null ? null : mode.parse(answer, citeCase.page);
  return { mode: mode.name, expected: citeCase.expected, verdict, seconds };
}

/** Каждое задание — сразу обоими способами: дрейф скорости Mac за прогон ложится на оба поровну. */
async function runCiteCases(
  bench: Workbench,
  cases: readonly CiteCase[],
): Promise<CiteRun[]> {
  const runs: CiteRun[] = [];
  for (const [i, citeCase] of cases.entries()) {
    out(muted(`  задание ${i + 1} из ${cases.length}`));
    for (const mode of CITE_ASK_MODES) {
      const run = await askCiteCase(bench, mode, citeCase);
      runs.push(run);
    }
  }
  return runs;
}

async function benchCitesCommand(
  store: KnowledgeStore,
  subject: Subject,
): Promise<boolean> {
  const books = readBookTexts(store);
  const cases = buildCiteCases(books, CITE_PAIRS);
  if (cases.length === 0) {
    out(
      bad(
        "в библиотеке нет страниц с текстом — мерить проверку ссылок не на чем",
      ),
    );
    return false;
  }
  out(
    strong(
      `Замер проверки ссылок: ${config.models.main}, ${cases.length} заданий`,
    ),
  );
  const bench = openQuietBench(store, subject, globalThis.fetch);
  const runs = await runCiteCases(bench, cases);
  bench.close();

  const summaries = CITE_ASK_MODES.map((mode) => ({
    label: mode.label,
    summary: summarizeCiteMode(mode.name, runs),
  }));
  out(strong("Итог"));
  for (const { label, summary } of summaries)
    out(`  ${describeCiteSummary(summary, label)}`);

  const record = {
    at: new Date().toISOString(),
    model: config.models.main,
    summaries: summaries.map(({ summary }) => summary),
    runs,
  };
  await mkdir(dirname(CITES_BENCH_FILE), { recursive: true });
  await appendFile(CITES_BENCH_FILE, `${JSON.stringify(record)}\n`);
  out(muted(`  записано: ${CITES_BENCH_FILE}`));
  return true;
}
