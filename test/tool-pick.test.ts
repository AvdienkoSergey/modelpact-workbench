/**
 * Тесты подбора инструментов под вопрос: лучшие из каждой группы, недавние и обязательные.
 *
 * Зачем: если сломается, модель снова получит все два десятка описаний (и расфокусируется) — или,
 * хуже, не получит калькулятор, который нужен, и посчитает в уме.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-tools-"));
});

after(() => fake.close());

test("the pick takes the best of each group, keeps recent and required tools, in tool order", async () => {
  const { pickToolNames, isSameToolSet } =
    await import("../src/chat/tool-pick.js");
  const names = pickToolNames({
    groups: [
      {
        scores: [
          { name: "ohms_law", score: 0.4 },
          { name: "led_resistor", score: 0.9 },
          { name: "rc_filter", score: 0.1 },
        ],
        count: 1,
      },
      {
        scores: [
          { name: "search_library", score: 0.3 },
          { name: "write_project_file", score: 0.2 },
        ],
        count: 1,
      },
    ],
    recent: ["rc_filter"],
    required: ["write_project_file"],
    order: [
      "search_library",
      "ohms_law",
      "led_resistor",
      "rc_filter",
      "write_project_file",
    ],
  });
  assert.deepEqual(names, [
    "search_library",
    "led_resistor",
    "rc_filter",
    "write_project_file",
  ]);
  assert.ok(isSameToolSet(["a", "b"], ["b", "a"]));
  assert.ok(!isSameToolSet(["a"], ["a", "b"]));
});

/** Тело запроса /api/chat, как его записала поддельная Ollama. */
interface ChatBody {
  readonly tools?: readonly { function: { name: string } }[];
}

test("the chat sends only the tools picked for the question", async () => {
  const { Workbench } = await import("../src/chat/workbench.js");
  const { defineSubject } = await import("../src/subject.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
  const { defineTool, objectSchema } = await import("../src/tools/define.js");
  const calculator = (name: string, description: string) =>
    defineTool({
      name,
      description,
      inputSchema: objectSchema({ properties: {} }),
      run: () => `${name}\nVout = 3.84 V`,
    });
  const subject = defineSubject({
    id: "test",
    title: "Тест",
    persona: "Ты помощник.",
    summaryFocus: "Сожми.",
    project: {
      noun: { one: "проект", of: "проекта", many: "проектов" },
      template: "# {{name}}",
      example: "пример",
      files: "заметки",
      sampleFile: "notes.md",
    },
    quantities: NO_QUANTITIES,
    reviewer: NO_REVIEWER_BRIEF,
    tools: () => [
      calculator("voltage_divider", "Делитель напряжения из двух резисторов"),
      calculator("led_resistor", "Резистор для светодиода"),
      calculator("rc_filter", "Частота среза RC-фильтра"),
      calculator("resistor_colors", "Цветовая маркировка резистора"),
      calculator("timer_555", "Частота таймера 555"),
    ],
  });
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: () => {},
  };
  const bench = new Workbench(
    { stats: () => ({ chunks: 0 }) } as never,
    io,
    subject,
  );
  assert.equal(await bench.start(), null);
  // До первого вопроса инструментов нет: прогрев читает только инструкцию.
  assert.deepEqual(bench.chatPrefix()?.tools, []);
  const signal = new AbortController().signal;

  await bench.ask(
    "Делитель напряжения: 12 В, 10 кОм и 4.7 кОм?",
    () => {},
    signal,
  );
  const body = fake.chats.at(-1) as unknown as ChatBody;
  const sent = (body.tools ?? []).map((tool) => tool.function.name);
  assert.ok(sent.includes("voltage_divider"), sent.join(", "));
  // 3 инструмента предмета, 2 ядра и calculate, который есть всегда, вместо всех 18.
  assert.ok(sent.includes("calculate"), sent.join(", "));
  assert.equal(sent.length, 6);

  // Продолжение без слов калькулятора: вызванный в прошлом ходе инструмент остаётся.
  await bench.ask("А если 9?", () => {}, signal);
  const next = fake.chats.at(-1) as unknown as ChatBody;
  const nextSent = (next.tools ?? []).map((tool) => tool.function.name);
  assert.ok(nextSent.includes("voltage_divider"), nextSent.join(", "));
  bench.close();

  // Инструкция называет навыки, поэтому подключить их можно в любом ходе.
  const { SKILLS_DIR } = await import("../src/skills.js");
  await mkdir(SKILLS_DIR, { recursive: true });
  await writeFile(
    join(SKILLS_DIR, "конспекты.md"),
    "---\nname: конспекты\ndescription: как сжимать\n---\nСожми.\n",
  );
  const skilled = new Workbench(
    { stats: () => ({ chunks: 0 }) } as never,
    io,
    subject,
  );
  assert.equal(await skilled.start(), null);
  await skilled.ask("Делитель напряжения?", () => {}, signal);
  const offered = skilled.chatPrefix()?.tools.map((tool) => tool.name) ?? [];
  assert.ok(offered.includes("load_skill"), offered.join(", "));
  assert.ok(!sent.includes("load_skill"));
  skilled.close();
});
