/**
 * Большая работа для сильной модели: составить программу, написать урок, проверить его.
 *
 * Зачем: в отличие от ответа наставника, локальная модель здесь не замена. Программа или урок с
 * ошибками хуже, чем их отсутствие, поэтому без облака работа не начинается.
 */
import type { JsonSchema } from "modelpact";

import type { Cloud } from "../cloud.js";
import { describeError } from "../errors.js";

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

/** Ответ пришёл, но прочитать его нельзя; `reason` называет место и что ждали. */
interface Rejection {
  readonly text: string;
  readonly reason: string;
}

function findRejection<T>(
  text: string,
  parse: ExpertRequest<T>["parse"],
): Rejection | null {
  try {
    parse(JSON.parse(text));
    return null;
  } catch (error) {
    return { text, reason: describeError(error) };
  }
}

/** Ответ на несколько минут работы не выбрасывается: модель правит в нём одно место. */
const buildRepairPrompt = (
  prompt: string,
  { text, reason }: Rejection,
): string => `${prompt}

<прошлый ответ>
${text}
</прошлый ответ>

Программа не смогла прочитать прошлый ответ: ${reason}
Исправь это место и такие же ошибки в других местах, остальное не меняй. Верни ответ целиком.`;

const MAX_ATTEMPTS = 3;

export const createAskExpert =
  (cloud: Pick<Cloud, "ask">): AskExpert =>
  async ({ system, prompt, schema, parse }, signal) => {
    let request = prompt;
    let reason = "";
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const rejections: Rejection[] = [];
      const accept = (text: string): boolean => {
        const rejection = findRejection(text, parse);
        if (rejection !== null) rejections.push(rejection);
        return rejection === null;
      };
      const answer = await cloud.ask({
        system,
        prompt: request,
        schema,
        accept,
        ...(signal === null ? {} : { signal }),
      });
      signal?.throwIfAborted();
      if (answer.kind === "answered") return parse(JSON.parse(answer.text));

      const last = rejections.at(-1);
      if (last === undefined)
        throw new Error(
          `для этого нужен Claude, а он недоступен: ${answer.reason}`,
        );
      reason = last.reason;
      request = buildRepairPrompt(prompt, last);
    }
    throw new Error(
      `Claude ответил, но программа не смогла прочитать ответ, попыток: ${MAX_ATTEMPTS}. ${reason}. Повторите команду`,
    );
  };
