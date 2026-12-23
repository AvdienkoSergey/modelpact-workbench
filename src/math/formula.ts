/**
 * Считает цепочку формул с буквами: F = k*q^2/r^2, потом alpha = arctg(F/(m*g)).
 *
 * Зачем: по одному числу видно только итог, а две разные формулы дают почти одно число, если
 * величины удачно совпали (sin и tg малого угла). Формулу с буквами можно посчитать и при других
 * значениях — так chat/formulas.ts отличает верный метод от совпадения.
 *
 * Как: каждая формула видит данные и результаты формул до неё. Углы внутри цепочки всегда в
 * радианах, а наружу значение выходит в единице формулы.
 */
import {
  evaluateExpression,
  readExpression,
  formatNumber,
  type Evaluation,
  type Operand,
  type Scope,
} from "./expression.js";
import { isAngleUnit, parseUnit } from "./units.js";

/** Вычисление, у которого осталось одно чтение. */
export type UnitEvaluation = Exclude<
  Evaluation,
  { readonly kind: "ambiguous" }
>;

export interface Formula {
  /** Буква, под которой результат видят следующие формулы; пусто — он им не нужен. */
  readonly symbol: string;
  /** Величина словами: «сила отталкивания». */
  readonly name: string;
  readonly expression: string;
  readonly unit: string;
}

/** Формула и её значение в единице `unit`. */
export interface CountedFormula extends Formula {
  readonly value: number;
}

export type CountedChain =
  | {
      readonly kind: "counted";
      readonly formulas: readonly CountedFormula[];
      readonly scope: Scope;
    }
  | { readonly kind: "invalid"; readonly reason: string };

const NO_LETTERS: Scope = new Map();

/** Формулу ещё можно переписать, поэтому двойное чтение — причина спросить, а не выбрать. */
function requireOneReading(result: Evaluation): UnitEvaluation {
  if (result.kind !== "ambiguous") return result;
  const [byOrder, whole] = result.readings.map((r) => formatNumber(r.value));
  return {
    kind: "invalid",
    reason: `запись читается двояко — ${byOrder} или ${whole}; возьми знаменатель в скобки: a/(b*10^n)`,
  };
}

/** Значение выражения в названной единице: arctg(1) в «°» — 45, а не 0,785. */
export function evaluateInUnit(
  expression: string,
  writtenUnit: string,
  scope: Scope = NO_LETTERS,
): UnitEvaluation {
  const result = requireOneReading(evaluateExpression(expression, scope));
  const unit = parseUnit(writtenUnit);
  if (result.kind === "invalid" || !isAngleUnit(unit)) return result;
  if (result.angle === null)
    return {
      kind: "invalid",
      reason:
        "угол в радианах сложен с простым числом; градусы пиши со знаком — 90°",
    };
  return result.angle === 1
    ? { ...result, value: result.value / unit.factor }
    : result;
}

/** Величина как буква для других формул: угол — в радианах, чтобы его принимали sin и tg. */
export function toOperand(value: number, writtenUnit: string): Operand {
  const unit = parseUnit(writtenUnit);
  return isAngleUnit(unit)
    ? { value: value * unit.factor, angle: 1 }
    : { value, angle: 0 };
}

export function countFormulas(
  formulas: readonly Formula[],
  known: Scope,
): CountedChain {
  const scope = new Map(known);
  const counted: CountedFormula[] = [];
  for (const formula of formulas) {
    const result = evaluateInUnit(formula.expression, formula.unit, scope);
    if (result.kind === "invalid")
      return {
        kind: "invalid",
        reason: `выражение «${formula.expression}» не считается: ${result.reason}`,
      };
    counted.push({ ...formula, value: result.value });
    scope.set(formula.symbol, toOperand(result.value, formula.unit));
  }
  return { kind: "counted", formulas: counted, scope };
}

/** Буквы, которые встречаются в формулах. */
export function findLetters(formulas: readonly Formula[]): ReadonlySet<string> {
  const tokens = formulas.flatMap((f) => readExpression(f.expression));
  return new Set(tokens.flatMap((t) => (t.kind === "unknown" ? [t.text] : [])));
}

/** Числа, записанные в формулах прямо, а не буквой. */
export function findLiterals(formulas: readonly Formula[]): readonly number[] {
  const tokens = formulas.flatMap((f) => readExpression(f.expression));
  return tokens.flatMap((t) => (t.kind === "number" ? [t.value] : []));
}
