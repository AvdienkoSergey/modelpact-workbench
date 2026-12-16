/**
 * Тесты замера сверки чисел со ссылкой (`wb bench --found`): какие задания строятся из библиотеки и
 * как считается голосование.
 *
 * Зачем: если сломается, «нет» снова станет лёгкой страницей (без числа или совсем про другое), и
 * замер покажет 20 из 20 у всех моделей, как 2026-12-16; или голосование засчитает «да» без
 * большинства.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFoundPair,
  listNumberedSentences,
  pickLookalikePage,
  pickSpread,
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

const SAME_FACT = page(
  PLATT,
  80,
  "Развязывающие керамические конденсаторы ставят у выводов питания микросхем: 0,1 мкФ.",
);

test("the 'no' page is the first search hit with the same number about something else", () => {
  const sentences = listNumberedSentences(BOOKS, RULES);
  const claim = sentences[0]!;
  assert.equal(claim.page.page, 10);
  assert.equal(claim.quantity.raw, "0,1 мкФ");
  const [, near, filter] = BOOKS[0]!.pages;
  // Поиск поставил выше соседнюю страницу и тот же факт теми же словами — они не «нет».
  const ranked = [near!, SAME_FACT, filter!];
  assert.equal(pickLookalikePage(claim, ranked, RULES), filter);
  assert.equal(pickLookalikePage(claim, [near!, SAME_FACT], RULES), null);

  const pair = buildFoundPair(claim, filter!);
  assert.deepEqual(
    pair.map((c) => [c.expected, c.page.page]),
    [
      ["found", 10],
      ["not-found", 40],
    ],
  );
  assert.equal(pair[0]!.claim.question, "");
  assert.deepEqual(pair[0]!.claim.raws, ["0,1 мкФ"]);
});

test("the spread takes claims from the whole library", () => {
  assert.deepEqual(pickSpread([1, 2, 3, 4, 5, 6], 3), [1, 3, 5]);
  assert.deepEqual(pickSpread([1, 2], 3), [1, 2]);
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
