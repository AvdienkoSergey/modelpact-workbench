/**
 * Запуск внешних программ (mmdc, claude, osascript, tmux, wt) одинаково на каждой ОС.
 *
 * Зачем: на Windows npm ставит программы как `.cmd`, а Node не запускает `.cmd` без оболочки.
 * Через cmd.exe каждая кавычка и `&` в аргументах — риск.
 *
 * Как: npm-овский `.cmd` — маленькая обёртка над JS-файлом. Читаем обёртку и запускаем этот
 * JS своим node — аргументы идут как есть. Любой другой `.cmd` идёт через cmd.exe с аккуратным экранированием.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";

import { findProgram, type Os } from "./system.js";

/** Программа и её аргументы, готовые к запуску. */
export interface Command {
  readonly program: string;
  readonly args: readonly string[];
  /** Только Windows: аргументы уже экранированы для cmd.exe, Node не должен экранировать их второй раз. */
  readonly verbatim: boolean;
}

export const command = (program: string, args: readonly string[]): Command => ({
  program,
  args,
  verbatim: false,
});

/** Читает текстовый файл или возвращает null. */
export type TextReader = (path: string) => string | null;

const readTextOrNull: TextReader = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const NODE_SHIM_TARGET = /"%~?dp0%\\([^"]+?\.[cm]?js)"/i;

/** JS-файл, который запускает npm-обёртка `.cmd`, или null, если это не такая обёртка. */
export function parseNodeShim(
  shimText: string,
  shimPath: string,
): string | null {
  const match = NODE_SHIM_TARGET.exec(shimText);
  if (match === null) return null;
  return win32.resolve(win32.dirname(shimPath), match[1]!);
}

/** Один аргумент для cmd.exe: кавычки по правилам C runtime, затем спецсимволы cmd экранируются ^. */
export function quoteForCmd(arg: string): string {
  const backslashesDoubled = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, "$1$1");
  return `"${backslashesDoubled}"`.replace(/[()%!^"<>&|;, ]/g, "^$&");
}

const isBatchFile = (path: string): boolean => /\.(cmd|bat)$/i.test(path);

export interface CommandPlace {
  readonly os: Os;
  readonly nodePath: string;
  readonly comSpec: string;
  readonly readText: TextReader;
}

/** Как запустить `executable` (полный путь) с `args` на этой ОС. */
export function planCommand(
  executable: string,
  args: readonly string[],
  place: CommandPlace,
): Command {
  if (place.os !== "windows" || !isBatchFile(executable))
    return command(executable, args);
  const shim = place.readText(executable);
  const script = shim === null ? null : parseNodeShim(shim, executable);
  if (script !== null) return command(place.nodePath, [script, ...args]);
  const line = [executable, ...args].map(quoteForCmd).join(" ");
  return {
    program: place.comSpec,
    args: ["/d", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}

/** Место этого процесса: ОС, node, cmd.exe. */
export const hostPlace = (os: Os): CommandPlace => ({
  os,
  nodePath: process.execPath,
  comSpec: process.env.ComSpec ?? "cmd.exe",
  readText: readTextOrNull,
});

/** Находит программу по имени или пути и готовит запуск; null — не установлена. */
export function findCommand(
  name: string,
  args: readonly string[],
  os: Os,
  env: NodeJS.ProcessEnv = process.env,
): Command | null {
  const executable = findProgram(name, os, env);
  if (executable === null) return null;
  return planCommand(executable, args, hostPlace(os));
}

export interface CommandOutput {
  readonly stdout: string;
  readonly stderr: string;
}

/** Запускает команду до конца. Ненулевой код выхода — ошибка со stdout и stderr, как у execFile. */
export function runCommand(
  cmd: Command,
  options: ExecFileOptions = {},
): Promise<CommandOutput> {
  return new Promise((done, fail) => {
    const settings: ExecFileOptions = {
      ...options,
      windowsVerbatimArguments: cmd.verbatim,
      encoding: "utf8",
    };
    execFile(cmd.program, [...cmd.args], settings, (error, stdout, stderr) => {
      const output = { stdout: String(stdout), stderr: String(stderr) };
      if (error === null) done(output);
      // ExecFileException is an Omit<> of Error, which the lint rule no longer recognises as one.
      else fail(Object.assign(error as Error, output));
    });
  });
}
