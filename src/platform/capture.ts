/**
 * /shot и /paste: картинка с экрана или из буфера обмена в PNG-файл, на каждой ОС.
 *
 * Зачем: в macOS есть встроенные `screencapture` и `osascript`; в Linux программ несколько,
 * и обычно стоит одна из них; в Windows буфер читает PowerShell.
 *
 * Как: planCapture выбирает первую установленную программу и возвращает команду или причину,
 * почему нельзя. Программы, пишущие в stdout, запускаются через sh — PNG попадает в файл байтами.
 */
import { command, type Command } from "./command.js";
import type { Os } from "./system.js";

export type CaptureKind = "shot" | "paste";

export type CapturePlan =
  | { readonly kind: "ready"; readonly command: Command }
  | { readonly kind: "unsupported"; readonly hint: string };

/** Стоит ли программа (есть в PATH). */
export type ProgramCheck = (name: string) => boolean;

/** Команда для sh с файлом в $1: путь в скрипте не надо экранировать. */
const viaShell = (script: string, file: string): Command =>
  command("sh", ["-c", script, "sh", file]);

/** Строка для PowerShell в одинарных кавычках: ' удваивается. */
const quotePowerShell = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** Программы скриншотов в Linux: берётся первая установленная. `-a`, `-r`, `-s` — выбор области. */
function planLinuxShot(file: string, has: ProgramCheck): Command | null {
  if (has("gnome-screenshot"))
    return command("gnome-screenshot", ["-a", "-f", file]);
  if (has("spectacle"))
    return command("spectacle", ["-r", "-b", "-n", "-o", file]);
  if (has("grim") && has("slurp"))
    return viaShell('grim -g "$(slurp)" "$1"', file);
  if (has("maim")) return command("maim", ["-s", file]);
  if (has("scrot")) return command("scrot", ["-s", "-o", file]);
  return null;
}

/** Буфер обмена в Linux: Wayland или X11. */
function planLinuxPaste(file: string, has: ProgramCheck): Command | null {
  if (has("wl-paste"))
    return viaShell('wl-paste --type image/png > "$1"', file);
  if (has("xclip"))
    return viaShell('xclip -selection clipboard -t image/png -o > "$1"', file);
  return null;
}

/** Как здесь снять картинку в `file`. */
export function planCapture(
  kind: CaptureKind,
  os: Os,
  file: string,
  has: ProgramCheck,
): CapturePlan {
  if (os === "macos") {
    if (kind === "shot")
      return {
        kind: "ready",
        command: command("screencapture", ["-i", "-x", file]),
      };
    const script = [
      "set png to (the clipboard as «class PNGf»)",
      `set f to open for access POSIX file "${file.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" with write permission`,
      "write png to f",
      "close access f",
    ];
    return {
      kind: "ready",
      command: command(
        "osascript",
        script.flatMap((line) => ["-e", line]),
      ),
    };
  }
  if (os === "windows") {
    if (kind === "shot")
      return {
        kind: "unsupported",
        hint: "на Windows сделайте скриншот в буфер (Win+Shift+S) и выполните /paste",
      };
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
      "$image = [System.Windows.Forms.Clipboard]::GetImage()",
      "if ($image -eq $null) { exit 1 }",
      `$image.Save(${quotePowerShell(file)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
    ].join("; ");
    return {
      kind: "ready",
      command: command("powershell", [
        "-NoProfile",
        "-STA",
        "-Command",
        script,
      ]),
    };
  }
  const planned =
    kind === "shot" ? planLinuxShot(file, has) : planLinuxPaste(file, has);
  if (planned !== null) return { kind: "ready", command: planned };
  const hint =
    kind === "shot"
      ? "нужна одна из программ: gnome-screenshot, spectacle, grim и slurp, maim или scrot"
      : "нужна wl-paste (пакет wl-clipboard) для Wayland или xclip для X11";
  return { kind: "unsupported", hint };
}

/** Что сказать, если в буфере нет картинки. */
export function describeEmptyClipboard(os: Os): string {
  if (os === "macos")
    return "в буфере обмена нет картинки (сделайте скриншот в буфер: ⌘⌃⇧4)";
  if (os === "windows")
    return "в буфере обмена нет картинки (сделайте скриншот в буфер: Win+Shift+S)";
  return "в буфере обмена нет картинки (скриншот в буфер: Ctrl+PrtSc или Shift+PrtSc)";
}
