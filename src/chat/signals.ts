/**
 * Признаки вопроса: что нужно этому ходу — расчёт, решение задачи, факт из книги, оценка утверждения, осторожность.
 *
 * Зачем: правило хода раньше включалось по словам («реле», «GPIO», «555») — это подгонка под
 * знакомые вопросы: на новой теме правило молчит. Признак общий для любой темы, а узкий вопрос
 * «да или нет» маленькая модель решает надёжно, особенно со схемой JSON.
 *
 * Как: один служебный запрос со схемой — по каждому признаку «да» или «нет». Правило хода
 * в rules.md включается полем `признак:`. Здесь только чистые функции: запрос делает вызывающий.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

/** Признаки вопроса: имя в rules.md и вопрос модели о нём. */
export const QUESTION_SIGNALS = {
  нужен_расчёт:
    "Нужно ли посчитать или сравнить числовые величины, чтобы ответить?",
  расчётная_задача:
    "Это задача: даны величины, и по ним нужно найти другую величину по формуле? Продолжение такой задачи — тоже «да».",
  нужен_факт_из_книги:
    "Нужен ли точный факт, число или определение, которое стоит сверить с книгой или документом?",
  человек_утверждает:
    "Высказывает ли человек своё утверждение, расчёт или возражение, которое нужно оценить?",
  опасность: "Есть ли в теме риск для здоровья, пожара или порчи оборудования?",
} as const;

export type QuestionSignal = keyof typeof QUESTION_SIGNALS;

export const SIGNAL_NAMES = Object.keys(QUESTION_SIGNALS) as QuestionSignal[];

export const isQuestionSignal = (name: string): name is QuestionSignal =>
  Object.hasOwn(QUESTION_SIGNALS, name);

const yesNo = { type: "string", enum: ["да", "нет"] };

const SCHEMA = jsonSchema({
  type: "object",
  properties: Object.fromEntries(SIGNAL_NAMES.map((name) => [name, yesNo])),
  required: SIGNAL_NAMES,
  additionalProperties: false,
});

/** Схема ответа: по каждому признаку «да» или «нет». */
export const SIGNALS_SCHEMA: JsonSchema = (() => {
  if (SCHEMA === null) throw new Error("схема признаков не собралась");
  return SCHEMA;
})();

/** Узкий вопрос модели о признаках; `previous` — прошлый вопрос человека, если был. */
export function buildSignalsPrompt(
  question: string,
  previous: string | null,
): string {
  const points = SIGNAL_NAMES.map(
    (name) => `- ${name}: ${QUESTION_SIGNALS[name]}`,
  ).join("\n");
  const before =
    previous === null ? "" : `Прошлый вопрос человека: «${previous}»\n`;
  return (
    "Оцени вопрос человека. По каждому пункту ответь «да» или «нет», ничего не объясняй.\n\n" +
    `${points}\n\n${before}Вопрос человека: «${question}»`
  );
}

/** Признаки с ответом «да»; null — ответ не по схеме. */
export function parseSignals(answer: string): QuestionSignal[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const answered = SIGNAL_NAMES.every(
    (name) => record[name] === "да" || record[name] === "нет",
  );
  if (!answered) return null;
  return SIGNAL_NAMES.filter((name) => record[name] === "да");
}

/**
 * Признак, при котором модели нужна страница книги целиком, а не один фрагмент: точный факт из
 * книги. Для расчёта источник — калькулятор: страницы там только удлиняли чтение (замер
 * 2026-12-15: задачи на расчёт читали до 12 тыс. токенов вместо 5–7).
 */
export const needsWholePages = (signals: readonly QuestionSignal[]): boolean =>
  signals.includes("нужен_факт_из_книги");
