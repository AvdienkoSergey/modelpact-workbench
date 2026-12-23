/**
 * Тесты проверки решения слоями (src/chat/solution.ts) и всего пути в чате.
 *
 * Зачем: если сломается, человек снова останется без ответа на задачу или с неверным ответом.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import type { CloudLink } from "../src/cloud.js";
import type { TurnFacts } from "../src/chat/check.js";
import type { AskLayer } from "../src/chat/layers.js";
import {
  buildSolutionFixRequest,
  checkSolution,
  chooseStrictness,
  describeVerdict,
  findMissingAnswers,
  findSolutionProblem,
  judgeSolutionFix,
  listWrongConclusions,
  parseSolution,
  reviewFixedFormulas,
} from "../src/chat/solution.js";
import { PENDULUM_ANSWER, startFakeOllama } from "./fake-ollama.js";

const QUESTION =
  "Шарик-маятник имеет заряд 10-8 к. На той же высоте другой с таким же зарядом, шарики расходятся на 10 см. На какой угол отклонён маятник? Масса 0,1 г.";

const factsWith = (answer: string): TurnFacts => ({
  question: QUESTION,
  tools: [],
  fragments: [],
  attachments: [],
  context: [],
  rules: [],
  answer,
});

const given = (
  symbol: string,
  expression: string,
  unit: string,
  origin = "условие",
) => ({ symbol, name: symbol, expression, unit, origin });

const solutionJson = (expression: string): string =>
  JSON.stringify({
    solvable: "да",
    method: "равновесие: tg α = F/mg",
    given: [
      given("q", "10^-8", "Кл"),
      given("r", "0.1", "м"),
      given("m", "0.0001", "кг"),
      given("k", "9*10^9", "Н·м²/Кл²", "постоянная"),
      given("g", "9.81", "м/с²", "постоянная"),
    ],
    steps: [{ symbol: "F", name: "сила", expression: "k*q^2/r^2", unit: "Н" }],
    answers: [{ symbol: "a", name: "угол", expression, unit: "°" }],
  });

const RIGHT = solutionJson("arctg(F/(m*g))");
const OTHER = solutionJson("arctg(F/(2*m*g))");

/** Как слой переписал формулы ответа; `line` — строка ответа с формулой угла. */
const readingJson = (
  line: string,
  expression: string,
  conclusions: readonly Record<string, string>[] = [],
): string =>
  JSON.stringify({
    formulas: [
      {
        symbol: "a",
        name: "угол",
        quote: line,
        expression,
        unit: "°",
        stated: "",
        asked: "a",
      },
    ],
    approximation: "",
    conclusions,
  });

const SINE_ANSWER = "sin a = k·q²/(r²·m·g), угол 5,26°";
const TANGENT_ANSWER = "tg a = k·q²/(r²·m·g), угол 5,24°";
const SINE_READING = readingJson(
  "sin a = k·q²/(r²·m·g)",
  "arcsin(k*q^2/r^2/(m*g))",
);
const TANGENT_READING = readingJson(
  "tg a = k·q²/(r²·m·g)",
  "arctg(k*q^2/r^2/(m*g))",
);
const NOT_A_TASK = JSON.stringify({
  solvable: "нет",
  method: "",
  given: [],
  steps: [],
  answers: [],
});

const CHAT_MODEL = "gemma4:12b";
const LOCAL: CloudLink = { kind: "ollama", model: CHAT_MODEL };
const SONNET: CloudLink = { kind: "claude", model: "sonnet" };
const OPUS: CloudLink = { kind: "claude", model: "opus" };
const LAYERS = [LOCAL, SONNET, OPUS];

/** Решение и чтение формул — два разных запроса одному слою. */
interface LayerScript {
  readonly solution: string;
  readonly reading: string;
}

const isReadingRequest = (system: string): boolean =>
  system.startsWith("Ты переписываешь формулы");

/** Слои с готовыми ответами; без ответа слой недоступен. `asked` — кого и о чём спросили. */
function scriptLayers(
  answers: Readonly<Record<string, string | LayerScript>>,
): {
  readonly ask: AskLayer;
  readonly asked: { readonly model: string; readonly prompt: string }[];
} {
  const asked: { model: string; prompt: string }[] = [];
  const ask: AskLayer = (layer, request) => {
    asked.push({ model: layer.model, prompt: request.prompt });
    const script = answers[layer.model];
    const isReading = isReadingRequest(request.system);
    const text =
      typeof script === "object"
        ? script[isReading ? "reading" : "solution"]
        : script;
    return Promise.resolve(
      text === undefined
        ? { kind: "unavailable", reason: "нет ответа" }
        : { kind: "answered", text },
    );
  };
  return { ask, asked };
}

const check = (answer: string, ask: AskLayer) =>
  checkSolution(factsWith(answer), "value", LAYERS, CHAT_MODEL, ask);

const checkStrictly = (answer: string, ask: AskLayer) =>
  checkSolution(factsWith(answer), "strict", LAYERS, CHAT_MODEL, ask);

test("a task is checked strictly by its signal, any other calculation only by its value", () => {
  const facts = factsWith("");
  const task = ["нужен_расчёт", "расчётная_задача"] as const;
  assert.equal(chooseStrictness(facts, task), "strict");
  assert.equal(chooseStrictness(facts, ["нужен_расчёт"]), "value");
  assert.equal(chooseStrictness(facts, ["опасность"]), "none");
  const noNumbers = { ...facts, question: "А если шарик тяжелее?" };
  assert.equal(chooseStrictness(noNumbers, task), "none");
  // Продолжение задачи: числа в прошлом вопросе.
  const followUp = { ...noNumbers, context: [QUESTION] };
  assert.equal(chooseStrictness(followUp, task), "strict");
});

test("a right number from a wrong formula is refuted when two layers see it", async () => {
  const { ask, asked } = scriptLayers({
    sonnet: { solution: RIGHT, reading: SINE_READING },
    opus: { solution: RIGHT, reading: SINE_READING },
  });
  const { verdict } = await checkStrictly(SINE_ANSWER, ask);
  assert.ok(verdict.kind === "refuted");
  assert.deepEqual(verdict.layers, ["sonnet", "opus"]);
  assert.equal(asked.length, 4);
  // Верного решения слой не видит, когда переписывает формулы ответа.
  assert.ok(!asked[1]!.prompt.includes("arctg"));
  const remark = describeVerdict(verdict);
  assert.ok(remark?.kind === "fix");
  assert.match(remark.text, /итог верный, но решение нет/);

  const problem = findSolutionProblem(factsWith(SINE_ANSWER), verdict);
  assert.ok(problem !== null);
  assert.match(buildSolutionFixRequest(problem), /формула «sin a .* неверна/);
  const reviewFix = async (answer: string, reading: string) => {
    const { ask } = scriptLayers({ opus: reading });
    const review = await reviewFixedFormulas(answer, verdict, LAYERS, ask);
    return review?.kind;
  };
  assert.equal(await reviewFix(SINE_ANSWER, SINE_READING), "different");
  assert.equal(await reviewFix(TANGENT_ANSWER, TANGENT_READING), "same");
});

test("a stronger layer can clear a formula the first one doubted", async () => {
  const { ask } = scriptLayers({
    sonnet: {
      solution: RIGHT,
      reading: readingJson("tg a = k·q²/(r²·m·g)", "arcsin(k*q^2/r^2/(m*g))"),
    },
    opus: { solution: RIGHT, reading: TANGENT_READING },
  });
  const { verdict } = await checkStrictly(TANGENT_ANSWER, ask);
  assert.ok(verdict.kind === "confirmed");
  assert.equal(verdict.by.layer, "opus");
  assert.equal(verdict.formulas?.kind, "same");
});

test("a wrong conclusion in words does not refute a right solution, but is pointed out", async () => {
  const quote = "вдвое больше заряд, вдвое больше угол";
  const conclusion = {
    quote,
    changed: "q",
    factor: "2",
    left: "a",
    relation: "равно",
    right: "2",
  };
  const reading = readingJson(
    "tg a = k·q²/(r²·m·g)",
    "arctg(k*q^2/r^2/(m*g))",
    [conclusion],
  );
  const { ask } = scriptLayers({ sonnet: { solution: RIGHT, reading } });
  const { verdict } = await checkStrictly(`${TANGENT_ANSWER}; ${quote}`, ask);
  assert.ok(verdict.kind === "confirmed");
  const [wrong] = listWrongConclusions(verdict.formulas);
  assert.match(wrong ?? "", /умножается на 3\.84/);
});

test("formulas that could not be read leave the answer confirmed, and the note says so", async () => {
  const { ask } = scriptLayers({
    sonnet: { solution: RIGHT, reading: SINE_READING },
  });
  const { verdict } = await checkStrictly("Угол 5,2°", ask);
  assert.ok(verdict.kind === "confirmed");
  assert.match(describeVerdict(verdict)!.text, /формулы сверить не удалось/);
});

test("the code counts a layer's expressions; one that cannot be counted spoils the solution", () => {
  const parsed = parseSolution(RIGHT);
  assert.ok(parsed.kind === "solved");
  assert.ok(Math.abs(parsed.solution.answers[0].value - 5.242) < 0.001);
  assert.equal(parseSolution(solutionJson("F / mg")).kind, "invalid");
  assert.equal(parseSolution("не JSON").kind, "invalid");
  assert.equal(parseSolution(NOT_A_TASK).kind, "not-a-task");
});

test("an answer may be rounded or use another prefix, but not miss the value", () => {
  const parsed = parseSolution(RIGHT);
  assert.ok(parsed.kind === "solved");
  const missing = (answer: string): number =>
    findMissingAnswers(answer, parsed.solution).length;
  assert.equal(missing("Угол примерно 5°"), 0);
  assert.equal(missing(String.raw`$\alpha \approx 5,2^\circ$`), 0);
  assert.equal(missing("Угол 52°"), 1);
  assert.equal(missing("Сила 5,2 Н"), 1);
  assert.equal(missing(PENDULUM_ANSWER), 1);
});

test("the first independent layer that gets the same value confirms the answer", async () => {
  const { ask, asked } = scriptLayers({ sonnet: RIGHT, opus: RIGHT });
  const { verdict } = await check("Ответ: 5,2°", ask);
  assert.ok(verdict.kind === "confirmed" && verdict.independent);
  assert.deepEqual(
    asked.map((a) => a.model),
    ["sonnet"],
  );
  // Слой решает сам: ответа чата он не видит.
  assert.ok(!asked[0]!.prompt.includes("5,2°"));
});

test("two layers that agree refute the answer; two that differ leave a dispute", async () => {
  const agreed = await check(
    PENDULUM_ANSWER,
    scriptLayers({ sonnet: RIGHT, opus: RIGHT }).ask,
  );
  assert.ok(agreed.verdict.kind === "refuted");
  assert.deepEqual(agreed.verdict.layers, ["sonnet", "opus"]);
  const remark = describeVerdict(agreed.verdict);
  assert.ok(remark !== null);
  assert.equal(remark.kind, "fix");
  assert.match(remark.text, /угол = 5\.242 °/);

  const split = await check(
    PENDULUM_ANSWER,
    scriptLayers({ sonnet: RIGHT, opus: OTHER }).ask,
  );
  assert.equal(split.verdict.kind, "disputed");
});

test("the chat model is asked only when nobody else answers, and it cannot refute itself", async () => {
  const alone = scriptLayers({ [CHAT_MODEL]: RIGHT });
  const { verdict, skipped } = await check(PENDULUM_ANSWER, alone.ask);
  assert.equal(verdict.kind, "disputed");
  assert.equal(skipped.length, 2);
  const same = await check("5,2°", alone.ask);
  assert.ok(same.verdict.kind === "confirmed" && !same.verdict.independent);
  const none = await check("5,2°", scriptLayers({}).ask);
  assert.equal(none.verdict.kind, "unsolved");
  const talk = await check("да", scriptLayers({ sonnet: NOT_A_TASK }).ask);
  assert.equal(talk.verdict.kind, "not-a-task");
});

test("a fix is kept only with the right answer and without counting errors", async () => {
  const facts = factsWith(PENDULUM_ANSWER);
  const { verdict } = await check(
    PENDULUM_ANSWER,
    scriptLayers({ sonnet: RIGHT }).ask,
  );
  const problem = findSolutionProblem(facts, verdict);
  assert.ok(problem !== null);
  const request = buildSolutionFixRequest(problem);
  assert.match(request, /а не 0,09/);
  assert.match(request, /5\.242/);
  const judge = (answer: string): string =>
    judgeSolutionFix(problem, factsWith(answer)).kind;
  assert.equal(judge("Угол 5,2°"), "keep");
  assert.equal(judge("Шарик отлетит"), "answer-missing");
  assert.equal(judge("2·2 = 5, угол 5,2°"), "not-better");
  assert.equal(findSolutionProblem(factsWith("5,2°"), null), null);
});

test("while fixing the counting, the model may not lose an answer that a layer confirmed", async () => {
  const answer = "Сила 9·10^-7 / 0,01 = 0,09 Н, угол 5,2°";
  const { verdict } = await check(answer, scriptLayers({ sonnet: RIGHT }).ask);
  assert.equal(verdict.kind, "confirmed");
  const problem = findSolutionProblem(factsWith(answer), verdict);
  assert.ok(problem !== null);
  const lost = judgeSolutionFix(problem, factsWith("Угол 52°"));
  assert.equal(lost.kind, "answer-missing");
});

/** Сервер с протоколом OpenAI: решает задачу и переписывает формулы. */
async function startSolver({ solution, reading }: LayerScript) {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const isReading = body.includes("Ты переписываешь формулы");
      const content = isReading ? reading : solution;
      const message = { role: "assistant", content };
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Вывод чата на задачу, когда единственный слой отвечает по сценарию. */
async function askInChat(script: LayerScript): Promise<string> {
  const ollama = await startFakeOllama();
  const solver = await startSolver(script);
  const home = await mkdtemp(join(tmpdir(), "wb-solution-"));
  const quality =
    'export default { layers: ["openai:solver"], autoReview: false };';
  await writeFile(join(home, "quality.ts"), quality);
  try {
    const app = join(import.meta.dirname, "wb-app.ts");
    const running = promisify(execFile)(
      process.execPath,
      ["--import", "tsx", app, "ask", QUESTION],
      {
        timeout: 30_000,
        env: {
          ...process.env,
          WB_HOME: home,
          WB_OLLAMA_HOST: ollama.url,
          WB_OPENAI_URL: solver.url,
          NO_COLOR: "1",
        },
      },
    );
    // После ответа чат ждёт следующий вопрос; конец ввода его закрывает.
    running.child.stdin?.end();
    const { stdout } = await running;
    return stdout;
  } finally {
    await ollama.close();
    await solver.close();
  }
}

test("in the chat the pendulum task ends with the right angle instead of «отлетит»", async () => {
  const stdout = await askInChat({
    solution: RIGHT,
    reading: readingJson("По расчёту", "arctg(k*q^2/r^2/(m*g))", [
      {
        quote: "По расчёту",
        changed: "",
        factor: "",
        left: "k*q^2/r^2",
        relation: "больше",
        right: "m*g",
      },
    ]),
  });
  assert.match(stdout, /вывод «По расчёту» неверен: на самом деле/);
  assert.match(stdout, /расчётная задача: сверяю формулы, счёт и итог/);
  assert.match(stdout, /ошибка в счёте: 9 · 10\^-7 \/ 0,01 = 9·10\^-5/);
  assert.match(stdout, /верный ответ \(openai:solver\): угол = 5\.242 °/);
  assert.match(stdout, /По расчёту: .*= 5\.242 °/);
  assert.doesNotMatch(stdout, /исправление не принято/);
});

test("in the chat a fix with the right number but a wrong formula is not accepted", async () => {
  const stdout = await askInChat({
    solution: RIGHT,
    reading: readingJson("По расчёту", "arcsin(k*q^2/r^2/(m*g))"),
  });
  assert.match(stdout, /исправление не принято: формула «По расчёту» неверна/);
});
