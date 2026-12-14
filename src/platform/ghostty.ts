/**
 * Ghostty: установлен ли и как открыть в нём мастерскую.
 *
 * Зачем: wb работает в любом терминале, но в Ghostty показывает схемы картинками и сам открывает
 * боковую панель. Если Ghostty стоит, а чат запущен в другом месте, предлагаем переехать — одной командой.
 *
 * Как: чистые функции, файловая система приходит параметром. Команду запускает ghostty.ts уровнем выше.
 */
import { dirname, posix } from "node:path";

import { command, type Command } from "./command.js";
import {
  findProgram,
  type FileCheck,
  type Os,
  type Terminal,
} from "./system.js";

export type GhosttyInstall =
  /** macOS: приложение в /Applications или ~/Applications, им управляет AppleScript. */
  | { readonly kind: "app"; readonly path: string }
  /** Linux: программа `ghostty` в PATH. */
  | { readonly kind: "program"; readonly path: string }
  | { readonly kind: "absent" };

export interface GhosttySearch {
  readonly os: Os;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly isFolder: FileCheck;
  readonly isFile: FileCheck;
}

/** Где стоит Ghostty. Официального Ghostty для Windows пока нет. */
export function detectGhosttyInstall(search: GhosttySearch): GhosttyInstall {
  if (search.os === "windows") return { kind: "absent" };
  if (search.os === "macos") {
    const apps = [
      "/Applications/Ghostty.app",
      posix.join(search.homeDir, "Applications", "Ghostty.app"),
    ];
    const app = apps.find((path) => search.isFolder(path));
    return app === undefined ? { kind: "absent" } : { kind: "app", path: app };
  }
  const program = findProgram("ghostty", search.os, search.env, search.isFile);
  return program === null
    ? { kind: "absent" }
    : { kind: "program", path: program };
}

/** Что нужно чату для запуска в новом окне. */
export interface ChatLaunch {
  readonly nodePath: string;
  readonly wbScript: string;
  readonly root: string;
  /** WB_HOME, если это не папка проекта; null — та же папка. */
  readonly home: string | null;
  readonly envPath: string | undefined;
}

const chatArgs = (launch: ChatLaunch): string[] => [
  launch.wbScript,
  ...(launch.home === null ? [] : ["--home", launch.home]),
];

const quoteAppleScript = (s: string): string =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const quoteShell = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** AppleScript: новое окно Ghostty с чатом (Ghostty 1.3+). */
export function buildGhosttyWindowScript(launch: ChatLaunch): string {
  const q = quoteAppleScript;
  const chatCommand = [launch.nodePath, ...chatArgs(launch)]
    .map(quoteShell)
    .join(" ");
  const path = [
    dirname(launch.nodePath),
    launch.envPath ?? "/usr/bin:/bin",
  ].join(":");
  return [
    'tell application "Ghostty"',
    "  activate",
    "  set cfg to new surface configuration",
    `  set command of cfg to ${q(chatCommand)}`,
    `  set initial working directory of cfg to ${q(launch.root)}`,
    `  set environment variables of cfg to {${q(`PATH=${path}`)}}`,
    "  new window with configuration cfg",
    "end tell",
  ].join("\n");
}

/** Как запустить чат в Ghostty; null — Ghostty не установлен. */
export function planGhosttyLaunch(
  install: GhosttyInstall,
  launch: ChatLaunch,
): Command | null {
  switch (install.kind) {
    case "app":
      return command("osascript", ["-e", buildGhosttyWindowScript(launch)]);
    case "program":
      return command(install.path, [
        `--working-directory=${launch.root}`,
        "-e",
        launch.nodePath,
        ...chatArgs(launch),
      ]);
    case "absent":
      return null;
  }
}

/** Предлагать Ghostty при старте: он стоит, мы не в нём и не внутри tmux (там человек выбрал своё). */
export function shouldSuggestGhostty(
  terminal: Terminal,
  insideTmux: boolean,
  install: GhosttyInstall,
): boolean {
  return (
    install.kind !== "absent" && terminal.kind !== "ghostty" && !insideTmux
  );
}

/** Как получить Ghostty на этой ОС. */
export function describeGhosttyInstall(os: Os): string {
  switch (os) {
    case "macos":
      return "brew install --cask ghostty или https://ghostty.org/download";
    case "linux":
      return "пакеты для дистрибутивов: https://ghostty.org/docs/install/binary";
    case "windows":
      return "Ghostty для Windows пока нет; картинки показывает WezTerm, панель открывается сама в Windows Terminal и WezTerm";
  }
}
