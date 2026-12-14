/**
 * Тесты графа знаний: оглавления, страницы PDF, уровни, циклы и планы уроков.
 *
 * Зачем: если сломается, план сошлётся не на те страницы или будет учить не в том порядке.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { mapPrinted, parsePrintedToc, type BookToc } from "../src/kb/toc.js";
import {
  breakCycles,
  checkSource,
  findConcepts,
  lessonPlan,
  levels,
  pathTo,
  slug,
  upsert,
  type Concept,
  type Graph,
} from "../src/kb/graph.js";
import { orderByTopic, sameConcept } from "../src/kb/graph-build.js";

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

const TOCS: BookToc[] = [
  {
    id: "landsberg",
    file: "library/landsberg.pdf",
    title: "Ландсберг",
    pages: 530,
    source: "outline",
    entries: [
      {
        title: "XII - Магнитные поля электрических токов",
        level: 1,
        from: 323,
        to: 334,
      },
    ],
  },
  {
    id: "platt",
    file: "library/platt.pdf",
    title: "Платт",
    pages: 351,
    source: "outline",
    entries: [
      { title: "ЭКСПЕРИМЕНТ 7. Изучение реле", level: 2, from: 81, to: 85 },
    ],
  },
];
const node = (
  id: string,
  requires: string[] = [],
  extra: Partial<Concept> = {},
): Concept => ({
  id,
  title: id,
  summary: `про ${id}`,
  requires,
  sources: [],
  topics: ["реле"],
  ...extra,
});

test("source: only a table of contents section and the pages inside it", () => {
  assert.equal(
    checkSource(
      {
        book: "platt",
        section: "ЭКСПЕРИМЕНТ 7. Изучение реле",
        from: 81,
        to: 85,
        role: "практика",
      },
      TOCS,
    ),
    null,
  );
  assert.match(
    checkSource(
      {
        book: "platt",
        section: "ЭКСПЕРИМЕНТ 7. Изучение реле",
        from: 81,
        to: 99,
        role: "практика",
      },
      TOCS,
    )!,
    /вне раздела \(81–85\)/,
  );
  assert.match(
    checkSource(
      {
        book: "platt",
        section: "Эксперимент 99",
        from: 1,
        to: 2,
        role: "практика",
      },
      TOCS,
    )!,
    /нет раздела/,
  );
  assert.match(
    checkSource(
      { book: "horowitz", section: "x", from: 1, to: 2, role: "теория" },
      TOCS,
    )!,
    /нет книги/,
  );
});

test("levels from simple to hard, cycles are found and broken", () => {
  const graph: Graph = {
    concepts: [
      node("tok"),
      node("pole", ["tok"]),
      node("rele", ["pole"]),
      node("summator", ["rele", "tok"]),
    ],
  };
  const { level, errors } = levels(graph);
  assert.deepEqual([...level.entries()].sort(), [
    ["pole", 2],
    ["rele", 3],
    ["summator", 4],
    ["tok", 1],
  ]);
  assert.deepEqual(errors, []);
  const cyclic: Graph = { concepts: [node("a", ["b"]), node("b", ["a"])] };
  assert.ok(levels(cyclic).errors.some((e) => e.startsWith("цикл")));
  const fixed = breakCycles(cyclic);
  assert.equal(fixed.removed.length, 1);
  assert.deepEqual(levels(fixed.graph).errors, []);
});

test("path to a goal and lesson plan: only what is needed, in order, with sources and a lab", () => {
  let graph: Graph = {
    concepts: [
      node("tok"),
      node("pole", ["tok"]),
      node("rele", ["pole"]),
      node("lishnee"),
    ],
  };
  graph = upsert(
    graph,
    node("rele", [], {
      sources: [
        {
          book: "platt",
          section: "ЭКСПЕРИМЕНТ 7. Изучение реле",
          from: 81,
          to: 85,
          role: "практика",
        },
      ],
      lab: {
        goal: "услышать щелчок",
        parts: ["реле 5 В"],
        steps: ["подать 5 В"],
        measure: ["сопротивление катушки"],
        safety: "до 12 В",
      },
    }),
  );
  assert.deepEqual(
    pathTo(graph, findConcepts(graph, "rele")).map((c) => c.id),
    ["tok", "pole", "rele"],
  );
  const plan = lessonPlan(graph, TOCS, "rele");
  assert.match(plan, /## Урок 1\. tok[\s\S]*## Урок 3\. rele/);
  assert.match(
    plan,
    /- практика: Платт — «ЭКСПЕРИМЕНТ 7\. Изучение реле», стр\. 81–85/,
  );
  assert.match(plan, /\*\*Лабораторная:\*\* услышать щелчок/);
  assert.doesNotMatch(plan, /lishnee/);
  assert.match(lessonPlan(graph, TOCS, "квантовый компьютер"), /нет понятий/);
});

test("a concept id is stable; steps the user listed keep the user's order", () => {
  assert.equal(slug("Магнитное поле тока"), "magnitnoe-pole-toka");
  const concepts = [
    "ток",
    "реле",
    "светодиод",
    "логический элемент И",
    "логический элемент ИЛИ",
    "повторитель",
    "инвертор",
    "двоичный сумматор",
  ].map((title) => ({ title }));
  const ordered = orderByTopic(
    concepts,
    "реле: повторитель, инвертор, И, ИЛИ, двоичный сумматор на реле со светодиодами",
  ).map((c) => c.title);
  assert.deepEqual(ordered, [
    "ток",
    "реле",
    "светодиод",
    "повторитель",
    "инвертор",
    "логический элемент И",
    "логический элемент ИЛИ",
    "двоичный сумматор",
  ]);
});

test("one concept in different topics is one node: a more exact name matches the known one, a similar one does not", () => {
  const known = [
    "закон Ома",
    "логический элемент И",
    "логический элемент ИЛИ",
    "реле",
    "двоичный сумматор",
  ];
  assert.equal(sameConcept("Закон Ома", known), "закон Ома");
  assert.equal(sameConcept("закон Ома для участка цепи", known), "закон Ома");
  assert.equal(
    sameConcept("двоичный сумматор на реле", known),
    "двоичный сумматор",
  );
  assert.equal(
    sameConcept("логический элемент ИЛИ", known),
    "логический элемент ИЛИ",
  );
  assert.equal(sameConcept("логический элемент НЕ", known), undefined);
  assert.equal(sameConcept("электромагнитное реле", known), undefined);
  assert.equal(sameConcept("полусумматор", known), undefined);
});
