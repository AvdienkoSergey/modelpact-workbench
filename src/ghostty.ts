/**
 * `wb ghostty` и /ghostty: открыть мастерскую в новом окне Ghostty.
 *
 * Зачем: человек запускает wb в любом терминале; если Ghostty установлен, одна команда переносит
 * работу туда — с картинками и боковой панелью.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { statSync } from "node:fs";

import { ENTRY, HOME, ROOT } from "./config.js";
import { describeError } from "./errors.js";
import {
  planCommand,
  hostPlace,
  runCommand,
  type Command,
} from "./platform/command.js";
import {
  describeGhosttyInstall,
  detectGhosttyInstall,
  type GhosttyInstall,
  planGhosttyLaunch,
} from "./platform/ghostty.js";
import { detectOs, detectTerminal, isExistingFile } from "./platform/system.js";
import { bad, good, muted, type Span } from "./ui/text.js";

export type GhosttyOutcome =
  | { readonly kind: "already" }
  | { readonly kind: "absent"; readonly hint: string }
  | { readonly kind: "opened" }
  | { readonly kind: "failed"; readonly reason: string };

const isFolder = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
};

/** Ghostty на этом компьютере. */
export function findGhostty(): GhosttyInstall {
  return detectGhosttyInstall({
    os: detectOs(),
    env: process.env,
    homeDir: homedir(),
    isFolder,
    isFile: isExistingFile,
  });
}

/** `ghostty` в Linux работает, пока открыто его окно: запускаем и отпускаем. */
function startDetached(cmd: Command): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(cmd.program, [...cmd.args], {
      detached: true,
      stdio: "ignore",
    });
    child.once("error", fail);
    child.once("spawn", () => {
      child.unref();
      done();
    });
  });
}

/** Ошибка osascript → что сказать человеку. */
function explainLaunchFailure(text: string): string {
  if (/-1743|not allowed/i.test(text))
    return "macOS не дал управлять Ghostty: разрешите в Настройки → Конфиденциальность → Автоматизация";
  if (/-2741|-2753|syntax|Expected/i.test(text))
    return "этот Ghostty не понимает AppleScript — нужна версия 1.3 или новее";
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-2)
    .join(" ")
    .trim();
}

export async function openInGhostty(): Promise<GhosttyOutcome> {
  if (detectTerminal().kind === "ghostty") return { kind: "already" };
  const install = findGhostty();
  const launch = {
    nodePath: process.execPath,
    wbScript: ENTRY,
    root: ROOT,
    home: HOME === ROOT ? null : HOME,
    envPath: process.env.PATH,
  };
  const planned = planGhosttyLaunch(install, launch);
  if (planned === null)
    return { kind: "absent", hint: describeGhosttyInstall(detectOs()) };
  const cmd = planCommand(planned.program, planned.args, hostPlace(detectOs()));
  try {
    if (install.kind === "app") await runCommand(cmd, { timeout: 10_000 });
    else await startDetached(cmd);
    return { kind: "opened" };
  } catch (error) {
    const stderr =
      typeof error === "object" && error !== null && "stderr" in error
        ? String(error.stderr)
        : "";
    return {
      kind: "failed",
      reason: explainLaunchFailure(
        stderr.trim() === "" ? describeError(error) : stderr,
      ),
    };
  }
}

/** Исход → одна строка. `here` — что делать с этим окном после. */
export function describeGhosttyOutcome(
  outcome: GhosttyOutcome,
  here: string,
): Span[] {
  switch (outcome.kind) {
    case "already":
      return [muted("вы уже в Ghostty")];
    case "absent":
      return [muted(`Ghostty не найден: ${outcome.hint}`)];
    case "opened":
      return [
        good("✓ мастерская открыта в новом окне Ghostty"),
        muted(` — ${here}`),
      ];
    case "failed":
      return [bad(`✗ Ghostty не открылся: ${outcome.reason}`)];
  }
}
