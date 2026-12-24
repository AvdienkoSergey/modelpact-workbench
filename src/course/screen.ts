/**
 * Вывод команд предмета на экран чата.
 *
 * Зачем: экран ядра печатает заметку одной серой строкой, меняет переносы на пробелы и рвёт слова на
 * краю терминала. Для команды в одну строку это нормально, для урока — нет.
 */
import { paint } from "../console.js";
import type { SubjectCommandContext } from "../subject.js";
import { MarkdownStream } from "../ui/markdown.js";

const MAX_COLUMNS = 100;
/** Столько пробелов стоит перед кодом, таблицами и планами: их не переносим, ширина там — смысл. */
const CODE_INDENT = "    ";

function wrapLine(line: string, columns: number): string[] {
  const indent = /^ */.exec(line)![0];
  const [first = "", ...words] = line.trim().split(" ");
  const rows = [indent + first];
  for (const word of words) {
    const joined = `${rows.at(-1)} ${word}`;
    if (joined.length <= columns) rows[rows.length - 1] = joined;
    else rows.push(indent + word);
  }
  return rows;
}

/** Длинные строки текста переносятся по словам с тем же отступом. */
export const wrapText = (text: string, columns: number): string[] =>
  text
    .split("\n")
    .flatMap((line) =>
      line.startsWith(CODE_INDENT) ? [line] : wrapLine(line, columns),
    );

const readColumns = (): number => Math.min(process.stdout.columns, MAX_COLUMNS);

const printText = (text: string): void =>
  void process.stdout.write(`${wrapText(text, readColumns()).join("\n")}\n`);

function printMarkdown(text: string): void {
  const stream = new MarkdownStream((chunk) => process.stdout.write(chunk), {
    color: paint.color,
    width: readColumns(),
    hideMermaid: false,
  });
  stream.push(text);
  stream.end();
  process.stdout.write("\n");
}

/** Без терминала (тест, скрипт) — построчно заметками ядра. */
const withNote = (
  ctx: SubjectCommandContext,
  print: (text: string) => void,
): SubjectCommandContext => ({
  ...ctx,
  note: process.stdout.isTTY
    ? print
    : (text) => text.split("\n").forEach((line) => ctx.note(line)),
});

/** `note` печатает многострочный текст как есть: таблицы и планы. */
export const withPlainNotes = (
  ctx: SubjectCommandContext,
): SubjectCommandContext => withNote(ctx, printText);

/** `note` печатает Markdown так же, как ответ наставника: урок и разговор выглядят одинаково. */
export const withMarkdownNotes = (
  ctx: SubjectCommandContext,
): SubjectCommandContext => withNote(ctx, printMarkdown);
