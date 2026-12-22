/**
 * Тесты экрана чата: текст, пришедший, пока ждёт приглашение, виден целиком.
 *
 * Зачем: если сломается, у поправки фоновой проверки пропадёт конец — последняя строка на экране.
 *
 * Как: readline и экран пишут в маленькую модель терминала, и тест читает то, что увидел бы человек.
 */
import { strict as assert } from "node:assert";
import { createInterface } from "node:readline";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";

import { createChatScreen, type ChatScreen } from "../src/chat/screen.js";
import { s } from "../src/ui/index.js";

const COLUMNS = 20;

/** Терминал без прокрутки: перенос по ширине, движение курсора и очистка, которые шлют readline и экран. */
class FakeTerminal {
  readonly #rows: string[][] = [[]];
  #row = 0;
  #column = 0;

  write(text: string): void {
    for (const [token] of text.matchAll(/\x1b\[[?\d;]*[A-Za-z]|[^]/gu)) {
      if (token.length > 1 && token.startsWith("\x1b")) this.#control(token);
      else this.#print(token);
    }
  }

  screen(): string[] {
    return this.#rows.map((row) =>
      Array.from(row, (char: string | undefined) => char ?? " ")
        .join("")
        .trimEnd(),
    );
  }

  #print(char: string): void {
    if (char === "\r") this.#column = 0;
    else if (char === "\n") this.#newLine();
    else {
      if (this.#column === COLUMNS) this.#newLine();
      this.#rows[this.#row]![this.#column] = char;
      this.#column += 1;
    }
  }

  #newLine(): void {
    this.#row += 1;
    this.#column = 0;
    this.#rows[this.#row] ??= [];
  }

  #control(sequence: string): void {
    const count = Number.parseInt(sequence.slice(2), 10);
    const command = sequence.at(-1);
    if (command === "A") this.#row = Math.max(0, this.#row - (count || 1));
    else if (command === "G") this.#column = (count || 1) - 1;
    else if (command === "K") this.#rows[this.#row] = [];
    else if (command === "J") {
      this.#rows[this.#row]!.length = Math.min(
        this.#rows[this.#row]!.length,
        this.#column,
      );
      this.#rows.length = this.#row + 1;
    } else if (command !== "m")
      throw new Error(`FakeTerminal: ${JSON.stringify(sequence)}`);
  }
}

/** Что на экране после `act`: экран чата пишет в process.stdout, поэтому на это время он подменён. */
function screenAfter(
  act: (screen: ChatScreen, type: (text: string) => void) => void,
): string[] {
  const terminal = new FakeTerminal();
  const output = Object.assign(
    new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        terminal.write(chunk.toString());
        done();
      },
    }),
    { columns: COLUMNS },
  );
  const rl = createInterface({
    input: new PassThrough(),
    output,
    terminal: true,
  });
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (text) => {
    terminal.write(String(text));
    return true;
  };
  try {
    act(createChatScreen(rl, true), (text) => rl.write(text));
  } finally {
    process.stdout.write = realWrite;
    rl.close();
  }
  return terminal.screen();
}

test("поправка, пришедшая при открытом приглашении, видна до последней строки", () => {
  const seen = screenAfter((screen) => {
    screen.line("контекст");
    void screen.ask(s("accent", "› "), true);
    screen.aside("Поправка:", "\n  ссылка выдумана, так нельзя");
    screen.aside("Уточнение");
  });
  assert.deepEqual(seen, [
    "контекст",
    "",
    "Поправка:",
    "  ссылка выдумана, т",
    "ак нельзя",
    "",
    "Уточнение",
    "",
    "›",
  ]);
});

test("набранный вопрос в несколько строк не стирает поправку и не двоится", () => {
  const seen = screenAfter((screen, type) => {
    screen.line("контекст");
    void screen.ask(s("accent", "› "), true);
    type("вопрос длиннее одной строки экрана");
    screen.aside("Поправка:", "\n  конец");
  });
  assert.deepEqual(seen, [
    "контекст",
    "",
    "Поправка:",
    "  конец",
    "",
    "› вопрос длиннее одн",
    "ой строки экрана",
  ]);
});

test("приглашение без пустой строки перед ним: поправка встаёт на его место", () => {
  const seen = screenAfter((screen) => {
    screen.line("контекст");
    void screen.ask(s("muted", "… "));
    screen.aside("Поправка");
  });
  assert.deepEqual(seen, ["контекст", "Поправка", "…"]);
});
