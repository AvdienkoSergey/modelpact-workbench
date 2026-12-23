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

## опасное
вид: ход
признак: опасность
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
признак: опасность, нужен_расчёт
Вопрос: можно ли лампу на GPIO?
Ответ: только через транзистор с током базы 5 мА [platt.pdf, стр. 40].

## без-признака
вид: ход
Это правило не сработает.

## по-словам
вид: ход
когда: реле
Слова больше не включают правило.

## чужой-признак
вид: ход
признак: реле
Такого признака нет.

## странное
вид: код
Что-то.
`;

test("the study rule gives the model a ready question, not a phrase about itself to copy", async () => {
  const { DEFAULT_RULES } = await import("../src/rules.js");
  const study = DEFAULT_RULES.find((rule) => rule.name === "учёба")!;
  assert.match(study.text, /«Сохранить это в конспект\?»/);
  assert.doesNotMatch(study.text, /предложи сохранить/iu);
});

test("the rules file: turn rules need signals, words and unknown signals are reported", async () => {
  const { parseRules } = await import("../src/rules.js");
  const { rules, problems } = parseRules(RULES_MD);
  assert.deepEqual(
    rules.map((r) => r.name),
    ["опасное", "схемы", "учёба", "образец-gpio"],
  );
  const danger = rules[0]!;
  assert.ok(danger.kind === "turn");
  assert.deepEqual(danger.signals, ["опасность"]);
  assert.equal(danger.text, "Вывод GPIO ESP32 даёт не больше 12 мА.");
  assert.equal(rules[2]!.enabled, false);
  assert.equal(problems.length, 4);
  assert.match(problems[0]!, /без-признака.*нет «признак»/);
  assert.match(problems[1]!, /по-словам.*«когда» по словам больше нет/);
  assert.match(problems[2]!, /чужой-признак.*признака «реле» нет/);
  assert.match(problems[3]!, /странное.*вид «код»/);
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

test("a turn rule and an example fire on the question's signals", async () => {
  const {
    buildExamplesBlock,
    buildTurnRulesBlock,
    parseRules,
    pickExamples,
    pickTurnRules,
  } = await import("../src/rules.js");
  const { rules } = parseRules(RULES_MD);
  const names = (signals: Parameters<typeof pickTurnRules>[1]) =>
    pickTurnRules(rules, signals).map((r) => r.name);
  assert.deepEqual(names(["опасность"]), ["опасное"]);
  assert.deepEqual(names(["нужен_факт_из_книги"]), []);
  const examples = pickExamples(rules, ["нужен_расчёт"]);
  assert.deepEqual(
    examples.map((r) => r.name),
    ["образец-gpio"],
  );
  assert.equal(buildExamplesBlock([]), "");
  assert.match(
    buildExamplesBlock(examples),
    /<образец>\nТак выглядит хороший ответ[\s\S]*5 мА[\s\S]*<\/образец>$/,
  );
  assert.equal(buildTurnRulesBlock([]), "");
  assert.match(
    buildTurnRulesBlock(pickTurnRules(rules, ["опасность"])),
    /<правила хода>\nВ этом ответе соблюдай:\n- Вывод GPIO/,
  );
});

test("signals come from a yes/no answer by the schema; anything else is not read", async () => {
  const { buildSignalsPrompt, parseSignals } =
    await import("../src/chat/signals.js");
  assert.deepEqual(
    parseSignals(
      '{"нужен_расчёт":"да","расчётная_задача":"нет","нужен_факт_из_книги":"нет","человек_утверждает":"нет","опасность":"да"}',
    ),
    ["нужен_расчёт", "опасность"],
  );
  assert.equal(parseSignals('{"нужен_расчёт":"да"}'), null);
  assert.equal(parseSignals("да"), null);
  const prompt = buildSignalsPrompt("А если 9 В?", "Какой резистор нужен?");
  assert.match(prompt, /Прошлый вопрос человека: «Какой резистор нужен\?»/);
  assert.match(prompt, /- опасность: /);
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
  const store = { stats: () => ({ chunks: 0 }) };
  const bench = new Workbench(store as never, io, subject);
  assert.equal(await bench.start(), null);
  const signal = new AbortController().signal;
  const opts = {};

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
  // Признаки вопроса: цифра → нужен_расчёт, «реле» → опасность (так отвечает поддельная модель).
  assert.deepEqual(bench.rules().signals, ["нужен_расчёт", "опасность"]);
  assert.deepEqual(bench.rules().fired, ["расчёт", "опасное", "образец-gpio"]);
  // Числа образца — не источник для проверки чисел: в факты хода идут только правила хода.
  const turnRules = bench.lastFacts()?.rules ?? [];
  assert.equal(turnRules.length, 2);
  assert.match(turnRules[0]!, /calculate/);
  assert.equal(turnRules[1], "Вывод GPIO ESP32 даёт не больше 12 мА.");
  assert.equal(bench.rules().problems.length, 4);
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
