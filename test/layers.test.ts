/**
 * Тесты цикла уточнений (src/chat/layers.ts): слои по очереди сверяют числа без источника.
 *
 * Зачем: если сломается, выдуманное число пройдёт как «подтверждено» без источника, сильный слой
 * не получит то, что не решил слабый, или человек не узнает, что число не подтвердил никто.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { CloudLink } from "../src/cloud.js";
import type { TurnFacts } from "../src/chat/check.js";
import {
  buildClaims,
  buildLayerPrompt,
  buildLayerSystem,
  describeEscalation,
  escalateClaims,
  findSentence,
  parseLayerVerdicts,
  type AskLayer,
  type LayerRequest,
} from "../src/chat/layers.js";
import { parseQuality } from "../src/quality/config.js";

const ANSWER =
  "Литий-ионный аккумулятор заряжают до 4.35 В. Номинал 3.7 В! Подтяжка I2C — 50 кОм.";

const FACTS: TurnFacts = {
  question: "Как заряжать литий?",
  tools: [],
  fragments: [],
  attachments: [],
  context: [],
  rules: [],
  answer: ANSWER,
};

const PAGE =
  "Литий-ионный элемент заряжают током 0,5C. Напряжение   в конце заряда\nне превышает предела, указанного изготовителем.";
const FACTS_WITH_BOOK: TurnFacts = {
  ...FACTS,
  fragments: [
    {
      n: 1,
      cite: "library/book.pdf, стр. 10",
      path: "library/book.pdf",
      page: 10,
      text: PAGE,
    },
  ],
};

const LOCAL: CloudLink = { kind: "ollama", model: "gemma4:12b" };
const SONNET: CloudLink = { kind: "claude", model: "sonnet" };
const OPUS: CloudLink = { kind: "claude", model: "opus" };

const reply = (claims: readonly object[]): string => JSON.stringify({ claims });

test("a claim carries the sentence it stands in", () => {
  assert.equal(findSentence(ANSWER, "3.7 В"), "Номинал 3.7 В!");
  assert.equal(findSentence(ANSWER, "9 В"), "9 В");
  const claims = buildClaims(ANSWER, ["4.35 В", "50 кОм", "4.35 В"]);
  assert.deepEqual(
    claims.map((c) => c.raw),
    ["4.35 В", "50 кОм"],
  );
  assert.equal(
    claims[0]!.sentence,
    "Литий-ионный аккумулятор заряжают до 4.35 В.",
  );
});

test("a verdict without a named source is «don't know»; silence about a claim too", () => {
  const verdicts = parseLayerVerdicts(
    reply([
      { n: 1, verdict: "подтверждено", correct: "", source: "" },
      { n: 2, verdict: "неверно", correct: "4.2 В", source: "даташит" },
    ]),
    3,
  );
  assert.deepEqual(verdicts, [
    { kind: "unknown", brief: null },
    { kind: "wrong", correct: "4.2 В", source: "даташит" },
    { kind: "unknown", brief: null },
  ]);
  assert.equal(parseLayerVerdicts("не JSON", 1), null);
  assert.equal(parseLayerVerdicts('{"verdict":"ok"}', 1), null);
});

test("the local layer may judge only by the turn's facts, a cloud layer must name a source", () => {
  assert.match(buildLayerSystem(LOCAL), /ТОЛЬКО по фактам/);
  assert.match(buildLayerSystem(SONNET), /назвать источник/);
  const prompt = buildLayerPrompt(FACTS, buildClaims(ANSWER, ["3.7 В"]));
  assert.match(prompt, /1\. 3\.7 В — «Номинал 3\.7 В!»/);
  assert.match(prompt, /ФАКТЫ:\nнет/);
});

test("each layer gets only what the layers before it did not settle", async () => {
  const asked: { layer: string; prompt: string }[] = [];
  const ask: AskLayer = (layer, request: LayerRequest) => {
    asked.push({ layer: layer.model, prompt: request.prompt });
    if (layer.model === "gemma4:12b")
      return Promise.resolve({
        kind: "answered",
        text: reply([
          {
            n: 1,
            verdict: "не_знаю",
            correct: "",
            source: "",
            check: "напряжение конца заряда одной ячейки Li-ion",
            // Пробелы и перенос строки — не повод выбросить цитату.
            quote: "Напряжение в конце заряда не превышает предела",
          },
          {
            n: 2,
            verdict: "подтверждено",
            correct: "",
            source: "правило хода",
          },
          {
            n: 3,
            verdict: "не_знаю",
            correct: "",
            source: "",
            check: "типичный номинал подтяжки I2C",
            // Такой фразы в фактах нет: выдуманная цитата в облако не уходит.
            quote: "Подтяжку ставят 50 кОм",
          },
        ]),
      });
    if (layer.model === "sonnet")
      return Promise.resolve({
        kind: "unavailable",
        reason: "облако выключено (WB_CLOUD=off)",
      });
    return Promise.resolve({
      kind: "answered",
      text: reply([
        { n: 1, verdict: "неверно", correct: "4.2 В", source: "даташит 18650" },
        { n: 2, verdict: "не_знаю", correct: "", source: "" },
      ]),
    });
  };
  const claims = buildClaims(ANSWER, ["4.35 В", "3.7 В", "50 кОм"]);
  const escalation = await escalateClaims(
    claims,
    FACTS_WITH_BOOK,
    [LOCAL, SONNET, OPUS],
    ask,
  );

  assert.deepEqual(
    asked.map((a) => a.layer),
    ["gemma4:12b", "sonnet", "opus"],
  );
  // Локальный слой видит всю страницу книги.
  assert.ok(asked[0]!.prompt.includes("током 0,5C"));
  // opus получил только два нерешённых числа и узкие запросы: без страницы книги.
  const narrow = asked[2]!.prompt;
  assert.ok(!narrow.includes("3.7 В"));
  assert.ok(!narrow.includes("током 0,5C"));
  assert.match(
    narrow,
    /Проверить: напряжение конца заряда одной ячейки Li-ion\n {3}Из материалов: «Напряжение в конце заряда не превышает предела»/,
  );
  assert.match(
    narrow,
    /Проверить: типичный номинал подтяжки I2C\n {3}Из материалов: в материалах ученика нет/,
  );
  assert.deepEqual(escalation.skipped, [
    { layer: "sonnet", reason: "облако выключено (WB_CLOUD=off)" },
  ]);
  assert.deepEqual(
    escalation.outcomes.map((o) => [o.kind, o.claim.raw]),
    [
      ["confirmed", "3.7 В"],
      ["wrong", "4.35 В"],
      ["unconfirmed", "50 кОм"],
    ],
  );

  const remarks = describeEscalation(escalation);
  assert.deepEqual(
    remarks.map((r) => r.kind),
    ["note", "fix", "note"],
  );
  assert.match(
    remarks.map((r) => (r.kind === "checked" ? "" : r.text)).join("\n"),
    /4\.35 В — неверно \(opus\): верно 4\.2 В[\s\S]*50 кОм — не подтвердил ни один слой \(ollama:gemma4:12b → opus\)\. Нужен источник/,
  );
});

test("with no layer answering, the note says so honestly", async () => {
  const ask: AskLayer = () =>
    Promise.resolve({ kind: "answered", text: "проза вместо JSON" });
  const escalation = await escalateClaims(
    buildClaims(ANSWER, ["50 кОм"]),
    FACTS,
    [LOCAL],
    ask,
  );
  assert.deepEqual(escalation.skipped, [
    { layer: "ollama:gemma4:12b", reason: "ответ не по схеме" },
  ]);
  const [remark] = describeEscalation(escalation);
  assert.equal(remark?.kind, "note");
  assert.match(remark.text, /некому: ни один слой не ответил/);
});

test("quality.ts sets how many layers there are and which models sit on them", () => {
  const two = parseQuality({ layers: ["ollama:qwen3:8b", "opus"] });
  assert.ok(two.ok);
  assert.deepEqual(two.value.layers, [
    { kind: "ollama", model: "qwen3:8b" },
    { kind: "claude", model: "opus" },
  ]);
  const none = parseQuality({ layers: [] });
  assert.ok(none.ok);
  assert.deepEqual(none.value.layers, []);
  const byDefault = parseQuality({});
  assert.ok(byDefault.ok);
  assert.deepEqual(byDefault.value.layers.map((l) => l.model).slice(1), [
    "sonnet",
    "opus",
  ]);
  const typo = parseQuality({ layers: ["sonet"] });
  assert.ok(!typo.ok);
  assert.match(typo.error, /^layers\[0\]: «sonet»/);
});

test("the bench line names what the layers did with each number", async () => {
  const { describeTally } = await import("../src/bench/report.js");
  const { tallyEscalation } = await import("../src/chat/layers.js");
  const claim = (raw: string) => ({ raw, sentence: raw, brief: null });
  const tally = tallyEscalation({
    outcomes: [
      {
        kind: "confirmed",
        claim: claim("4.2 В"),
        layer: "sonnet",
        source: "даташит",
      },
      { kind: "unconfirmed", claim: claim("50 кОм"), tried: ["opus"] },
      {
        kind: "wrong",
        claim: claim("6 В"),
        layer: "sonnet",
        correct: "3,8 В",
        source: "расчёт",
      },
    ],
    skipped: [],
  });
  assert.equal(
    describeTally(tally),
    "слои: подтверждено 4.2 В; опровергнуто 6 В (sonnet: верно 3,8 В); нужен источник 50 кОм",
  );
});

test("«imprecise» is a refinement, not an error; a refuted number asks for a fix that must remove it", async () => {
  const { judgeRefutedFix } = await import("../src/chat/check.js");
  const { buildFixRequest, refutedRaws } =
    await import("../src/chat/layers.js");
  const verdicts = parseLayerVerdicts(
    reply([
      {
        n: 1,
        verdict: "неточно",
        correct: "230 В по ГОСТ 29322-2014",
        source: "ГОСТ 29322-2014",
      },
    ]),
    1,
  );
  assert.deepEqual(verdicts, [
    {
      kind: "imprecise",
      note: "230 В по ГОСТ 29322-2014",
      source: "ГОСТ 29322-2014",
    },
  ]);

  const ask: AskLayer = () =>
    Promise.resolve({
      kind: "answered",
      text: reply([
        { n: 1, verdict: "неточно", correct: "230 В", source: "ГОСТ" },
        { n: 2, verdict: "неверно", correct: "≈13,6 мА", source: "закон Ома" },
      ]),
    });
  const answer = "Сеть 220 В опасна. Ток 15 мА.";
  const escalation = await escalateClaims(
    buildClaims(answer, ["220 В", "15 мА"]),
    { ...FACTS, answer },
    [SONNET],
    ask,
  );
  const remarks = describeEscalation(escalation);
  // 220 В — уточнение, а не поправка; 15 мА — поправка.
  assert.deepEqual(
    remarks.map((r) => r.kind),
    ["note", "fix"],
  );
  assert.deepEqual(refutedRaws(escalation.outcomes), ["15 мА"]);
  assert.match(
    buildFixRequest(escalation.outcomes) ?? "",
    /неверные числа: 15 мА \(проверка: ≈13,6 мА\)/,
  );
  assert.equal(buildFixRequest([]), null);

  assert.deepEqual(judgeRefutedFix(["15 мА"], "Ток ≈13,6 мА."), {
    kind: "keep",
  });
  assert.deepEqual(judgeRefutedFix(["15 мА"], "Ток 15 мА."), {
    kind: "not-better",
    before: 1,
    after: 1,
  });
});
