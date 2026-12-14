/**
 * `wb doctor` — проверяет всё, что нужно wb, и говорит, как исправить недостающее.
 *
 * Зачем: одна команда отвечает на «почему здесь не работает?» на любой ОС: Node, Ollama, модели,
 * библиотека, схемы, терминал. Рядом с каждой строкой с проблемой — способ её решить.
 *
 * Как: каждая проверка идёт дальше, даже если прошлая не прошла, — один запуск показывает все
 * проблемы. Код выхода 1 — только для того, что мешает чату: Node, Ollama, основная модель.
 * Годятся ли модели, меряет `wb doctor --models` (model-check/); обычный doctor показывает
 * сохранённый итог этого замера.
 */
import { resolve } from "node:path";

import { parseCloudChain, type CloudSettings } from "../cloud.js";
import { config } from "../config.js";
import { out } from "../console.js";
import * as diagrams from "../diagrams/index.js";
import { findGhostty } from "../ghostty.js";
import { KnowledgeStore } from "../kb/store.js";
import * as modelCheck from "../model-check/index.js";
import { findDigest, readDigests } from "../model-check/probe.js";
import {
  describeModelRole,
  findMissingModels,
  listModels,
  wantedModels,
  type ModelRole,
} from "../ollama.js";
import {
  describeMermaidInstall,
  describeOllamaInstall,
  describeOllamaStart,
} from "../platform/advice.js";
import { describeGhosttyInstall } from "../platform/ghostty.js";
import { describeSplitMethod } from "../platform/split.js";
import {
  describeOs,
  detectOs,
  detectTerminal,
  findProgram,
  isInsideTmux,
  type Os,
  type Terminal,
} from "../platform/system.js";
import { detectSplitMethod } from "../side.js";
import type { DoctorLine, Subject } from "../subject.js";
import { bad, good, muted, strong, warn, type Span } from "../ui/index.js";

/** Node 22.13+: там node:sqlite работает без флагов. */
export function isNodeSupported(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

/** Когда модель думает — по WB_THINK. */
function describeThinkSetting(think: string | undefined): string {
  if (think === "on") return "всегда (WB_THINK=on)";
  if (think === "auto")
    return "по «Подумай», ключевым словам и длине вопроса (WB_THINK=auto)";
  return "только по «Подумай» (по умолчанию)";
}

/** Чату мешает только отсутствие основной модели; без остальных выключается одна функция. */
const isBlockingRole = (role: ModelRole): boolean => role === "main";

/** Ghostty в doctor: мы в нём, он установлен (и как переехать) или как его получить. */
function describeGhosttyState(terminal: Terminal, os: Os): string {
  if (terminal.kind === "ghostty") return "вы в нём";
  const install = findGhostty();
  if (install.kind !== "absent")
    return `установлен (${install.path}) — wb ghostty откроет мастерскую в нём`;
  return `не установлен; картинки в терминале и панель удобнее в нём: ${describeGhosttyInstall(os)}`;
}

const section = (title: string): void => out(strong(title));

function checkSystem(os: Os): boolean {
  section("Система");
  const nodeOk = isNodeSupported(process.versions.node);
  out(muted(`  ${describeOs(os)} · ${process.arch}`));
  out(
    nodeOk ? good("✓") : bad("✗"),
    ` Node ${process.versions.node}${nodeOk ? "" : " — нужна 22.13 или новее"}`,
  );
  const terminal = detectTerminal();
  const tmux = isInsideTmux() ? " · внутри tmux" : "";
  out(muted(`  терминал: ${terminal.name}${tmux}`));
  out(muted(`  боковая панель: ${describeSplitMethod(detectSplitMethod())}`));
  out(muted(`  Ghostty: ${describeGhosttyState(terminal, os)}`));
  return nodeOk;
}

async function checkOllama(os: Os): Promise<boolean> {
  section("Ollama и модели");
  const installed = await listModels();
  if (installed === null) {
    const hasOllama = findProgram("ollama", os) !== null;
    const fix = hasOllama
      ? describeOllamaStart(os)
      : `установите: ${describeOllamaInstall(os)}`;
    out(bad("✗"), ` Ollama не отвечает на ${config.host}`, muted(`  → ${fix}`));
    return false;
  }
  out(good("✓"), ` Ollama на ${config.host}`);
  const wanted = wantedModels();
  const missing = findMissingModels(installed, wanted);
  for (const [role, name] of Object.entries(wanted) as [ModelRole, string][]) {
    const lacks = missing.some((model) => model.name === name);
    const mark: Span = lacks
      ? isBlockingRole(role)
        ? bad("✗")
        : warn("!")
      : good("✓");
    const fix = lacks
      ? muted(`  → ollama pull ${name} (${describeModelRole(role)})`)
      : "";
    out(mark, ` ${role.padEnd(5)} ${name}`, fix);
  }
  out(muted(`  автопроверка ответов: ${config.answerReview.reason}`));
  return !missing.some((model) => isBlockingRole(model.role));
}

const CHECKS_FILE = resolve(config.paths.data, "model-check.json");

const MARK_SPAN: Record<modelCheck.Mark, Span> = {
  pass: good("✓"),
  warn: warn("!"),
  fail: bad("✗"),
  skip: muted("·"),
};

const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });

/** Строка об одной роли из сохранённой проверки: свежая, устарела или её нет. */
function printSavedCheck(
  role: "main" | "check",
  model: string,
  freshness: modelCheck.Freshness,
): void {
  const label = ` ${role.padEnd(5)} ${model}`;
  if (freshness.kind === "none")
    out(muted("  ·"), label, muted(" — не проверялась  → wb doctor --models"));
  else if (freshness.kind === "other-model")
    out(
      muted("  ·"),
      label,
      muted(
        ` — проверялась ${freshness.report.model}, не эта  → wb doctor --models`,
      ),
    );
  else if (freshness.kind === "updated")
    out(
      warn("  !"),
      label,
      muted(
        ` — обновилась после проверки ${shortDate(freshness.report.checkedAt)}  → wb doctor --models`,
      ),
    );
  else {
    const { report } = freshness;
    out(
      "  ",
      MARK_SPAN[report.mark],
      label,
      ` — ${modelCheck.describeMark(report.mark)}`,
      muted(` (${shortDate(report.checkedAt)})`),
    );
    for (const line of report.lines.filter(
      (l) => l.mark === "fail" || l.mark === "warn",
    ))
      printLine(line, "      ");
  }
}

/** Итог последней `wb doctor --models`, без запросов к модели. */
async function showSavedChecks(): Promise<void> {
  section("Годятся ли модели");
  const saved = await modelCheck.readSavedChecks(CHECKS_FILE);
  const digests = await readDigests(config.host).catch(
    () => new Map<string, string>(),
  );
  const roles: ("main" | "check")[] = config.answerReview.enabled
    ? ["main", "check"]
    : ["main"];
  for (const role of roles) {
    const model = config.models[role];
    const freshness = modelCheck.judgeFreshness(
      saved[role],
      model,
      findDigest(digests, model),
    );
    printSavedCheck(role, model, freshness);
  }
}

function printLine(line: modelCheck.CheckLine, indent = "    "): void {
  out(
    indent,
    MARK_SPAN[line.mark],
    ` ${line.name}: ${line.text}`,
    line.fix === undefined ? "" : muted(`  → ${line.fix}`),
  );
}

/** `wb doctor --models`: замеры и эталонные задания; итог — в data/model-check.json. */
async function runModelChecks(subject: Subject): Promise<void> {
  section("Годятся ли модели");
  const t = modelCheck.THRESHOLDS;
  out(
    muted(
      `  пороги: генерация ✓ от ${t.generation.good} ток/с, ! от ${t.generation.usable}; чтение ✓ от ${t.promptReading} ток/с; калькуляторы ✓ все, ! от ${Math.round(t.tools.usable * 100)}%; вопросы ✓ от ${t.knowledge.good * 100}%, ! от ${t.knowledge.usable * 100}%`,
    ),
  );
  const checks = await modelCheck.checkModels(subject, {
    onModel: (role, model, remote) =>
      out(strong(`  ${role} ${model}`), muted(remote ? " · облачная" : "")),
    onStep: (name) => out(muted(`    … ${name}`)),
    onLine: (line) => printLine(line),
  });
  const reports = (["main", "check"] as const).flatMap((role) => {
    const report = checks[role];
    return report === undefined ? [] : [{ role, report }];
  });
  for (const { role, report } of reports)
    out(
      "  ",
      MARK_SPAN[report.mark],
      ` ${role} ${report.model}: ${modelCheck.describeMark(report.mark)}`,
    );
  if (!config.answerReview.enabled)
    out(
      muted(
        `  check не проверялась: автопроверка ответов ${config.answerReview.reason}`,
      ),
    );
  await modelCheck.saveChecks(CHECKS_FILE, checks);
  out(muted(`  итог сохранён: ${CHECKS_FILE}`));
}

function checkLibrary(): void {
  section("Библиотека");
  const store = new KnowledgeStore();
  const stats = store.stats();
  store.close();
  if (stats.docs === 0)
    out(
      muted("  · библиотека пуста"),
      muted("  → положите PDF, MD или TXT в library/ и выполните wb index"),
    );
  else out(good("✓"), ` файлов ${stats.docs}, фрагментов ${stats.chunks}`);
  out(
    good("✓"),
    ` окно контекста ${config.contextWindow} токенов (${config.contextSource})`,
    config.contextSource === "по умолчанию"
      ? muted("  → wb tune подберёт лучшее для этого компьютера")
      : "",
  );
  out(muted(`  рассуждения: ${describeThinkSetting(config.think)}`));
}

async function checkExtras(
  os: Os,
  renderer: diagrams.MermaidCliRenderer,
): Promise<void> {
  section("Дополнительно");
  const mermaid = await renderer.findExecutable();
  if (mermaid === null)
    out(
      warn("!"),
      " схемы Mermaid остаются текстом",
      muted(`  → ${describeMermaidInstall(os)}`),
    );
  else out(good("✓"), ` схемы Mermaid: ${mermaid}`);
  out(
    muted(
      `  картинки в терминале: ${diagrams.describeImageSupport(diagrams.detectImageSupport())}`,
    ),
  );
  const claude = findProgram(config.review.bin, os);
  const claudeJobs = describeClaudeJobs(config.cloud);
  if (claude === null)
    out(
      muted(
        `  · ${config.review.bin} не найден, без него не работают: ${claudeJobs} (нужен Claude Code; WB_CLAUDE_BIN — путь, WB_CLOUD=off — без облака)`,
      ),
    );
  else out(good("✓"), ` Claude Code (${claudeJobs}): ${claude}`);
  const git = findProgram("git", os);
  if (git === null)
    out(muted("  · git не найден: /review-note не покажет правки"));
}

/** Что делает программа claude при этих настройках: /review-note всегда, проверку ответов — если claude есть в WB_CLOUD_CHAIN. */
function describeClaudeJobs(
  cloud: Pick<CloudSettings, "enabled" | "chain">,
): string {
  const { links } = parseCloudChain(cloud.chain);
  const cloudUsesClaude =
    cloud.enabled && links.some((link) => link.kind === "claude");
  return cloudUsesClaude
    ? "/review-note, облачная проверка ответов"
    : "/review-note";
}

const DOCTOR_MARK: Readonly<Record<DoctorLine["mark"], Span>> = {
  ok: good("✓"),
  warn: warn("!"),
  info: muted("·"),
};

/** Разделы предмета (схемы KiCad и т. п.): ничего из них не мешает чату, поэтому на код выхода не влияют. */
async function checkSubject(subject: Subject): Promise<void> {
  const sections = (await subject.doctor?.()) ?? [];
  for (const { title, lines } of sections) {
    section(title);
    for (const line of lines)
      out(
        DOCTOR_MARK[line.mark],
        ` ${line.text}`,
        line.fix === undefined ? "" : muted(`  → ${line.fix}`),
      );
  }
}

/** Печатает проверку; true — чат может работать. `models` — ещё и замерить, годятся ли модели (минуты). */
export async function doctor(
  renderer: diagrams.MermaidCliRenderer,
  subject: Subject,
  options: { readonly models: boolean },
): Promise<boolean> {
  const os = detectOs();
  out(strong("Проверка мастерской"));
  const systemOk = checkSystem(os);
  const ollamaOk = await checkOllama(os);
  if (ollamaOk && options.models) await runModelChecks(subject);
  if (ollamaOk && !options.models) await showSavedChecks();
  checkLibrary();
  await checkExtras(os, renderer);
  await checkSubject(subject);
  return systemOk && ollamaOk;
}
