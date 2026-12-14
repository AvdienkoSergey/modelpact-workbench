/**
 * Печать в stdout вне чата (wb doctor, wb index…) и мелкие помощники вывода для команд.
 *
 * Зачем: чат печатает через свой экран (chat/screen.ts), команды вне чата — здесь.
 */
import {
  blockToAnsi,
  colorFromEnv,
  toBlock,
  type Block,
  type Part,
  type Report,
} from "./ui/index.js";

/** Цвет решается один раз: да в терминале, нет в трубе или при NO_COLOR. */
export const paint = colorFromEnv(process.stdout);

/** Одна или несколько строк из кусков. */
export const out = (...parts: Part[]): void =>
  void process.stdout.write(`${blockToAnsi(paint, toBlock(parts))}\n`);

/** Напечатать компонент. Блок становится текстом только здесь, на выводе. */
export const show = (block: Block): void =>
  void process.stdout.write(`${blockToAnsi(paint, block)}\n`);

/** Отчёт модулей (review-note, graph-review) вне чата: свои строки — через тему, чужой вывод — как есть. */
export const plainReport: Report = {
  say: out,
  raw: (text) => void process.stdout.write(`${text}\n`),
};

/** Значение одной строкой не длиннее `max` знаков. */
export function preview(value: unknown, max = 60): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const flat = text.replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
