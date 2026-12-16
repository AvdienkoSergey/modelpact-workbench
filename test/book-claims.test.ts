/**
 * Тесты сверки чисел со ссылкой: какие утверждения сверять, как читать ответ модели, когда
 * принимать исправление.
 *
 * Зачем: если сломается, число со страницы о другом снова пройдёт как подтверждённое книгой
 * (контрольный прогон 2026-12-15: «0,22–1,0 мкФ» у Ревича про стабилизатор под вопросом о
 * развязывающем конденсаторе) — или, хуже, верный ответ заменится худшим.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFoundFragments,
  buildFoundPrompt,
  buildMiniCheckPrompt,
  buildRelocatePrompt,
  judgeRelocation,
  makeAskFound,
  parseFound,
  parseMiniCheck,
  pickFoundProtocol,
  settleBookClaims,
  type BookClaimOutcome,
} from "../src/chat/book-claims.js";
import {
  findBookBackedClaims,
  NO_QUANTITIES,
  type Fragment,
  type TurnFacts,
} from "../src/chat/check.js";

const RULES = {
  ...NO_QUANTITIES,
  units: [["мкФ", "F", 1e-6]] as const,
};

const REVICH = "library/revich-zanimatelnaya-elektronika-2023.pdf";

const STABILIZER: Fragment = {
  n: 1,
  cite: "Revich, стр. 210",
  path: REVICH,
  page: 210,
  text: "На входе и выходе стабилизатора ставят конденсаторы 0,22-1,0 мкФ.",
};

const PAGE_178 = {
  path: REVICH,
  page: 178,
  text: "Развязывающие керамические конденсаторы у выводов питания: 0,1-1 мкФ.",
};

const facts = (answer: string): TurnFacts => ({
  question: "Какой ёмкости развязывающий конденсатор?",
  tools: [],
  fragments: [STABILIZER],
  attachments: [],
  context: [],
  rules: [],
  answer,
});

const CLAIM = findBookBackedClaims(
  facts("Номинал: 0,22–1,0 мкФ [1]."),
  RULES,
)[0]!;

test("the checker sees the person's question: a sentence without its subject is judged by what was asked", () => {
  const prompt = buildFoundPrompt(CLAIM, PAGE_178);
  assert.match(
    prompt,
    /Вопрос человека: Какой ёмкости развязывающий конденсатор\?/,
  );
  assert.match(prompt, /Утверждение из ответа: Номинал: 0,22–1,0 мкФ\./);
});

test("a number found in the cited fragment becomes a claim to check, without the reference", () => {
  const claims = findBookBackedClaims(
    facts("Ставят керамику у выводов. Номинал: 0,22–1,0 мкФ [1]."),
    RULES,
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0]!.sentence, "Номинал: 0,22–1,0 мкФ.");
  assert.deepEqual(claims[0]!.raws, ["1,0 мкФ"]);
  assert.equal(claims[0]!.fragment.page, 210);
  assert.equal(claims[0]!.question, "Какой ёмкости развязывающий конденсатор?");
  // Число не из фрагмента — дело проверки чисел без источника, а не этой.
  assert.deepEqual(
    findBookBackedClaims(facts("Номинал: 47 мкФ [1]."), RULES),
    [],
  );
});

test("the checker's answer is read only in its own form", () => {
  assert.equal(parseFound('{"found":"да"}'), "found");
  assert.equal(parseFound('{"found":"нет"}'), "not-found");
  assert.equal(parseFound("да"), null);
  assert.equal(parseMiniCheck('"Yes"'), "found");
  assert.equal(parseMiniCheck("No"), "not-found");
  assert.equal(parseMiniCheck("maybe"), null);
  assert.match(
    buildMiniCheckPrompt(CLAIM, PAGE_178),
    /^Document: Развязывающие[\s\S]*\nClaim: Номинал: 0,22–1,0 мкФ\. \(ответ на вопрос: Какой ёмкости развязывающий конденсатор\?\)$/,
  );
  const minicheck = pickFoundProtocol({
    kind: "ollama",
    model: "bespoke-minicheck",
  });
  assert.equal(minicheck.parse('"Yes"'), "found");
});

test("the checkers are asked in order: a cloud that does not answer passes to the chat model", async () => {
  const asked: string[] = [];
  const ask = makeAskFound(
    [
      { kind: "claude", model: "haiku" },
      { kind: "ollama", model: "gemma" },
    ],
    {
      chatModel: "gemma",
      askChat: (prompt) => {
        asked.push(prompt);
        return Promise.resolve('{"found":"нет"}');
      },
      cloud: {
        ask: () => Promise.resolve({ kind: "unavailable", reason: "off" }),
        askLink: () =>
          Promise.resolve({ kind: "unavailable", reason: "WB_CLOUD=off" }),
        spent: () => 0,
      },
    },
  );
  assert.equal(await ask(CLAIM, PAGE_178), "not-found");
  assert.equal(asked.length, 1);
});

test("a fragment about something else: the right page is found, the answer is fixed and the page becomes a fragment", async () => {
  const answered = facts("Номинал: 0,22–1,0 мкФ [1].");
  const claims = findBookBackedClaims(answered, RULES);
  const replaced: { answer: string; fragments: readonly Fragment[] }[] = [];
  const settlement = await settleBookClaims(
    answered,
    claims,
    {
      // Страница стабилизатора не про это, страница 178 — про это.
      askFound: (_claim, page) =>
        Promise.resolve(page.page === 178 ? "found" : "not-found"),
      searchPages: () => Promise.resolve([PAGE_178]),
      askOnce: (prompt) => {
        assert.match(prompt, /фрагмент \[1\], Revich, стр\. 210/);
        assert.match(prompt, /\[Revich, стр\. 178\]/);
        return Promise.resolve("Номинал: 0,1 мкФ [Revich, стр. 178].");
      },
      replaceAnswer: (answer, fragments) => {
        replaced.push({ answer, fragments });
        return Promise.resolve();
      },
    },
    true,
  );
  assert.ok(settlement.kind === "checked");
  assert.equal(settlement.outcomes[0]!.kind, "elsewhere");
  assert.equal(settlement.fix.kind, "kept");
  assert.equal(replaced.length, 1);
  assert.deepEqual(
    replaced[0]!.fragments.map((f) => [f.n, f.page]),
    [[2, 178]],
  );
});

test("a fix that keeps the same number is rejected, a confirmed claim asks for no fix", () => {
  const claim = findBookBackedClaims(
    facts("Номинал: 0,22–1,0 мкФ [1]."),
    RULES,
  )[0]!;
  const elsewhere: BookClaimOutcome[] = [
    { kind: "elsewhere", claim, page: PAGE_178 },
  ];
  assert.deepEqual(judgeRelocation(elsewhere, "Номинал: 0,22–1,0 мкФ [1]."), {
    kind: "not-better",
    before: 1,
    after: 1,
  });
  // То же число, но со ссылкой на найденную страницу — исправлено.
  assert.deepEqual(
    judgeRelocation(elsewhere, "Номинал: 0,22–1,0 мкФ [Revich, стр. 178]."),
    { kind: "keep" },
  );
  const confirmed: BookClaimOutcome[] = [{ kind: "confirmed", claim }];
  assert.equal(buildRelocatePrompt("?", "ответ", confirmed), null);
  assert.deepEqual(buildFoundFragments(confirmed, [STABILIZER]), []);
});

test("without an answer from any checker nothing is called checked", async () => {
  const answered = facts("Номинал: 0,22–1,0 мкФ [1].");
  const settlement = await settleBookClaims(
    answered,
    findBookBackedClaims(answered, RULES),
    {
      askFound: () => Promise.resolve(null),
      searchPages: () => Promise.resolve([]),
      askOnce: () => Promise.resolve(null),
      replaceAnswer: () => Promise.resolve(),
    },
    true,
  );
  assert.deepEqual(settlement, { kind: "unavailable" });
});
