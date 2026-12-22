/**
 * Тесты клавиш чата: Shift+Enter, Alt+Enter, Ctrl+J и вставка переносят строку, остальные клавиши
 * доходят до readline такими, какими их прислал бы терминал без протокола kitty.
 *
 * Зачем: если сломается, Shift+Enter отправит недописанный вопрос, а Ctrl+C в Ghostty перестанет
 * прерывать ответ.
 */
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import {
  continuedLine,
  createKeyboardInput,
  createKeyDecoder,
  legacyKey,
  SOFT_BREAK,
} from "../src/chat/keys.js";

const BREAK = `${SOFT_BREAK}\r`;
const decode = (...chunks: string[]): string => {
  const decoder = createKeyDecoder();
  return chunks.map(decoder.feed).join("") + decoder.flush();
};

test("Shift+Enter в kitty и xterm, Alt+Enter и Ctrl+J переносят строку", () => {
  assert.equal(decode("a\x1b[13;2ub"), `a${BREAK}b`);
  assert.equal(decode("a\x1b[27;2;13~b"), `a${BREAK}b`);
  assert.equal(decode("a\x1b\rb"), `a${BREAK}b`);
  assert.equal(decode("a\nb"), `a${BREAK}b`);
  assert.equal(decode("a\x1b[106;5ub"), `a${BREAK}b`);
});

test("простой Enter отправляет вопрос", () => {
  assert.equal(decode("a\r"), "a\r");
  assert.equal(decode("a\r\n"), "a\r\n");
});

test("клавиши kitty становятся привычными байтами", () => {
  assert.equal(legacyKey(99, 5), "\x03", "Ctrl+C");
  assert.equal(legacyKey(100, 5), "\x04", "Ctrl+D");
  assert.equal(legacyKey(27, 1), "\x1b", "Esc");
  assert.equal(legacyKey(98, 3), "\x1bb", "Alt+B");
  assert.equal(legacyKey(9, 2), "\x1b[Z", "Shift+Tab");
  assert.equal(legacyKey(127, 3), "\x1b\x7f", "Alt+Backspace");
  assert.equal(legacyKey(57399, 1), "", "keypad 0 без символа");
  assert.equal(decode("\x1b[99;5u"), "\x03");
});

test("Ctrl и Alt при русской раскладке работают как при латинской", () => {
  assert.equal(decode("\x1b[1089;5u"), "\x03", "Ctrl+С в Ghostty");
  assert.equal(decode("\x1b[27;5;1089~"), "\x03", "Ctrl+С в xterm и tmux");
  assert.equal(decode("\x1b[1074;5u"), "\x04", "Ctrl+В — Ctrl+D");
  assert.equal(decode("\x1b[1086;5u"), BREAK, "Ctrl+О — Ctrl+J");
  assert.equal(decode("\x1b[1080;3u"), "\x1bb", "Alt+И — Alt+B");
  assert.equal(decode("\x1b[1089;1u"), "с", "без модификатора — сама буква");
});

test("стрелки и прочие последовательности проходят как есть", () => {
  assert.equal(decode("\x1b[A\x1b[1;5D\x1bOH"), "\x1b[A\x1b[1;5D\x1bOH");
});

test("вставка из буфера — один вопрос: переносы внутри неё не отправляют", () => {
  assert.equal(
    decode("\x1b[200~строка 1\r\nстрока 2\rстрока 3\x1b[201~\r"),
    `строка 1${BREAK}строка 2${BREAK}строка 3\r`,
  );
});

test("последовательность, разорванная между кусками, собирается", () => {
  assert.equal(decode("a\x1b[13", ";2ub"), `a${BREAK}b`);
  assert.equal(decode("\x1b[20", "0~x\ny\x1b[2", "01~z"), `x${BREAK}yz`);
});

test("одиночный Esc отдаётся, когда остаток так и не пришёл", () => {
  const decoder = createKeyDecoder();
  assert.equal(decoder.feed("\x1b"), "");
  assert.equal(decoder.hasPending(), true);
  assert.equal(decoder.flush(), "\x1b");
});

test("строка с \\ или меткой переноса продолжается следующей", () => {
  assert.equal(continuedLine("первая\\"), "первая");
  assert.equal(continuedLine(`первая${SOFT_BREAK}`), "первая");
  assert.equal(continuedLine("последняя"), null);
});

test("readline получает вставку по одному символу: иначе он не считает ряды экрана", async () => {
  const stdin = Object.assign(new PassThrough(), { setRawMode: () => true });
  const stdout = new PassThrough();
  const { input, restore } = createKeyboardInput(
    stdin as unknown as Parameters<typeof createKeyboardInput>[0],
    stdout as unknown as NodeJS.WriteStream,
  );
  const received: string[] = [];
  input.on("data", (chunk: string) => received.push(chunk));
  stdin.end("\x1b[200~шар\rик\x1b[201~");
  await once(input, "end");
  restore();
  assert.deepEqual(received, ["ш", "а", "р", SOFT_BREAK, "\r", "и", "к"]);
});
