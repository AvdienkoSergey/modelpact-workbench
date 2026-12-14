/**
 * Тесты того, как код проверяет правки графа знаний от облачной модели (src/core/kb/graph-review.ts).
 *
 * Зачем: если сломается, в граф попадут выдуманные источники или циклы.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyGraphEdits,
  parseTocId,
  reviewPrompt,
} from "../src/kb/graph-review.js";
import type { Graph } from "../src/kb/graph.js";
import type { BookToc } from "../src/kb/toc.js";

const TOCS: BookToc[] = [
  {
    id: "landsberg",
    file: "library/landsberg.pdf",
    title: "Ландсберг",
    pages: 530,
    source: "outline",
    entries: [
      { title: "II - Электрическое поле", level: 1, from: 40, to: 106 },
      {
        title: "XII - Магнитные поля электрических токов",
        level: 1,
        from: 323,
        to: 334,
      },
    ],
  },
  {
    id: "purcell",
    file: "library/purcell.pdf",
    title: "Парселл",
    pages: 444,
    source: "text",
    note: "",
    entries: [
      {
        title: "6.9. Электрическая проводимость в магнитном поле. Эффект Холла",
        level: 2,
        from: 227,
        to: 232,
      },
    ],
  },
];
const GRAPH: Graph = {
  concepts: [
    {
      id: "tok",
      title: "ток",
      summary: "",
      requires: [],
      sources: [],
      topics: ["реле"],
    },
    {
      id: "pole",
      title: "магнитное поле тока",
      summary: "",
      requires: ["tok"],
      topics: ["реле"],
      sources: [
        {
          book: "purcell",
          section:
            "6.9. Электрическая проводимость в магнитном поле. Эффект Холла",
          from: 227,
          to: 232,
          role: "закрепление",
        },
      ],
    },
  ],
};

test("table of contents section numbers for the checker", () => {
  assert.equal(
    parseTocId("landsberg#1", TOCS)?.toc.entries[1]?.title,
    "XII - Магнитные поля электрических токов",
  );
  assert.equal(parseTocId("landsberg#9", TOCS), null);
  assert.equal(parseTocId("platt#0", TOCS), null);
  const prompt = reviewPrompt(GRAPH, TOCS);
  assert.match(
    prompt,
    /purcell#0 закрепление: «6\.9\. Электрическая проводимость/,
  );
  assert.match(
    prompt,
    /landsberg#1 XII - Магнитные поля электрических токов — стр\. 323–334/,
  );
});

test("edits: sources only from the table of contents, a role per book, cycles and made-up items are rejected", () => {
  const { graph, applied, rejected } = applyGraphEdits(
    GRAPH,
    [
      {
        op: "remove_source",
        concept: "pole",
        toc: "purcell#0",
        reason: "эффект Холла — не про поле тока",
      },
      {
        op: "add_source",
        concept: "магнитное поле тока",
        toc: "landsberg#1",
        reason: "главная глава",
      },
      {
        op: "add_source",
        concept: "pole",
        toc: "landsberg#77",
        reason: "выдумка",
      },
      {
        op: "set_requires",
        concept: "tok",
        requires: ["pole"],
        reason: "цикл",
      },
      {
        op: "add_concept",
        concept: "напряжение",
        summary: "разность потенциалов",
        requires: ["tok"],
        reason: "ступенька",
      },
      {
        op: "add_source",
        concept: "напряжение",
        toc: "landsberg#0",
        reason: "потенциал",
      },
      {
        op: "set_requires",
        concept: "pole",
        requires: ["tok", "напряжение"],
        reason: "уточнение",
      },
      { op: "set_summary", concept: "нет-такого", summary: "x", reason: "?" },
    ],
    TOCS,
    "реле",
  );
  assert.equal(applied.length, 5);
  assert.deepEqual(
    rejected.map((r) => r.why.split(":")[0]),
    [
      "раздела «landsberg#77» нет в оглавлениях",
      "цикл",
      "нет понятия «нет-такого»",
    ],
  );
  const pole = graph.concepts.find((c) => c.id === "pole")!;
  assert.deepEqual(
    pole.sources.map((s) => [s.book, s.from, s.to, s.role]),
    [["landsberg", 323, 334, "теория"]],
  );
  assert.deepEqual(pole.requires, ["tok", "napryazhenie"]);
  assert.deepEqual(
    graph.concepts
      .find((c) => c.id === "napryazhenie")!
      .sources.map((s) => s.from),
    [40],
  );
});
