/**
 * `wb side` — боковая панель рядом с чатом: проект, конспекты, навыки, контекст, модель и папки
 * мастерской. Работает в любом терминале.
 *
 * Зачем: человек видит состояние чата рядом, не набирая команд. Панель — отдельный процесс: она
 * читает data/side.json, который пишет чат, и перерисовывается, когда файл меняется.
 *
 * Как: что и в каком порядке показывать, задаёт side-panel.ts. `wb split` (или /side в чате)
 * открывает её справа, где терминал умеет это командой (tmux, Ghostty в macOS, WezTerm, kitty,
 * Windows Terminal: см. platform/split.ts); в остальных человек запускает `wb side` во втором окне.
 */
import { readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import { config, ENTRY, HOME, ROOT } from "./config.js";
import { bad, good, muted, plain, type Span } from "./ui/text.js";
import {
  blockToAnsi,
  isQuitKey,
  terminal,
  colorFromEnv,
  columnsOf,
  columnsOr,
  rowsOf,
  isAlive,
  layoutOf,
  type LayoutSource,
  loadPanelLayout,
  PANEL_CONFIG_FILE,
  type PanelView,
  parsePid,
  type Pid,
  readQueue,
  readSnapshot,
  REQUESTS_FILE,
  sidePanel,
  SNAPSHOT_FILE,
  type Stored,
} from "./ui/index.js";
import { describeError } from "./errors.js";
import { findCommand, runCommand, type Command } from "./platform/command.js";
import {
  chooseSplitMethod,
  describeManualSplit,
  explainSplitFailure,
  type PanelLaunch,
  planSplit,
  type SplitMethod,
} from "./platform/split.js";
import { detectOs, detectTerminal, isInsideTmux } from "./platform/system.js";
import { readFolders } from "./folders.js";

/** Панель отмечается здесь при старте: по этому файлу /side знает, что она жива. */
const PANEL_FILE = resolve(config.paths.data, "side.pid");

const plainSpace = plain(" ");

/** Снимок с диска + жив ли процесс чата → что показать. */
export function panelView(
  stored: Stored,
  alive: (pid: Pid) => boolean = isAlive,
): PanelView {
  if (stored.kind !== "ok") return stored;
  const { snapshot } = stored;
  const presence =
    snapshot.session.kind === "closed"
      ? "closed"
      : alive(snapshot.pid)
        ? "live"
        : "vanished";
  return { kind: "snapshot", snapshot, presence };
}

/** Панель: альтернативный экран, без курсора, перерисовка при смене файла. `title` — от предмета, если side-panel.ts не задал свой. */
export async function side(title: string): Promise<void> {
  const out = process.stdout;
  const paint = colorFromEnv(out);
  // Настройки грузятся при старте и при каждом сохранении side-panel.ts, а не на каждой перерисовке.
  let source: LayoutSource = await loadPanelLayout();
  /** Идут ли запросы: тогда время у них тикает, и панель перерисовывается каждую секунду. */
  let ticking = false;
  const draw = (): void => {
    const folders = readFolders(layoutOf(source).folders);
    const queue = readQueue();
    ticking = queue.kind === "ok" && queue.queue.active.length > 0;
    const height = Math.max(1, rowsOf(out, 40) - 1);
    const block = sidePanel(
      panelView(readSnapshot()),
      columnsOr(columnsOf(out, 30) - 2, 30),
      { source, folders, title, queue, now: Date.now(), rows: height },
    );
    const rows = block.slice(0, height).map((line) => [plainSpace, ...line]);
    out.write(`${terminal.home}${blockToAnsi(paint, rows)}`);
  };
  markPanel();
  out.write(terminal.enterFullScreen);
  const restore = (): void => void out.write(terminal.leaveFullScreen);
  process.on("exit", restore);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => process.exit(0));
  if (process.stdin.isTTY) {
    // q или Ctrl+C закрывают панель; остальные клавиши не действуют.
    process.stdin.setRawMode(true);
    process.stdin.on("data", (key) => {
      if (isQuitKey(key.toString())) process.exit(0);
    });
  }
  out.on("resize", draw);

  let timer: NodeJS.Timeout | null = null;
  const soon = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      draw();
    }, 50);
  };
  // Следим за папкой data/: файл заменяется через rename, и слежка за самим файлом потерялась бы.
  watch(config.paths.data, (_event, name) => {
    if (name === basename(SNAPSHOT_FILE) || name === basename(REQUESTS_FILE))
      soon();
  });
  // Настройки панели правят руками: при сохранении side-panel.ts панель перечитывает его и перерисовывается.
  const reload = async (): Promise<void> => {
    source = await loadPanelLayout();
    soon();
  };
  watch(dirname(PANEL_CONFIG_FILE), (_event, name) => {
    if (name === basename(PANEL_CONFIG_FILE)) void reload();
  });
  // Раз в пару секунд — на случай, если чат упал, ничего не записав.
  setInterval(draw, 2000);
  setInterval(() => {
    if (ticking) draw();
  }, 1000);
  draw();
  await new Promise(() => {});
}

/** Версия пакета, в которой запущен этот процесс: панель от прошлой версии не знает новых блоков. */
const PACKAGE_VERSION: string = (() => {
  try {
    const text = readFileSync(
      new URL("../package.json", import.meta.url),
      "utf8",
    );
    const { version } = JSON.parse(text) as { version?: unknown };
    return typeof version === "string" ? version : "?";
  } catch {
    return "?";
  }
})();

/** Отметить панель в data/side.pid: процесс и версию; без отметки панель тоже работает. */
function markPanel(): void {
  try {
    writeFileSync(PANEL_FILE, `${process.pid}\n${PACKAGE_VERSION}\n`);
  } catch {
    // не записалось — /side просто не узнает о панели
  }
}

/** Что в data/side.pid: процесс панели и её версия (до 1.24.1 версии там не было — null). */
export function parsePanelMark(
  text: string,
): { readonly pid: Pid; readonly version: string | null } | null {
  const [first = "", second = ""] = text.trim().split("\n");
  const pid = parsePid(Number(first.trim()));
  if (!pid.ok) return null;
  const version = second.trim();
  return { pid: pid.value, version: version === "" ? null : version };
}

function readPanelMark(): ReturnType<typeof parsePanelMark> {
  try {
    return parsePanelMark(readFileSync(PANEL_FILE, "utf8"));
  } catch {
    return null;
  }
}

/** Процесс панели из data/side.pid; null — файла нет или он ещё пишется. */
function readPanelPid(): Pid | null {
  return readPanelMark()?.pid ?? null;
}

/** Когда панель отмечалась последний раз (мс); null — ещё ни разу. */
function readPanelMarkTime(): number | null {
  try {
    return statSync(PANEL_FILE).mtimeMs;
  } catch {
    return null;
  }
}

/** Открыта ли уже панель: её процесс из data/side.pid жив. */
export function panelRunning(): boolean {
  const pid = readPanelPid();
  return pid !== null && isAlive(pid);
}

/**
 * Панель жива, но запущена другой версией wb (например, сплит остался открытым с прошлого запуска,
 * а пакет обновили): она рисует старым кодом и не знает новых блоков. Такую панель wb закрывает,
 * чтобы открыть новую. true — закрыл.
 */
export function closeOutdatedPanel(): boolean {
  const mark = readPanelMark();
  if (mark === null || !isAlive(mark.pid)) return false;
  if (mark.version === PACKAGE_VERSION) return false;
  try {
    process.kill(mark.pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

/** Итог /side, `wb split` и старта чата. */
export type SplitOutcome =
  | { readonly kind: "opened" }
  /** Этот терминал не умеет открыть сплит командой: `hint` говорит, как сделать руками. */
  | { readonly kind: "manual"; readonly hint: string }
  | { readonly kind: "failed"; readonly reason: string; readonly hint: string };

const MANUAL_FALLBACK =
  "можно открыть рядом второе окно и запустить в нём wb side";

/** Как панель открывается в этом терминале, по окружению. */
export function detectSplitMethod(
  env: NodeJS.ProcessEnv = process.env,
): SplitMethod {
  return chooseSplitMethod({
    os: detectOs(),
    terminal: detectTerminal(env),
    insideTmux: isInsideTmux(env),
    weztermPane: env.WEZTERM_PANE ?? null,
  });
}

/** Запускает команды по очереди; первая ошибка → строка для человека, всё хорошо → null. */
async function runSplitCommands(
  method: SplitMethod,
  commands: readonly Command[],
): Promise<string | null> {
  const os = detectOs();
  for (const planned of commands) {
    const found = findCommand(planned.program, planned.args, os);
    if (found === null) return `не найдена программа ${planned.program}`;
    try {
      await runCommand(found, { timeout: 10_000 });
    } catch (error) {
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String(error.stderr)
          : "";
      return explainSplitFailure(
        method,
        stderr.trim() === "" ? describeError(error) : stderr,
      );
    }
  }
  return null;
}

/** Итог → одна строка: ✓, подсказка или ✗ с тем, что делать. */
export function describeSplitOutcome(outcome: SplitOutcome): Span[] {
  switch (outcome.kind) {
    case "opened":
      return [good("✓ панель открыта справа (закрыть: q в панели)")];
    case "manual":
      return [muted(`панель: ${outcome.hint}`)];
    case "failed":
      return [bad(`✗ ${outcome.reason}`), muted(` — ${outcome.hint}`)];
  }
}

/** Открывает панель справа от чата так, как умеет этот терминал. Ширина — из side-panel.ts. */
export async function openSplit(
  columns = columnsOf(process.stdout, 160),
): Promise<SplitOutcome> {
  const method = detectSplitMethod();
  if (method.kind === "manual")
    return { kind: "manual", hint: describeManualSplit(method) };
  const { width } = layoutOf(await loadPanelLayout());
  const launch: PanelLaunch = {
    nodePath: process.execPath,
    wbScript: ENTRY,
    root: ROOT,
    home: HOME === ROOT ? null : HOME,
    envPath: process.env.PATH,
    width,
    columns,
  };
  const started = Date.now();
  const failure = await runSplitCommands(method, planSplit(method, launch));
  if (failure !== null)
    return { kind: "failed", reason: failure, hint: MANUAL_FALLBACK };
  const alive = await panelStarted(started);
  if (alive) return { kind: "opened" };
  return {
    kind: "failed",
    reason:
      "сплит открылся, но панель сразу закрылась — посмотрите, что написано в новом сплите",
    hint: MANUAL_FALLBACK,
  };
}

/** Ждёт до 4 с, пока новая панель отметится в data/side.pid и останется живой. */
async function panelStarted(since: number, timeout = 4000): Promise<boolean> {
  const sleep = (ms: number): Promise<void> =>
    new Promise((r) => setTimeout(r, ms));
  for (let waited = 0; waited < timeout; waited += 200) {
    await sleep(200);
    const markedAt = readPanelMarkTime();
    if (markedAt === null || markedAt < since - 1000) continue;
    const pid = readPanelPid();
    if (pid === null) continue;
    // Отметилась — даём полсекунды убедиться, что она не упала сразу.
    await sleep(500);
    return isAlive(pid);
  }
  return false;
}
