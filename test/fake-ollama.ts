/**
 * Поддельная Ollama для тестов: отвечает на /api/tags, /api/embed и /api/chat в той же форме, что
 * настоящая, и записывает запросы, чтобы тесты их проверяли.
 *
 * Зачем: тестам не нужны настоящая модель и GPU, а ответ каждый раз один и тот же.
 */
import { createServer, type Server } from "node:http";

export interface FakeOllama {
  readonly url: string;
  readonly chats: Record<string, unknown>[];
  readonly close: () => Promise<void>;
}

/** Ход решения из ответа модели на задачу о маятнике: счёт в уме, sin вместо tg, ответа нет. */
export const PENDULUM_ANSWER = [
  "Заряд $q = 10^{-8}$ Кл, расстояние $r = 10$ см $= 0,1$ м, масса $m = 0,1$ г $= 0,0001$ кг.",
  String.raw`Расчёт: $F_e = (9 \cdot 10^9) \cdot (10^{-8})^2 / (0,1)^2 = 9 \cdot 10^9 \cdot 10^{-16} / 0,01 = 9 \cdot 10^{-7} / 0,01 = 0,09$ Н.`,
  String.raw`Расчёт: $F_g = 0,0001 \cdot 9,81 = 0,000981$ Н.`,
  String.raw`$\sin(\alpha) = 0,09 / 0,000981 \approx 91,7$.`,
  "Значение синуса не может быть больше 1: такой маятник просто отлетит в сторону.",
].join("\n");

const DIMS = 64;
/** «Эмбеддинг» как мешок слов: похожие тексты дают похожие векторы. */
export const fakeVector = (text: string): number[] => {
  const vector = new Array<number>(DIMS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []) {
    let hash = 0;
    for (const ch of word.slice(0, 6))
      hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    vector[hash % DIMS]! += 1;
  }
  return vector;
};

export async function startFakeOllama(): Promise<FakeOllama> {
  const chats: Record<string, unknown>[] = [];
  // Память загруженной модели: 8 ГБ весов + 80 КБ на токен окна; на GPU помещается 14 ГБ.
  let loadedWindow = 0;
  const sizeFor = (window: number) => 8e9 + window * 80_000;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const body =
        raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
      if (req.url === "/api/tags") {
        res.end(
          JSON.stringify({
            models: ["gemma4:12b", "granite4:350m", "bge-m3:latest"].map(
              (name) => ({ name, model: name, digest: `sha-${name}` }),
            ),
          }),
        );
        return;
      }
      if (req.url === "/api/show") {
        res.end(
          JSON.stringify({
            capabilities: ["completion", "tools", "vision"],
            model_info: {
              "general.architecture": "gemma4",
              "gemma4.context_length": 131072,
            },
          }),
        );
        return;
      }
      if (req.url === "/api/generate") {
        const window = (body.options as { num_ctx?: number } | undefined)
          ?.num_ctx;
        if (window !== undefined) loadedWindow = window;
        res.end(JSON.stringify({ done: true, done_reason: "load" }));
        return;
      }
      if (req.url === "/api/ps") {
        const size = sizeFor(loadedWindow);
        res.end(
          JSON.stringify({
            models: [
              {
                name: "gemma4:12b",
                model: "gemma4:12b",
                size,
                size_vram: Math.min(size, 14e9),
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/api/embed") {
        const input = body.input as string[];
        res.end(JSON.stringify({ embeddings: input.map(fakeVector) }));
        return;
      }
      if (req.url === "/api/chat") {
        chats.push(body);
        // Проверяющий (слой 2) просит JSON по схеме.
        // Сборка графа знаний: список понятий и выбор источников из кандидатов.
        const schemaProps =
          (body.format as { properties?: Record<string, unknown> } | undefined)
            ?.properties ?? {};
        if ("нужен_расчёт" in schemaProps) {
          // Признаки вопроса (chat/signals.ts): «да» по простым приметам вопроса.
          const messages = body.messages as { content: string }[];
          const prompt = messages.at(-1)?.content ?? "";
          const question = prompt.split("Вопрос человека:").at(-1) ?? "";
          const yes = (hit: boolean) => (hit ? "да" : "нет");
          const signals = {
            нужен_расчёт: yes(/\d/.test(question)),
            расчётная_задача: yes(/маятник/i.test(question)),
            нужен_факт_из_книги: yes(/книг/i.test(question)),
            человек_утверждает: yes(/я думаю|по-моему/i.test(question)),
            опасность: yes(/реле|220|литий/i.test(question)),
          };
          res.end(
            JSON.stringify({
              message: { role: "assistant", content: JSON.stringify(signals) },
              done: true,
              done_reason: "stop",
            }),
          );
          return;
        }
        if ("concepts" in schemaProps) {
          const concepts = [
            { title: "электрический ток", keywords: ["ток"], requires: [] },
            {
              title: "реле",
              keywords: ["реле"],
              requires: ["электрический ток", "двоичный сумматор"],
            },
            {
              title: "двоичный сумматор",
              keywords: ["сумматор"],
              requires: ["реле"],
            },
          ];
          res.end(
            JSON.stringify({
              message: {
                role: "assistant",
                content: JSON.stringify({ concepts }),
              },
              done: true,
              done_reason: "stop",
            }),
          );
          return;
        }
        if ("sources" in schemaProps && "summary" in schemaProps) {
          const node = {
            summary: "суть понятия",
            sources: [
              { id: "c1", role: "практика" },
              { id: "c99", role: "теория" },
            ],
            requires: [],
            lab: {
              goal: "собрать и проверить",
              parts: ["реле 5 В"],
              steps: ["подать 5 В"],
              measure: ["ток катушки"],
              safety: "до 12 В",
            },
          };
          res.end(
            JSON.stringify({
              message: { role: "assistant", content: JSON.stringify(node) },
              done: true,
              done_reason: "stop",
            }),
          );
          return;
        }
        if (body.format !== undefined) {
          const verdict = {
            verdict: "wrong",
            issues: [
              {
                kind: "ошибка",
                claim: "47 Ом",
                problem: "47 Ом — опасно мало: ток около 150 мА",
                correct: "390 Ом",
                danger: true,
              },
              {
                kind: "неточность",
                claim: "резистор",
                problem: "не сказано про мощность",
                correct: "",
                danger: false,
              },
              {
                kind: "верно",
                claim: "9 В",
                problem: "совпадает с вопросом",
                correct: "",
                danger: false,
              },
            ],
          };
          res.end(
            JSON.stringify({
              message: { role: "assistant", content: JSON.stringify(verdict) },
              done: true,
              done_reason: "stop",
            }),
          );
          return;
        }
        const messages = body.messages as {
          role: string;
          content: string;
          images?: string[];
        }[];
        const last = messages[messages.length - 1]!;
        const lines: Record<string, unknown>[] = [];
        const say = (text: string) => {
          for (const word of text.split(/(?<= )/))
            lines.push({
              message: { role: "assistant", content: word },
              done: false,
            });
        };
        const callTool = (name: string, args: Record<string, unknown>) =>
          lines.push({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{ function: { name, arguments: args } }],
            },
            done: false,
          });
        if (last.role === "tool") {
          say(`По расчёту: ${last.content.split("\n")[1] ?? last.content}`);
        } else if (
          last.content.startsWith("[автопроверка] Решение задачи неверно")
        ) {
          callTool("calculate", {
            expression: "deg(arctg(9*10^9*(10^-8)^2/0.1^2/(0.0001*9.81)))",
            unit: "°",
          });
        } else if (/маятник/i.test(last.content)) {
          // Так ответила gemma4:12b 2026-12-23: ошибка в 1000 раз и «задача невозможна».
          say(PENDULUM_ANSWER);
        } else if (
          Array.isArray(body.tools) &&
          last.content.startsWith("[автопроверка]")
        ) {
          // Просьба пересчитать числа без источника — модель вызывает калькулятор.
          lines.push({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  function: {
                    name: "led_resistor",
                    arguments: { supply_V: 9, ledVoltage_V: 2, current_mA: 20 },
                  },
                },
              ],
            },
            done: false,
          });
        } else if (
          Array.isArray(body.tools) &&
          /Делитель напряжения/i.test(last.content)
        ) {
          lines.push({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  function: {
                    name: "voltage_divider",
                    arguments: { vin_V: 12, r1_ohm: 10000, r2_ohm: 4700 },
                  },
                },
              ],
            },
            done: false,
          });
        } else if (
          Array.isArray(body.tools) &&
          /Таймер 555/i.test(last.content)
        ) {
          // Считает в уме: проверка калькуляторов должна это заметить.
          say("Частота около 7 Гц.");
        } else if (
          Array.isArray(body.tools) &&
          /светодиод/i.test(last.content)
        ) {
          lines.push({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  function: {
                    name: "led_resistor",
                    arguments: {
                      supply: "5V",
                      ledVoltage: "2V",
                      current: "20mA",
                    },
                  },
                },
              ],
            },
            done: false,
          });
        } else if (
          Array.isArray(body.tools) &&
          /как сжимать/i.test(last.content)
        ) {
          lines.push({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  function: {
                    name: "load_skill",
                    arguments: { name: "конспекты" },
                  },
                },
              ],
            },
            done: false,
          });
        } else if (last.content.includes("код стенда")) {
          say("7341");
        } else if (last.content.includes("литий-ионную")) {
          say("До 4.2 В на ячейку.");
        } else if (last.images !== undefined) {
          say(`Вижу картинку (${last.images.length} шт.).`);
        } else if (last.content.includes("Сожми эти ходы")) {
          say("- главное: резистор 150 Ω");
        } else if (last.content.includes("не рисуется")) {
          say(
            '```mermaid\nflowchart LR\n  NO["NO"] -->|"Открыто по умолчанию"| L["Лампа"]\n```',
          );
        } else if (/нарисуй сломанную схему/i.test(last.content)) {
          say(
            'Схема:\n\n```mermaid\nflowchart LR\n  NO --- "Открыто по умолчанию"\n```',
          );
        } else if (/нарисуй схему/i.test(last.content)) {
          say(
            'Вот схема:\n\n```mermaid\nflowchart LR\n  A["ESP32"] --> B["Реле"]\n```\n\nГотово.',
          );
        } else if (/запиши в readme/i.test(last.content)) {
          // Говорит, что записал файл, не вызвав инструмент, — так делала gemma в прогонах 2026-12-08.
          say("Я обновил файл README.md, таблицы заполнены.");
        } else if (/предложи помощь/i.test(last.content)) {
          say("Резистор 150 Ом.\n\nХочешь, посчитаю мощность резистора?");
        } else if (/выдумай резистор/i.test(last.content)) {
          say("Для питания 9 В возьми резистор 47 Ом.");
        } else if (/расскажи бесконечно/i.test(last.content)) {
          say("Начало очень длинного ответа");
        } else if (/название/i.test(last.content)) {
          say("Светодиоды и резисторы");
        } else {
          say("Привет из мастерской.");
        }
        const cut = /расскажи бесконечно/i.test(last.content);
        lines.push({
          message: { role: "assistant", content: "" },
          done: true,
          done_reason: cut ? "length" : "stop",
          prompt_eval_count: 1200,
          prompt_eval_duration: 2e9,
          eval_count: cut ? 8192 : 80,
          eval_duration: 4e9,
        });
        if (body.stream === false) {
          const content = lines
            .map(
              (l) =>
                (l.message as { content?: string } | undefined)?.content ?? "",
            )
            .join("");
          const calls = lines.flatMap(
            (l) =>
              (l.message as { tool_calls?: unknown[] } | undefined)
                ?.tool_calls ?? [],
          );
          res.end(
            JSON.stringify({
              ...lines.at(-1),
              message: {
                role: "assistant",
                content,
                ...(calls.length > 0 ? { tool_calls: calls } : {}),
              },
            }),
          );
          return;
        }
        res.setHeader("content-type", "application/x-ndjson");
        res.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    chats,
    close: () => new Promise((done) => server.close(() => done())),
  };
}
