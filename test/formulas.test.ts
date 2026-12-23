/**
 * Тесты сверки формул (src/chat/formulas.ts) на задачах из разных предметов.
 *
 * Зачем: если сломается, либо снова пройдёт неверная формула с удачно совпавшим числом, либо
 * верное решение, записанное другими словами, пойдёт на переделку. Предметы разные нарочно:
 * проверка не должна знать ни одной задачи.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseReading,
  reviewFormulas,
  type FormulaReview,
} from "../src/chat/formulas.js";
import { parseSolution } from "../src/chat/solution.js";

type Given = readonly [symbol: string, value: string, unit: string];
type Origin = "условие" | "постоянная" | "следует_из_других";

interface Task {
  readonly given: readonly Given[];
  readonly origin?: Origin;
  readonly right: string;
  readonly unit: string;
}

interface Own {
  readonly expression: string;
  readonly stated?: string;
  readonly quote?: string;
  readonly approximation?: string;
  readonly answer?: string;
}

const LINE = "x = формула решения";

/** Сверка одной формулы ответа с верной. */
function review(task: Task, own: Own): FormulaReview {
  const origin = task.origin ?? "условие";
  const parsed = parseSolution(
    JSON.stringify({
      solvable: "да",
      method: "",
      given: task.given.map(([symbol, expression, unit]) => ({
        symbol,
        name: symbol,
        expression,
        unit,
        origin,
      })),
      steps: [],
      answers: [
        { symbol: "x", name: "ответ", expression: task.right, unit: task.unit },
      ],
    }),
  );
  assert.ok(parsed.kind === "solved");
  const reading = parseReading(
    JSON.stringify({
      formulas: [
        {
          symbol: "x",
          name: "ответ",
          quote: own.quote ?? LINE,
          expression: own.expression,
          unit: task.unit,
          stated: own.stated ?? "",
          asked: "x",
        },
      ],
      approximation: own.approximation ?? "",
    }),
  );
  assert.ok(reading !== null);
  const answer = own.answer ?? `${LINE} ${own.stated ?? ""}`;
  return reviewFormulas(reading, parsed.solution, answer);
}

const SERIES: Task = {
  given: [
    ["R1", "2", "Ом"],
    ["R2", "2.02", "Ом"],
  ],
  right: "R1 + R2",
  unit: "Ом",
};
const DEPOSIT: Task = {
  given: [
    ["S", "1000", ""],
    ["p", "0.01", ""],
    ["n", "3", ""],
  ],
  right: "S*(1+p)^n",
  unit: "",
};
const PROJECTION: Task = {
  given: [
    ["P", "10", "Н"],
    ["b", "45.5", "°"],
  ],
  right: "P*sin(b)",
  unit: "Н",
};
const FALL: Task = {
  given: [
    ["h", "2", "м"],
    ["g", "9.81", "м/с²"],
  ],
  right: "sqrt(2*h/g)",
  unit: "с",
};
const DILUTION: Task = {
  given: [
    ["c", "2", ""],
    ["V", "0.5", ""],
    ["W", "1", ""],
  ],
  right: "c*V/W",
  unit: "",
};

test("a wrong formula is found even when its number fits the task's data", () => {
  const wrong: readonly (readonly [Task, string])[] = [
    [SERIES, "R1 * R2"],
    [DEPOSIT, "S*(1+p*n)"],
    [PROJECTION, "P*cos(b)"],
    [FALL, "h/sqrt(g)"],
    [DILUTION, "c*V*W"],
  ];
  for (const [task, expression] of wrong) {
    const result = review(task, { expression });
    assert.ok(result.kind === "different", expression);
    const [issue] = result.issues;
    assert.ok(issue.kind === "wrong-formula" && issue.condition !== null);
  }
});

test("the same formula written another way is the same", () => {
  const same: readonly (readonly [Task, string])[] = [
    [SERIES, "R2 + R1"],
    [DEPOSIT, "S*exp(n*ln(1+p))"],
    [PROJECTION, "P*sqrt(1 - cos(b)^2)"],
    [FALL, "(2*h/g)^0.5"],
    [DILUTION, "c/(W/V)"],
  ];
  for (const [task, expression] of same)
    assert.deepEqual(review(task, { expression }), { kind: "same" });
});

test("equal quantities may share one letter, and a number instead of a letter proves nothing", () => {
  const charges: Task = {
    given: [
      ["q1", "3", ""],
      ["q2", "3", ""],
      ["d", "5", ""],
    ],
    right: "q1*q2/d^2",
    unit: "",
  };
  assert.equal(review(charges, { expression: "q1^2/d^2" }).kind, "same");
  assert.equal(review(charges, { expression: "9/d^2" }).kind, "same");
  assert.equal(review(charges, { expression: "q1^2/5^2" }).kind, "same");
});

test("a quantity the answer forgot is found even when it equals one", () => {
  const forgotten = review(DILUTION, { expression: "c*V" });
  assert.equal(forgotten.kind, "different");
});

test("a result must follow from the answer's own formula", () => {
  const result = review(FALL, {
    expression: "sqrt(2*h/g)",
    stated: "0,46 с",
  });
  assert.ok(result.kind === "different");
  assert.equal(result.issues[0].kind, "wrong-count");
  const right = review(FALL, { expression: "sqrt(2*h/g)", stated: "0,64 с" });
  assert.equal(right.kind, "same");
});

test("an approximation the answer owns up to is not an error; an invented one is", () => {
  const phrase = "проценты на проценты не учитываем, срок мал";
  const own = { expression: "S*(1+p*n)", approximation: phrase };
  const admitted = review(DEPOSIT, { ...own, answer: `${LINE}; ${phrase}` });
  assert.equal(admitted.kind, "approximate");
  assert.equal(review(DEPOSIT, own).kind, "different");
});

test("what cannot be read is not called an error", () => {
  const kinds = [
    review(SERIES, { expression: "R1 * R2", quote: "такой строки нет" }),
    review(SERIES, { expression: "R1 + Z" }),
    review({ ...SERIES, origin: "следует_из_других" }, { expression: "R1*R2" }),
    review({ ...SERIES, origin: "постоянная" }, { expression: "R1 + R2" }),
  ].map((r) => r.kind);
  assert.deepEqual(kinds, ["unread", "unread", "unread", "unread"]);
  assert.equal(parseReading("не JSON"), null);
});
