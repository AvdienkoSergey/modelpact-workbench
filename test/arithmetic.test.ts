/**
 * Тесты сверки счёта (src/chat/arithmetic.ts).
 *
 * Зачем: если сломается, ошибка в тысячу раз снова пройдёт без замечаний — или верный ответ
 * получит ложное, и модель его испортит. Поэтому верных равенств здесь больше, чем неверных.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  describeArithmeticError,
  findArithmeticErrors,
  readStatedNumbers,
} from "../src/chat/arithmetic.js";
import { findReviewReasons } from "../src/chat/auto-review.js";
import { checkAnswer, NO_QUANTITIES } from "../src/chat/check.js";
import { PENDULUM_ANSWER } from "./fake-ollama.js";

const errorsIn = (answer: string, question?: string): string[] =>
  findArithmeticErrors(answer, question).map(describeArithmeticError);

test("the pendulum answer has exactly one wrong equality: a force 1000 times too big", () => {
  assert.deepEqual(errorsIn(PENDULUM_ANSWER), [
    "9 · 10^-7 / 0,01 = 9·10^-5, а не 0,09",
  ]);
});

test("a wrong power of ten in the middle of a chain is found", () => {
  // Ответ модели о пылинках (2026-12-16): отношение массы к заряду — 10^9, а не 10^6.
  const chain = String.raw`$n \ge \frac{1,635 \cdot 10^{-10}}{1,6 \cdot 10^{-19}} \cdot 8,6 \cdot 10^{-11} \approx 1021875 \cdot 8,6 \cdot 10^{-11}$`;
  assert.equal(errorsIn(chain).length, 1);
  assert.equal(errorsIn("Получаем 2·3 = 7.").length, 1);
  assert.equal(errorsIn("**5·7 = 34**").length, 1);
});

test("right equalities, roundings and units bring no remarks", () => {
  const right = [
    String.raw`$F = \frac{9 \cdot 10^{18}}{2^2} = 2.25 \cdot 10^{18}$ дин`,
    String.raw`$V = \frac{4}{3} \cdot 3,14 \cdot (25 \cdot 10^{-6})^3 \approx 6,54 \cdot 10^{-14} \text{ м}^3$`,
    "I = 5/220 = 22,7 мА",
    "I = 5/220 = 0,0227 А = 22,7 мА",
    "5 / 10 = 500 мкА",
    "arctg(0,092) = 5,3°",
    "1/3 = 0,33",
    "3/4 = 75%",
    "10^2 = 100 раз",
    "r = 10 см = 0,1 м",
    "10 · 0,1 = 1 (примерно)",
  ];
  for (const text of right) assert.deepEqual(errorsIn(text), [], text);
});

test("what the code cannot read for sure is skipped", () => {
  const unclear = [
    "x − 3·2 = 6",
    "k · 3 = 6",
    "R2 · 3 = 6",
    "5 В / 100 Ом = 50 мА",
    "2·3 = 6 · I",
    "2·30 = 1 минута",
    "5·3 ≠ 14",
    "```\n2·2 = 5\n```",
    "f = 1/(2πRC) = 3",
  ];
  for (const text of unclear) assert.deepEqual(errorsIn(text), [], text);
});

test("an equality quoted from the question is not the model's own", () => {
  const answer = "Неверно: 2·2 = 5, так не бывает.";
  assert.deepEqual(errorsIn(answer, "Правда, что 2·2 = 5?"), []);
  assert.equal(errorsIn(answer).length, 1);
});

test("numbers are read with powers, units and rounding, list markers are not", () => {
  const numbers = readStatedNumbers("1. Угол 5°\n2) Сила $9 \\cdot 10^{-5}$ Н");
  assert.deepEqual(
    numbers.map((n) => n.unit.kind === "known" && n.unit.base),
    ["°", "N"],
  );
  assert.equal(numbers[0]!.rounding, 0.5);
  assert.ok(Math.abs(numbers[1]!.value - 9e-5) < 1e-9);
});

test("a counting error is a finding without any subject units, and it calls the background review", () => {
  const facts = {
    question: "На какой угол отклонён маятник?",
    tools: [],
    fragments: [],
    attachments: [],
    context: [],
    rules: [],
    answer: PENDULUM_ANSWER,
  };
  const findings = checkAnswer(facts, NO_QUANTITIES);
  assert.deepEqual(
    findings.map((f) => f.kind),
    ["arithmetic"],
  );
  const rules = {
    words: [],
    numbers: false,
    objections: true,
    saveVerdicts: false,
  };
  assert.deepEqual(findReviewReasons(facts, findings, rules, NO_QUANTITIES), [
    "ошибка в счёте",
  ]);
});

test("an equality is wrong only if neither reading of the divisor agrees", () => {
  assert.deepEqual(findArithmeticErrors("6·10^3 / 2·10^2 = 30"), []);
  assert.deepEqual(findArithmeticErrors("6·10^3 / 2·10^2 = 300000"), []);
  assert.equal(findArithmeticErrors("6·10^3 / 2·10^2 = 3").length, 1);
  const latex = String.raw`$\frac{6 \cdot 10^{3}}{2 \cdot 10^{2}} = 30$`;
  assert.deepEqual(findArithmeticErrors(latex), []);
});
