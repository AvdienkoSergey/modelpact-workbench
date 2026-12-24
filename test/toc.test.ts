/**
 * Тесты оглавлений: разбор печатного оглавления, страницы PDF и id из заголовка.
 *
 * Зачем: если сломается, программа курса и модель сошлются не на те страницы.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { slug } from "../src/kb/slug.js";
import { mapPrinted, parsePrintedToc } from "../src/kb/toc.js";

test("text table of contents: sections in brackets on the next line and titles with a number at the end", () => {
  const purcell = parsePrintedToc(
    "Глава 4. Электрические токи 122\n4.1. Перенос заряда и плотность тока (122). 4.2. Стационарные токи\n(124). 4.3. Проводимость и закон Ома (126). 4.4.\nМеханизм проводимости (129). Задачи (152).\nГлава 5. Поля движущихся зарядов 156",
  );
  assert.deepEqual(
    purcell.map((e) => [e.level, e.printed, e.title]),
    [
      [1, 122, "Глава 4. Электрические токи"],
      [2, 122, "4.1. Перенос заряда и плотность тока"],
      [2, 124, "4.2. Стационарные токи"],
      [2, 126, "4.3. Проводимость и закон Ома"],
      [2, 129, "4.4. Механизм проводимости"],
      [1, 156, "Глава 5. Поля движущихся зарядов"],
    ],
  );
  const revich = parsePrintedToc(
    "ЧАСТЬ I. ОСНОВЫ ОСНОВ 25\nГлава 2. Джентльменский набор\nОборудуем домашнюю лабораторию 37\nМультиметр 38\nКалибровка 12",
  );
  assert.deepEqual(
    revich.map((e) => [e.level, e.printed, e.title]),
    [
      [0, 25, "ЧАСТЬ I. ОСНОВЫ ОСНОВ"],
      [1, 37, "Глава 2. Джентльменский набор Оборудуем домашнюю лабораторию"],
      [2, 38, "Мультиметр"],
      // «Калибровка 12» после 38 — не оглавление (это указатель), отбрасывается.
    ],
  );
});

test("printed pages → PDF: the shift comes from titles in the text, a single match does not break it", () => {
  const pages = Array.from({ length: 60 }, () => "текст страницы");
  const entries = [
    { title: "Электрические токи и цепи", level: 1, printed: 10 },
    { title: "Магнитное поле прямого провода", level: 2, printed: 20 },
    { title: "Электромагнитная индукция в контуре", level: 2, printed: 30 },
    { title: "Переменный ток в катушке", level: 2, printed: 40 },
  ];
  for (const e of entries)
    pages[e.printed + 5 - 1] = `Глава\n${e.title}\nтекст`;
  pages[42 - 1] = "см. Переменный ток в катушке"; // упоминание на другой странице
  const result = mapPrinted(entries, pages);
  assert.equal(result.kind, "mapped");
  assert.deepEqual(
    result.mapped.map((e) => e.from),
    [15, 25, 35, 45],
  );
  assert.match(result.note, /сдвиг \+5/);
});

test("an id from a title is stable and Latin", () => {
  assert.equal(slug("Магнитное поле тока"), "magnitnoe-pole-toka");
});
