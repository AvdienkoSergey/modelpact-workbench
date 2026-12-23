/**
 * Проверяет решение задачи на расчёт: слои решают её сами, числа считает код.
 *
 * Зачем: цикл уточнений (layers.ts) спрашивает о каждом числе отдельно и не видит неверного метода
 * и того, что ответа нет вовсе. Задача о маятнике (2026-12-23) кончилась словами «шарик отлетит»
 * вместо угла 5°, и ни один слой этого не заметил.
 *
 * Как: слой получает только условие, без ответа чата, — иначе он соглашается с готовым. Он пишет
 * не числа, а числовые выражения, их считает math/expression.ts: ошибиться в степени десяти не
 * может ни один слой. Дальше сравнивает код: есть ли в ответе чата величина, которую получил слой.
 *   - Есть — решение подтверждено, следующие слои не нужны.
 *   - Нет — спрашивается следующий слой; двое сошлись между собой — ответ чата неверен.
 * Модель чата себя не подтверждает и не опровергает: её спрашивают, только если больше некого.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import { describeLink, type CloudLink } from "../cloud.js";
import {
  evaluateExpression,
  formatNumber,
  FUNCTION_HELP,
} from "../math/expression.js";
import { parseUnit, type Unit } from "../math/units.js";
import type { Remark } from "../notes.js";
import { CALCULATE_TOOL, describeCalculation } from "../tools/calculate.js";
import {
  describeArithmeticError,
  findArithmeticErrors,
  readStatedNumbers,
  type StatedNumber,
} from "./arithmetic.js";
import type { RecomputeVerdict, ToolRun, TurnFacts } from "./check.js";
import type { AskLayer, LayerRequest, SkippedLayer } from "./layers.js";
import type { QuestionSignal } from "./signals.js";

/** Величина решения: формулу с числами дал слой, `value` посчитал код. */
export interface SolvedQuantity {
  readonly name: string;
  readonly expression: string;
  readonly unit: string;
  readonly value: number;
}

export interface Solution {
  /** Каким законом решено, одной-двумя фразами. */
  readonly method: string;
  readonly steps: readonly SolvedQuantity[];
  /** То, что спросили в задаче; хотя бы одна величина. */
  readonly answers: readonly [SolvedQuantity, ...SolvedQuantity[]];
}

/** Решение одного слоя. */
export interface LayerSolution {
  readonly layer: string;
  readonly solution: Solution;
}

/** Что слои сказали об ответе чата. */
export type SolutionVerdict =
  /** `independent: false` — сошлась сама модель чата: это слабее, и человек должен это видеть. */
  | {
      readonly kind: "confirmed";
      readonly by: LayerSolution;
      readonly independent: boolean;
    }
  /** Ответ чата не сошёлся с решением слоёв; `layers` — кто его получил. */
  | {
      readonly kind: "refuted";
      readonly layers: readonly string[];
      readonly solution: Solution;
    }
  /** Слои не сошлись между собой, или решала только сама модель чата. */
  | { readonly kind: "disputed"; readonly opinions: readonly LayerSolution[] }
  /** Слой прочитал условие и сказал, что считать тут нечего. */
  | { readonly kind: "not-a-task" }
  | { readonly kind: "unsolved" };

export interface SolutionCheck {
  readonly verdict: SolutionVerdict;
  readonly skipped: readonly SkippedLayer[];
}

/** Чисел в условии меньше — это не задача, а вопрос со справочным числом. */
const MIN_TASK_NUMBERS = 2;

/** Стоит ли решать вопрос заново: нужен расчёт, и в условии есть что подставить. */
export const isCalculationTask = (
  facts: TurnFacts,
  signals: readonly QuestionSignal[],
): boolean =>
  signals.includes("нужен_расчёт") &&
  readStatedNumbers([facts.question, ...facts.attachments].join("\n")).length >=
    MIN_TASK_NUMBERS;

// ── Запрос слою ────────────────────────────────────────────────────────────

const QUANTITY_SHAPE = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string" },
      expression: { type: "string" },
      unit: { type: "string" },
    },
    required: ["name", "expression", "unit"],
  },
};

const SOLUTION_SCHEMA: JsonSchema = (() => {
  const schema = jsonSchema({
    type: "object",
    properties: {
      solvable: { type: "string", enum: ["да", "нет"] },
      method: { type: "string" },
      steps: QUANTITY_SHAPE,
      answers: QUANTITY_SHAPE,
    },
    required: ["solvable", "method", "steps", "answers"],
  });
  if (schema === null) throw new Error("схема решения не собралась");
  return schema;
})();

const SOLVER_SYSTEM = [
  "Ты решаешь учебную задачу. Отвечай по-русски, строго по схеме.",
  "method — каким законом решаешь и почему, одной-двумя фразами. Выведи формулу из законов: нарисуй в уме силы и их направления, не бери похожую по памяти.",
  "steps — промежуточные величины по порядку, answers — то, что спросили в задаче, и только это.",
  "Сам ничего не вычисляй: в expression пиши выражение, где вместо букв и результатов прошлых шагов подставлены числа, — его посчитает программа. " +
    `Можно: числа, + - * / ^, скобки, ${FUNCTION_HELP}. Знак умножения пиши всегда.`,
  "unit — единица, в которой получится значение выражения. Подставляй величины в СИ, если задача не дана в другой системе; угол давай в градусах.",
  "Условие могло быть распознано с бумаги: «10-8 к» — это 10^-8 Кл, странный знак рядом со словом «угол» — буква.",
  "Если в вопросе нечего считать или данных не хватает — solvable «нет» и пустые steps и answers.",
].join("\n");

const MAX_TASK_CHARS = 2_000;
const MAX_PREVIOUS_CHARS = 500;
const PREVIOUS_QUESTIONS = 2;

/**
 * Условие для слоя: вопрос, вложения и два прошлых вопроса человека («а если расстояние вдвое
 * больше?»). Ни книг, ни ответов чата в облако не уходит.
 */
export function buildSolutionPrompt(facts: TurnFacts): string {
  const task = [facts.question, ...facts.attachments]
    .join("\n\n")
    .slice(0, MAX_TASK_CHARS);
  const previous = facts.context
    .slice(-PREVIOUS_QUESTIONS)
    .map((text) => `- ${text.slice(0, MAX_PREVIOUS_CHARS)}`);
  const before =
    previous.length === 0
      ? ""
      : `ПРОШЛЫЕ ВОПРОСЫ (если задача их продолжает):\n${previous.join("\n")}\n\n`;
  return `${before}ЗАДАЧА:\n${task}`;
}

// ── Разбор решения ─────────────────────────────────────────────────────────

type ParsedSolution =
  | { readonly kind: "solved"; readonly solution: Solution }
  | { readonly kind: "not-a-task" }
  | { readonly kind: "invalid"; readonly reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function parseRecord(answer: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(answer);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

type ParsedQuantities =
  | { readonly kind: "ok"; readonly quantities: readonly SolvedQuantity[] }
  | { readonly kind: "invalid"; readonly reason: string };

/** Величины слоя с посчитанными значениями; одно негодное выражение портит всё решение. */
function parseQuantities(items: unknown): ParsedQuantities {
  if (!Array.isArray(items))
    return { kind: "invalid", reason: "ответ не по схеме" };
  const quantities: SolvedQuantity[] = [];
  for (const item of items.filter(isRecord)) {
    const expression = textOf(item.expression);
    const result = evaluateExpression(expression);
    if (result.kind === "invalid")
      return {
        kind: "invalid",
        reason: `выражение «${expression}» не считается: ${result.reason}`,
      };
    quantities.push({
      name: textOf(item.name),
      expression,
      unit: textOf(item.unit),
      value: result.value,
    });
  }
  return { kind: "ok", quantities };
}

export function parseSolution(answer: string): ParsedSolution {
  const record = parseRecord(answer);
  if (record === null) return { kind: "invalid", reason: "ответ не по схеме" };
  if (record.solvable === "нет") return { kind: "not-a-task" };
  const steps = parseQuantities(record.steps);
  if (steps.kind === "invalid") return steps;
  const answers = parseQuantities(record.answers);
  if (answers.kind === "invalid") return answers;
  const [first, ...rest] = answers.quantities;
  if (first === undefined)
    return { kind: "invalid", reason: "в решении нет ответа" };
  return {
    kind: "solved",
    solution: {
      method: textOf(record.method),
      steps: steps.quantities,
      answers: [first, ...rest],
    },
  };
}

const isSolutionJson = (answer: string): boolean => {
  const record = parseRecord(answer);
  return record !== null && Array.isArray(record.answers);
};

// ── Сравнение ──────────────────────────────────────────────────────────────

/** Округление g и k: 9,8 или 10 м/с² дают разницу 2%. */
const VALUE_TOLERANCE = 0.03;
/** «Примерно 5°» вместо 5,24° — тот же ответ, а «0» вместо 0,4 — уже нет. */
const ROUNDED_TOLERANCE = 0.1;

type Measured = Pick<StatedNumber, "value" | "rounding" | "unit">;

const measure = (quantity: SolvedQuantity): Measured => ({
  value: quantity.value,
  rounding: 0,
  unit: parseUnit(quantity.unit),
});

const factorOf = (unit: Unit): number =>
  unit.kind === "known" ? unit.factor : 1;

const isDifferentKind = (a: Unit, b: Unit): boolean =>
  a.kind === "known" && b.kind === "known" && a.base !== b.base;

/** Одно ли это значение: в пределах 3% или написанного округления, с учётом приставок (30 мА и 0,03 А). */
function isSameValue(expected: Measured, stated: Measured): boolean {
  if (isDifferentKind(expected.unit, stated.unit)) return false;
  const bothKnown =
    expected.unit.kind === "known" && stated.unit.kind === "known";
  const scale = bothKnown ? factorOf(stated.unit) / factorOf(expected.unit) : 1;
  const difference = Math.abs(expected.value - stated.value * scale);
  const size = Math.abs(expected.value);
  const rounding = Math.min(stated.rounding * scale, size * ROUNDED_TOLERANCE);
  return difference <= Math.max(size * VALUE_TOLERANCE, rounding);
}

/** Ответы решения, которых нет в тексте чата; пусто — ответ чата верен. */
export function findMissingAnswers(
  answer: string,
  solution: Solution,
): SolvedQuantity[] {
  const stated = readStatedNumbers(answer);
  return solution.answers.filter(
    (quantity) => !stated.some((s) => isSameValue(measure(quantity), s)),
  );
}

const isSameSolution = (a: Solution, b: Solution): boolean =>
  a.answers.every((x) =>
    b.answers.some((y) => isSameValue(measure(x), measure(y))),
  );

// ── Обход слоёв ────────────────────────────────────────────────────────────

const isChatModel = (layer: CloudLink, chatModel: string): boolean =>
  layer.kind === "ollama" && layer.model === chatModel;

async function askForSolution(
  layer: CloudLink,
  facts: TurnFacts,
  ask: AskLayer,
): Promise<ParsedSolution> {
  const request: LayerRequest = {
    system: SOLVER_SYSTEM,
    prompt: buildSolutionPrompt(facts),
    schema: SOLUTION_SCHEMA,
    accept: isSolutionJson,
  };
  const answer = await ask(layer, request);
  return answer.kind === "answered"
    ? parseSolution(answer.text)
    : { kind: "invalid", reason: answer.reason };
}

/** Независимые слои так и не подтвердили ответ: чему верить. */
function judgeOpinions(opinions: readonly LayerSolution[]): SolutionVerdict {
  const [only] = opinions;
  if (only === undefined) return { kind: "unsolved" };
  if (opinions.length > 1) return { kind: "disputed", opinions };
  return { kind: "refuted", layers: [only.layer], solution: only.solution };
}

/** Последняя надежда, когда независимых слоёв нет: модель чата решает заново, без своего ответа. */
async function solveWithChatModel(
  layer: CloudLink,
  facts: TurnFacts,
  ask: AskLayer,
): Promise<SolutionCheck> {
  const name = describeLink(layer);
  const parsed = await askForSolution(layer, facts, ask);
  if (parsed.kind === "invalid")
    return {
      verdict: { kind: "unsolved" },
      skipped: [{ layer: name, reason: parsed.reason }],
    };
  if (parsed.kind === "not-a-task") return { verdict: parsed, skipped: [] };
  const own: LayerSolution = { layer: name, solution: parsed.solution };
  const isStated = findMissingAnswers(facts.answer, own.solution).length === 0;
  const verdict: SolutionVerdict = isStated
    ? { kind: "confirmed", by: own, independent: false }
    : { kind: "disputed", opinions: [own] };
  return { verdict, skipped: [] };
}

export async function checkSolution(
  facts: TurnFacts,
  layers: readonly CloudLink[],
  chatModel: string,
  ask: AskLayer,
): Promise<SolutionCheck> {
  const independent = layers.filter((l) => !isChatModel(l, chatModel));
  const own = layers.find((l) => isChatModel(l, chatModel));
  const opinions: LayerSolution[] = [];
  const skipped: SkippedLayer[] = [];

  for (const layer of independent) {
    const name = describeLink(layer);
    const parsed = await askForSolution(layer, facts, ask);
    if (parsed.kind === "invalid") {
      skipped.push({ layer: name, reason: parsed.reason });
      continue;
    }
    if (parsed.kind === "not-a-task") return { verdict: parsed, skipped };
    const { solution } = parsed;
    const by: LayerSolution = { layer: name, solution };
    if (findMissingAnswers(facts.answer, solution).length === 0)
      return {
        verdict: { kind: "confirmed", by, independent: true },
        skipped,
      };
    const ally = opinions.find((o) => isSameSolution(o.solution, solution));
    if (ally !== undefined) {
      const agreed = [ally.layer, name];
      return {
        verdict: { kind: "refuted", layers: agreed, solution },
        skipped,
      };
    }
    opinions.push(by);
  }

  if (opinions.length > 0 || own === undefined)
    return { verdict: judgeOpinions(opinions), skipped };
  const last = await solveWithChatModel(own, facts, ask);
  return { verdict: last.verdict, skipped: [...skipped, ...last.skipped] };
}

// ── Исправление ответа ─────────────────────────────────────────────────────

/** В конспекте «*» — разметка Markdown, поэтому умножение пишется точкой. */
const describeQuantity = (q: SolvedQuantity): string => {
  const expression = q.expression.replaceAll("*", "·");
  return `${q.name}: ${describeCalculation(expression, q.value, q.unit)}`;
};

const describeValue = (q: SolvedQuantity): string =>
  `${q.name} = ${formatNumber(q.value)}${q.unit === "" ? "" : ` ${q.unit}`}`;

export const describeAnswers = (solution: Solution): string =>
  solution.answers.map(describeValue).join("; ");

/** Решение в одну строку для экрана и конспекта. */
export function describeSolution(solution: Solution): string {
  const lines = [...solution.steps, ...solution.answers].map(describeQuantity);
  return [solution.method, ...lines].filter(Boolean).join(" → ");
}

/** Шаги решения как вызовы calculate: их числа — источник для проверки исправленного ответа. */
export const listSolutionRuns = (solution: Solution): ToolRun[] =>
  [...solution.steps, ...solution.answers].map((q) => ({
    name: CALCULATE_TOOL,
    args: { expression: q.expression, unit: q.unit },
    result: describeCalculation(q.expression, q.value, q.unit),
  }));

/** Что не так с решением: ошибки счёта нашёл код, верное решение — слои (null — не получили). */
export interface SolutionProblem {
  readonly errors: readonly string[];
  readonly solution: Solution | null;
}

/** Решение независимых слоёв. Подтверждённое тоже нужно: исправляя счёт, модель не должна потерять верный итог. */
function findTrustedSolution(verdict: SolutionVerdict | null): Solution | null {
  if (verdict?.kind === "refuted") return verdict.solution;
  const isConfirmed = verdict?.kind === "confirmed" && verdict.independent;
  return isConfirmed ? verdict.by.solution : null;
}

/** null — исправлять нечего: счёт сходится, и слои ответ не опровергли. */
export function findSolutionProblem(
  facts: TurnFacts,
  verdict: SolutionVerdict | null,
): SolutionProblem | null {
  const errors = findArithmeticErrors(facts.answer, facts.question).map(
    describeArithmeticError,
  );
  if (errors.length === 0 && verdict?.kind !== "refuted") return null;
  return { errors, solution: findTrustedSolution(verdict) };
}

/** Просьба к модели чата решить заново: ошибки и верный ход, чтобы объяснить его человеку. */
export function buildSolutionFixRequest(problem: SolutionProblem): string {
  const errors =
    problem.errors.length === 0
      ? ""
      : ` Ошибки в счёте: ${problem.errors.join("; ")}.`;
  const solution =
    problem.solution === null
      ? ""
      : ` Верное решение, числа посчитаны программой: ${describeSolution(problem.solution)}.`;
  return (
    `[автопроверка] Решение задачи неверно.${errors}${solution} ` +
    "Реши задачу заново с начала: каждое число посчитай инструментом calculate, доведи до того, что спросили, и назови ответ с единицей. " +
    "Дай полное решение целиком, без извинений и без разбора прошлой ошибки."
  );
}

/** Лучше ли новое решение: в нём есть ответ слоёв, а ошибок в счёте меньше (или их не было). */
export function judgeSolutionFix(
  problem: SolutionProblem,
  facts: TurnFacts,
): RecomputeVerdict {
  const missing =
    problem.solution === null
      ? []
      : findMissingAnswers(facts.answer, problem.solution);
  if (missing.length > 0)
    return {
      kind: "answer-missing",
      expected: missing.map(describeValue).join("; "),
    };
  const before = problem.errors.length;
  const after = findArithmeticErrors(facts.answer, facts.question).length;
  const isBetter = after === 0 || after < before;
  return isBetter ? { kind: "keep" } : { kind: "not-better", before, after };
}

// ── Итог для человека ──────────────────────────────────────────────────────

/** Замечание под исправленным ответом: что он не первый и кто решил так же. */
export function describeFix(verdict: SolutionVerdict | null): string {
  const text = "первое решение было неверным, это исправленное";
  return verdict?.kind === "refuted"
    ? `${text}; тот же ответ получили: ${verdict.layers.join(", ")}`
    : `${text}: в нём сходится счёт`;
}

/** Замечание под ответом; null — сказать нечего: считать было нечего или никто не решил. */
export function describeVerdict(
  verdict: SolutionVerdict,
): Exclude<Remark, { readonly kind: "checked" }> | null {
  if (verdict.kind === "confirmed") {
    const answers = describeAnswers(verdict.by.solution);
    const text = verdict.independent
      ? `решение подтвердил ${verdict.by.layer}: ${answers}`
      : `решение сошлось с повторным решением той же модели: ${answers}; независимый слой не ответил`;
    return { kind: "note", text };
  }
  if (verdict.kind === "refuted") {
    const { layers, solution } = verdict;
    return {
      kind: "fix",
      text: `верный ответ (${layers.join(", ")}): ${describeAnswers(solution)}. Решение: ${describeSolution(solution)}`,
    };
  }
  if (verdict.kind === "disputed") {
    const opinions = verdict.opinions.map(
      (o) => `${o.layer}: ${describeAnswers(o.solution)}`,
    );
    return {
      kind: "fix",
      text: `ответ не подтверждён, слои решили иначе — ${opinions.join("; ")}. Проверь решение сам`,
    };
  }
  return null;
}
