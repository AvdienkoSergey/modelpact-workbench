/**
 * Тесты замера сверки чисел со ссылкой (`wb bench --found`): какие задания строятся из библиотеки и
 * как считается голосование.
 *
 * Зачем: если сломается, «нет» снова станет страницей без числа, и замер покажет равенство моделей
 * там, где в чате одна из них пропускает число про другое; или голосование засчитает «да» без
 * большинства.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFoundCases,
  summarizeFound,
  tallyVotes,
  type FoundRun,
} from "../src/bench/found.js";
import { NO_QUANTITIES } from "../src/chat/check.js";

const RULES = {
  ...NO_QUANTITIES,
  units: [["мкФ", "F", 1e-6]] as const,
};

const page = (path: string, n: number, text: string) => ({
  path,
  page: n,
  text,
});

const REVICH = "library/revich.pdf";
const PLATT = "library/platt.pdf";

const BOOKS = [
  {
    path: REVICH,
    pages: [
      page(
        REVICH,
        10,
        "Развязывающие керамические конденсаторы ставят у выводов питания: 0,1 мкФ.",
      ),
      page(
        REVICH,
        11,
        "Рядом с микросхемой керамика гасит помехи по питанию: 0,1 мкФ хватает.",
      ),
      page(
        REVICH,
        40,
        "Конденсатор фильтра звукового тракта на входе усилителя берут 0,1 мкФ и больше.",
      ),
    ],
  },
  {
    path: PLATT,
    pages: [
      page(
        PLATT,
        5,
        "Таймер 555 задаёт период цепочкой, где конденсатор 47 мкФ и резистор.",
      ),
    ],
  },
];

test("the 'no' page holds the same number about something else, far from the claim's page", () => {
  const cases = buildFoundCases(BOOKS, RULES, 10);
  const first = cases.slice(0, 2);
  assert.deepEqual(
    first.map((c) => [c.expected, c.page.page]),
    [
      ["found", 10],
      ["not-found", 40],
    ],
  );
  assert.equal(first[0]!.claim.raws[0], "0,1 мкФ");
  assert.equal(first[0]!.claim.question, "");
  // Страница 11 — соседняя и про то же, а 47 мкФ ни с чем не совпадает: такие пары не строятся.
  assert.ok(cases.every((c) => c.page.page !== 11 || c.expected === "found"));
  assert.ok(cases.every((c) => c.page.path !== PLATT));
});

test("the vote counts only a majority, silence is not a vote", () => {
  assert.equal(tallyVotes(["found", "found", "not-found"]), "found");
  assert.equal(tallyVotes(["not-found", null, "not-found"]), "not-found");
  assert.equal(tallyVotes(["found", null, "not-found"]), null);
  assert.equal(tallyVotes([null, null, null]), null);
});

test("the summary separates false 'yes' from missed 'yes'", () => {
  const runs: FoundRun[] = [
    { asker: "chat", expected: "not-found", verdict: "found", seconds: 2 },
    { asker: "chat", expected: "found", verdict: "not-found", seconds: 2 },
    { asker: "chat", expected: "found", verdict: null, seconds: 2 },
    { asker: "cloud", expected: "found", verdict: "found", seconds: 1 },
  ];
  assert.deepEqual(summarizeFound("chat", runs), {
    asker: "chat",
    total: 3,
    right: 0,
    falseFound: 1,
    missed: 1,
    unanswered: 1,
    averageSeconds: 2,
  });
});
