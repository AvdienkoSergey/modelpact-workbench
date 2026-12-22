/**
 * Экран чата: читает строки человека и печатает вывод.
 *
 * Зачем: циклу чата (repl.ts) всё равно, живой это терминал или файл. Этот модуль прячет разницу
 * и рисует поток ответа модели, компоненты и крутящиеся строки долгих шагов.
 */
import type { EventEmitter } from "node:events";
import type { CursorPos, Interface, Key } from "node:readline";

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
import { continuedLine } from "./keys.js";

/** Перенесённая строка неоконченного вопроса: на экране она выше той, которую человек правит. */
interface DraftLine {
  readonly prompt: string;
  /** Строка с меткой переноса на конце, как на экране. */
  readonly shown: string;
  /** Строка без метки, как в вопросе. */
  readonly text: string;
}

const joinDraft = (draft: readonly DraftLine[]): string =>
  draft.map((row) => row.text).join("\n");

/** Чего ждёт приглашение; `continuation` — приглашение следующих строк вопроса, null — ответ в одну строку. */
interface PendingInput {
  readonly prompt: string;
  readonly continuation: string | null;
  readonly resolve: (input: string | null) => void;
}

/** Закончен ли ввод принятой строкой. */
type Accepted = "finished" | "continued";

/** Ввод чата: `read` ждёт ответ или вопрос целиком (null — ввод закончился). */
interface InputReader {
  readonly read: (
    prompt: string,
    continuation: string | null,
  ) => Promise<string | null>;
  /** Приглашение на экране, человек может печатать. */
  readonly isWaiting: () => boolean;
  /** Приглашение ввода начинается с пустой строки. */
  readonly startsWithBlank: () => boolean;
  /** Стереть с экрана приглашение и весь набранный текст, вызвать `print` и нарисовать их заново под напечатанным. */
  readonly printAbove: (print: () => void) => void;
  /** Забыть набранный текст, все его строки. */
  readonly discard: () => void;
}

/** Строка и курсор readline: в типах Node они только для чтения, но `prompt(true)` рисует то, что в них записано. */
interface EditableLine {
  line: string;
  cursor: number;
}

const setInputLine = (rl: Interface, line: string, cursor: number): void => {
  const editable = rl as EditableLine;
  editable.line = line;
  editable.cursor = cursor;
};

/** Клавиша, которой человек стирает текст слева от курсора: Backspace, Ctrl+H, Ctrl+W, Ctrl+U. */
const isEraseKey = (key: Key): boolean => {
  if (key.name === "backspace") return true;
  return key.ctrl === true && ["h", "w", "u"].includes(key.name ?? "");
};

/**
 * Своя очередь строк: так живой ввод в терминале и ввод из файла или трубы
 * (`wb < вопросы.txt`) работают одинаково.
 *
 * readline правит только одну строку, поэтому перенесённые строки вопроса лежат в `draft`. Стирание
 * в начале строки возвращает в readline предыдущую, и вопрос стирается до самого начала.
 */
function createInputReader(
  rl: Interface,
  input: EventEmitter,
  tty: boolean,
): InputReader {
  const queue: string[] = [];
  let draft: DraftLine[] = [];
  let pending: PendingInput | null = null;
  let closed = false;

  const finish = (result: string | null): void => {
    const finished = pending;
    pending = null;
    draft = [];
    finished?.resolve(result);
  };

  /** Ввод закрыт: перенесённые строки — уже вопрос, даже без последней. */
  const finishUnfinished = (): void =>
    finish(draft.length === 0 ? null : joinDraft(draft));

  /** Приглашение строки, которую человек вводит сейчас. */
  const currentPrompt = ({ prompt, continuation }: PendingInput): string =>
    draft.length === 0 ? prompt : (continuation ?? prompt);

  /** Принять строку: перенесённая ждёт следующую, последняя завершает ввод. */
  const accept = (request: PendingInput, shown: string): Accepted => {
    const text = request.continuation === null ? null : continuedLine(shown);
    if (text === null) {
      finish([...draft.map((row) => row.text), shown].join("\n"));
      return "finished";
    }
    draft.push({ prompt: currentPrompt(request), shown, text });
    return "continued";
  };

  const showPrompt = (request: PendingInput): void => {
    rl.setPrompt(currentPrompt(request));
    // Курсор остаётся в конце текста, набранного до приглашения.
    rl.prompt(true);
  };

  /** Место конца строки на экране, считая от начала её приглашения. Меняет строку readline. */
  const measure = ({ prompt, shown }: DraftLine): CursorPos => {
    rl.setPrompt(prompt);
    setInputLine(rl, shown, shown.length);
    return rl.getCursorPos();
  };

  /** Сколько рядов экрана занимают перенесённые строки. */
  const measureDraftRows = (): number => {
    const prompt = rl.getPrompt();
    const { line, cursor } = rl;
    const heights = draft.map((row) => measure(row).rows + 1);
    rl.setPrompt(prompt);
    setInputLine(rl, line, cursor);
    return heights.reduce((sum, height) => sum + height, 0);
  };

  const drawDraft = (): void => {
    for (const { prompt, shown } of draft)
      process.stdout.write(`${prompt}${shown}\n`);
  };

  /** Стереть приглашение со всем набранным текстом; возвращает высоту, с которой readline начнёт перерисовку. */
  const eraseInput = (): number => {
    const rowsAboveCursor = rl.getCursorPos().rows;
    process.stdout.write(
      terminal.clearFromRowAbove(measureDraftRows() + rowsAboveCursor),
    );
    return rowsAboveCursor;
  };

  /**
   * Перерисовка readline поднимается от курсора на высоту прежнего приглашения и стирает всё ниже.
   * Без этих пустых строк она стирала бы конец только что напечатанного текста.
   */
  const redrawInput = (rowsAboveCursor: number): void => {
    process.stdout.write("\n".repeat(rowsAboveCursor));
    rl.prompt(true);
  };

  /**
   * Вернуть в readline предыдущую строку вместе с меткой переноса; курсор — сразу за меткой.
   * Саму метку сотрёт readline: он получает ту же клавишу следом.
   */
  const reopenPreviousLine = (): void => {
    const previous = draft.pop();
    if (previous === undefined) return;
    const rest = rl.line;
    const { rows } = measure(previous);
    setInputLine(rl, `${previous.shown}${rest}`, previous.shown.length);
    process.stdout.write(terminal.clearFromRowAbove(rows + 1));
    rl.prompt(true);
  };

  rl.on("line", (text) => {
    if (pending === null) {
      queue.push(text);
      return;
    }
    const request = pending;
    const accepted = accept(request, text);
    if (accepted === "continued") showPrompt(request);
  });
  rl.on("close", () => {
    closed = true;
    finishUnfinished();
  });
  // Раньше обработчика readline: он видит уже возвращённую строку.
  if (tty)
    input.prependListener("keypress", (_text: unknown, key: Key) => {
      if (pending !== null && rl.cursor === 0 && isEraseKey(key))
        reopenPreviousLine();
    });

  /** Строки, пришедшие до приглашения: ввод из файла или набранное, пока модель отвечала. */
  const acceptQueued = (request: PendingInput): Accepted => {
    for (;;) {
      const next = queue.shift();
      if (next === undefined) return "continued";
      if (!tty) process.stdout.write(`${currentPrompt(request)}${next}\n`);
      const accepted = accept(request, next);
      if (accepted === "finished") return "finished";
    }
  };

  const read = (
    prompt: string,
    continuation: string | null,
  ): Promise<string | null> =>
    new Promise((resolve) => {
      const request = { prompt, continuation, resolve };
      pending = request;
      const accepted = acceptQueued(request);
      if (accepted === "finished") return;
      if (closed) {
        finishUnfinished();
        return;
      }
      if (tty) drawDraft();
      showPrompt(request);
    });

  const printAbove = (print: () => void): void => {
    const rowsAboveCursor = eraseInput();
    print();
    drawDraft();
    redrawInput(rowsAboveCursor);
  };

  const discard = (): void => {
    if (pending === null) return;
    const rowsAboveCursor = eraseInput();
    draft = [];
    rl.setPrompt(pending.prompt);
    setInputLine(rl, "", 0);
    redrawInput(rowsAboveCursor);
  };

  return {
    read,
    isWaiting: () => pending !== null,
    startsWithBlank: () => pending?.prompt.startsWith("\n") ?? false,
    printAbove,
    discard,
  };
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
