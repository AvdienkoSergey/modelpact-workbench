/**
 * Тесты отбора фрагментов до ответа (CRAG): какие находки остаются, когда поиск идёт дальше и что
 * бывает без ответа модели.
 *
 * Зачем: если сломается, страница о соседнем предмете снова попадёт в ход (0,22–1,0 мкФ у
 * стабилизатора под вопросом о развязке), или, хуже, отбор выкинет годные фрагменты, когда модель
 * просто не ответила.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildGradePrompt,
  describeGradedSearch,
  parseGrade,
  searchGraded,
  type Grade,
} from "../src/chat/grade.js";
import type { Hit } from "../src/kb/store.js";

const hit = (page: number, text: string): Hit => ({
  path: "library/revich.pdf",
  page,
  text,
  score: 0.7,
});

const REGULATOR = hit(
  210,
  "На входе и выходе стабилизатора 7805 — 0,22-1,0 мкФ.",
);
const DECOUPLING = hit(
  178,
  "Развязывающие конденсаторы у выводов питания: 0,1 мкФ.",
);
const TIMER = hit(90, "Таймер 555: период задают резистор и конденсатор.");

/** Модель, что считает годным только фрагмент о развязке; `silent` — не отвечает по схеме. */
const gradeDecoupling =
  (silent: readonly Hit[] = []) =>
  (h: Hit): Promise<Grade | null> => {
    if (silent.includes(h)) return Promise.resolve(null);
    return Promise.resolve(h === DECOUPLING ? "fits" : "unfit");
  };

test("the checker sees the question and the fragment, and answers only in its own form", () => {
  const prompt = buildGradePrompt(
    "Какой развязывающий конденсатор?",
    REGULATOR,
  );
  assert.match(prompt, /Вопрос человека: Какой развязывающий конденсатор\?/);
  assert.match(prompt, /стабилизатора 7805/);
  assert.equal(parseGrade('{"годится":"да"}'), "fits");
  assert.equal(parseGrade('{"годится":"нет"}'), "unfit");
  assert.equal(parseGrade('{"годится":"отчасти"}'), "partly");
  assert.equal(parseGrade("да"), null);
});

test("a fragment about something else is dropped, a fitting one stays", async () => {
  const result = await searchGraded(2, {
    search: () => Promise.resolve([REGULATOR, DECOUPLING]),
    grade: gradeDecoupling(),
  });
  assert.deepEqual(result.kept, [DECOUPLING]);
  assert.deepEqual(result.droppedHits, [REGULATOR]);
  assert.deepEqual(
    { graded: result.graded, dropped: result.dropped, retried: result.retried },
    { graded: 2, dropped: 1, retried: false },
  );
  assert.equal(
    describeGradedSearch(result),
    "отбор фрагментов: не по вопросу 1 из 2",
  );
});

test("when every first hit is unfit, the search goes further and grades only new hits", async () => {
  const asked: number[] = [];
  const graded: Hit[] = [];
  const result = await searchGraded(1, {
    search: (topK) => {
      asked.push(topK);
      return Promise.resolve(
        topK === 1 ? [REGULATOR] : [REGULATOR, TIMER, DECOUPLING],
      );
    },
    grade: (h) => {
      graded.push(h);
      return gradeDecoupling()(h);
    },
  });
  assert.deepEqual(asked, [1, 3]);
  assert.deepEqual(graded, [REGULATOR, TIMER, DECOUPLING]);
  assert.deepEqual(result.kept, [DECOUPLING]);
  assert.equal(result.retried, true);
  assert.equal(result.dropped, 2);
});

test("'partly' stays: a fragment on a close topic is not dropped", async () => {
  const result = await searchGraded(2, {
    search: () => Promise.resolve([REGULATOR, TIMER]),
    grade: (h) => Promise.resolve(h === TIMER ? "partly" : "unfit"),
  });
  assert.deepEqual(result.kept, [TIMER]);
  assert.equal(result.retried, false);
});

test("silence is not a verdict: a hit the model did not grade stays", async () => {
  const result = await searchGraded(2, {
    search: () => Promise.resolve([REGULATOR, TIMER]),
    grade: gradeDecoupling([REGULATOR, TIMER]),
  });
  assert.deepEqual(result.kept, [REGULATOR, TIMER]);
  assert.equal(describeGradedSearch(result), null);
});

test("nothing fits even after the second search: the turn goes without fragments", async () => {
  const result = await searchGraded(1, {
    search: (topK) =>
      Promise.resolve(topK === 1 ? [REGULATOR] : [REGULATOR, TIMER]),
    grade: gradeDecoupling(),
  });
  assert.deepEqual(result.kept, []);
  assert.equal(result.retried, true);
});
