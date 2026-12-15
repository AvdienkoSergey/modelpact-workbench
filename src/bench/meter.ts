/**
 * Счётчик запросов к Ollama для `wb bench`: сколько токенов прочитано и написано за ход.
 *
 * Зачем: время хода складывается из чтения запроса и написания ответа. Только счётчики Ollama
 * показывают, сколько начала запроса взято из кэша, а сколько прочитано заново.
 *
 * Как: `fetch`, который отдаёт ответ /api/chat как есть, а его копию дочитывает сам и берёт
 * счётчики из последней строки. Чат читает свой ответ потоком, как обычно.
 */
import { parseChatTiming, type ChatTiming } from "../ollama.js";

export interface ChatMeter {
  /** Передаётся в Workbench вместо обычного fetch. */
  readonly fetch: typeof globalThis.fetch;
  /** Счётчики запросов с прошлого вызова; ждёт, пока дочитаются начатые ответы. */
  readonly take: () => Promise<ChatTiming[]>;
}

const requestUrl = (input: Parameters<typeof globalThis.fetch>[0]): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

/** Последняя непустая строка ответа как JSON: в потоке Ollama там счётчики; не JSON — null. */
export function parseLastLine(text: string): unknown {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1);
  if (last === undefined) return null;
  try {
    return JSON.parse(last) as unknown;
  } catch {
    return null;
  }
}

async function readTiming(response: Response): Promise<ChatTiming> {
  const text = await response.text();
  return parseChatTiming(parseLastLine(text));
}

export function createChatMeter(
  base: typeof globalThis.fetch = globalThis.fetch,
): ChatMeter {
  let pending: Promise<ChatTiming>[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await base(input, init);
    const isChat = requestUrl(input).endsWith("/api/chat");
    if (isChat && response.ok) pending.push(readTiming(response.clone()));
    return response;
  };
  const take = async (): Promise<ChatTiming[]> => {
    const taken = pending;
    pending = [];
    return Promise.all(taken);
  };
  return { fetch, take };
}

/** Счётчики нескольких запросов одного хода (раунды инструментов), сложенные вместе. */
export function sumTimings(timings: readonly ChatTiming[]): ChatTiming {
  return timings.reduce(
    (sum, t) => ({
      loadSeconds: sum.loadSeconds + t.loadSeconds,
      promptTokens: sum.promptTokens + t.promptTokens,
      promptSeconds: sum.promptSeconds + t.promptSeconds,
      answerTokens: sum.answerTokens + t.answerTokens,
      answerSeconds: sum.answerSeconds + t.answerSeconds,
    }),
    parseChatTiming(null),
  );
}
