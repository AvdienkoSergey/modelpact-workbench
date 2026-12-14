/**
 * Где работает wb: ОС, терминал, tmux и где лежат программы.
 *
 * Зачем: чат, боковая панель и схемы работают в любом терминале, но кое-что зависит от места:
 * как открыть сплит, как открыть файл, какую дать подсказку. Всё это спрашивают здесь —
 * проверки `process.platform` и `TERM_PROGRAM` живут в одном файле.
 *
 * Как: чистые функции от `env` и `platform`; файловая система приходит параметром.
 */
import { statSync } from "node:fs";
import { posix, win32 } from "node:path";

export type Os = "macos" | "windows" | "linux";

/** process.platform → одно из трёх семейств ОС. FreeBSD и прочие идут с Linux. */
export function detectOs(platform: NodeJS.Platform = process.platform): Os {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return "linux";
}

export const describeOs = (os: Os): string =>
  ({ macos: "macOS", windows: "Windows", linux: "Linux" })[os];

/** Терминалы, о которых wb знает что-то особое. Остальные — `other`, и они тоже работают. */
export type TerminalKind =
  | "ghostty"
  | "kitty"
  | "wezterm"
  | "iterm"
  | "apple-terminal"
  | "windows-terminal"
  | "vscode"
  | "other";

export interface Terminal {
  readonly kind: TerminalKind;
  /** Для сообщений: «Ghostty» или TERM_PROGRAM как есть. */
  readonly name: string;
}

const TERMINAL_NAMES: Readonly<Record<TerminalKind, string>> = {
  ghostty: "Ghostty",
  kitty: "Kitty",
  wezterm: "WezTerm",
  iterm: "iTerm2",
  "apple-terminal": "Terminal.app",
  "windows-terminal": "Windows Terminal",
  vscode: "терминал VS Code",
  other: "неизвестный",
};

/** Терминал по переменным окружения. Внутри tmux TERM_PROGRAM бывает "tmux" — тогда внешний неизвестен. */
export function detectTerminal(env: NodeJS.ProcessEnv = process.env): Terminal {
  const kind = detectTerminalKind(env);
  const name =
    kind === "other" && env.TERM_PROGRAM !== undefined
      ? env.TERM_PROGRAM
      : TERMINAL_NAMES[kind];
  return { kind, name };
}

function detectTerminalKind(env: NodeJS.ProcessEnv): TerminalKind {
  const program = env.TERM_PROGRAM ?? "";
  if (program === "ghostty" || env.GHOSTTY_RESOURCES_DIR !== undefined)
    return "ghostty";
  if (env.KITTY_WINDOW_ID !== undefined || (env.TERM ?? "").includes("kitty"))
    return "kitty";
  if (program === "WezTerm" || env.WEZTERM_PANE !== undefined) return "wezterm";
  if (program === "iTerm.app") return "iterm";
  if (program === "Apple_Terminal") return "apple-terminal";
  if (env.WT_SESSION !== undefined) return "windows-terminal";
  if (program === "vscode") return "vscode";
  return "other";
}

/** wb работает внутри tmux: сплит открывает сам tmux, какой бы ни был внешний терминал. */
export const isInsideTmux = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.TMUX !== undefined && env.TMUX !== "";

/** Есть ли по этому пути файл (не папка). */
export type FileCheck = (path: string) => boolean;

export const isExistingFile: FileCheck = (path) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
};

/** На Windows программа ищется с любым окончанием из PATHEXT: wt.exe, mmdc.cmd. */
function programNames(name: string, os: Os, env: NodeJS.ProcessEnv): string[] {
  if (os !== "windows") return [name];
  const hasExtension = /\.[a-z0-9]+$/i.test(name);
  if (hasExtension) return [name];
  const extensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((ext) => ext !== "");
  return extensions.map((ext) => `${name}${ext.toLowerCase()}`);
}

/**
 * Полный путь программы из PATH, как `command -v` или `where`. Null — не найдена.
 * Имя с папкой проверяется как есть.
 */
export function findProgram(
  name: string,
  os: Os,
  env: NodeJS.ProcessEnv = process.env,
  isFile: FileCheck = isExistingFile,
): string | null {
  const path = os === "windows" ? win32 : posix;
  const names = programNames(name, os, env);
  const hasFolder =
    name.includes("/") || (os === "windows" && name.includes("\\"));
  if (hasFolder) return names.find((candidate) => isFile(candidate)) ?? null;
  const delimiter = os === "windows" ? ";" : ":";
  const folders = (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .filter((folder) => folder !== "");
  for (const folder of folders) {
    const found = names
      .map((candidate) => path.join(folder, candidate))
      .find((candidate) => isFile(candidate));
    if (found !== undefined) return found;
  }
  return null;
}
