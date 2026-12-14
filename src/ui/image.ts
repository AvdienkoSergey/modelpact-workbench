/**
 * Показывает картинки прямо в терминале по протоколу Kitty (Ghostty, Kitty, WezTerm).
 *
 * Зачем: схемы показываются картинкой под ответом, а не текстом mermaid.
 *
 * Как: один раз решаем, умеет ли терминал картинки (`detectImageSupport`), и передаём это решение
 * дальше, а не проверяем окружение заново в каждом месте.
 */
import { isTerminal } from "./terminal.js";

export type ImageSupport =
  | { readonly kind: "supported" }
  | {
      readonly kind: "unsupported";
      readonly reason: "disabled" | "not-tty" | "tmux" | "terminal";
    };

/** WB_IMAGES=on|off задаёт принудительно. */
export function detectImageSupport(
  env: NodeJS.ProcessEnv = process.env,
  tty = isTerminal(process.stdout),
): ImageSupport {
  if (env.WB_IMAGES === "off")
    return { kind: "unsupported", reason: "disabled" };
  if (env.WB_IMAGES === "on") return { kind: "supported" };
  if (!tty) return { kind: "unsupported", reason: "not-tty" };
  if (env.TMUX !== undefined) return { kind: "unsupported", reason: "tmux" };
  const capable =
    env.TERM_PROGRAM === "ghostty" ||
    env.GHOSTTY_RESOURCES_DIR !== undefined ||
    env.KITTY_WINDOW_ID !== undefined ||
    env.TERM_PROGRAM === "WezTerm" ||
    /ghostty|kitty/.test(env.TERM ?? "");
  return capable
    ? { kind: "supported" }
    : { kind: "unsupported", reason: "terminal" };
}

export const describeImageSupport = (imageSupport: ImageSupport): string =>
  imageSupport.kind === "supported"
    ? "да"
    : {
        disabled: "нет (WB_IMAGES=off)",
        "not-tty": "нет (вывод не в терминал)",
        tmux: "нет (внутри tmux)",
        terminal:
          "нет (нужен Ghostty, Kitty или WezTerm; WB_IMAGES=on — включить принудительно)",
      }[imageSupport.reason];

/** Ширина PNG в пикселях из заголовка IHDR. */
export function readPngWidth(data: Buffer): number {
  const hasHeader = data.length >= 24;
  const isPng = hasHeader && data.toString("ascii", 1, 4) === "PNG";
  if (!isPng) return 0;
  return data.readUInt32BE(16);
}

/**
 * Управляющие последовательности протокола Kitty: PNG частями по 4096 знаков base64.
 * q=2 — терминал не отвечает (иначе ответ попал бы во ввод); c — ширина в колонках, высоту
 * терминал берёт по пропорциям.
 */
export function encodeKittyImage(png: Buffer, columns: number): string {
  const data = png.toString("base64");
  const width = Math.max(1, Math.round(columns));
  const parts: string[] = [];
  for (let i = 0; i < data.length; i += 4096) {
    const chunk = data.slice(i, i + 4096);
    const more = i + 4096 < data.length ? 1 : 0;
    const keys = i === 0 ? `a=T,f=100,q=2,c=${width},m=${more}` : `m=${more}`;
    parts.push(`\x1b_G${keys};${chunk}\x1b\\`);
  }
  return parts.join("");
}

/** `natural` — настоящий размер (рендер с масштабом 2, ячейка Retina ≈ 16 px); `full` — во всю ширину. */
export type ImageSize = "natural" | "full";

export function fitImageColumns(
  png: Buffer,
  terminalColumns: number,
  size: ImageSize,
): number {
  const max = Math.max(20, terminalColumns - 2);
  if (size === "full") return max;
  const pngWidth = readPngWidth(png);
  const natural = Math.round(pngWidth / 16) || 60;
  const upper = Math.min(max, 100);
  return clamp(natural, 24, upper);
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));
