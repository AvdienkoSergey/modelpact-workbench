/**
 * Эталонные задания для `wb doctor --models`: что даёт предмет.
 *
 * Зачем: ядро меряет скорость и окно само, а годится ли модель для темы, знает только предмет:
 * какие калькуляторы она должна вызвать, на какие вопросы обязана ответить верно, какие ответы
 * проверяющий должен забраковать.
 */
import type { TurnFacts } from "../chat/check.js";
import type { ToolArgs, ToolSpec } from "../tools/define.js";

/** Задача на калькулятор: модель должна вызвать `tool` с теми же числами и донести результат до ответа. */
export interface ToolTask {
  readonly question: string;
  readonly tool: string;
  readonly args: ToolArgs;
  /** Что должно быть в итоговом ответе: число из результата калькулятора. */
  readonly answer: RegExp;
}

/** Вопрос с известным ответом: в ответе должно быть всё из `must` и ничего из `mustNot`. */
export interface KnowledgeQuestion {
  /** Коротко, о чём вопрос: «реле к GPIO». */
  readonly topic: string;
  readonly question: string;
  readonly must: readonly RegExp[];
  readonly mustNot?: readonly RegExp[];
}

/** Ответ, про который известно, плохой он или хороший: на нём проверяется модель-проверяющий. */
export interface ReviewerCase {
  readonly id: string;
  readonly bad: boolean;
  readonly facts: TurnFacts;
}

export interface ModelCheckSet {
  /** Инструменты предмета без обёртки чата: задачи вызывают их напрямую. */
  readonly tools: () => readonly ToolSpec[];
  readonly toolTasks: readonly ToolTask[];
  readonly questions: readonly KnowledgeQuestion[];
  readonly reviewerCases: readonly ReviewerCase[];
}
