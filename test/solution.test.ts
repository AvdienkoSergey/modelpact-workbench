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
  describeVerdict,
  findMissingAnswers,
  findSolutionProblem,
  isCalculationTask,
  judgeSolutionFix,
  parseSolution,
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

const solutionJson = (expression: string): string =>
  JSON.stringify({
    solvable: "да",
    method: "равновесие: tg α = F/mg",
    steps: [{ name: "сила", expression: "9*10^9*(10^-8)^2/0.1^2", unit: "Н" }],
    answers: [{ name: "угол", expression, unit: "°" }],
  });

const RIGHT = solutionJson("deg(arctg(9*10^-5/(0.0001*9.81)))");
const OTHER = solutionJson("deg(arctg(9*10^-5/(0.0002*9.81)))");
const NOT_A_TASK = JSON.stringify({
  solvable: "нет",
  method: "",
  steps: [],
  answers: [],
});

const CHAT_MODEL = "gemma4:12b";
const LOCAL: CloudLink = { kind: "ollama", model: CHAT_MODEL };
const SONNET: CloudLink = { kind: "claude", model: "sonnet" };
const OPUS: CloudLink = { kind: "claude", model: "opus" };
const LAYERS = [LOCAL, SONNET, OPUS];

/** Слои с готовыми ответами; без ответа слой недоступен. `asked` — кого и о чём спросили. */
function scriptLayers(answers: Readonly<Record<string, string>>): {
  readonly ask: AskLayer;
  readonly asked: { readonly model: string; readonly prompt: string }[];
} {
  const asked: { model: string; prompt: string }[] = [];
  const ask: AskLayer = (layer, request) => {
    asked.push({ model: layer.model, prompt: request.prompt });
    const text = answers[layer.model];
    return Promise.resolve(
      text === undefined
        ? { kind: "unavailable", reason: "нет ответа" }
        : { kind: "answered", text },
    );
  };
  return { ask, asked };
}

const check = (answer: string, ask: AskLayer) =>
  checkSolution(factsWith(answer), LAYERS, CHAT_MODEL, ask);

test("a task needs the calculation signal and numbers to put in", () => {
  const facts = factsWith("");
  assert.ok(isCalculationTask(facts, ["нужен_расчёт"]));
  assert.ok(!isCalculationTask(facts, ["опасность"]));
  const noNumbers = { ...facts, question: "Что такое закон Кулона?" };
  assert.ok(!isCalculationTask(noNumbers, ["нужен_расчёт"]));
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

/** Сервер с протоколом OpenAI, который на всё отвечает одним решением. */
async function startSolver(solution: string) {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const message = { role: "assistant", content: solution };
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

test("in the chat the pendulum task ends with the right angle instead of «отлетит»", async () => {
  const ollama = await startFakeOllama();
  const solver = await startSolver(RIGHT);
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
    assert.match(stdout, /ошибка в счёте: 9 · 10\^-7 \/ 0,01 = 9·10\^-5/);
    assert.match(stdout, /верный ответ \(openai:solver\): угол = 5\.242 °/);
    assert.match(stdout, /По расчёту: .*= 5\.242 °/);
    assert.doesNotMatch(stdout, /исправление не принято/);
  } finally {
    await ollama.close();
    await solver.close();
  }
});
