/** Страницы к уроку: запись, вырезка из книги, перенос строк на экране. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PDFDocument } from "pdf-lib";

import { NO_LIBRARY, type SubjectLibrary } from "../src/kb/catalog.js";
import { formatBookCommand, parseReading } from "../src/course/reading.js";
import { extractReading } from "../src/course/books.js";
import { wrapText } from "../src/course/screen.js";

const LIBRARY: SubjectLibrary = {
  ...NO_LIBRARY,
  books: [
    { id: "rogov", title: "Рогов, «PostgreSQL изнутри»", role: "теория" },
    { id: "novikov", title: "Новиков, «Основы»", role: "теория" },
  ],
};

test("parseReading: the record of a lesson and the words of a person", () => {
  assert.deepEqual(parseReading("Рогов, стр. 212–234, 524"), {
    book: "Рогов",
    ranges: [
      { first: 212, last: 234 },
      { first: 524, last: 524 },
    ],
  });
  assert.deepEqual(parseReading("моргунов-2 20-28"), {
    book: "моргунов-2",
    ranges: [{ first: 20, last: 28 }],
  });
  for (const text of ["", "1", "рогов", "рогов 9-5", "рогов 0"])
    assert.equal(parseReading(text), null, text);
});

test("formatBookCommand: a record of a lesson becomes a command /book understands", () => {
  for (const record of ["Рогов, стр. 212–234, 524", "Платт, стр. 81"]) {
    const typed = formatBookCommand(record).replace("/book ", "");
    assert.deepEqual(parseReading(typed)?.ranges, parseReading(record)?.ranges);
  }
});

test("extractReading: only the pages asked for", async () => {
  const dir = await mkdtemp(join(tmpdir(), "books-"));
  const book = await PDFDocument.create();
  for (let page = 1; page <= 10; page++) book.addPage([100 + page, 200]);
  await writeFile(join(dir, "rogov-book.pdf"), await book.save());
  const folders = { libraryDir: dir, extractsDir: join(dir, "reading") };

  const file = await extractReading(LIBRARY, folders, {
    book: "Рогов",
    ranges: [
      { first: 3, last: 4 },
      { first: 9, last: 9 },
    ],
  });
  const extract = await PDFDocument.load(await readFile(file));
  assert.deepEqual(
    extract.getPages().map((page) => page.getWidth()),
    [103, 104, 109],
  );

  await assert.rejects(
    extractReading(LIBRARY, folders, {
      book: "рогов",
      ranges: [{ first: 9, last: 11 }],
    }),
    /в книге 10 страниц/,
  );
  await assert.rejects(
    extractReading(LIBRARY, folders, {
      book: "Новиков",
      ranges: [{ first: 1, last: 1 }],
    }),
    /нет в library.*wb add/,
  );
  await assert.rejects(
    extractReading(LIBRARY, folders, {
      book: "Кнут",
      ranges: [{ first: 1, last: 1 }],
    }),
    /есть: рогов, новиков/,
  );
});

test("wrapText: whole words, the same indent, code as it is", () => {
  const code = "    SELECT long_column_name FROM some_table;";
  assert.deepEqual(wrapText(`раз два три\n\n  1. раз два\n${code}`, 8), [
    "раз два",
    "три",
    "",
    "  1. раз",
    "  два",
    code,
  ]);
});
