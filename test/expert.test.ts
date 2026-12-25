/**
 * Тесты большой работы Claude: программы и урока.
 *
 * Зачем: ответ стоит минут и денег, и одна неверная строка не должна его выбрасывать.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Cloud, CloudRequest } from "../src/cloud.js";
import { createAskExpert } from "../src/course/expert.js";
import { parseTaskCheck } from "../src/course/task-check.js";
import { objectSchema } from "../src/tools/define.js";

/** Отвечает по очереди; как настоящее облако, негодный ответ называет недоступностью. */
function makeCloud(...answers: readonly string[]): {
  cloud: Pick<Cloud, "ask">;
  prompts: string[];
} {
  const queue = [...answers];
  const prompts: string[] = [];
  const ask = async ({ prompt, accept }: CloudRequest) => {
    prompts.push(prompt);
    const text = queue.shift();
    if (text === undefined)
      return { kind: "unavailable", reason: "нет сети" } as const;
    return accept(text)
      ? ({ kind: "answered", side: "sonnet", text, costUsd: 0 } as const)
      : ({ kind: "unavailable", reason: "sonnet: ответ не по схеме" } as const);
  };
  return { cloud: { ask }, prompts };
}

const askCheck = (cloud: Pick<Cloud, "ask">) =>
  createAskExpert(cloud)(
    {
      system: "",
      prompt: "ЗАДАНИЕ",
      schema: objectSchema({ properties: {}, required: [] }),
      parse: (answer) =>
        parseTaskCheck(
          (answer as { accept: string }).accept,
          "tasks[0].accept",
        ),
    },
    null,
  );

const BAD = '{"accept":"Сверить: len=3, cap=4"}';

test("an answer with one bad line goes back to Claude with the reason, not to the bin", async () => {
  const { cloud, prompts } = makeCloud(BAD, '{"accept":"Сверить: 4 ± 0"}');
  assert.deepEqual(await askCheck(cloud), {
    kind: "number",
    expected: 4,
    tolerance: 0,
    unit: null,
  });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], "ЗАДАНИЕ");
  assert.match(
    prompts[1]!,
    /^ЗАДАНИЕ[\s\S]*len=3, cap=4[\s\S]*tasks\[0\]\.accept: не сказано, как проверить/,
  );
});

test("the error tells an unreadable answer from an unavailable Claude", async () => {
  await assert.rejects(
    askCheck(makeCloud(BAD, BAD, "не JSON").cloud),
    /^Error: Claude ответил, но/,
  );
  await assert.rejects(
    askCheck(makeCloud().cloud),
    /а он недоступен: нет сети/,
  );
});
