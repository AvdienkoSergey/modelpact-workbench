/**
 * Точка входа: `wb` — чат, `wb index` строит индекс, `wb add` добавляет книгу, `wb search <запрос>`, `wb ask <вопрос>` —
 * один вопрос без чата, `wb doctor` проверяет установку.
 *
 * Зачем: превращает командную строку в вызов нужного модуля. Команда вне чата, которая не
 * удалась, кончается кодом выхода 1 и сообщением, а не падением.
 */
import { resolve } from "node:path";

import { chat } from "./chat/repl.js";
import { benchCommand, parseBenchOptions } from "./commands/bench.js";
import { doctor } from "./commands/doctor.js";
import {
  addBookCommand,
  graphCommand,
  indexLibrary,
  planCommand,
  searchLibrary,
} from "./commands/library.js";
import { config, isCloudModel, ROOT } from "./config.js";
import { out, paint, plainReport, show } from "./console.js";
import * as diagrams from "./diagrams/index.js";
import { describeError } from "./errors.js";
import { describeGhosttyOutcome, openInGhostty } from "./ghostty.js";
import { KnowledgeStore } from "./kb/store.js";
import { reviewNote } from "./review-note.js";
import { describeSplitOutcome, openSplit, side } from "./side.js";
import { libraryOf, type Subject } from "./subject.js";
import {
  bad,
  good,
  helpView,
  muted,
  strong,
  warn,
  type Span,
} from "./ui/index.js";
import { hasModel, listModels } from "./ollama.js";
import {
  describeOllamaInstall,
  describeOllamaStart,
} from "./platform/advice.js";
import { detectOs, type Os } from "./platform/system.js";
import { pushesToSwap, type Measurement, type TuneResult } from "./tune.js";

/** Схемы: один рисовальщик на процесс (он помнит, чем рисует); картинки и страницы — в data/diagrams/. */
const DIAGRAMS_DIR = resolve(config.paths.data, "diagrams");
const renderer = diagrams.makeMermaidCliRenderer({
  cacheDir: DIAGRAMS_DIR,
  projectBin: resolve(ROOT, "node_modules", ".bin", "mmdc"),
});

const gb = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} ГБ`;

function describeMeasurement(m: Measurement): Span {
  if (!m.onGpu) return bad("✗ не целиком на GPU — будет медленно");
  if (pushesToSwap(m))
    return bad(`✗ своп вырос на ${gb(m.swapGrowth)} — не помещается в память`);
  if (!m.withinBudget) return warn("✗ больше бюджета памяти");
  return good("✓ целиком на GPU, своп не растёт");
}

/** Почему замер нельзя начать: строки «что не так» и «что сделать», или null — можно. */
interface TuneBlocker {
  readonly problem: string;
  readonly fix: string;
}

/**
 * Запущена ли Ollama и скачана ли основная модель — до замера, чтобы вместо стектрейса сказать,
 * что сделать. `installed` — список из /api/tags, null — Ollama не ответила.
 */
function findTuneBlocker(
  installed: readonly string[] | null,
  model: string,
  host: string,
  os: Os,
): TuneBlocker | null {
  if (installed === null)
    return {
      problem: `Ollama не отвечает на ${host}`,
      fix: `${describeOllamaStart(os)}; если её нет: ${describeOllamaInstall(os)}`,
    };
  if (!hasModel(installed, model))
    return {
      problem: `модель ${model} не скачана`,
      fix: `ollama pull ${model}`,
    };
  return null;
}

/** Что делать, если модель не поместилась даже с самым маленьким окном; `contextWindow` — окно без замера. */
function describeNoFit(result: TuneResult, contextWindow: number): string[] {
  const advice = [
    `окно останется ${contextWindow}; уменьшить: export WB_CONTEXT=8192`,
    "модель поменьше: export WB_MAIN_MODEL=<модель>, её размер — в ollama list",
  ];
  const first = result.measurements[0];
  const runsOnCpu = first !== undefined && !first.onGpu;
  if (!runsOnCpu) return advice;
  return [
    "Ollama не нашла GPU или модель на нём не помещается: ответы считаются на процессоре и идут медленно",
    ...advice,
  ];
}

/** Строка замера одного окна. */
function printMeasurement(m: Measurement): void {
  const source = m.source === "ollama" ? muted("  (по данным Ollama)") : "";
  out(
    `  ${String(m.window).padStart(6)} токенов  ${gb(m.size).padStart(7)}  `,
    describeMeasurement(m),
    source,
  );
}

/** Замер окон; ошибка посреди замера — строкой и null, а не стектрейсом. */
async function runTune(): Promise<TuneResult | null> {
  const { tune } = await import("./tune.js");
  try {
    return await tune(printMeasurement);
  } catch (error) {
    out(
      bad(`✗ замер прервался: ${describeError(error)}`),
      muted("  → всё проверить: wb doctor"),
    );
    return null;
  }
}

async function tuneCommand(): Promise<boolean> {
  if (isCloudModel(config.models.main)) {
    out(
      muted(
        `${config.models.main} — облачная модель: память этого компьютера ей не нужна, подбирать окно незачем`,
      ),
    );
    return true;
  }

  const installed = await listModels();
  const blocker = findTuneBlocker(
    installed,
    config.models.main,
    config.host,
    detectOs(),
  );
  if (blocker !== null) {
    out(bad(`✗ ${blocker.problem}`), muted(`  → ${blocker.fix}`));
    return false;
  }

  out(strong(`Подбираю окно контекста для ${config.models.main}`));
  out(
    muted(
      "Гружу модель с разными окнами и смотрю, сколько памяти занял весь компьютер и не вырос ли своп. Займёт пару минут.",
    ),
  );
  const result = await runTune();
  if (result === null) return false;

  if (result.growsWhileChatting)
    out(
      warn(
        "! эта сборка (не GGUF) занимает память под окно по мере разговора — замер при загрузке её не видит; на длинном разговоре следите за свопом или возьмите GGUF-сборку",
      ),
    );
  out(
    muted(
      `  максимум модели: ${result.maxWindow}, бюджет: ${gb(result.budgetBytes)} (60% оперативной памяти)`,
    ),
  );
  if (result.chosen === null) {
    out(bad("✗ модель не помещается целиком даже с минимальным окном"));
    for (const advice of describeNoFit(result, config.contextWindow))
      out(muted(`  → ${advice}`));
    return false;
  }
  out(
    good("✓"),
    " выбрано окно ",
    strong(String(result.chosen)),
    " токенов, сохранено в data/settings.json",
  );
  out(
    muted("  wb будет использовать его сам; WB_CONTEXT, если задана, главнее"),
  );
  return true;
}

/** Текст `wb help`: команды вне чата. */
const CLI_USAGE = [
  "wb            чат",
  "wb ask <вопрос>  один вопрос",
  "wb index      проиндексировать library/ и journal/",
  "wb add <pdf> [имя]  добавить книгу: копия в library/ под латинским именем, OCR скана, индекс и оглавление",
  "wb search <запрос>  (wb search notes <запрос> — в конспектах)",
  "wb review-note <конспект.md>  проверить конспект облачной моделью (claude -p): правки — в файл, отбор — git",
  "wb toc        собрать оглавления книг library/ → knowledge/",
  "wb graph [build <тема> | review [тема] | verify <тема|понятие> | render]  граф знаний",
  "wb plan <цель>  план уроков к цели по графу",
  "wb doctor     проверить Node, Ollama, модели, терминал и что ещё нужно",
  "wb doctor --models  замерить, годятся ли выбранные модели: скорость, длинный разговор, калькуляторы, знания (пара минут)",
  "wb bench [--runs N] [--no-cache]  замерить чат на эталонных заданиях: калькулятор, верность, время, кэш Ollama → data/harness-bench.jsonl",
  "wb bench --set <имя>             замерить на другом наборе предмета (benchSets), например контрольном; сравнение — с прошлым замером того же набора",
  "wb bench --cites                 замерить проверку ссылок по страницам библиотеки: старый вопрос «да/нет» против JSON-схемы с цитатой → data/cites-bench.jsonl",
  "wb tune       подобрать окно контекста под этот компьютер",
  "wb side       боковая панель: проект, конспекты, навыки, контекст",
  "wb ghostty    открыть мастерскую в новом окне Ghostty (картинки и боковая панель)",
  "wb split      открыть боковую панель справа (tmux, Ghostty на macOS, WezTerm, kitty, Windows Terminal)",
].join("\n");

const isHelpCommand = (command: string | undefined): boolean =>
  command === "help" || command === "--help" || command === "-h";

/** Команда вне чата: её ошибка — не падение, а код выхода 1 с сообщением; false — отказ, о котором команда уже сказала. */
async function exitCodeOf(action: () => Promise<unknown>): Promise<number> {
  try {
    const done = await action();
    return done === false ? 1 : 0;
  } catch (error) {
    out(bad(`✗ ${describeError(error)}`));
    return 1;
  }
}

/** Команды, которым нужна библиотека: открывают её и закрывают после. */
async function runWithStore(
  command: string | undefined,
  rest: readonly string[],
  subject: Subject,
): Promise<number> {
  const args = rest.join(" ");
  const store = new KnowledgeStore();
  try {
    if (command === "index") {
      const indexed = await indexLibrary(store);
      return indexed ? 0 : 1;
    } else if (command === "add")
      return await exitCodeOf(() =>
        addBookCommand(rest, store, libraryOf(subject)),
      );
    else if (command === "search") await searchLibrary(store, args);
    else if (command === "bench")
      return await exitCodeOf(() =>
        benchCommand(store, subject, parseBenchOptions(rest)),
      );
    else if (command === "review-note") {
      if (rest.length === 0) {
        out(muted("wb review-note <путь к конспекту.md>"));
        return 1;
      }
      return await exitCodeOf(async () => {
        await reviewNote(resolve(args), {
          ...plainReport,
          color: paint.color,
          store,
          reviewer: subject.reviewer,
        });
      });
    } else if (command === "plan")
      return await exitCodeOf(() => planCommand(args, out, libraryOf(subject)));
    else if (command === "toc")
      return await exitCodeOf(() =>
        graphCommand("toc", store, plainReport, libraryOf(subject)),
      );
    else if (command === "graph")
      return await exitCodeOf(() =>
        graphCommand(args, store, plainReport, libraryOf(subject)),
      );
    else if (command === "ask")
      await chat(store, renderer, DIAGRAMS_DIR, subject, args);
    else if (command === undefined)
      await chat(store, renderer, DIAGRAMS_DIR, subject);
    else {
      out(bad(`нет команды ${command}`), muted(" — wb help"));
      return 1;
    }
    return 0;
  } finally {
    store.close();
  }
}

/** `subject` — чему учит мастерская; его передаёт src/main.ts, ядро его не импортирует. */
export async function main(argv: string[], subject: Subject): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "doctor")
    return (await doctor(renderer, subject, {
      models: rest.includes("--models"),
    }))
      ? 0
      : 1;
  if (command === "tune") return (await tuneCommand()) ? 0 : 1;
  if (command === "side") {
    await side(subject.title);
    return 0;
  }
  if (command === "split") {
    const outcome = await openSplit();
    out(...describeSplitOutcome(outcome));
    return outcome.kind === "opened" ? 0 : 1;
  }
  if (command === "ghostty") {
    const outcome = await openInGhostty();
    out(...describeGhosttyOutcome(outcome, "это окно можно закрыть"));
    return outcome.kind === "failed" ? 1 : 0;
  }
  if (isHelpCommand(command)) {
    out(CLI_USAGE);
    show(helpView());
    return 0;
  }
  return runWithStore(command, rest, subject);
}
