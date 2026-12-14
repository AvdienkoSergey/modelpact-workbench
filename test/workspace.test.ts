/**
 * Тесты путей: не выйти из папки, пути из Ghostty, вложения.
 *
 * Зачем: если сломается, можно прочитать файл вне мастерской, или перетащенный файл не приложится.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { expandPath, findPaths, splitWords } from "../src/chat/attachments.js";
import { plainText } from "../src/chat/workbench.js";
import { resolveWithin, slugify } from "../src/tools/workspace.js";

test("resolveWithin does not let you out of the folder", () => {
  assert.equal(
    resolveWithin("/root/projects", "led/README.md"),
    "/root/projects/led/README.md",
  );
  assert.throws(() => resolveWithin("/root/projects", "../secret"));
  assert.throws(() => resolveWithin("/root/projects", "/etc/passwd"));
  assert.throws(() => resolveWithin("/root/projects", ""));
});

test("slugify", () => {
  assert.equal(slugify("Мигалка на 555!"), "migalka-na-555");
  assert.equal(slugify("ESP32 Weather"), "esp32-weather");
  assert.equal(slugify("!!!"), "project");
});

test("splitWords reads paths from Ghostty", () => {
  assert.deepEqual(splitWords("что это /Users/me/My\\ Shot.png ?"), [
    "что",
    "это",
    "/Users/me/My Shot.png",
    "?",
  ]);
  assert.deepEqual(splitWords(`'/tmp/a b.pdf' "x y"`), ["/tmp/a b.pdf", "x y"]);
});

test("findPaths finds existing files and keeps the question", () => {
  const self = new URL(import.meta.url).pathname;
  const found = findPaths(`объясни ${self} пожалуйста`);
  assert.deepEqual(found.paths, [self]);
  assert.equal(found.text, "объясни пожалуйста");
  assert.deepEqual(findPaths("делитель 5/3.3 вольта").paths, []);
  assert.deepEqual(findPaths("/nonexistent/file.png").paths, []);
});

test("plainText removes service inserts", () => {
  const raw =
    'Вопрос\n\n<вложение файл="a.pdf">\nмного текста\n</вложение>\n\n<библиотека>\n[1] ...\n</библиотека>';
  assert.equal(plainText(raw), "Вопрос\n[вложение: a.pdf]");
});

test("Windows paths: backslashes stay, quotes join words, C:\\ is found", () => {
  assert.deepEqual(
    splitWords(`что это "C:\\Users\\me\\My Shot.png" ?`, false),
    ["что", "это", "C:\\Users\\me\\My Shot.png", "?"],
  );
  assert.deepEqual(splitWords("C:\\lab\\a.pdf", false), ["C:\\lab\\a.pdf"]);
  const files = new Set(["C:\\Users\\me\\My Shot.png"]);
  const place = {
    os: "windows" as const,
    isFile: (path: string) => files.has(path),
  };
  assert.deepEqual(findPaths(`что это "C:\\Users\\me\\My Shot.png" ?`, place), {
    text: "что это ?",
    paths: ["C:\\Users\\me\\My Shot.png"],
  });
  assert.deepEqual(findPaths("делитель 5/3.3 вольта", place).paths, []);
});

test("expandPath reads file:// URLs with spaces", () => {
  assert.equal(expandPath("file:///tmp/My%20Shot.png"), "/tmp/My Shot.png");
});
