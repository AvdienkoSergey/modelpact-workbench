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
  applyCiteFixes,
  buildCheckPrompt,
  type CiteFixDeps,
  findCandidatePages,
  findCiteFix,
  findCitationChecks,
  findCitedPages,
  type PageRef,
  isQuoteOnPages,
  parseCheckVerdict,
} from "../src/citation-check.js";
import {
  findCitedFiles,
  markUncitedPages,
  replaceLatexSymbols,
} from "../src/summary-facts.js";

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
    "- Неизвестная книга, глава про заряд [Кто-то, стр. 3]",
  ].join("\n");
  const checks = findCitationChecks(text, LIBRARY, []);
  assert.deepEqual(
    checks.map((check) => [check.line, check.claim, check.path]),
    [
      [0, "Полупроводники: кремний и германий.", BORISOV],
      [2, "Неизвестная книга, глава про заряд", null],
    ],
  );
  // Книгу не узнать — спрашивать про её страницу не о чем, сразу поиск.
  assert.deepEqual(findCitedPages(checks[1]!), []);
  const prompt = buildCheckPrompt(checks[0]!.claim, [
    { path: BORISOV, page: 10, text: "" },
  ]);
  assert.match(prompt, /этой страницы нет в библиотеке/);
  assert.match(prompt, /Ответь одним словом: да или нет/);
  assert.match(prompt, /Утверждение: Полупроводники: кремний и германий/);
});

test("ответ модели словами: только «да» подтверждает", () => {
  assert.equal(parseCheckVerdict("Да.", []), "confirmed");
  assert.equal(parseCheckVerdict("нет, там про другое", []), "rejected");
  assert.equal(parseCheckVerdict("Скорее всего да", []), "unclear");
});

const PAGE = {
  path: BORISOV,
  page: 10,
  text: "Кремний и герма-\nний — полупроводники: их сопротивление падает при нагреве.",
};

test("ответ по схеме: «да» подтверждает, только если цитата есть на странице", () => {
  const answer = (quote: string, found: string) =>
    JSON.stringify({ quote, found });
  assert.equal(
    parseCheckVerdict(answer("Кремний и германий — полупроводники", "да"), [
      PAGE,
    ]),
    "confirmed",
  );
  // Выдуманная цитата: «да» не подтверждает.
  assert.equal(
    parseCheckVerdict(answer("Стекло — хороший диэлектрик и изолятор", "да"), [
      PAGE,
    ]),
    "unclear",
  );
  // Слишком короткая цитата ничего не доказывает.
  assert.equal(parseCheckVerdict(answer("Кремний", "да"), [PAGE]), "unclear");
  assert.equal(parseCheckVerdict(answer("", "нет"), [PAGE]), "rejected");
});

test("цитата с правкой окончания и «ё» всё ещё находится на странице", () => {
  assert.ok(
    isQuoteOnPages("сопротивление полупроводников падает при нагреве", [PAGE]),
  );
  assert.ok(!isQuoteOnPages("сопротивление растёт при охлаждении", [PAGE]));
});

test("страницы поиска: без повторов и без страниц самой ссылки", () => {
  const [check] = findCitationChecks(
    "- стекло — диэлектрик [Borisov, стр. 10]",
    LIBRARY,
    [],
  );
  const hits = [
    { path: BORISOV, page: 10 },
    { path: PURCELL, page: 102 },
    { path: PURCELL, page: 102 },
    { path: LANDSBERG, page: null },
    { path: LANDSBERG, page: 63 },
    { path: LANDSBERG, page: 64 },
  ];
  assert.deepEqual(findCandidatePages(hits, check!, 2), [
    { path: PURCELL, page: 102 },
    { path: LANDSBERG, page: 63 },
  ]);
});

/** Модель, которая говорит «да» только про страницы из списка, и поиск, который отдаёт `found`. */
function makeDeps(confirmed: readonly string[], found: readonly PageRef[]) {
  const asked: string[] = [];
  const deps: CiteFixDeps = {
    askVerdict: (_claim, pages) => {
      const keys = pages.map((page) => `${page.path}#${page.page}`);
      asked.push(keys.join("+"));
      const yes = keys.some((key) => confirmed.includes(key));
      return Promise.resolve(yes ? "confirmed" : "rejected");
    },
    searchPages: () => Promise.resolve([...found]),
  };
  return { deps, asked };
}

test("итог ссылки: своя страница подтвердила — оставить, поиск не нужен", async () => {
  const [check] = findCitationChecks(
    "- кремний и германий — полупроводники [Borisov, стр. 10]",
    LIBRARY,
    [],
  );
  const { deps, asked } = makeDeps(
    [`${BORISOV}#10`],
    [{ path: PURCELL, page: 102 }],
  );
  assert.deepEqual(await findCiteFix(check!, deps), { kind: "keep" });
  assert.deepEqual(asked, [`${BORISOV}#10`]);
});

test("итог ссылки: подтвердилась другая книга — заменить на неё", async () => {
  const [check] = findCitationChecks(
    "- стекло — диэлектрик, заряд не растекается [Borisov, стр. 10]",
    LIBRARY,
    [],
  );
  const found = [
    { path: LANDSBERG, page: 63 },
    { path: PURCELL, page: 102 },
  ];
  const { deps, asked } = makeDeps([`${PURCELL}#102`], found);
  const fix = await findCiteFix(check!, deps);
  assert.deepEqual(fix, {
    kind: "replace",
    page: { path: PURCELL, page: 102 },
  });
  assert.deepEqual(asked, [
    `${BORISOV}#10`,
    `${LANDSBERG}#63`,
    `${PURCELL}#102`,
  ]);
  assert.equal(
    applyCiteFixes(
      "- стекло — диэлектрик, заряд не растекается [Borisov, стр. 10]",
      [{ check: check!, fix: fix }],
    ),
    "- стекло — диэлектрик, заряд не растекается [Purcell, стр. 102]",
  );
});

test("итог ссылки: нигде не подтвердилась или ответ неясен — убрать", async () => {
  const text =
    "- стекло — диэлектрик, заряд не растекается [Borisov, стр. 10].";
  const [check] = findCitationChecks(text, LIBRARY, []);
  const { deps } = makeDeps([], [{ path: PURCELL, page: 102 }]);
  const fix = await findCiteFix(check!, deps);
  assert.deepEqual(fix, { kind: "drop" });
  assert.equal(
    applyCiteFixes(text, [{ check: check!, fix: fix }]),
    "- стекло — диэлектрик, заряд не растекается.",
  );

  const unclear: CiteFixDeps = {
    askVerdict: () => Promise.resolve("unclear"),
    searchPages: () => Promise.resolve([{ path: PURCELL, page: 102 }]),
  };
  assert.deepEqual(await findCiteFix(check!, unclear), { kind: "drop" });
});

test("итог ссылки: модель недоступна — ссылку не трогать", async () => {
  const [check] = findCitationChecks(
    "- стекло — диэлектрик [Borisov, стр. 10]",
    LIBRARY,
    [],
  );
  const offline: CiteFixDeps = {
    askVerdict: () => Promise.resolve(null),
    searchPages: () => Promise.resolve([]),
  };
  assert.equal(await findCiteFix(check!, offline), null);
});

test("источники выжимки — страницы, на которые она ссылается, по книгам", () => {
  const text =
    "- a [Borisov, стр. 10]\n- b [Purcell, стр. 102]\n- c [Кто-то, стр. 7]";
  assert.deepEqual(findCitedFiles(text, LIBRARY, []), [
    { path: BORISOV, pages: [10] },
    { path: PURCELL, pages: [102] },
  ]);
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
