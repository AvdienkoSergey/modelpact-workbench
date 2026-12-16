/**
 * Тесты `wb bench`: счётчики Ollama, вердикты заданий, итог и файл замеров, прогон через чат.
 *
 * Зачем: если сломается, замер «до и после» правки харнеса будет врать — и решения о шагах хода
 * примутся по неверным числам.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;
let home: string;

before(async () => {
  fake = await startFakeOllama();
  home = await mkdtemp(join(tmpdir(), "wb-bench-"));
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = home;
});

after(() => fake.close());

const facts = (answer: string, tools: string[] = []) => ({
  question: "вопрос",
  tools: tools.map((name) => ({ name, args: {}, result: "" })),
  fragments: [],
  attachments: [],
  context: [],
  rules: [],
  answer,
});

test("the meter reads Ollama counters from the last line of a streamed answer", async () => {
  const { createChatMeter, parseLastLine, sumTimings } =
    await import("../src/bench/meter.js");
  assert.deepEqual(parseLastLine('{"a":1}\n{"b":2}\n\n'), { b: 2 });
  assert.equal(parseLastLine("не json"), null);

  const meter = createChatMeter();
  const response = await meter.fetch(`${fake.url}/api/chat`, {
    method: "POST",
    body: JSON.stringify({
      model: "gemma4:12b",
      messages: [{ role: "user", content: "привет" }],
    }),
  });
  assert.match(await response.text(), /"content":"мастерской."/);
  const [timing] = await meter.take();
  assert.equal(timing!.promptTokens, 1200);
  assert.equal(timing!.answerTokens, 80);
  assert.deepEqual(await meter.take(), []);
  assert.equal(sumTimings([timing!, timing!]).promptSeconds, 4);
});

test("a calc case needs the calculator; a question needs the right words", async () => {
  const { judgeCase } = await import("../src/bench/cases.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const calc = {
    kind: "calc" as const,
    id: "led_resistor",
    task: {
      question: "резистор?",
      tool: "led_resistor",
      args: {},
      answer: /150/,
    },
  };
  assert.deepEqual(
    judgeCase(calc, facts("Нужно 150 Ом", ["led_resistor"]), NO_QUANTITIES),
    {
      kind: "calc",
      right: true,
      calculator: "called",
      unsourced: [],
      tail: false,
    },
  );
  const inHead = judgeCase(calc, facts("Нужно 150 Ом"), NO_QUANTITIES);
  assert.equal(inHead.kind === "calc" && inHead.calculator, "skipped");

  const question = {
    kind: "question" as const,
    id: "литий",
    question: {
      topic: "литий",
      question: "до скольки?",
      must: [/4[.,]2/],
      mustNot: [/4[.,]5/],
    },
  };
  assert.equal(judgeCase(question, facts("4.2 В"), NO_QUANTITIES).right, true);
  assert.equal(
    judgeCase(question, facts("4.2 или 4.5 В"), NO_QUANTITIES).right,
    false,
  );
});

test("a formula in LaTeX counts like the same formula in plain text", async () => {
  const { isAnswerRight, replaceLatexWithText } =
    await import("../src/model-check/probe.js");
  assert.equal(
    replaceLatexWithText("$$f = \\frac{1.44}{(R_{1} + 2R_2) \\cdot C}$$"),
    "f = (1.44)/((R1 + 2R2) · C)",
  );
  const timer = {
    topic: "частота 555",
    question: "формула?",
    must: [/1[.,]44/, /R1\s*\+\s*2\s*[·*×⋅]?\s*R2/i],
  };
  assert.equal(
    isAnswerRight(timer, "$f = \\frac{1.44}{(R1 + 2 \\cdot R2) \\cdot C}$"),
    true,
  );
  assert.equal(isAnswerRight(timer, "f = 1 / ((R1 + 2*R2) * C)"), false);
});

test("a number from a turn rule has a source; the rest are listed as written", async () => {
  const { judgeCase } = await import("../src/bench/cases.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const milliamps = {
    ...NO_QUANTITIES,
    units: [["мА", "A", 1e-3]] as const,
  };
  const question = {
    kind: "question" as const,
    id: "gpio",
    question: { topic: "gpio", question: "сколько тока?", must: [/мА/] },
  };
  const answer = "Вывод даёт не больше 12 мА, а реле нужно 70 мА.";
  const ruleText = "Вывод GPIO ESP32 надёжно даёт не больше 12 мА.";
  const bare = judgeCase(question, facts(answer), milliamps);
  assert.deepEqual(bare.unsourced, ["12 мА", "70 мА"]);
  const withRule = judgeCase(
    question,
    { ...facts(answer), rules: [ruleText] },
    milliamps,
  );
  assert.deepEqual(withRule.unsourced, ["70 мА"]);
});

test("numbers from general knowledge become one note under the answer", async () => {
  const { buildUnsourcedNote } = await import("../src/chat/check.js");
  const unsourced = (raw: string) => ({
    kind: "unsourced" as const,
    level: "error" as const,
    raw,
    text: `${raw} — нет ни в расчёте`,
  });
  assert.equal(
    buildUnsourcedNote([
      unsourced("4,7 кОм"),
      unsourced("2,2 кОм"),
      unsourced("4,7 кОм"),
      { kind: "link", level: "error", text: "ссылка [3]" },
    ]),
    "Без источника, из общих знаний модели: 4,7 кОм, 2,2 кОм",
  );
  assert.equal(buildUnsourcedNote([]), null);
});

test("the summary counts shares and survives the bench file", async () => {
  const {
    summarize,
    describeSummary,
    appendRecord,
    readLastRecord,
    toSavedCase,
    median,
  } = await import("../src/bench/report.js");
  const timing = {
    loadSeconds: 0,
    promptTokens: 100,
    promptSeconds: 1,
    answerTokens: 10,
    answerSeconds: 1,
  };
  const cost = { seconds: 2, firstTokenSeconds: 1, requests: 2, timing };
  const benchCase = {
    kind: "calc" as const,
    id: "x",
    task: { question: "", tool: "x", args: {}, answer: /1/ },
  };
  const runs = [
    {
      kind: "answered",
      benchCase,
      cost,
      answer: "верно",
      verdict: {
        kind: "calc",
        right: true,
        calculator: "called",
        unsourced: ["4,7 кОм"],
        tail: true,
      },
      layers: {
        confirmed: [],
        wrong: [],
        imprecise: [],
        unconfirmed: ["4,7 кОм"],
        outcomes: [],
      },
      book: { confirmed: 1, elsewhere: 1, unsupported: 0, fixed: true },
      grading: {
        graded: 6,
        dropped: 3,
        retried: true,
        droppedCites: ["Revich, стр. 210"],
      },
    },
    {
      kind: "answered",
      benchCase,
      cost: { ...cost, seconds: 4 },
      answer: "неверно",
      verdict: {
        kind: "calc",
        right: false,
        calculator: "skipped",
        unsourced: [],
        tail: false,
      },
      layers: null,
      book: null,
      grading: { graded: 3, dropped: 1, retried: false, droppedCites: [] },
    },
    { kind: "failed", benchCase, error: "Ollama не отвечает" },
  ] as const;
  const summary = summarize(runs);
  // Неверный ответ сохраняется с текстом, верный — без.
  assert.equal("answer" in toSavedCase(runs[0]), false);
  assert.deepEqual(toSavedCase(runs[1]), {
    kind: "answered",
    id: "x",
    verdict: runs[1].verdict,
    cost: runs[1].cost,
    layers: null,
    book: null,
    grading: { graded: 3, dropped: 1, retried: false, droppedCites: [] },
    answer: "неверно",
  });
  assert.deepEqual(summary.sources, { graded: 9, dropped: 4, retried: 1 });
  assert.match(describeSummary(summary), /фрагментов не по вопросу 4 из 9/);
  assert.deepEqual(summary.book, {
    confirmed: 1,
    elsewhere: 1,
    unsupported: 0,
    fixed: 1,
  });
  assert.match(
    describeSummary(summary),
    /числа со ссылкой: подтверждено 1, о другом 1 \(найдено на другой странице 1\), исправлено ответов 1/,
  );
  // Медиана не даёт одному зависшему ходу решить итог.
  assert.equal(median([50, 720, 45]), 50);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), 0);
  assert.deepEqual(summary.calculatorCalled, { passed: 1, total: 2 });
  assert.deepEqual(summary.questionsRight, { passed: 0, total: 0 });
  assert.equal(summary.unsourced, 1);
  assert.equal(summary.tails, 1);
  assert.deepEqual(summary.layers, {
    confirmed: 0,
    wrong: 0,
    imprecise: 0,
    unconfirmed: 1,
  });
  assert.equal(summary.failed, 1);
  assert.equal(summary.medianSeconds, 3);
  assert.equal(summary.medianReadSeconds, 1);
  assert.match(
    describeSummary(summary),
    /калькулятор вызван 1\/2.*чисел без источника 1 \(слои: подтверждено 0, опровергнуто 0, неточно 0, нужен источник 1\).*чтение 1,0 с.*сбоев 1/,
  );

  const file = join(home, "data", "summary-test.jsonl");
  assert.equal(await readLastRecord(file), null);
  const record = {
    at: "2026-12-15T10:00:00.000Z",
    set: "main",
    model: "gemma4:12b",
    contextWindow: 8192,
    promptTokens: 3200,
    summary,
    cases: [],
    cache: { kind: "skipped" as const },
  };
  await appendRecord(file, record);
  await appendRecord(file, { ...record, at: "2026-12-15T11:00:00.000Z" });
  await appendRecord(file, {
    ...record,
    set: "control",
    at: "2026-12-15T12:00:00.000Z",
  });
  // Итоги разных наборов не сравнивают: основной видит свой прошлый замер, не контрольный.
  const last = await readLastRecord(file);
  assert.equal(last?.at, "2026-12-15T11:00:00.000Z");
  assert.deepEqual(last.summary, summary);
  const control = await readLastRecord(file, "control");
  assert.equal(control?.at, "2026-12-15T12:00:00.000Z");
  assert.equal(await readLastRecord(file, "другой"), null);
  await writeFile(file, '{"at":"x","summary":{"old":true}}\n');
  assert.equal(await readLastRecord(file), null);
});

test("the cache is judged by reading time next to a plain follow-up turn", async () => {
  const { isCacheKept } = await import("../src/bench/run.js");
  // Ollama counts cached tokens too: 4067 tokens in 0.5 s were read from the cache.
  const turn = (promptSeconds: number) => ({
    seconds: 1,
    firstTokenSeconds: null,
    requests: 1,
    timing: {
      loadSeconds: 0,
      promptTokens: 4067,
      promptSeconds,
      answerTokens: 0,
      answerSeconds: 0,
    },
  });
  const followUp = turn(0.5);
  assert.ok(isCacheKept(turn(0.4), followUp));
  assert.ok(isCacheKept(turn(1.8), followUp));
  assert.ok(!isCacheKept(turn(22), followUp));
});

test("wb bench runs the subject's cases through the chat and saves the record", async () => {
  const { benchCommand, parseBenchOptions, BENCH_FILE } =
    await import("../src/commands/bench.js");
  const { defineSubject } = await import("../src/subject.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
  const { defineTool, objectSchema } = await import("../src/tools/define.js");
  const divider = defineTool({
    name: "voltage_divider",
    description: "Делитель напряжения",
    inputSchema: objectSchema({ properties: {} }),
    run: () => "Делитель\nVout = 3.84 V",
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
    tools: () => [divider],
    modelCheck: {
      tools: () => [divider],
      toolTasks: [
        {
          question: "Делитель напряжения: 12 В, 10 кОм и 4.7 кОм?",
          tool: "voltage_divider",
          args: {},
          answer: /3\.84/,
        },
      ],
      questions: [
        {
          topic: "литий",
          question: "До какого напряжения заряжают литий-ионную ячейку?",
          must: [/4[.,]2/],
        },
      ],
      reviewerCases: [],
    },
  });

  assert.deepEqual(parseBenchOptions(["--runs", "3", "--no-cache"]), {
    runs: 3,
    cache: false,
    measure: "answers",
    layers: true,
    set: "main",
  });
  assert.deepEqual(
    parseBenchOptions(["--runs", "ноль", "--cites", "--no-layers"]),
    {
      runs: 1,
      cache: true,
      measure: "cites",
      layers: false,
      set: "main",
    },
  );
  assert.equal(parseBenchOptions(["--found"]).measure, "found");
  assert.equal(parseBenchOptions(["--set", "control"]).set, "control");

  // Неизвестный набор — отказ до первого запроса к модели.
  const missing = await benchCommand({} as never, subject, {
    runs: 1,
    cache: true,
    measure: "answers",
    layers: false,
    set: "control",
  });
  assert.equal(missing, false);

  const ok = await benchCommand({} as never, subject, {
    runs: 1,
    cache: true,
    measure: "answers",
    layers: false,
    set: "main",
  });
  assert.ok(ok);
  const lines = (await readFile(BENCH_FILE, "utf8")).trim().split("\n");
  const record = JSON.parse(lines.at(-1)!) as {
    set: string;
    summary: { calculatorCalled: unknown; calcRight: unknown };
    cases: { kind: string; cost?: { requests: number } }[];
    cache: { kind: string };
  };
  assert.equal(record.set, "main");
  assert.deepEqual(record.summary.calculatorCalled, { passed: 1, total: 1 });
  assert.deepEqual(record.summary.calcRight, { passed: 1, total: 1 });
  // Признаки вопроса, вызов калькулятора, ответ.
  assert.equal(record.cases[0]!.cost!.requests, 3);
  assert.equal(record.cache.kind, "measured");
});

test("cite bench: a sentence of the page is a «yes» there and a «no» two pages on", async () => {
  const { buildCiteCases, findClaimSentence } =
    await import("../src/bench/cites.js");
  const long =
    "Конденсатор заряжается через резистор, и напряжение на нём растёт по экспоненте.";
  assert.equal(findClaimSentence(`Рис. 3. ${long} Коротко.`), long);
  assert.equal(findClaimSentence("Таблица 1. R1 = 10 кОм."), null);

  const page = (n: number, text: string) => ({
    path: "platt.pdf",
    page: n,
    text,
  });
  const book = {
    path: "platt.pdf",
    pages: [
      page(1, long),
      page(2, "Продолжение."),
      page(3, "Про реле и катушку."),
    ],
  };
  const cases = buildCiteCases([book], 1);
  assert.deepEqual(
    cases.map((c) => [c.page.page, c.expected]),
    [
      [1, "confirmed"],
      [3, "rejected"],
    ],
  );
});

test("cite bench summary: a false «yes» and a missed one are counted apart", async () => {
  const { summarizeCiteMode } = await import("../src/bench/cites.js");
  const run = (
    expected: "confirmed" | "rejected",
    verdict: "confirmed" | "rejected" | "unclear" | null,
  ) => ({ mode: "json" as const, expected, verdict, seconds: 2 });
  const summary = summarizeCiteMode("json", [
    run("confirmed", "confirmed"),
    run("confirmed", "unclear"),
    run("rejected", "confirmed"),
    run("rejected", null),
  ]);
  assert.deepEqual(summary, {
    mode: "json",
    total: 4,
    right: 1,
    falseConfirmed: 1,
    missed: 1,
    unclear: 1,
    failed: 1,
    averageSeconds: 2,
  });
});

test("an offer to help at the end is a tail, a check question is not", async () => {
  const { hasOfferTail, cutOfferTail } = await import("../src/chat/tail.js");
  assert.ok(
    hasOfferTail(
      "Резистор 150 Ом.\n\nХочешь попробовать рассчитать частоту для своих номиналов?",
    ),
  );
  assert.ok(hasOfferTail("Ток 20 мА.\n\nМогу посчитать мощность резистора?"));
  assert.ok(
    !hasOfferTail("Ток 20 мА.\n\nПонимаешь, почему R2 умножается на два?"),
  );
  assert.ok(!hasOfferTail("Хочешь — бери 220 Ом. Так безопаснее."));
  // Хвост в том же абзаце: срезается только последнее предложение.
  assert.deepEqual(
    cutOfferTail(
      "Резистор 150 Ом. Он ограничит ток. Хочешь, посчитаю мощность?\n",
    ),
    {
      answer: "Резистор 150 Ом. Он ограничит ток.",
      tail: "Хочешь, посчитаю мощность?",
    },
  );
  assert.deepEqual(cutOfferTail("Ток 20 мА.\n\nМогу посчитать мощность?"), {
    answer: "Ток 20 мА.",
    tail: "Могу посчитать мощность?",
  });
  assert.deepEqual(cutOfferTail("Понимаешь, почему?"), {
    answer: "Понимаешь, почему?",
    tail: null,
  });
});

test("bench sets: the main set is the subject's reference tasks, others come by name", async () => {
  const { findBenchSet } = await import("../src/commands/bench.js");
  const set = (topic: string) => ({
    tools: () => [],
    toolTasks: [],
    questions: [{ topic, question: "?", must: [/да/] }],
    reviewerCases: [],
  });
  const main = set("основной");
  const control = set("контроль");
  const subject = { modelCheck: main, benchSets: { control } } as never;
  assert.deepEqual(findBenchSet(subject, "main"), { kind: "found", set: main });
  assert.deepEqual(findBenchSet(subject, "control"), {
    kind: "found",
    set: control,
  });
  assert.deepEqual(findBenchSet(subject, "нет такого"), {
    kind: "missing",
    known: ["main", "control"],
  });
  assert.deepEqual(findBenchSet({} as never, "main"), {
    kind: "missing",
    known: [],
  });
});
