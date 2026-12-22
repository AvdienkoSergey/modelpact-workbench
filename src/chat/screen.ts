/**
 * Экран чата: читает строки человека и печатает вывод.
 *
 * Зачем: циклу чата (repl.ts) всё равно, живой это терминал или файл. Этот модуль прячет разницу
 * и рисует поток ответа модели, компоненты и крутящиеся строки долгих шагов.
 *
 * Как: строки человека читает input-reader.ts, здесь — вывод и его место относительно приглашения.
 */
import type { EventEmitter } from "node:events";
import type { Interface } from "node:readline";

import { paint } from "../console.js";
import {
  blockToAnsi,
  lineToAnsi,
  terminal,
  toBlock,
  type Block,
  type Line,
  type Part,
  type Report,
  type Span,
} from "../ui/index.js";
import { createInputReader } from "./input-reader.js";

/** Строка долгого шага: крутится, пока шаг идёт; `finish` заменяет её результатом. */
export interface Progress {
  readonly finish: (done: (seconds: number) => Line) => void;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_MS = 100;

export interface ChatScreen {
  /** Приглашение ко вводу из частей; `blankBefore` добавляет пустую строку перед ним. null — ввод закончился. */
  readonly ask: (
    prompt: Span | Line,
    blankBefore?: boolean,
  ) => Promise<string | null>;
  /** Вопрос человека, в одну или несколько строк; `continuation` — приглашение второй и следующих строк. */
  readonly askQuestion: (
    prompt: Span,
    continuation: Span,
  ) => Promise<string | null>;
  /** Стереть недописанный ввод, все его строки (Ctrl+C). */
  readonly discardInput: () => void;
  /** Текст как есть: поток ответа модели. */
  readonly write: (text: string) => void;
  /** Одна строка (или несколько) в чат. */
  readonly line: (...parts: Part[]) => void;
  /** Готовый компонент в чат. */
  readonly show: (block: Block) => void;
  /** Очистить экран терминала; без терминала (файл, труба) ничего не делает. */
  readonly clear: () => void;
  /**
   * Строки, пришедшие, пока ждёт приглашение (проверка, закончившаяся в фоне): печатаются над
   * приглашением, и приглашение с уже набранным текстом рисуется заново.
   */
  readonly aside: (...parts: Part[]) => void;
  /** Отчёт для модулей (review-note, граф): свои строки идут через тему, чужой вывод — как есть. */
  readonly report: Report;
  /** Долгий шаг: `running` рисует строку по прошедшим секундам; без терминала строка не крутится. */
  readonly progress: (running: (seconds: number) => Line) => Progress;
  readonly isAnswering: () => boolean;
  /** Начало и конец ответа модели: для строки состояния и боковой панели. */
  readonly startAnswering: () => void;
  readonly finishAnswering: () => void;
}

const isLine = (part: Span | Line): part is Line => Array.isArray(part);

/** Ответ «да» на вопрос [y/N]: y, yes, д, да; всё остальное, и пустой ввод тоже, — нет. */
export const isYesAnswer = (answer: string | null): boolean =>
  answer !== null && /^(y|yes|д|да)$/i.test(answer.trim());

/** `input` — поток, из которого читает `rl`: экран следит за клавишами стирания. */
export function createChatScreen(
  rl: Interface,
  input: EventEmitter,
  tty: boolean,
): ChatScreen {
  const reader = createInputReader(rl, input, tty);
  let atLineStart = true;
  let answering = false;

  const write = (text: string): void => {
    if (text === "") return;
    process.stdout.write(text);
    atLineStart = text.endsWith("\n");
  };
  /** Если ответ модели оборвался посреди строки, сначала перенос строки. */
  const printBlock = (block: Block): void => {
    if (!atLineStart) write("\n");
    write(`${blockToAnsi(paint, block)}\n`);
  };
  const line = (...parts: Part[]): void => printBlock(toBlock(parts));
  const clear = (): void => {
    if (!tty) return;
    process.stdout.write(terminal.clearScreen);
    atLineStart = true;
  };
  const aside = (...parts: Part[]): void => {
    if (!tty || !reader.isWaiting()) {
      line(...parts);
      return;
    }
    reader.printAbove(() => {
      atLineStart = true;
      // Вопрос начинается с пустой строки: такая же нужна и перед напечатанным над ним.
      if (reader.startsWithBlank()) write("\n");
      line(...parts);
    });
  };
  const ask = (
    prompt: Span | Line,
    blankBefore = false,
  ): Promise<string | null> => {
    const promptText = `${blankBefore ? "\n" : ""}${lineToAnsi(paint, isLine(prompt) ? prompt : [prompt])}`;
    return reader.read(promptText, null);
  };
  const askQuestion = (
    prompt: Span,
    continuation: Span,
  ): Promise<string | null> =>
    reader.read(
      `\n${lineToAnsi(paint, [prompt])}`,
      lineToAnsi(paint, [continuation]),
    );
  const progress = (running: (seconds: number) => Line): Progress => {
    const started = Date.now();
    const elapsed = (): number => (Date.now() - started) / 1000;
    let frame = 0;
    const draw = (): void => {
      const spinner = SPINNER[frame++ % SPINNER.length]!;
      process.stdout.write(
        `${terminal.clearCurrentLine}${spinner} ${lineToAnsi(paint, running(elapsed()))}`,
      );
    };
    const timer = tty ? setInterval(draw, SPINNER_MS) : null;
    if (tty) {
      write(terminal.hideCursor);
      draw();
    }
    const finish = (done: (seconds: number) => Line): void => {
      if (timer !== null) clearInterval(timer);
      if (tty)
        process.stdout.write(
          `${terminal.clearCurrentLine}${terminal.showCursor}`,
        );
      atLineStart = true;
      printBlock([done(elapsed())]);
    };
    return { finish };
  };
  const report: Report = {
    say: line,
    raw: (text) => {
      if (!atLineStart) write("\n");
      write(`${text}\n`);
    },
  };

  return {
    ask,
    askQuestion,
    discardInput: reader.discard,
    write,
    line,
    show: printBlock,
    clear,
    aside,
    report,
    progress,
    isAnswering: () => answering,
    startAnswering: () => void (answering = true),
    finishAnswering: () => void (answering = false),
  };
}
