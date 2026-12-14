/**
 * Разбирает команду /diagram: строка → команда.
 *
 * Зачем: незнакомое слово даёт ошибку, а не догадку — человек сразу видит опечатку.
 */
import { fail, ok, type Brand, type Result } from "./source.js";

/** Номер схемы в чате: целое, с 1. */
export type DiagramNumber = Brand<number, "DiagramNumber">;

export const parseDiagramNumber = (value: number): DiagramNumber | null =>
  Number.isInteger(value) && value >= 1 ? (value as DiagramNumber) : null;

export type DiagramTarget =
  | { readonly kind: "last" }
  | { readonly kind: "number"; readonly n: DiagramNumber };

/** Где показать схему. */
export type DiagramPlace = "terminal" | "browser";

export type DiagramCommand =
  | { readonly kind: "draw" }
  | { readonly kind: "list" }
  | {
      readonly kind: "show";
      readonly target: DiagramTarget;
      readonly where: DiagramPlace;
    };

/** `/diagram` рисует схему к последнему ответу; `/diagram 2`, `/diagram open`, `/diagram 2 open`, `/diagram list` — показывают. */
export function parseDiagramCommand(
  arg: string,
): Result<DiagramCommand, string> {
  const words = splitWords(arg);
  if (words.length === 0) return ok({ kind: "draw" });
  if (isListCommand(words)) return ok({ kind: "list" });
  let target: DiagramTarget = { kind: "last" };
  let where: DiagramPlace = "terminal";
  for (const word of words) {
    if (isBrowserWord(word) && where === "terminal") {
      where = "browser";
      continue;
    }
    const n = parseNumberWord(word);
    if (n !== null && target.kind === "last") {
      target = { kind: "number", n };
      continue;
    }
    return fail(word);
  }
  return ok({ kind: "show", target, where });
}

const splitWords = (text: string): string[] =>
  text.trim().split(/\s+/).filter(Boolean);

const isBrowserWord = (word: string): boolean =>
  /^(open|браузер|b)$/i.test(word);

const isListCommand = (words: readonly string[]): boolean =>
  words.length === 1 && /^(list|список)$/i.test(words[0]!);

function parseNumberWord(word: string): DiagramNumber | null {
  if (!/^\d+$/.test(word)) return null;
  return parseDiagramNumber(Number(word));
}
