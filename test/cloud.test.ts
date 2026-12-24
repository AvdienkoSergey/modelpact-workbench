/**
 * Тесты облачной цепочки (src/core/cloud.ts): разбор WB_CLOUD_CHAIN и переход по звеньям.
 *
 * Зачем: если сломается, проверка ответов встанет, когда упала одна облачная модель, или будет тратить
 * деньги сверх бюджета, или слать запросы при WB_CLOUD=off.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { jsonSchema, makeMockProvider } from "modelpact";

import {
  createCloud,
  describeLinkFailure,
  parseCloudChain,
  type CloudLink,
  type CloudSettings,
} from "../src/cloud.js";

const SETTINGS: CloudSettings = {
  enabled: true,
  chain: "sonnet,openai:gpt-4o-mini",
  maxUsdPerCall: 0.5,
  budgetUsd: 1,
  openaiUrl: "http://127.0.0.1:1/v1",
  openaiKey: undefined,
  claudeBin: "claude",
  ollamaHost: "http://127.0.0.1:1",
};

const SCHEMA = jsonSchema({
  type: "object",
  properties: { verdict: { type: "string" } },
  required: ["verdict"],
})!;
const GOOD = JSON.stringify({ verdict: "ok" });
const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
const request = {
  system: "проверяй",
  prompt: "ответ",
  schema: SCHEMA,
  accept: isJson,
};

test("the chain is read in order; unknown words are reported, not guessed", () => {
  const { links, problems } = parseCloudChain(
    " sonnet , openai:gpt-4o-mini, ollama:qwen3:14b, claude:claude-opus-4-1, gpt, openai: ",
  );
  assert.deepEqual(links, [
    { kind: "claude", model: "sonnet" },
    { kind: "openai", model: "gpt-4o-mini" },
    { kind: "ollama", model: "qwen3:14b" },
    { kind: "claude", model: "claude-opus-4-1" },
  ]);
  assert.equal(problems.length, 2);
});

test("a link that is down hands the turn to the next one", async () => {
  const made: string[] = [];
  const cloud = createCloud(SETTINGS, (link: CloudLink, _settings, onCost) => {
    made.push(link.model);
    if (link.kind === "claude")
      return makeMockProvider({ access: "unavailable" });
    onCost(0.01);
    return makeMockProvider({ schemaReply: GOOD });
  });
  const answer = await cloud.ask(request);
  assert.equal(answer.kind, "answered");
  assert.equal(answer.side, "openai:gpt-4o-mini");
  assert.deepEqual(made, ["sonnet", "gpt-4o-mini"]);
});

test("when every link fails, the answer says why, so the caller can use the local model", async () => {
  const cloud = createCloud(SETTINGS, () =>
    makeMockProvider({ access: "unavailable" }),
  );
  const answer = await cloud.ask(request);
  assert.equal(answer.kind, "unavailable");
});

test("an answer outside the shape is not accepted from the last link either", async () => {
  const cloud = createCloud({ ...SETTINGS, chain: "sonnet" }, () =>
    makeMockProvider({ schemaReply: "не JSON" }),
  );
  const answer = await cloud.ask(request);
  assert.equal(answer.kind, "unavailable");
  assert.match(answer.reason, /не по схеме/);
});

test("after the budget is spent nothing is sent", async () => {
  let calls = 0;
  const cloud = createCloud(
    { ...SETTINGS, chain: "sonnet", budgetUsd: 0.05 },
    (_link, _settings, onCost) => {
      calls += 1;
      onCost(0.05);
      return makeMockProvider({ schemaReply: GOOD });
    },
  );
  assert.equal((await cloud.ask(request)).kind, "answered");
  const second = await cloud.ask(request);
  assert.equal(second.kind, "unavailable");
  assert.match(second.reason, /бюджет/);
  assert.equal(calls, 1);
});

test("WB_CLOUD=off sends nothing", async () => {
  let calls = 0;
  const cloud = createCloud({ ...SETTINGS, enabled: false }, () => {
    calls += 1;
    return makeMockProvider({ schemaReply: GOOD });
  });
  assert.equal((await cloud.ask(request)).kind, "unavailable");
  assert.equal(calls, 0);
});

test("a link that did not start says what to install, not «unsupported»", () => {
  const claude = describeLinkFailure(
    { kind: "claude", model: "sonnet" },
    { kind: "unsupported" },
    SETTINGS,
  );
  assert.match(claude, /^sonnet: программа claude не найдена/);
  assert.match(claude, /WB_CLOUD=off/);
  assert.doesNotMatch(claude, /unsupported/);
  assert.match(
    describeLinkFailure(
      { kind: "openai", model: "gpt-4o-mini" },
      { kind: "unsupported" },
      SETTINGS,
    ),
    /сервер http:\/\/127\.0\.0\.1:1\/v1 не отвечает/,
  );
  assert.equal(
    describeLinkFailure(
      { kind: "claude", model: "sonnet" },
      { kind: "timeout", detail: "30 с" },
      SETTINGS,
    ),
    "sonnet: timeout: 30 с",
  );
});
