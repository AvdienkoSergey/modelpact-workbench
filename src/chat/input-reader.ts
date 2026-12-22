/**
 * Ввод чата: приглашение, вопрос в одну или несколько строк и его правка на экране.
 *
 * Зачем: readline правит только одну строку, а вопрос человека бывает из нескольких. Вывод чата
 * (screen.ts) не знает, как набранный текст лежит на экране: он просит убрать его и вернуть.
 *
 * Как: перенесённые строки вопроса лежат в `draft`, последняя — в readline. Стирание в начале строки
 * возвращает в readline предыдущую, и вопрос стирается до самого начала.
 */
import type { EventEmitter } from "node:events";
import type { Interface, Key } from "node:readline";

import { terminal } from "../ui/index.js";
import { continuedLine } from "./keys.js";

/** Перенесённая строка неоконченного вопроса: на экране она выше той, которую человек правит. */
interface DraftLine {
  readonly prompt: string;
  /** Строка с меткой переноса на конце, как на экране. */
  readonly shown: string;
  /** Строка без метки, как в вопросе. */
  readonly text: string;
}

/** Вопрос целиком: перенесённые строки и последняя, если она есть. */
const joinQuestion = (
  draft: readonly DraftLine[],
  ...last: readonly string[]
): string => {
  const draftTexts = draft.map((row) => row.text);
  return [...draftTexts, ...last].join("\n");
};

/** Чего ждёт приглашение; `continuation` — приглашение следующих строк вопроса, null — ответ в одну строку. */
interface PendingInput {
  readonly prompt: string;
  readonly continuation: string | null;
  readonly resolve: (input: string | null) => void;
}

/** Закончен ли ввод принятой строкой. */
type Accepted = "finished" | "continued";

/** Чтение ввода: `read` ждёт ответ или вопрос целиком (null — ввод закончился). */
export interface InputReader {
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
 * (`wb < вопросы.txt`) работают одинаково. `input` — поток, из которого читает `rl`.
 */
export function createInputReader(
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
    finish(draft.length === 0 ? null : joinQuestion(draft));

  /** Приглашение строки, которую человек вводит сейчас. */
  const currentPrompt = ({ prompt, continuation }: PendingInput): string =>
    draft.length === 0 ? prompt : (continuation ?? prompt);

  /** Принять строку: перенесённая ждёт следующую, последняя завершает ввод. */
  const accept = (request: PendingInput, shown: string): Accepted => {
    const text = request.continuation === null ? null : continuedLine(shown);
    if (text === null) {
      const question = joinQuestion(draft, shown);
      finish(question);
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

  /**
   * Сколько рядов экрана занимает перенесённая строка с приглашением. Считает readline, а он умеет
   * мерить только свою строку: она подменяется на время счёта и возвращается.
   */
  const measureRows = ({ prompt, shown }: DraftLine): number => {
    const currentPromptText = rl.getPrompt();
    const { line, cursor } = rl;
    rl.setPrompt(prompt);
    setInputLine(rl, shown, shown.length);
    const end = rl.getCursorPos();
    rl.setPrompt(currentPromptText);
    setInputLine(rl, line, cursor);
    return end.rows + 1;
  };

  /** Сколько рядов экрана занимают все перенесённые строки. */
  const measureDraftRows = (): number =>
    draft.map(measureRows).reduce((sum, rows) => sum + rows, 0);

  const drawDraft = (): void => {
    for (const { prompt, shown } of draft)
      process.stdout.write(`${prompt}${shown}\n`);
  };

  /** Стереть приглашение со всем набранным текстом; возвращает высоту, с которой readline начнёт перерисовку. */
  const eraseInput = (): number => {
    const rowsAboveCursor = rl.getCursorPos().rows;
    const draftRows = measureDraftRows();
    process.stdout.write(
      terminal.clearFromRowAbove(draftRows + rowsAboveCursor),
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
    const previousRows = measureRows(previous);
    const joined = `${previous.shown}${rl.line}`;
    rl.setPrompt(previous.prompt);
    setInputLine(rl, joined, previous.shown.length);
    process.stdout.write(terminal.clearFromRowAbove(previousRows));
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
      const erasesBeforeLine = rl.cursor === 0 && isEraseKey(key);
      if (pending !== null && erasesBeforeLine) reopenPreviousLine();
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
