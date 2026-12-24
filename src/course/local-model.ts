/**
 * Один запрос локальной модели с ответом по схеме JSON.
 *
 * Зачем: она заменяет наставника, когда облако недоступно. Всё, что нужно для ответа, лежит в запросе.
 */
import { config } from "../config.js";
import { trackOllama } from "../requests.js";

/** `schema` — схема JSON для ответа. */
export type AskModel = (
  prompt: string,
  schema: object,
  signal: AbortSignal,
) => Promise<string>;

const TIMEOUT_MS = 180_000;
/** Запрос виден в очереди боковой панели, как и остальные. */
const trackedFetch = trackOllama();

function readContent(data: unknown): string {
  const message = (data as { message?: { content?: unknown } } | null)?.message;
  if (typeof message?.content !== "string" || message.content.trim() === "")
    throw new Error("модель вернула пустой ответ, повторите");
  return message.content.trim();
}

export const askLocalModel: AskModel = async (prompt, schema, signal) => {
  const body = {
    model: config.models.main,
    messages: [{ role: "user", content: prompt }],
    stream: false,
    think: false,
    // То же окно, что у чата: с другим Ollama загрузила бы модель заново.
    options: { num_ctx: config.contextWindow, temperature: 0 },
    format: schema,
  };
  const response = await trackedFetch(`${config.host}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new Error(`Ollama не ответила на ${config.host}`, { cause: error });
  });
  if (!response.ok)
    throw new Error(`Ollama: ${response.status} ${await response.text()}`);
  const data: unknown = await response.json();
  return readContent(data);
};
