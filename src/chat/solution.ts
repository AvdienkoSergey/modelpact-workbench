/**
 * Проверяет решение задачи на расчёт: слои решают её сами, числа считает код.
 *
 * Зачем: цикл уточнений (layers.ts) спрашивает о каждом числе отдельно и не видит неверного метода
 * и того, что ответа нет вовсе. Задача о маятнике (2026-12-23) кончилась словами «шарик отлетит»
 * вместо угла 5°, и ни один слой этого не заметил.
 *
 * Как: слой получает только условие, без ответа чата, — иначе он соглашается с готовым. Он пишет
 * не числа, а формулы, их считает math/formula.ts: ошибиться в степени десяти не может ни один
 * слой. Дальше сравнивает код: есть ли в ответе чата величина, которую получил слой. Если вопрос —
 * расчётная задача (признак вопроса), сверяется строже: верны ли и формулы ответа (chat/formulas.ts).
 *   - Сошлось — решение подтверждено, следующие слои не нужны.
 *   - Нет — спрашивается следующий слой; двое сошлись между собой — решение чата неверно.
 * Модель чата себя не подтверждает и не опровергает: её спрашивают, только если больше некого.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import { describeLink, type CloudLink } from "../cloud.js";
import { FUNCTION_HELP } from "../math/expression.js";
import {
  countFormulas,
  evaluateInUnit,
  toOperand,
  type CountedFormula,
  type Formula,
} from "../math/formula.js";
import type { Remark } from "../notes.js";
import { CALCULATE_TOOL, describeCalculation } from "../tools/calculate.js";
import {
  describeArithmeticError,
  findArithmeticErrors,
  readStatedNumbers,
} from "./arithmetic.js";
import type { RecomputeVerdict, ToolRun, TurnFacts } from "./check.js";
import { describeWrongConclusion } from "./conclusions.js";
import {
  buildReadingRequest,
  describeFormulaIssue,
  parseReading,
  reviewFormulas,
  type FormulaIssue,
  type FormulaReview,
} from "./formulas.js";
import type { AskLayer, LayerRequest, SkippedLayer } from "./layers.js";
import type { QuestionSignal } from "./signals.js";
import {
  describeFormula,
  describeGiven,
  describeValue,
  isSameValue,
  measure,
  parseRecord,
  parseRecords,
  textOf,
  type GivenOrigin,
  type GivenQuantity,
  type Solution,
} from "./solved.js";

/** Исход сверки формул, при котором ответ остаётся подтверждённым. */
type AcceptedFormulas = Exclude<FormulaReview, { readonly kind: "different" }>;

/** Решение одного слоя. */
export interface LayerSolution {
  readonly layer: string;
  readonly solution: Solution;
}

/** Решение слоя, с которым ответ чата не сошёлся; `issues` пусто — не сошёлся сам итог, а не формулы. */
export interface Opinion extends LayerSolution {
  readonly issues: readonly FormulaIssue[];
}

/** Что слои сказали об ответе чата. */
export type SolutionVerdict =
  /** `independent: false` — сошлась сама модель чата: это слабее, и человек должен это видеть. */
  | {
      readonly kind: "confirmed";
      readonly by: LayerSolution;
      readonly independent: boolean;
      /** Что показала сверка формул; null — её не было: строгая проверка не нужна или нет независимого слоя. */
      readonly formulas: AcceptedFormulas | null;
    }
  /** Ответ чата не сошёлся с решением слоёв; `layers` — кто его получил. */
  | {
      readonly kind: "refuted";
      readonly layers: readonly string[];
      readonly solution: Solution;
      /** Ошибки в формулах при верном итоге; пусто — неверен сам итог. */
      readonly issues: readonly FormulaIssue[];
    }
  /** Слои не сошлись между собой, или решала только сама модель чата. */
  | { readonly kind: "disputed"; readonly opinions: readonly Opinion[] }
  /** Слой прочитал условие и сказал, что считать тут нечего. */
  | { readonly kind: "not-a-task" }
  | { readonly kind: "unsolved" };

export interface SolutionCheck {
  readonly verdict: SolutionVerdict;
  readonly skipped: readonly SkippedLayer[];
}

/** Чисел в условии меньше — это не задача, а вопрос со справочным числом. */
const MIN_TASK_NUMBERS = 2;

/**
 * Насколько строго проверять решение: `none` — считать нечего, `value` — нужен один итог,
 * `strict` — это задача, и верны должны быть формулы, счёт и итог.
 */
export type SolutionStrictness = "none" | "value" | "strict";

const countNumbers = (texts: readonly string[]): number =>
  readStatedNumbers(texts.join("\n")).length;

export function chooseStrictness(
  facts: TurnFacts,
  signals: readonly QuestionSignal[],
): SolutionStrictness {
  const question = [facts.question, ...facts.attachments];
  // «А если заряд втрое больше?» — продолжение задачи: её данные в прошлом вопросе.
  const task = [...question, ...facts.context.slice(-PREVIOUS_QUESTIONS)];
  if (
    signals.includes("расчётная_задача") &&
    countNumbers(task) >= MIN_TASK_NUMBERS
  )
    return "strict";
  const needsValue =
    signals.includes("нужен_расчёт") &&
    countNumbers(question) >= MIN_TASK_NUMBERS;
  return needsValue ? "value" : "none";
}

// ── Запрос слою ────────────────────────────────────────────────────────────

const TEXT = { type: "string" };

const FORMULA_FIELDS = {
  symbol: TEXT,
  name: TEXT,
  expression: TEXT,
  unit: TEXT,
};

const FORMULA_SHAPE = {
  type: "array",
  items: {
    type: "object",
    properties: FORMULA_FIELDS,
    required: Object.keys(FORMULA_FIELDS),
  },
};

const ORIGINS: Readonly<Record<string, GivenOrigin>> = {
  условие: "task",
  постоянная: "constant",
  следует_из_других: "derived",
};

const GIVEN_SHAPE = {
  type: "array",
  items: {
    type: "object",
    properties: {
      ...FORMULA_FIELDS,
      origin: { type: "string", enum: Object.keys(ORIGINS) },
    },
    required: [...Object.keys(FORMULA_FIELDS), "origin"],
  },
};

const SOLUTION_SCHEMA: JsonSchema = (() => {
  const schema = jsonSchema({
    type: "object",
    properties: {
      solvable: { type: "string", enum: ["да", "нет"] },
      method: { type: "string" },
      given: GIVEN_SHAPE,
      steps: FORMULA_SHAPE,
      answers: FORMULA_SHAPE,
    },
    required: ["solvable", "method", "given", "steps", "answers"],
  });
  if (schema === null) throw new Error("схема решения не собралась");
  return schema;
})();

const SOLVER_SYSTEM = [
  "Ты решаешь учебную задачу. Отвечай по-русски, строго по схеме.",
  "method — каким законом решаешь и почему он здесь применим, одной-двумя фразами. Выведи формулу из законов предмета, не бери похожую по памяти; приближённую не бери, если есть точная.",
  "given — каждое данное условия и каждая постоянная: symbol — буква, name — величина словами, expression — число. origin: «условие», «постоянная» или «следует_из_других», если данное можно вычислить из остальных.",
  "steps — промежуточные величины по порядку, answers — то, что спросили в задаче, и только это; symbol нужен каждой, буквы не повторяются.",
  "Сам ничего не вычисляй и в steps и answers чисел из условия не подставляй: в expression пиши формулу из букв given и букв прошлых шагов — её посчитает программа. " +
    `Можно: числа, + - * / ^, скобки, ${FUNCTION_HELP}. Знак умножения пиши всегда.`,
  "unit — единица, в которой получится значение выражения. Переводи данные в СИ, если задача не дана в другой системе. Угол давай в градусах (unit «°»); как буква в формуле он уже в радианах: sin(a), а не sin(rad(a)).",
  "Условие могло быть распознано с бумаги: степени теряются («10-3» — это 10^-3), буквы подменяются похожими знаками. Восстанови их по смыслу.",
  "Если в вопросе нечего считать или данных не хватает — solvable «нет» и пустые given, steps и answers.",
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

const parseFormula = (item: Record<string, unknown>): Formula => ({
  symbol: textOf(item.symbol),
  name: textOf(item.name),
  expression: textOf(item.expression),
  unit: textOf(item.unit),
});

type ParsedGiven =
  | { readonly kind: "ok"; readonly given: readonly GivenQuantity[] }
  | { readonly kind: "invalid"; readonly reason: string };

/** Данные — числа без букв; неизвестное происхождение считается условием. */
function parseGiven(items: readonly Record<string, unknown>[]): ParsedGiven {
  const given: GivenQuantity[] = [];
  for (const item of items) {
    const formula = parseFormula(item);
    const result = evaluateInUnit(formula.expression, formula.unit);
    if (result.kind === "invalid")
      return {
        kind: "invalid",
        reason: `данное «${formula.symbol} = ${formula.expression}» не считается: ${result.reason}`,
      };
    const origin = ORIGINS[textOf(item.origin)] ?? "task";
    given.push({ ...formula, value: result.value, origin });
  }
  return { kind: "ok", given };
}

export function parseSolution(answer: string): ParsedSolution {
  const record = parseRecord(answer);
  if (record?.solvable === "нет") return { kind: "not-a-task" };
  const givenItems = parseRecords(record?.given);
  const steps = parseRecords(record?.steps)?.map(parseFormula);
  const answers = parseRecords(record?.answers)?.map(parseFormula);
  if (
    record === null ||
    givenItems === null ||
    steps === undefined ||
    answers === undefined
  )
    return { kind: "invalid", reason: "ответ не по схеме" };

  const parsedGiven = parseGiven(givenItems);
  if (parsedGiven.kind === "invalid") return parsedGiven;
  const { given } = parsedGiven;
  const scope = new Map(
    given.map((q) => [q.symbol, toOperand(q.value, q.unit)] as const),
  );
  const counted = countFormulas([...steps, ...answers], scope);
  if (counted.kind === "invalid") return counted;

  const [first, ...rest] = counted.formulas.slice(steps.length);
  if (first === undefined)
    return { kind: "invalid", reason: "в решении нет ответа" };
  return {
    kind: "solved",
    solution: {
      method: textOf(record.method),
      given,
      steps: counted.formulas.slice(0, steps.length),
      answers: [first, ...rest],
    },
  };
}

const isSolutionJson = (answer: string): boolean => {
  const record = parseRecord(answer);
  return record !== null && Array.isArray(record.answers);
};

// ── Сравнение ──────────────────────────────────────────────────────────────

/** Ответы решения, которых нет в тексте чата; пусто — ответ чата верен. */
export function findMissingAnswers(
  answer: string,
  solution: Solution,
): CountedFormula[] {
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

/** Верны ли формулы ответа чата: слой их переписывает, сравнивает код. */
async function askForFormulas(
  layer: CloudLink,
  answer: string,
  solution: Solution,
  ask: AskLayer,
): Promise<FormulaReview> {
  const reply = await ask(layer, buildReadingRequest(answer, solution));
  if (reply.kind === "unavailable")
    return { kind: "unread", reason: reply.reason };
  const reading = parseReading(reply.text);
  return reading === null
    ? { kind: "unread", reason: "ответ не по схеме" }
    : reviewFormulas(reading, solution, answer);
}

/** Независимые слои так и не подтвердили ответ: чему верить. */
function judgeOpinions(opinions: readonly Opinion[]): SolutionVerdict {
  const [only] = opinions;
  if (only === undefined) return { kind: "unsolved" };
  if (opinions.length > 1) return { kind: "disputed", opinions };
  const { layer, solution, issues } = only;
  return { kind: "refuted", layers: [layer], solution, issues };
}

/** Одно и то же ли слои сказали: получили один итог и оба нашли ошибку там же — в итоге или в формулах. */
const isSameOpinion = (a: Opinion, b: Opinion): boolean =>
  isSameSolution(a.solution, b.solution) &&
  a.issues.length > 0 === b.issues.length > 0;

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
  const own: Opinion = { layer: name, solution: parsed.solution, issues: [] };
  const isStated = findMissingAnswers(facts.answer, own.solution).length === 0;
  const verdict: SolutionVerdict = isStated
    ? { kind: "confirmed", by: own, independent: false, formulas: null }
    : { kind: "disputed", opinions: [own] };
  return { verdict, skipped: [] };
}

export async function checkSolution(
  facts: TurnFacts,
  strictness: Exclude<SolutionStrictness, "none">,
  layers: readonly CloudLink[],
  chatModel: string,
  ask: AskLayer,
): Promise<SolutionCheck> {
  const independent = layers.filter((l) => !isChatModel(l, chatModel));
  const own = layers.find((l) => isChatModel(l, chatModel));
  const opinions: Opinion[] = [];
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
    const isStated = findMissingAnswers(facts.answer, solution).length === 0;
    const formulas =
      isStated && strictness === "strict"
        ? await askForFormulas(layer, facts.answer, solution, ask)
        : null;
    if (isStated && formulas?.kind !== "different") {
      const by: LayerSolution = { layer: name, solution };
      return {
        verdict: { kind: "confirmed", by, independent: true, formulas },
        skipped,
      };
    }

    const issues = formulas?.kind === "different" ? formulas.issues : [];
    const opinion: Opinion = { layer: name, solution, issues };
    const ally = opinions.find((o) => isSameOpinion(o, opinion));
    if (ally !== undefined) {
      const layers = [ally.layer, name];
      return {
        verdict: { kind: "refuted", layers, solution, issues },
        skipped,
      };
    }
    opinions.push(opinion);
  }

  if (opinions.length > 0 || own === undefined)
    return { verdict: judgeOpinions(opinions), skipped };
  const last = await solveWithChatModel(own, facts, ask);
  return { verdict: last.verdict, skipped: [...skipped, ...last.skipped] };
}

// ── Исправление ответа ─────────────────────────────────────────────────────

export const describeAnswers = (solution: Solution): string =>
  solution.answers.map(describeValue).join("; ");

/** Решение в одну строку для экрана и конспекта. */
export function describeSolution(solution: Solution): string {
  const given = solution.given.map(describeGiven).join(", ");
  const lines = [...solution.steps, ...solution.answers].map(describeFormula);
  return [solution.method, given, ...lines].filter(Boolean).join(" → ");
}

/** Решение как вызовы calculate: его числа — источник для проверки исправленного ответа. */
export const listSolutionRuns = (solution: Solution): ToolRun[] =>
  [...solution.given, ...solution.steps, ...solution.answers].map((q) => ({
    name: CALCULATE_TOOL,
    args: { expression: q.expression, unit: q.unit },
    result: describeCalculation(q.expression, q.value, q.unit),
  }));

/** Что не так с решением: ошибки счёта нашёл код, верное решение — слои (null — не получили). */
export interface SolutionProblem {
  readonly errors: readonly string[];
  /** Неверные формулы при верном итоге. */
  readonly formulas: readonly string[];
  readonly solution: Solution | null;
}

/**
 * Решение независимого слоя, которому верим. Подтверждённое тоже нужно: исправляя счёт, модель не
 * должна потерять верный итог.
 */
function findTrusted(verdict: SolutionVerdict | null): LayerSolution | null {
  if (verdict?.kind === "confirmed" && verdict.independent) return verdict.by;
  if (verdict?.kind !== "refuted") return null;
  // Сошлись несколько слоёв — берётся последний: слои идут от дешёвого к сильному.
  const layer = verdict.layers.at(-1);
  return layer === undefined ? null : { layer, solution: verdict.solution };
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
  const issues = verdict?.kind === "refuted" ? verdict.issues : [];
  return {
    errors,
    formulas: issues.map(describeFormulaIssue),
    solution: findTrusted(verdict)?.solution ?? null,
  };
}

/** Просьба к модели чата решить заново: ошибки и верный ход, чтобы объяснить его человеку. */
export function buildSolutionFixRequest(problem: SolutionProblem): string {
  const errors =
    problem.errors.length === 0
      ? ""
      : ` Ошибки в счёте: ${problem.errors.join("; ")}.`;
  const formulas =
    problem.formulas.length === 0
      ? ""
      : ` Ошибки в формулах: ${problem.formulas.join("; ")}.`;
  const solution =
    problem.solution === null
      ? ""
      : ` Верное решение, числа посчитаны программой: ${describeSolution(problem.solution)}.`;
  return (
    `[автопроверка] Решение задачи неверно.${errors}${formulas}${solution} ` +
    "Реши задачу заново с начала: сначала запиши формулы буквами, потом подставь числа; каждое число посчитай инструментом calculate, доведи до того, что спросили, и назови ответ с единицей. " +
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

/**
 * Формулы исправленного ответа читает тот же слой, чьему решению верим: верный итог с прежней
 * формулой — не исправление. null — сверять не с чем.
 */
export async function reviewFixedFormulas(
  answer: string,
  verdict: SolutionVerdict | null,
  layers: readonly CloudLink[],
  ask: AskLayer,
): Promise<FormulaReview | null> {
  const trusted = findTrusted(verdict);
  const reader = layers.find((l) => describeLink(l) === trusted?.layer);
  if (trusted === null || reader === undefined) return null;
  return askForFormulas(reader, answer, trusted.solution, ask);
}

// ── Итог для человека ──────────────────────────────────────────────────────

/** Замечание под исправленным ответом: что он не первый и кто решил так же. */
export function describeFix(verdict: SolutionVerdict | null): string {
  const text = "первое решение было неверным, это исправленное";
  return verdict?.kind === "refuted"
    ? `${text}; тот же ответ получили: ${verdict.layers.join(", ")}`
    : `${text}: в нём сходится счёт`;
}

/** Что сказать о формулах подтверждённого ответа; о том, чего не сверяли, — прямо. */
function describeFormulaReview(review: AcceptedFormulas | null): string {
  if (review === null || review.kind === "same") return "";
  if (review.kind === "unread")
    return `; формулы сверить не удалось: ${review.reason}`;
  const issues = review.issues.map(describeFormulaIssue).join("; ");
  return `; формула приближённая, как и сказано в ответе: ${issues}`;
}

/** Выводы словами, которые не следуют из верных формул. */
export const listWrongConclusions = (review: FormulaReview | null): string[] =>
  review?.kind === "same"
    ? review.wrongConclusions.map(describeWrongConclusion)
    : [];

/** Замечание под ответом; null — сказать нечего: считать было нечего или никто не решил. */
export function describeVerdict(
  verdict: SolutionVerdict,
): Exclude<Remark, { readonly kind: "checked" }> | null {
  if (verdict.kind === "confirmed") {
    const { by, independent, formulas } = verdict;
    const answers = describeAnswers(by.solution);
    if (!independent)
      return {
        kind: "note",
        text: `решение сошлось с повторным решением той же модели: ${answers}; независимый слой не ответил`,
      };
    const what = formulas?.kind === "same" ? "формулы, счёт и итог" : "ответ";
    return {
      kind: "note",
      text: `${what} подтвердил ${by.layer}: ${answers}${describeFormulaReview(formulas)}`,
    };
  }
  if (verdict.kind === "refuted") {
    const { layers, solution, issues } = verdict;
    const by = layers.join(", ");
    const text =
      issues.length === 0
        ? `верный ответ (${by}): ${describeAnswers(solution)}`
        : `итог верный, но решение нет (${by}): ${issues.map(describeFormulaIssue).join("; ")}`;
    return {
      kind: "fix",
      text: `${text}. Решение: ${describeSolution(solution)}`,
    };
  }
  if (verdict.kind === "disputed") {
    const opinions = verdict.opinions.map(
      (o) =>
        `${o.layer}: ${[describeAnswers(o.solution), ...o.issues.map(describeFormulaIssue)].join("; ")}`,
    );
    return {
      kind: "fix",
      text: `ответ не подтверждён, слои решили иначе — ${opinions.join("; ")}. Проверь решение сам`,
    };
  }
  return null;
}
