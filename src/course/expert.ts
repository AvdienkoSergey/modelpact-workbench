/**
 * Большая работа для сильной модели: составить программу, написать урок, проверить его.
 *
 * Зачем: в отличие от ответа наставника, локальная модель здесь не замена. Программа или урок с
 * ошибками хуже, чем их отсутствие, поэтому без облака работа не начинается.
 */
import type { JsonSchema } from "modelpact";

import type { Cloud } from "../cloud.js";

/** Что видно человеку, пока модель работает, и как её остановить. */
export interface Work {
  readonly say: (text: string) => void;
  /** null — работу начала команда: прервать её нечем. */
  readonly signal: AbortSignal | null;
}

export interface ExpertRequest<T> {
  readonly system: string;
  readonly prompt: string;
  readonly schema: JsonSchema;
  /** Ответ модели → данные; бросает, если ответ не по форме. */
  readonly parse: (answer: unknown) => T;
}

export type AskExpert = <T>(
  request: ExpertRequest<T>,
  signal: AbortSignal | null,
) => Promise<T>;

function canParse<T>(
  answer: string,
  parse: ExpertRequest<T>["parse"],
): boolean {
  try {
    parse(JSON.parse(answer));
    return true;
  } catch {
    return false;
  }
}

export const createAskExpert =
  (cloud: Pick<Cloud, "ask">): AskExpert =>
  async ({ system, prompt, schema, parse }, signal) => {
    const answer = await cloud.ask({
      system,
      prompt,
      schema,
      accept: (text) => canParse(text, parse),
      ...(signal === null ? {} : { signal }),
    });
    signal?.throwIfAborted();
    if (answer.kind === "unavailable")
      throw new Error(
        `для этого нужен Claude, а он недоступен: ${answer.reason}`,
      );
    return parse(JSON.parse(answer.text));
  };
