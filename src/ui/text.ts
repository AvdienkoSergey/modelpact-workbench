/**
 * Модель текста интерфейса: компоненты возвращают структуру — строки из кусков с «тоном» (смыслом), —
 * а не строки с кодами ANSI и не цвета.
 *
 * Зачем: так не теряется информация. Ширина считается по самому тексту, а не вырезанием кодов
 * регулярным выражением. Один блок можно напечатать в цвете, без цвета (NO_COLOR, труба) или проверить в тесте.
 */
import {
  type Brand,
  type Columns,
  type Count,
  type Ordinal,
  clampCount,
} from "./refine.js";

/** Смысл куска текста. Как он выглядит, решает тема (theme.ts). */
export type Tone =
  "plain" | "muted" | "strong" | "accent" | "good" | "warn" | "bad" | "extra";

/** Начертание поверх тона: жирный, курсив, подчёркивание. Там, где их несколько сразу (Markdown). */
export interface Marks {
  readonly bold?: true;
  readonly italic?: true;
  readonly underline?: true;
}

/** Кусок одной строки в одном тоне. Получить его можно только через `s()`: в тексте уже нет переносов и управляющих кодов. */
export type Span = Brand<
  { readonly text: string; readonly tone: Tone; readonly marks?: Marks },
  "Span"
>;
export type Line = readonly Span[];
export type Block = readonly Line[];

const CONTROL = /\x1b\[[0-9;]*[A-Za-z]|[\u0000-\u0008\u000b-\u001f\u007f]/g;

/**
 * Span не должен случайно попасть внутрь строки: `${span}` дал бы «[object Object]».
 * TypeScript эту ошибку не ловит, поэтому ловим её громко во время работы.
 */
const NOT_A_STRING = {
  toString(): never {
    throw new TypeError(
      "Span попал в строку: используйте Line/Block и печатайте через theme (lineToAnsi/blockToAnsi)",
    );
  },
};

const hasMarks = (marks: Marks | undefined): marks is Marks =>
  marks !== undefined &&
  (marks.bold === true || marks.italic === true || marks.underline === true);

/** Кусок текста. Переносы и табуляции становятся пробелами: Line — ровно одна строка экрана. */
export const s = (tone: Tone, text: string | number, marks?: Marks): Span => {
  const span = {
    text: String(text)
      .replace(CONTROL, "")
      .replace(/[\n\t]/g, " "),
    tone,
    ...(hasMarks(marks) ? { marks } : {}),
  };
  Object.setPrototypeOf(span, NOT_A_STRING);
  return span as Span;
};

export const plain = (text: string | number): Span => s("plain", text);
export const muted = (text: string | number): Span => s("muted", text);
export const strong = (text: string | number): Span => s("strong", text);
export const accent = (text: string | number): Span => s("accent", text);
export const good = (text: string | number): Span => s("good", text);
export const warn = (text: string | number): Span => s("warn", text);
export const bad = (text: string | number): Span => s("bad", text);
export const extra = (text: string | number): Span => s("extra", text);

/** Многострочный текст → блок строк, каждая в одном тоне. */
/** Число со словом в нужной форме: plural(2, ["ход", "хода", "ходов"]) → «2 хода». */
export function plural(
  n: number,
  forms: readonly [one: string, few: string, many: string],
): string {
  return `${n} ${forms[pluralForm(n)]}`;
}

/** 1, 21 → 0 («ход»); 2–4, 22 → 1 («хода»); 0, 5–20, 25 → 2 («ходов»). */
function pluralForm(n: number): 0 | 1 | 2 {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return 2;
  if (ones === 1) return 0;
  if (ones >= 2 && ones <= 4) return 1;
  return 2;
}

export const paragraph = (tone: Tone, text: string): Block =>
  text.split("\n").map((row) => [s(tone, row)]);

/** Ширина в колонках. Кириллица и символы рамок (█ ░ ● ─) занимают по одной колонке. */
export const width = (line: Line): Count =>
  clampCount(line.reduce((n, span) => n + [...span.text].length, 0));

/** Склеить куски через разделитель (например, « · » в строке состояния). */
export const joinWith = (separator: Span, parts: readonly Line[]): Line =>
  parts.flatMap((part, i) => (i === 0 ? part : [separator, ...part]));

/** Обрезать строку по ширине; последний видимый знак — «…». Тоны кусков сохраняются. */
export function fit(line: Line, columns: Columns): Line {
  if (width(line) <= columns) return line;
  const out: Span[] = [];
  let left = columns - 1;
  for (const span of line) {
    if (left <= 0) break;
    const chars = [...span.text];
    out.push(s(span.tone, chars.slice(0, left).join("")));
    left -= Math.min(left, chars.length);
  }
  const last = out.at(-1);
  out.push(s(last?.tone ?? "muted", "…"));
  return out;
}

/**
 * Переносит текст по словам на строки не шире `columns`. Слово длиннее строки режется.
 * Если не влезает в `maxLines`, последняя строка кончается «…».
 */
export function wrapWords(
  text: string,
  columns: Columns,
  maxLines: Ordinal,
): string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = row === "" ? word : `${row} ${word}`;
    if ([...joined].length <= columns) {
      row = joined;
      continue;
    }
    if (row !== "") rows.push(row);
    row = word;
    while ([...row].length > columns) {
      rows.push([...row].slice(0, columns).join(""));
      row = [...row].slice(columns).join("");
    }
  }
  if (row !== "") rows.push(row);
  if (rows.length <= maxLines) return rows;
  const kept = rows.slice(0, maxLines);
  const last = [...kept[maxLines - 1]!];
  const room = last.length < columns ? last : last.slice(0, columns - 1);
  kept[maxLines - 1] = `${room.join("")}…`;
  return kept;
}

export const indent = (block: Block, by: number): Block =>
  block.map((line) => [plain(" ".repeat(by)), ...line]);

/**
 * Что можно напечатать: кусок с тоном, готовую строку из кусков или простой текст.
 * Простой текст с `\n` становится несколькими строками; управляющие коды из него убираются —
 * цвет при печати задаёт только тема.
 */
export type Part = Span | Line | string;
const isLine = (part: Part): part is Line => Array.isArray(part);

export function toBlock(parts: readonly Part[]): Block {
  const lines: Span[][] = [[]];
  for (const part of parts) {
    if (typeof part === "string") {
      part.split("\n").forEach((row, i) => {
        if (i > 0) lines.push([]);
        if (row !== "") lines.at(-1)!.push(plain(row));
      });
    } else if (isLine(part)) lines.at(-1)!.push(...part);
    else lines.at(-1)!.push(part);
  }
  return lines;
}

/** Куда модули пишут сообщения: `say` принимает строки из кусков, `raw` — готовый чужой вывод (цветной git diff) как есть. */
export interface Report {
  readonly say: (...parts: Part[]) => void;
  readonly raw: (text: string) => void;
}
