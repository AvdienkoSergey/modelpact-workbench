/**
 * Чем подтверждается задание: проверяет программа, сверяется число ученика или оценивает наставник.
 * К предмету не привязан.
 *
 * Зачем: в базе данных результат видит программа, в математике ответ — число, а напряжение на плате
 * или качество пайки видит только человек. Вид проверки назван явно, чтобы «сдано» не обещало больше,
 * чем проверено.
 */

export type TaskCheck =
  /** Код понимает предмет: в базах данных это запрос, который возвращает true. */
  | { readonly kind: "program"; readonly code: string }
  /** Ученик пишет число: ответ задачи или показание прибора. `unit` null — число без единицы. */
  | {
      readonly kind: "number";
      readonly expected: number;
      readonly tolerance: number;
      readonly unit: string | null;
    }
  | { readonly kind: "review"; readonly criteria: string };

const NUMBER = /^Сверить: (-?\d+(?:[.,]\d+)?) ± (\d+(?:[.,]\d+)?)(?: (\S+))?$/;
const REVIEW = /^Оценить: (.+)$/;
/** Число или дробь и, может быть, единица сразу за ними: «3,31 В», «1/2». */
const QUANTITY =
  /(-?\d+(?:[.,]\d+)?)(?:\/(\d+(?:[.,]\d+)?))?\s*([\p{L}%°]+)?/gu;

const parseDecimal = (text: string): number => Number(text.replace(",", "."));

interface Quantity {
  readonly value: number;
  readonly unit: string | null;
}

const findQuantities = (message: string): Quantity[] =>
  [...message.matchAll(QUANTITY)].map(([, numerator, denominator, unit]) => ({
    value: parseDecimal(numerator!) / parseDecimal(denominator ?? "1"),
    unit: unit?.toLowerCase() ?? null,
  }));

/** «Сверить: 3.3 ± 0.1 В», «Сверить: 0.5 ± 0.001» или «Оценить: что должно быть в рассказе ученика». */
export function parseTaskCheck(line: string, where: string): TaskCheck {
  const number = NUMBER.exec(line.trim());
  if (number !== null)
    return {
      kind: "number",
      expected: parseDecimal(number[1]!),
      tolerance: parseDecimal(number[2]!),
      unit: number[3] ?? null,
    };
  const review = REVIEW.exec(line.trim());
  if (review !== null) return { kind: "review", criteria: review[1]! };
  throw new Error(
    `${where}: не сказано, как проверить: «${line.trim()}». Нужен блок \`\`\`check, «Сверить: 3.3 ± 0.1 В» или «Оценить: …»`,
  );
}

/** Назвал ли ученик верное число. Без единицы ответом считается последнее число реплики. */
export function hasRightNumber(check: TaskCheck, message: string): boolean {
  if (check.kind !== "number") return false;
  const { expected, tolerance, unit } = check;
  const quantities = findQuantities(message);
  const answers =
    unit === null
      ? quantities.slice(-1)
      : quantities.filter((quantity) => quantity.unit === unit.toLowerCase());
  return answers.some(({ value }) => Math.abs(value - expected) <= tolerance);
}

/** Для наставника: что считать выполненным. */
export function describeCheck(check: TaskCheck): string {
  switch (check.kind) {
    case "program":
      return "результат проверяет программа";
    case "number":
      return `ученик присылает число, верно ${check.expected} ± ${check.tolerance} ${check.unit ?? ""}; сверяет программа`;
    case "review":
      return `оцениваешь ты по рассказу ученика: ${check.criteria}`;
  }
}
