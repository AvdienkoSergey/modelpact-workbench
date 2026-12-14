/**
 * Тема: какой код ANSI рисует какой тон.
 *
 * Зачем: это единственное место с цветами — цвет меняется в одном файле, а остальной интерфейс
 * работает со смыслом (тоном), а не с цветами.
 */
import type { Block, Line, Marks, Tone } from "./text.js";

export const SGR: Readonly<Record<Tone, string>> = {
  plain: "",
  muted: "2",
  strong: "1",
  accent: "36",
  good: "32",
  warn: "33",
  bad: "31",
  extra: "35",
};

/** Куда печатаем: в цвете или нет. Решается один раз при старте. */
export interface Paint {
  readonly color: boolean;
}

export const colorFromEnv = (stream: { readonly isTTY?: boolean }): Paint => ({
  color: stream.isTTY === true && process.env.NO_COLOR === undefined,
});

const MARK_SGR = { bold: "1", italic: "3", underline: "4" } as const;
const MARK_ORDER = ["bold", "italic", "underline"] as const;

/** Коды SGR для тона с начертанием, без ESC: `"1;4;36"`. Пусто — обычный текст. */
export function sgrCodes(tone: Tone, marks?: Marks): string {
  // strong и так жирный: второе «1» не нужно.
  const wanted = MARK_ORDER.filter(
    (mark) => marks?.[mark] === true && !(mark === "bold" && tone === "strong"),
  );
  const codes = [SGR[tone], ...wanted.map((mark) => MARK_SGR[mark])];
  return codes.filter((c) => c !== "").join(";");
}

/**
 * Переключить терминал на тон и начертание целиком: сначала сброс, потом нужные коды.
 * Для вывода потоком (Markdown), где текст приходит кусками и стиль меняется посреди строки.
 */
export const switchStyle = (
  paint: Paint,
  tone: Tone,
  marks?: Marks,
): string => {
  if (!paint.color) return "";
  const codes = sgrCodes(tone, marks);
  return codes === "" ? "\x1b[0m" : `\x1b[0;${codes}m`;
};

export const paintText = (
  paint: Paint,
  tone: Tone,
  text: string,
  marks?: Marks,
): string => {
  const codes = sgrCodes(tone, marks);
  return !paint.color || codes === "" || text === ""
    ? text
    : `\x1b[${codes}m${text}\x1b[0m`;
};

export const lineToAnsi = (paint: Paint, line: Line): string =>
  line
    .map((span) => paintText(paint, span.tone, span.text, span.marks))
    .join("");
export const blockToAnsi = (paint: Paint, block: Block): string =>
  block.map((line) => lineToAnsi(paint, line)).join("\n");
