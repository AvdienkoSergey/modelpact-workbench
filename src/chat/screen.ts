/**
 * Экран чата: читает строки человека и печатает вывод.
 *
 * Зачем: циклу чата (repl.ts) всё равно, живой это терминал или файл. Этот модуль прячет разницу
 * и рисует поток ответа модели, компоненты и крутящиеся строки долгих шагов.
 */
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

/** Ввод строк чата: `read` ждёт следующую строку (null — ввод закончился). */
interface LineReader {
  readonly read: (prompt: string) => Promise<string | null>;
  /** Приглашение на экране, человек может печатать. */
  readonly isWaiting: () => boolean;
}

/**
 * Своя очередь строк: так живой ввод в терминале и ввод из файла или трубы
 * (`wb < вопросы.txt`) работают одинаково.
 */
function createLineReader(rl: Interface, tty: boolean): LineReader {
  const queue: string[] = [];
  let waiting: ((line: string | null) => void) | null = null;
  let closed = false;
  rl.on("line", (text) => {
    if (waiting === null) {
      queue.push(text);
      return;
    }
    const resolveLine = waiting;
    waiting = null;
    resolveLine(text);
  });
  rl.on("close", () => {
    closed = true;
    const resolveLine = waiting;
    waiting = null;
    resolveLine?.(null);
  });
  const read = (prompt: string): Promise<string | null> => {
    const next = queue.shift();
    if (next !== undefined) {
      if (!tty) process.stdout.write(`${prompt}${next}\n`);
      return Promise.resolve(next);
    }
    if (closed) return Promise.resolve(null);
    rl.setPrompt(prompt);
    rl.prompt();
    return new Promise((resolveLine) => (waiting = resolveLine));
  };
  return { read, isWaiting: () => waiting !== null };
}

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

export function createChatScreen(rl: Interface, tty: boolean): ChatScreen {
  const reader = createLineReader(rl, tty);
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
    // Приглашение бывает выше одной строки: пустая строка перед `›` и длинный набранный текст.
    const rowsAboveCursor = rl.getCursorPos().rows;
    process.stdout.write(terminal.clearFromRowAbove(rowsAboveCursor));
    atLineStart = true;
    if (rl.getPrompt().startsWith("\n")) write("\n");
    line(...parts);
    // Перерисовка readline поднимается от курсора на высоту прежнего приглашения и стирает всё ниже.
    // Без этих пустых строк она стирала конец только что напечатанного текста.
    write("\n".repeat(rowsAboveCursor));
    rl.prompt(true);
  };
  const ask = (
    prompt: Span | Line,
    blankBefore = false,
  ): Promise<string | null> => {
    const promptText = `${blankBefore ? "\n" : ""}${lineToAnsi(paint, isLine(prompt) ? prompt : [prompt])}`;
    return reader.read(promptText);
  };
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
