/**
 * Инструмент calculate: считает любое числовое выражение.
 *
 * Зачем: калькуляторы предмета знают только свои формулы. Задачу о маятнике с зарядом ими не
 * посчитать, и модель считала в уме, ошибаясь в степенях десяти. Формулу составляет модель, а
 * число получает код (math/expression.ts).
 */
import { formatNumber, FUNCTION_HELP } from "../math/expression.js";
import { evaluateInUnit } from "../math/formula.js";
import {
  defineTool,
  objectSchema,
  readOptionalString,
  requireString,
  type ToolSpec,
} from "./define.js";

export const CALCULATE_TOOL = "calculate";

/** «выражение = число единица»: с единицей проверка ответа узнаёт это число (chat/check.ts). */
export function describeCalculation(
  expression: string,
  value: number,
  unit: string | null,
): string {
  const suffix = unit === null || unit === "" ? "" : ` ${unit}`;
  return `${expression} = ${formatNumber(value)}${suffix}`;
}

/** Вызов calculate, который вернул число, а не ошибку. */
export const isCalculated = (run: {
  readonly name: string;
  readonly result: string;
}): boolean => run.name === CALCULATE_TOOL && run.result.includes(" = ");

export const calculateTool: ToolSpec = defineTool({
  name: CALCULATE_TOOL,
  description:
    "Посчитать числовое выражение по любой формуле: физика, проценты, степени десяти. " +
    "Подставь числа вместо букв. Для каждой величины — отдельный вызов.",
  inputSchema: objectSchema({
    properties: {
      expression: {
        type: "string",
        description: `только числа, + - * / ^ и скобки, например 9*10^9*(10^-8)^2/0.1^2. Функции: ${FUNCTION_HELP}`,
      },
      unit: {
        type: "string",
        description:
          "единица результата, например Н, мА, °; угол выйдет в ней же",
      },
    },
    required: ["expression"],
  }),
  run: (args) => {
    const expression = requireString(args.expression, "expression");
    const unit = readOptionalString(args.unit);
    const result = evaluateInUnit(expression, unit ?? "");
    if (result.kind === "invalid")
      throw new Error(`${result.reason}. Вызови calculate ещё раз`);
    return describeCalculation(expression, result.value, unit);
  },
});
