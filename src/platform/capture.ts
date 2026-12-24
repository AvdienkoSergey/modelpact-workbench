/**
 * /paste: картинка из буфера обмена в PNG-файл, на каждой ОС.
 *
 * Зачем: в macOS есть встроенный `osascript`; в Linux программ несколько,
 * и обычно стоит одна из них; в Windows буфер читает PowerShell.
 *
 * Как: planPaste выбирает первую установленную программу и возвращает команду или причину,
 * почему нельзя. Программы, пишущие в stdout, запускаются через sh — PNG попадает в файл байтами.
 */
import { command, type Command } from "./command.js";
import type { Os } from "./system.js";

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

/** Буфер обмена в Linux: Wayland или X11. */
function planLinuxPaste(file: string, has: ProgramCheck): Command | null {
  if (has("wl-paste"))
    return viaShell('wl-paste --type image/png > "$1"', file);
  if (has("xclip"))
    return viaShell('xclip -selection clipboard -t image/png -o > "$1"', file);
  return null;
}

/** Как здесь сохранить картинку из буфера в `file`. */
export function planPaste(
  os: Os,
  file: string,
  has: ProgramCheck,
): CapturePlan {
  if (os === "macos") {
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
  const planned = planLinuxPaste(file, has);
  if (planned !== null) return { kind: "ready", command: planned };
  return {
    kind: "unsupported",
    hint: "нужна wl-paste (пакет wl-clipboard) для Wayland или xclip для X11",
  };
}

/** Что сказать, если в буфере нет картинки. */
export function describeEmptyClipboard(os: Os): string {
  if (os === "macos")
    return "в буфере обмена нет картинки (сделайте скриншот в буфер: ⌘⌃⇧4)";
  if (os === "windows")
    return "в буфере обмена нет картинки (сделайте скриншот в буфер: Win+Shift+S)";
  return "в буфере обмена нет картинки (скриншот в буфер: Ctrl+PrtSc или Shift+PrtSc)";
}
