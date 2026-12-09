/**
 * Как строится инструмент: инструменты ядра и предмета проходят через одну обёртку.
 *
 * Зачем: человек должен видеть, что делает модель, а модель — иметь возможность исправить вызов.
 * Поэтому каждый инструмент:
 * - не бросает исключений: ошибка уходит модели текстом, и она может исправить вызов
 *   (исключение в провайдере обрывает ход);
 * - сообщает интерфейсу о вызове и результате;
 * - обрезает длинный результат до config.maxToolChars.
 *
 * Как: инструмент описывается как `ToolSpec` (`defineTool`), `wrapTool` превращает его в Tool
 * из modelpact с обёрткой выше.
 */
import { jsonSchema, type JsonSchema, type Tool } from "modelpact";

import { config } from "../config.js";
import { describeError } from "../errors.js";
import type { KnowledgeStore } from "../kb/store.js";

export interface ToolContext {
  readonly store: KnowledgeStore;
  /** Спросить человека «да/нет» в терминале. */
  readonly confirm: (question: string) => Promise<boolean>;
  readonly currentProject: () => string | null;
  readonly setProject: (slug: string) => void;
  /** Включить навык из skills/; возвращает текст навыка или null, если такого нет. */
  readonly loadSkill: (name: string) => string | null;
  readonly onCall: (name: string, args: Record<string, unknown>) => void;
  readonly onResult: (name: string, ok: boolean, preview: string) => void;
  /**
   * Показать человеку картинку, которую сделал инструмент (график симуляции): в терминале, если он
   * умеет, иначе путь к файлу. `caption` — строки под картинкой (могут быть с цветом ANSI).
   */
  readonly showImage: (png: string, caption: readonly string[]) => Promise<void>;
}

export type ToolArgs = Record<string, unknown>;

/** Инструмент без обёртки: `run` может бросить — обёртка отдаст ошибку модели текстом. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly run: (args: ToolArgs, signal: AbortSignal) => Promise<string> | string;
}

/** Только проверяет форму типами; инструмент — обычный объект. */
export const defineTool = (spec: ToolSpec): ToolSpec => spec;

/** Схема объекта с этими свойствами и никакими другими. */
export const objectSchema = (shape: Record<string, unknown>): JsonSchema => {
  const built = jsonSchema({ type: "object", additionalProperties: false, ...shape });
  if (built === null) throw new Error("bad schema");
  return built;
};

/** Обязательный строковый параметр без пробелов по краям. */
export const requireString = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`нужен параметр ${name} (строка)`);
  return value.trim();
};

/** Необязательный строковый параметр: пустая строка считается «не задан». */
export const readOptionalString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const clipToolText = (text: string): string =>
  text.length <= config.maxToolChars
    ? text
    : `${text.slice(0, config.maxToolChars)}\n…[обрезано, всего ${text.length} символов]`;

const toToolError = (error: unknown): string => `Ошибка: ${describeError(error)}`;

/** spec → Tool из modelpact: показывает вызов, возвращает ошибку текстом, обрезает длинный результат. */
export function wrapTool(spec: ToolSpec, ctx: Pick<ToolContext, "onCall" | "onResult">): Tool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    execute: async (args, signal) => {
      ctx.onCall(spec.name, args);
      try {
        // Сигнал хода идёт дальше в инструмент: отменённый ход останавливает и чтение, и поиск по файлам.
        const turnSignal = signal ?? new AbortController().signal;
        const output = await spec.run(args, turnSignal);
        const text = clipToolText(output);
        ctx.onResult(spec.name, true, text);
        return text;
      } catch (error) {
        const message = toToolError(error);
        ctx.onResult(spec.name, false, message);
        return message;
      }
    },
  };
}
