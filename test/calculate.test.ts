/**
 * Тесты калькулятора выражений (src/math) и инструмента calculate.
 *
 * Зачем: им считают модель, сверка счёта и слои. Если сломается степень десяти или порядок
 * действий, проверка начнёт «исправлять» верные ответы.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateExpression, formatNumber } from "../src/math/expression.js";
import { parseUnit } from "../src/math/units.js";
import { quantities } from "../src/chat/check.js";
import { calculateTool, isCalculated } from "../src/tools/calculate.js";

const valueOf = (text: string): number => {
  const result = evaluateExpression(text);
  assert.ok(result.kind === "value", text);
  return result.value;
};

const isAbout = (actual: number, expected: number): void =>
  assert.ok(
    Math.abs(actual - expected) <= Math.abs(expected) * 1e-3,
    `${actual} ≠ ${expected}`,
  );

test("an expression is counted with the usual order of operations", () => {
  assert.equal(valueOf("2+3*4"), 14);
  assert.equal(valueOf("-2^2"), -4);
  assert.equal(valueOf("2^3^2"), 512);
  assert.equal(valueOf("12/2/3"), 2);
  assert.equal(valueOf("10 700 / 2"), 5350);
  assert.equal(valueOf("√(16+9)"), 5);
  isAbout(valueOf("sin(30°)"), 0.5);
  isAbout(valueOf("9·10⁹ · (10^-8)^2 / 0,1^2"), 9e-5);
  isAbout(valueOf("1.6e-19 * 2"), 3.2e-19);
  isAbout(valueOf("deg(arctg(9*10^9*(10^-8)^2/0,1^2/(0,0001*9,81)))"), 5.242);
});

test("what is not a number says why instead of guessing", () => {
  for (const text of ["", "2 +", "(2+3", "2 3", "2π", "sin 30", "5 · R", "1/0"])
    assert.equal(evaluateExpression(text).kind, "invalid", text);
  // Имена из Object.prototype — не функции.
  assert.equal(evaluateExpression("constructor(2)").kind, "invalid");
});

test("small and large numbers are written as powers of ten", () => {
  assert.equal(formatNumber(9e-5), "9·10^-5");
  assert.equal(formatNumber(2.25e18), "2.25·10^18");
  assert.equal(formatNumber(47), "47");
  assert.equal(formatNumber(12345.6), "12345.6");
  assert.equal(formatNumber(0), "0");
});

test("calculate returns the number with its unit, and the answer check can read it", async () => {
  const signal = new AbortController().signal;
  const result = await calculateTool.run(
    { expression: "9/300000", unit: "А" },
    signal,
  );
  assert.equal(result, "9/300000 = 3·10^-5 А");
  assert.ok(isCalculated({ name: "calculate", result }));
  const rules = {
    units: [["А", "A", 1]],
    argUnit: () => undefined,
    definitions: () => [],
    known: [],
    unsummable: [],
  } as const;
  const [read, ...rest] = quantities(result, rules);
  isAbout(read!.value, 3e-5);
  assert.deepEqual(rest, []);
  const [latex] = quantities(String.raw`$3 \cdot 10^{-5}$ А`, rules);
  isAbout(latex!.value, 3e-5);
  assert.throws(() => calculateTool.run({ expression: "U/R" }, signal));
});

test("a divisor written as a power of ten has two readings, and the tool asks for parentheses", () => {
  const result = evaluateExpression("6*10^3 / 2*10^2");
  assert.ok(result.kind === "ambiguous");
  const [byOrder, whole] = result.readings;
  isAbout(byOrder.value, 300_000);
  isAbout(whole.value, 30);
  const signal = new AbortController().signal;
  assert.throws(
    () => calculateTool.run({ expression: "6*10^3 / 2*10^-2" }, signal),
    /двояко.*скобки/,
  );
  // Здесь чтение одно.
  isAbout(valueOf("6*10^3 / (2*10^2)"), 30);
  isAbout(valueOf("6*10^3 / 2e2"), 30);
  isAbout(valueOf("10^3 / 10^2"), 10);
  isAbout(valueOf("1/2*4*3^2"), 18);
});

test("an angle comes out in the unit it was asked in, not in radians labelled as degrees", async () => {
  const signal = new AbortController().signal;
  const angles: readonly (readonly [string, string, string])[] = [
    ["arctg(1)", "°", "45 °"],
    ["2*arcsin(0.5)", "градусов", "60 градусов"],
    ["2*30°", "°", "60 °"],
    ["180° - arctg(1)", "°", "135 °"],
    // Переведено самим выражением: второй раз переводить нельзя.
    ["deg(arctg(1))", "°", "45 °"],
    ["arctg(1)*180/pi", "°", "45 °"],
    ["arctg(1)*(180/pi)", "°", "45 °"],
    ["180 - 40 - 60", "°", "80 °"],
    ["arctg(1)", "рад", "0.7854 рад"],
  ];
  for (const [expression, unit, expected] of angles) {
    const result = await calculateTool.run({ expression, unit }, signal);
    assert.equal(result, `${expression} = ${expected}`);
  }
  assert.throws(
    () => calculateTool.run({ expression: "90 - arctg(1)", unit: "°" }, signal),
    /90°/,
  );
});

test("a unit is its base and prefix; a word is not a unit", () => {
  assert.deepEqual(parseUnit("мА"), { kind: "known", base: "A", factor: 1e-3 });
  assert.deepEqual(parseUnit("м"), { kind: "known", base: "m", factor: 1 });
  assert.deepEqual(parseUnit("kΩ"), { kind: "known", base: "Ω", factor: 1e3 });
  assert.deepEqual(parseUnit("раз"), { kind: "none" });
  assert.deepEqual(parseUnit("электронов"), { kind: "unknown" });
});
