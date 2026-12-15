/**
 * Тесты правил модели (rules.md): разбор файла, замена правил ядра, правила хода по словам вопроса.
 *
 * Зачем: если сломается, правило молча пропадёт из инструкции или будет приходить в каждый ход —
 * а человек правит файл и думает, что модель его видит.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-rules-"));
});

after(() => fake.close());

/** Тело запроса /api/chat, как его записала поддельная Ollama. */
interface ChatBody {
  readonly messages: readonly { role: string; content: string }[];
}

const RULES_MD = `# Правила электроники

Этот текст для человека, модель его не видит.

## esp32-факты
вид: ход
когда: GPIO, ESP32, реле
Вывод GPIO ESP32 даёт не больше 12 мА.

## схемы
вид: инструкция
Схемы рисуй только по просьбе.

## учёба
вид: инструкция
включено: нет
Задавай проверочный вопрос.

## образец-gpio
вид: образец
когда: GPIO
Вопрос: можно ли лампу на GPIO?
Ответ: только через транзистор с током базы 5 мА [platt.pdf, стр. 40].

## без-слов
вид: ход
Это правило не сработает.

## странное
вид: код
Что-то.
`;

test("the rules file: turn rules need words, a bad rule is reported and skipped", async () => {
  const { parseRules } = await import("../src/rules.js");
  const { rules, problems } = parseRules(RULES_MD);
  assert.deepEqual(
    rules.map((r) => r.name),
    ["esp32-факты", "схемы", "учёба", "образец-gpio"],
  );
  const esp = rules[0]!;
  assert.ok(esp.kind === "turn");
  assert.deepEqual(esp.when, ["GPIO", "ESP32", "реле"]);
  assert.equal(esp.text, "Вывод GPIO ESP32 даёт не больше 12 мА.");
  assert.equal(rules[2]!.enabled, false);
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /без-слов.*нет «когда»/);
  assert.match(problems[1]!, /странное.*вид «код»/);
  assert.deepEqual(parseRules(""), { rules: [], problems: [] });
});

test("a subject rule replaces the core rule of the same name, or switches it off", async () => {
  const { DEFAULT_RULES, listInstructionTexts, mergeRules, parseRules } =
    await import("../src/rules.js");
  const merged = mergeRules(DEFAULT_RULES, parseRules(RULES_MD).rules);
  const texts = listInstructionTexts(merged);
  assert.ok(texts.includes("Схемы рисуй только по просьбе."));
  assert.ok(!texts.some((t) => t.includes("```mermaid")));
  assert.ok(!texts.some((t) => t.includes("проверочный вопрос")));
  assert.ok(texts.some((t) => t.includes("search_library")));
  assert.equal(merged.at(-1)!.name, "образец-gpio");
});

test("a turn rule fires on its words, case and ё aside", async () => {
  const {
    buildExamplesBlock,
    buildTurnRulesBlock,
    parseRules,
    pickExamples,
    pickTurnRules,
  } = await import("../src/rules.js");
  const { rules } = parseRules(RULES_MD);
  const names = (q: string) => pickTurnRules(rules, q).map((r) => r.name);
  assert.deepEqual(names("Можно ли реле на gpio5?"), ["esp32-факты"]);
  const examples = pickExamples(rules, "Можно ли реле на gpio5?");
  assert.deepEqual(
    examples.map((r) => r.name),
    ["образец-gpio"],
  );
  assert.equal(buildExamplesBlock([]), "");
  assert.match(
    buildExamplesBlock(examples),
    /<образец>\nТак выглядит хороший ответ[\s\S]*5 мА[\s\S]*<\/образец>$/,
  );
  assert.deepEqual(names("Что такое резистор?"), []);
  const rule = parseRules("## ё\nвид: ход\nкогда: Ёмкость\nтекст").rules;
  assert.equal(pickTurnRules(rule, "какая емкость").length, 1);
  assert.equal(buildTurnRulesBlock([]), "");
  assert.match(
    buildTurnRulesBlock(pickTurnRules(rules, "ESP32")),
    /<правила хода>\nВ этом ответе соблюдай:\n- Вывод GPIO/,
  );
});

test("the chat sends instruction rules in the system prompt and turn rules with the question only", async () => {
  const { Workbench, plainText } = await import("../src/chat/workbench.js");
  const { defineSubject } = await import("../src/subject.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
  const subject = defineSubject({
    id: "test",
    title: "Тест",
    persona: "Ты помощник.",
    rules: RULES_MD,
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
    tools: () => [],
  });
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: () => {},
  };
  const bench = new Workbench({} as never, io, subject);
  assert.equal(await bench.start(), null);
  const signal = new AbortController().signal;
  const opts = { sources: false };

  await bench.ask("Можно ли реле на GPIO5?", () => {}, signal, opts);
  const first = fake.chats.at(-1) as unknown as ChatBody;
  const system = first.messages[0]!.content;
  // Замена встаёт на место правила ядра: порядок инструкции не меняется.
  assert.match(
    system,
    /^Ты помощник\.\nФакты из книг[^\n]*\nСхемы рисуй только по просьбе\./,
  );
  assert.ok(!system.includes("12 мА"));
  assert.match(first.messages.at(-1)!.content, /<правила хода>[\s\S]*12 мА/);
  assert.match(first.messages.at(-1)!.content, /<образец>[\s\S]*5 мА/);
  assert.deepEqual(bench.rules().fired, ["esp32-факты", "образец-gpio"]);
  // Числа образца — не источник для проверки чисел: в факты хода идут только правила хода.
  assert.deepEqual(bench.lastFacts()?.rules, [
    "Вывод GPIO ESP32 даёт не больше 12 мА.",
  ]);
  assert.equal(bench.rules().problems.length, 2);
  // В конспект правила хода и образцы не попадают.
  assert.equal(
    plainText(first.messages.at(-1)!.content),
    "Можно ли реле на GPIO5?",
  );

  await bench.ask("А что такое резистор?", () => {}, signal, opts);
  const second = fake.chats.at(-1) as unknown as ChatBody;
  assert.ok(!second.messages.at(-1)!.content.includes("<правила хода>"));
  assert.ok(!second.messages.at(-1)!.content.includes("<образец>"));
  assert.deepEqual(bench.rules().fired, []);
  bench.close();
});
