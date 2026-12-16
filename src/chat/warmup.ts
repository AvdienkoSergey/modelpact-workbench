/**
 * Прогрев при старте: грузит модель в память, запускает эмбеддер поиска и кладёт инструкцию
 * в кэш Ollama.
 *
 * Зачем: без него первый вопрос ждёт всё это: ~15 с только на чтение инструкции (3,2k токенов
 * при ~210 ток/с, замер 2026-12-08), тогда как ответ на «Привет» занимает ~3 с.
 */
import { config } from "../config.js";
import { describeError } from "../errors.js";
import type { KnowledgeStore } from "../kb/store.js";
import { embed, loadModel, prefillChat } from "../ollama.js";
import { withLayer } from "../requests.js";
import { good, muted, warn, type Line } from "../ui/index.js";
import type { ChatScreen } from "./screen.js";
import type { Workbench } from "./workbench.js";

/** Шаг прогрева: что показать, пока он идёт, и работа, которая возвращает результат для строки «✓ …». */
interface WarmUpStep {
  readonly label: string;
  readonly run: (signal: AbortSignal) => Promise<string>;
}

/** Модель загрузилась быстрее — значит, уже была в памяти. */
const LOADED_BEFORE_SECONDS = 0.5;

const formatSeconds = (seconds: number): string =>
  `${seconds.toFixed(1).replace(".", ",")} с`;

const formatTokens = (tokens: number): string =>
  tokens < 1000
    ? `${tokens}`
    : `${(tokens / 1000).toFixed(1).replace(".", ",")}k`;

/** Какие шаги нужны: поиск — только если он включён и библиотека не пуста. */
export function planWarmUp(
  bench: Workbench,
  store: KnowledgeStore,
): readonly WarmUpStep[] {
  const steps: WarmUpStep[] = [
    {
      label: `модель ${config.models.main}`,
      run: async (signal) => {
        const timing = await loadModel(
          config.models.main,
          config.contextWindow,
          signal,
        );
        return timing.loadSeconds > LOADED_BEFORE_SECONDS
          ? "загружена в память"
          : "уже в памяти";
      },
    },
  ];
  if (bench.sourcesOn && store.stats().chunks > 0)
    steps.push({
      label: `поиск по библиотеке (${config.models.embed})`,
      run: async () => {
        await embed(["прогрев"]);
        return "готов";
      },
    });
  const prefix = bench.chatPrefix();
  if (prefix !== null)
    steps.push({
      label: "инструкция модели",
      run: async (signal) => {
        const timing = await prefillChat(prefix, signal);
        return `прочитана (${formatTokens(timing.promptTokens)} токенов)`;
      },
    });
  return steps;
}

const runningLine =
  (label: string) =>
  (seconds: number): Line => [muted(`${label}… ${formatSeconds(seconds)}`)];

/** Шаги по очереди со строкой прогресса; ошибка шага — предупреждение, Ctrl+C пропускает остальное. */
export async function runWarmUp(
  steps: readonly WarmUpStep[],
  screen: ChatScreen,
  signal: AbortSignal,
): Promise<void> {
  for (const step of steps) {
    const progress = screen.progress(runningLine(step.label));
    try {
      const result = await withLayer("прогрев", () => step.run(signal));
      progress.finish((seconds) => [
        good("✓ "),
        muted(`${step.label}: ${result} · ${formatSeconds(seconds)}`),
      ]);
    } catch (error) {
      const why = signal.aborted ? "пропущено (Ctrl+C)" : describeError(error);
      progress.finish(() => [warn(`! ${step.label}: ${why}`)]);
    }
    if (signal.aborted) return;
  }
}

/**
 * Прогрев в фоне после смены инструкции (/project, /skill, навык, включённый моделью): без него
 * следующий вопрос снова ждёт ~15 с. Греет только новую инструкцию — второй запрос с той же
 * инструкцией заставил бы Ollama забыть уже прочитанный чат. Историю не греет: модель читает её
 * вместе с вопросом, как и без прогрева. Работает молча: ошибка значит лишь медленный следующий
 * вопрос, не повод перебивать человека.
 */
export function createRewarmer(bench: Workbench): () => void {
  let warmedSystem: string | null = bench.chatPrefix()?.system ?? null;
  return () => {
    const prefix = bench.chatPrefix();
    if (prefix === null || prefix.system === warmedSystem) return;
    warmedSystem = prefix.system;
    void withLayer("прогрев", () =>
      prefillChat(prefix, new AbortController().signal),
    ).catch(() => {
      warmedSystem = null;
    });
  };
}
