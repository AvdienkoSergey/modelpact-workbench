/**
 * Как открыть боковую панель рядом с чатом в этом терминале.
 *
 * Зачем: сама панель (`wb side`) работает в любом терминале. От терминала зависит только
 * открытие сплита рядом с чатом: у каждого своя команда. Если команды нет, человек открывает
 * второе окно руками, и мы говорим как.
 *
 * Как: chooseSplitMethod выбирает способ по ОС, терминалу и tmux; planSplit превращает его в
 * команды. Обе чистые, команды запускает side.ts.
 */
import { dirname } from "node:path";

import { command, type Command } from "./command.js";
import type { Os, Terminal } from "./system.js";

/** Терминалы, которые открывают сплит командой, и «руками» для остальных. */
export type SplitMethod =
  | { readonly kind: "tmux" }
  | { readonly kind: "ghostty-applescript" }
  | { readonly kind: "wezterm"; readonly pane: string | null }
  | { readonly kind: "kitty" }
  | { readonly kind: "windows-terminal" }
  | { readonly kind: "manual"; readonly terminal: Terminal; readonly os: Os };

export interface SplitPlace {
  readonly os: Os;
  readonly terminal: Terminal;
  readonly insideTmux: boolean;
  /** WEZTERM_PANE: панель чата — чтобы вернуть ей фокус. */
  readonly weztermPane: string | null;
}

/** tmux первым: внутри tmux сплит должен быть панелью tmux, какой бы ни был внешний терминал. */
export function chooseSplitMethod(place: SplitPlace): SplitMethod {
  if (place.insideTmux) return { kind: "tmux" };
  switch (place.terminal.kind) {
    case "ghostty":
      // AppleScript у Ghostty есть только на macOS; в Linux сплит открывают руками.
      return place.os === "macos"
        ? { kind: "ghostty-applescript" }
        : { kind: "manual", terminal: place.terminal, os: place.os };
    case "wezterm":
      return { kind: "wezterm", pane: place.weztermPane };
    case "kitty":
      return { kind: "kitty" };
    case "windows-terminal":
      return { kind: "windows-terminal" };
    case "iterm":
    case "apple-terminal":
    case "vscode":
    case "other":
      return { kind: "manual", terminal: place.terminal, os: place.os };
  }
}

export const opensByItself = (method: SplitMethod): boolean =>
  method.kind !== "manual";

/** Что нужно процессу панели: наш node, wb.js, папки, ширина. */
export interface PanelLaunch {
  readonly nodePath: string;
  readonly wbScript: string;
  readonly root: string;
  /** WB_HOME, если это не папка проекта; null — та же папка. */
  readonly home: string | null;
  /** PATH чата: новый сплит Ghostty не всегда читает его из профиля оболочки. */
  readonly envPath: string | undefined;
  /** Ширина панели в колонках (side-panel.ts). */
  readonly width: number;
  /** Ширина чата в колонках сейчас. */
  readonly columns: number;
}

/** Аргументы после node: `wb.js side [--home <папка>]`. */
export const panelArgs = (launch: PanelLaunch): string[] => [
  launch.wbScript,
  "side",
  ...(launch.home === null ? [] : ["--home", launch.home]),
];

/** Строка для AppleScript в кавычках. */
const quoteAppleScript = (s: string): string =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** Аргумент для sh в одинарных кавычках. */
const quoteShell = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** AppleScript: сплит справа с `wb side`, фокус возвращается в чат (Ghostty 1.3+). */
export function buildGhosttySplitScript(launch: PanelLaunch): string {
  const q = quoteAppleScript;
  const panelCommand = [launch.nodePath, ...panelArgs(launch)]
    .map(quoteShell)
    .join(" ");
  // Папку нашего node ставим в начало PATH: сплит может не загрузить nvm или Homebrew.
  const path = [
    dirname(launch.nodePath),
    launch.envPath ?? "/usr/bin:/bin",
  ].join(":");
  // Новый сплит делит окно пополам. Сдвигаем границу вправо на разницу в колонках;
  // одна колонка ≈ 9 точек при шрифте по умолчанию.
  const shift = Math.max(
    0,
    Math.round((launch.columns / 2 - launch.width) * 9),
  );
  return [
    'tell application "Ghostty"',
    "  set chat to focused terminal of selected tab of front window",
    "  set cfg to new surface configuration",
    `  set command of cfg to ${q(panelCommand)}`,
    `  set initial working directory of cfg to ${q(launch.root)}`,
    `  set environment variables of cfg to {${q(`PATH=${path}`)}}`,
    "  set panel to split chat direction right with configuration cfg",
    `  try\n    perform action ${q(`resize_split:right,${shift}`)} on panel\n  end try`,
    "  focus chat",
    "end tell",
  ].join("\n");
}

/** Windows Terminal берёт размер долей панели: 34 из 160 колонок → 0.21. */
const shareOf = (width: number, columns: number): string =>
  Math.min(0.6, Math.max(0.15, width / Math.max(1, columns))).toFixed(2);

/** Команды, которые открывают панель справа и оставляют фокус в чате. Для `manual` — пусто. */
export function planSplit(
  method: SplitMethod,
  launch: PanelLaunch,
): readonly Command[] {
  const panel = [launch.nodePath, ...panelArgs(launch)];
  const width = String(launch.width);
  switch (method.kind) {
    case "tmux":
      // -d: фокус остаётся в чате; несколько аргументов идут без оболочки (tmux 3.0+).
      return [
        command("tmux", [
          "split-window",
          "-h",
          "-d",
          "-l",
          width,
          "-c",
          launch.root,
          ...panel,
        ]),
      ];
    case "ghostty-applescript":
      return [command("osascript", ["-e", buildGhosttySplitScript(launch)])];
    case "wezterm": {
      const target = method.pane === null ? [] : ["--pane-id", method.pane];
      const split = command("wezterm", [
        "cli",
        "split-pane",
        "--right",
        "--cells",
        width,
        "--cwd",
        launch.root,
        ...target,
        "--",
        ...panel,
      ]);
      const back =
        method.pane === null
          ? []
          : [
              command("wezterm", [
                "cli",
                "activate-pane",
                "--pane-id",
                method.pane,
              ]),
            ];
      return [split, ...back];
    }
    case "kitty":
      return [
        command("kitten", [
          "@",
          "launch",
          "--location=vsplit",
          "--keep-focus",
          "--cwd",
          launch.root,
          "--title",
          "wb side",
          ...panel,
        ]),
      ];
    case "windows-terminal":
      return [
        command("wt", [
          "-w",
          "0",
          "split-pane",
          "-V",
          "-s",
          shareOf(launch.width, launch.columns),
          "-d",
          launch.root,
          ...panel,
        ]),
        command("wt", ["-w", "0", "move-focus", "left"]),
      ];
    case "manual":
      return [];
  }
}

/** Для doctor и /side: как здесь открывается панель. */
export function describeSplitMethod(method: SplitMethod): string {
  switch (method.kind) {
    case "tmux":
      return "панель откроется сама: сплит tmux";
    case "ghostty-applescript":
      return "панель откроется сама: сплит Ghostty (AppleScript, Ghostty 1.3+)";
    case "wezterm":
      return "панель откроется сама: wezterm cli split-pane";
    case "kitty":
      return "панель откроется сама: kitten @ launch (нужно allow_remote_control yes в kitty.conf)";
    case "windows-terminal":
      return "панель откроется сама: сплит Windows Terminal";
    case "manual":
      return `в этом терминале (${method.terminal.name}) сплит по команде не открыть: ${describeManualSplit(method)}`;
  }
}

/** Как открыть панель руками в этом терминале. */
export function describeManualSplit(
  method: Extract<SplitMethod, { kind: "manual" }>,
): string {
  const run = "запустите в нём wb side";
  switch (method.terminal.kind) {
    case "ghostty":
      return `откройте сплит справа (Ctrl+Shift+O) и ${run}`;
    case "iterm":
      return `откройте сплит справа (⌘D) и ${run}`;
    case "vscode":
      return `разделите терминал (кнопка «Split Terminal» или ⌘\\ / Ctrl+Shift+5) и ${run}`;
    default:
      return `откройте рядом второе окно или вкладку терминала и ${run} (или работайте в tmux — там панель откроется сама)`;
  }
}

/** Ошибка команды → одна строка для человека. */
export function explainSplitFailure(method: SplitMethod, text: string): string {
  if (method.kind === "ghostty-applescript") {
    if (/-1743|not allowed|не разреш/i.test(text))
      return "macOS не дал управлять Ghostty: разрешите в Настройки → Конфиденциальность → Автоматизация";
    if (/-2741|-2753|syntax|Expected/i.test(text))
      return "этот Ghostty не понимает AppleScript для сплитов — нужна версия 1.3 или новее";
  }
  if (
    method.kind === "kitty" &&
    /remote control|allow_remote_control|not allowed/i.test(text)
  )
    return "kitty не разрешает управлять собой: добавьте allow_remote_control yes в kitty.conf";
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-2)
    .join(" ")
    .trim();
}
