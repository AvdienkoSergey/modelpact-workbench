/**
 * Клавиши чата между терминалом и readline: Shift+Enter, Alt+Enter, Ctrl+J и вставка из буфера
 * переносят строку, а не отправляют вопрос.
 *
 * Зачем: в обычном режиме терминал шлёт Shift+Enter тем же байтом \r, что и Enter, а вставленный
 * текст из нескольких строк readline разбирает как несколько вопросов подряд.
 *
 * Как: wb просит терминал различать клавиши (протокол клавиатуры kitty, xterm modifyOtherKeys) и
 * помечать вставку (bracketed paste). `createKeyDecoder` переводит полученные последовательности
 * обратно в то, что понимает readline, а перенос строки — в `SOFT_BREAK` и \r: строка уходит в чат с
 * меткой «продолжение следует», и ввод чата (input-reader.ts) склеивает её со следующей, как строку с \ в конце.
 */
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";

import { terminal } from "../ui/index.js";

/** Метка конца строки, после которой вопрос продолжается: её видно на экране, в вопрос она не идёт. */
export const SOFT_BREAK = "↵";

/** Что readline получает вместо переноса строки. */
const SOFT_BREAK_KEYS = `${SOFT_BREAK}\r`;

const ESC = "\x1b";
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

/**
 * Строка, после которой вопрос продолжается (кончается на \ или на `SOFT_BREAK`): текст без метки.
 * null — строка последняя.
 */
export const continuedLine = (text: string): string | null =>
  text.endsWith("\\") || text.endsWith(SOFT_BREAK) ? text.slice(0, -1) : null;

/** Биты модификаторов в последовательностях kitty и xterm: число в последовательности минус один. */
const SHIFT = 1;
const ALT = 2;
const CTRL = 4;

const ENTER = 13;
const TAB = 9;
/** Клавиши без символа (keypad, медиа) kitty шлёт кодами из области для частного использования. */
const isPrivateUse = (code: number): boolean =>
  code >= 0xe000 && code <= 0xf8ff;

/** Буквы русской раскладки и латинские на тех же клавишах. */
const CYRILLIC_KEYS = "йцукенгшщзфывапролдячсмить";
const LATIN_KEYS = "qwertyuiopasdfghjklzxcvbnm";

/**
 * Код латинской буквы на той же клавише: при русской раскладке терминал шлёт на Ctrl+C код буквы «с».
 * Остальные коды — без изменений.
 */
const latinKeyCode = (code: number): number => {
  const letter = String.fromCodePoint(code).toLowerCase();
  const index = CYRILLIC_KEYS.indexOf(letter);
  return index === -1 ? code : LATIN_KEYS.charCodeAt(index);
};

/** Ctrl+буква и Ctrl+[\]^_@ дают управляющий байт; остальные символы Ctrl не меняет. */
const withCtrl = (char: string): string => {
  if (char === " ") return "\0";
  if (char === "?") return "\x7f";
  const code = char.toUpperCase().charCodeAt(0);
  return code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : char;
};

/** Символ клавиши с Shift и Ctrl, без Alt. */
const legacyChar = (code: number, mods: number): string => {
  if (code === TAB && (mods & SHIFT) !== 0) return `${ESC}[Z`;
  const char = String.fromCodePoint(code);
  if ((mods & CTRL) !== 0) return withCtrl(char);
  return (mods & SHIFT) !== 0 ? char.toUpperCase() : char;
};

/**
 * Клавиша из последовательности kitty (`CSI код;мод u`) или xterm (`CSI 27;мод;код ~`) — в байты,
 * которые терминал прислал бы без протокола. Enter с любым модификатором и Ctrl+J — перенос строки.
 * Сочетания с Ctrl и Alt не зависят от раскладки: Ctrl+С (кириллица) — то же, что Ctrl+C.
 */
export const legacyKey = (layoutCode: number, modifier: number): string => {
  const mods = Math.max(modifier - 1, 0);
  const isShortcut = (mods & (CTRL | ALT)) !== 0;
  const code = isShortcut ? latinKeyCode(layoutCode) : layoutCode;
  if (code === ENTER && mods !== 0) return SOFT_BREAK_KEYS;
  if (code === "j".charCodeAt(0) && mods === CTRL) return SOFT_BREAK_KEYS;
  if (isPrivateUse(code)) return "";
  const char = legacyChar(code, mods);
  return (mods & ALT) !== 0 ? `${ESC}${char}` : char;
};

/** Перенос строки внутри вставки: \r\n, \r или \n. */
const pastedText = (text: string): string =>
  text.replace(/\r\n|\r|\n/g, SOFT_BREAK_KEYS);

/** Начало `full`, которым кончается `text`: кусок последовательности, остаток которой ещё в пути. */
const partialSuffix = (text: string, full: string): string => {
  for (
    let length = Math.min(full.length - 1, text.length);
    length > 0;
    length--
  )
    if (text.endsWith(full.slice(0, length))) return text.slice(-length);
  return "";
};

/** Последовательности, которые разбирает декодер; ESC в начале каждой. */
const KITTY_KEY = /^\x1b\[(\d+)(?::[\d:]*)?(?:;(\d+))?u/;
const XTERM_KEY = /^\x1b\[27;(\d+);(\d+)~/;
const ALT_ENTER = /^\x1b[\r\n]/;
/** Начало последовательности, которая может оказаться одной из разбираемых: ждём остаток. */
const UNFINISHED = /^\x1b(?:\[[\d;:]*)?$/;

/** Одна последовательность с ESC в начале `text`: что отдать readline и сколько символов съедено. */
interface Escape {
  readonly output: string;
  readonly length: number;
  readonly pasteStarts: boolean;
}

const readEscape = (text: string): Escape | "unfinished" => {
  if (text.startsWith(PASTE_START))
    return { output: "", length: PASTE_START.length, pasteStarts: true };
  const kitty = KITTY_KEY.exec(text);
  if (kitty !== null)
    return {
      output: legacyKey(Number(kitty[1]), Number(kitty[2] ?? "1")),
      length: kitty[0].length,
      pasteStarts: false,
    };
  const xterm = XTERM_KEY.exec(text);
  if (xterm !== null)
    return {
      output: legacyKey(Number(xterm[2]), Number(xterm[1])),
      length: xterm[0].length,
      pasteStarts: false,
    };
  if (ALT_ENTER.test(text))
    return { output: SOFT_BREAK_KEYS, length: 2, pasteStarts: false };
  if (UNFINISHED.test(text)) return "unfinished";
  return { output: ESC, length: 1, pasteStarts: false };
};

export interface KeyDecoder {
  /** Очередной кусок ввода → что отдать readline. Неполная последовательность в конце ждёт следующий кусок. */
  readonly feed: (chunk: string) => string;
  /** Ждущий кусок, как есть: остаток не пришёл (например, человек нажал просто Esc). */
  readonly flush: () => string;
  readonly hasPending: () => boolean;
}

export function createKeyDecoder(): KeyDecoder {
  let pasting = false;
  let pending = "";

  /** Внутри вставки: текст до её конца, переносы — в `SOFT_BREAK`. */
  const feedPaste = (text: string): { output: string; rest: string } => {
    const end = text.indexOf(PASTE_END);
    if (end === -1) {
      const tail = partialSuffix(text, PASTE_END);
      pending = tail;
      return {
        output: pastedText(text.slice(0, text.length - tail.length)),
        rest: "",
      };
    }
    pasting = false;
    return {
      output: pastedText(text.slice(0, end)),
      rest: text.slice(end + PASTE_END.length),
    };
  };

  /** Вне вставки: обычные символы как есть, последовательности — через `readEscape`. */
  const feedKeys = (text: string): { output: string; rest: string } => {
    let output = "";
    let index = 0;
    while (index < text.length) {
      const char = text.charAt(index);
      if (char === "\n" && text.charAt(index - 1) !== "\r") {
        output += SOFT_BREAK_KEYS;
        index++;
        continue;
      }
      if (char !== ESC) {
        output += char;
        index++;
        continue;
      }
      const escape = readEscape(text.slice(index));
      if (escape === "unfinished") {
        pending = text.slice(index);
        return { output, rest: "" };
      }
      output += escape.output;
      index += escape.length;
      if (escape.pasteStarts) {
        pasting = true;
        return { output, rest: text.slice(index) };
      }
    }
    return { output, rest: "" };
  };

  const feed = (chunk: string): string => {
    let text = pending + chunk;
    pending = "";
    let output = "";
    while (text !== "") {
      const step = pasting ? feedPaste(text) : feedKeys(text);
      output += step.output;
      text = step.rest;
    }
    return output;
  };

  const flush = (): string => {
    const raw = pending;
    pending = "";
    return pasting ? pastedText(raw) : raw;
  };

  return { feed, flush, hasPending: () => pending !== "" };
}

/** Сколько ждать остаток последовательности: терминал шлёт её одним куском, задержка — только на разрыве. */
const PENDING_MS = 30;

interface RawInput {
  readonly setRawMode: (mode: boolean) => unknown;
}

/** Поток ввода для readline: то же, что `stdin`, но клавиши уже переведены `createKeyDecoder`. */
export interface KeyboardInput {
  readonly input: PassThrough;
  /** Вернуть терминал в обычный режим клавиш: при выходе из чата. */
  readonly restore: () => void;
}

/**
 * Включает в терминале различение клавиш и пометку вставки и отдаёт поток для readline.
 * Терминал, не знающий этих режимов, их пропускает: там работают \ в конце строки и Ctrl+J.
 */
export function createKeyboardInput(
  stdin: NodeJS.ReadStream & RawInput,
  stdout: NodeJS.WriteStream,
): KeyboardInput {
  const decoder = createKeyDecoder();
  const text = new StringDecoder("utf8");
  const input = Object.assign(new PassThrough({ encoding: "utf8" }), {
    isTTY: true,
    setRawMode: (mode: boolean) => stdin.setRawMode(mode),
  });
  let timer: NodeJS.Timeout | undefined;
  // По одному символу: кусок длиннее символа readline печатает, не считая ряды экрана, и после
  // вставки длинной строки первое же стирание двоит её на экране.
  const send = (output: string): void => {
    for (const char of output) input.write(char);
  };
  stdin.on("data", (chunk: Buffer | string) => {
    clearTimeout(timer);
    const received = typeof chunk === "string" ? chunk : text.write(chunk);
    const decoded = decoder.feed(received);
    send(decoded);
    if (decoder.hasPending())
      timer = setTimeout(() => send(decoder.flush()), PENDING_MS);
  });
  stdin.on("end", () => input.end());
  // readline ставит на паузу и снимает с паузы свой поток; stdin должен следовать, иначе процесс не завершится.
  input.on("pause", () => stdin.pause());
  input.on("resume", () => stdin.resume());

  stdout.write(terminal.enableKeyboardModes);
  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    clearTimeout(timer);
    stdout.write(terminal.disableKeyboardModes);
  };
  process.on("exit", restore);
  return { input, restore };
}
