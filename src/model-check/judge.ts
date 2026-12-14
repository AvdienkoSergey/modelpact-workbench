/**
 * Пороги `wb doctor --models`: замер → ✓, ! или ✗.
 *
 * Зачем: пороги — это решение, а не замер, поэтому они в одном месте и с причинами. Их подбирали
 * под чат мастерской: ответ в 400–600 токенов, вопрос вместе с библиотекой — 3–8 тысяч.
 *
 * Как: чистые функции, без сети.
 */

/** pass — годится; warn — работать можно, но с оговоркой; fail — не годится; skip — не проверялось. */
export type Mark = "pass" | "warn" | "fail" | "skip";

/** Одна строка проверки модели. */
export interface CheckLine {
  readonly name: string;
  readonly mark: Mark;
  readonly text: string;
  /** Что сделать, если не pass. */
  readonly fix?: string;
}

export const THRESHOLDS = {
  /** Ответ в 500 токенов: 15 ток/с — полминуты, 8 — минута; медленнее ученик перестаёт ждать. */
  generation: { good: 15, usable: 8 },
  /** Вопрос с тремя фрагментами библиотеки и историей — ~6000 токенов: при 200 ток/с это 30 с до первого слова. */
  promptReading: 200,
  /** «Иголка» лежит в начале текста такой доли окна: длинный разговор доходит до неё раньше, чем /squeeze. */
  needleShare: 0.75,
  /** Задачи на калькулятор: сколько из всех должно пройти для ✓ и для !. */
  tools: { good: 1, usable: 2 / 3 },
  /** Эталонные вопросы. */
  knowledge: { good: 0.8, usable: 0.6 },
} as const;

/** Скорость генерации, токенов в секунду. */
export function judgeGeneration(tokensPerSecond: number): Mark {
  if (tokensPerSecond >= THRESHOLDS.generation.good) return "pass";
  return tokensPerSecond >= THRESHOLDS.generation.usable ? "warn" : "fail";
}

/** Скорость чтения промпта: медленное чтение не ломает чат, поэтому худшее — warn. */
export const judgeReading = (tokensPerSecond: number): Mark =>
  tokensPerSecond >= THRESHOLDS.promptReading ? "pass" : "warn";

/** Доля пройденных заданий против порогов `good` и `usable`. */
export function judgeShare(
  passed: number,
  total: number,
  limits: { readonly good: number; readonly usable: number },
): Mark {
  if (total === 0) return "skip";
  const share = passed / total;
  if (share >= limits.good - 1e-9) return "pass";
  return share >= limits.usable - 1e-9 ? "warn" : "fail";
}

/**
 * Проверяющий нужен, чтобы ловить плохие ответы: пропустил хоть один — ! , пропустил все — ✗.
 * Ложные тревоги только раздражают: больше одной — !.
 */
export function judgeReviewer(
  caught: number,
  bad: number,
  falseAlarms: number,
): Mark {
  if (bad > 0 && caught === 0) return "fail";
  if (caught < bad || falseAlarms > 1) return "warn";
  return "pass";
}

/** Итог по строкам: худшая отметка; пропущенные не считаются. */
export function overallMark(lines: readonly CheckLine[]): Mark {
  const marks = lines
    .map((line) => line.mark)
    .filter((mark) => mark !== "skip");
  if (marks.length === 0) return "skip";
  if (marks.includes("fail")) return "fail";
  return marks.includes("warn") ? "warn" : "pass";
}

/** Итог словами. */
export function describeMark(mark: Mark): string {
  switch (mark) {
    case "pass":
      return "подходит";
    case "warn":
      return "подходит с оговорками";
    case "fail":
      return "не подходит";
    case "skip":
      return "не проверялась";
  }
}
