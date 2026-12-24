/**
 * Кто отвечает за наставника. Обычно Claude из WB_CLOUD_CHAIN, а если он недоступен (нет сети,
 * кончился бюджет, WB_CLOUD=off) — локальная модель с тем же запросом. Простые реплики локальная
 * берёт на себя всегда, см. course/local-first.ts.
 */
import type { Cloud } from "../cloud.js";

import { answerSimple, type SimpleContext } from "./local-first.js";
import type { AskTeacher, TeacherRequest } from "./teacher.js";
import type { AskModel } from "./local-model.js";

export interface TeacherModels {
  readonly cloud: Pick<Cloud, "ask">;
  readonly askLocal: AskModel;
  readonly localName: string;
  /** Отдавать ли локальной модели простые реплики. */
  readonly localFirst: boolean;
}

export interface TeacherTurn {
  /** Без неё ученик не знал бы, что ответа ещё ждать. */
  readonly showWaiting: (label: string) => void;
  readonly signal: AbortSignal;
  /** Можно ли отвечать локальной моделью; нет — недоступное облако становится ошибкой CloudUnavailable. */
  readonly localAllowed: boolean;
}

export class CloudUnavailable extends Error {}

type TeacherText = Awaited<ReturnType<AskTeacher>>;

export function createAskTeacher(
  { cloud, askLocal, localName, localFirst }: TeacherModels,
  turn: TeacherTurn,
): AskTeacher {
  /** Не ответило один раз — в этом ходе больше не пробуем: ученик ждёт. */
  let cloudFailure: string | null = null;
  /** Своя модель пробует один раз за ход: отданное сильной к ней не возвращается. */
  let canTryOwn = localFirst;

  const askCloud = async (
    request: TeacherRequest,
  ): Promise<TeacherText | null> => {
    turn.showWaiting("наставник думает");
    const { system, prompt, task, schema, accept } = request;
    const answer = await cloud.ask({
      system,
      prompt: `${prompt}\n\n${task}`,
      schema,
      accept,
      signal: turn.signal,
    });
    turn.signal.throwIfAborted();
    if (answer.kind === "answered")
      return { text: answer.text, by: answer.side };
    cloudFailure = answer.reason;
    return null;
  };

  /** Своя модель не справилась по любой причине — это не беда ученика: null, и отвечает сильная. */
  const askOwnFirst = async (
    simple: SimpleContext,
  ): Promise<TeacherText | null> => {
    canTryOwn = false;
    turn.showWaiting(`${localName} читает реплику`);
    const text = await answerSimple(simple, (prompt, schema) =>
      askLocal(prompt, schema, turn.signal),
    ).catch(() => null);
    turn.signal.throwIfAborted();
    return text === null ? null : { text, by: localName };
  };

  return async (request) => {
    const own =
      canTryOwn && request.simple !== null
        ? await askOwnFirst(request.simple)
        : null;
    if (own !== null) return own;
    const answered = cloudFailure === null ? await askCloud(request) : null;
    if (answered !== null) return answered;
    if (!turn.localAllowed) throw new CloudUnavailable(cloudFailure ?? "");
    turn.showWaiting(
      `облако недоступно (${cloudFailure}), отвечает ${localName}`,
    );
    const { system, prompt, task, schema } = request;
    const text = await askLocal(
      `${system}\n\n${prompt}\n\n${task}`,
      schema,
      turn.signal,
    );
    return { text, by: `${localName}, облако недоступно: ${cloudFailure}` };
  };
}
