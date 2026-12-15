/**
 * Тесты ссылок выжимки: книга по имени, «не цитировалось» по книге и проверка «да или нет».
 *
 * Зачем: если сломается, выжимка снова выдаст [Purcell, стр. 10] за процитированное, когда
 * цитировался Борисов, стр. 10, или пропустит ссылку, которой нет на странице.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { findBookCites, findBookPath } from "../src/book-ref.js";
import {
  buildCheckPrompt,
  findCitationChecks,
  markUnconfirmed,
  parseCheckVerdict,
} from "../src/citation-check.js";
import { markUncitedPages, replaceLatexSymbols } from "../src/summary-facts.js";

const LANDSBERG = "library/landsberg-elektrichestvo-i-magnetizm-1972.pdf";
const PURCELL = "library/purcell-elektrichestvo-i-magnetizm-1971.pdf";
const BORISOV = "library/borisov-yuny-radiolyubitel-1985.pdf";
const LIBRARY = [BORISOV, LANDSBERG, PURCELL];

test("ссылка разбирается на книгу и страницы", () => {
  assert.deepEqual(
    findBookCites("- заряд [Landsberg, стр. 25–27] и [Borisov, стр. 10]"),
    [
      {
        raw: "[Landsberg, стр. 25–27]",
        book: "Landsberg",
        pages: [25, 26, 27],
      },
      { raw: "[Borisov, стр. 10]", book: "Borisov", pages: [10] },
    ],
  );
});

test("книга узнаётся по имени латиницей и кириллицей, иначе — по единственной странице", () => {
  assert.equal(findBookPath("Landsberg", 25, LIBRARY, []), LANDSBERG);
  assert.equal(findBookPath("Ландсберг", 25, LIBRARY, []), LANDSBERG);
  assert.equal(findBookPath("Борисов", 10, LIBRARY, []), BORISOV);
  // «Пёрселл» латиницей — pyorsell: имя не узнать, книга — единственная с этой страницей.
  const known = [
    { path: PURCELL, pages: [102] },
    { path: LANDSBERG, pages: [25] },
  ];
  assert.equal(findBookPath("Пёрселл", 102, LIBRARY, known), PURCELL);
  assert.equal(findBookPath("Пёрселл", 7, LIBRARY, known), null);
});

test("«не цитировалось» сверяет страницу в своей книге, а не любой", () => {
  const sources = [{ path: BORISOV, pages: [10] }];
  const known = [...sources, { path: PURCELL, pages: [10, 178] }];
  assert.equal(
    markUncitedPages("- диэлектрики [Borisov, стр. 10]", sources, known),
    "- диэлектрики [Borisov, стр. 10]",
  );
  assert.equal(
    markUncitedPages("- диэлектрики [Purcell, стр. 10]", sources, known),
    "- диэлектрики [Purcell, стр. 10] ⚠ не цитировалось: стр. 10",
  );
});

test("каждая строка со ссылкой — проверка с утверждением без ссылок и разметки", () => {
  const text = [
    "- **Полупроводники**: кремний и германий [Borisov, стр. 10].",
    "- [Borisov, стр. 10]",
    "- Неизвестная книга [Кто-то, стр. 3]",
  ].join("\n");
  const checks = findCitationChecks(text, LIBRARY, []);
  assert.deepEqual(
    checks.map((check) => [check.line, check.claim, check.path]),
    [[0, "Полупроводники: кремний и германий.", BORISOV]],
  );
  const prompt = buildCheckPrompt(checks[0]!, [{ page: 10, text: "" }]);
  assert.match(prompt, /этой страницы нет в библиотеке/);
  assert.match(prompt, /Утверждение: Полупроводники: кремний и германий/);
});

test("ответ модели: да — подтверждено, нет и прочее — пометка", () => {
  assert.equal(parseCheckVerdict("Да."), "confirmed");
  assert.equal(parseCheckVerdict("нет, там про другое"), "rejected");
  assert.equal(parseCheckVerdict("Скорее всего"), "unclear");

  const text =
    "- стекло — диэлектрик [Borisov, стр. 10]\n- металлы проводят [Borisov, стр. 10]";
  const checks = findCitationChecks(text, LIBRARY, []);
  assert.equal(
    markUnconfirmed(text, [checks[0]!]),
    "- стекло — диэлектрик [Borisov, стр. 10] ⚠ не подтверждено\n- металлы проводят [Borisov, стр. 10]",
  );
});

test("команды LaTeX становятся символами, цены и незнакомые формулы — как были", () => {
  assert.equal(
    replaceLatexSymbols("Проводник $\\rightarrow$ ток течёт"),
    "Проводник → ток течёт",
  );
  assert.equal(replaceLatexSymbols("$U = I \\cdot R$"), "U = I · R");
  assert.equal(
    replaceLatexSymbols("$\\frac{1}{2}$, \\top"),
    "$\\frac{1}{2}$, \\top",
  );
  assert.equal(replaceLatexSymbols("цена $5 и $6"), "цена $5 и $6");
});
