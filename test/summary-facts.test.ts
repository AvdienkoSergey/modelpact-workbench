/**
 * Тесты разделов выжимки, которые собирает код: мои вопросы и процитированные страницы.
 *
 * Зачем: если сломается, выжимка снова потеряет вопросы или выдаст найденную поиском,
 * но не процитированную страницу за источник.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseNote } from "../src/notes.js";
import {
  addSummaryFacts,
  cleanModelSummary,
  findCitedSources,
  findQuestions,
  markUncitedPages,
  buildSummaryPromptText,
} from "../src/summary-facts.js";

const BOOK = "library/landsberg.pdf";
const OTHER = "library/purcell.pdf";

const note = parseNote(`# Электричество

<!-- wb:turn 1 user 2026-12-14T19:05:35.440Z -->
### [1] Я · 15 декабря 2026, 00:05

Почему гильза
отталкивается?

<!-- wb:turn 1 assistant 2026-12-14T19:06:19.887Z -->
### [1] Модель · 15 декабря 2026, 00:06

Электроны уходят на палочку [Landsberg, стр. 19]. Это видно и по [Landsberg, стр. 12].

> **⚠ Поправка проверки:**
> • ссылка [Landsberg, стр. 12] — выдумка. → Правильная ссылка: Ландсберг, стр. 63.

<details><summary>Расчёты и источники</summary>

- 📚 [1] ${BOOK}, стр. 19
- 📚 [2] ${BOOK}, стр. 63
- 📚 [3] ${OTHER}, стр. 84
</details>

<!-- wb:turn 2 user 2026-12-14T19:09:57.181Z -->
### [2] Я · 15 декабря 2026, 00:09

А трение? [вложение: board.png]
`);

test("my questions: word for word, one line each, without attachment marks", () => {
  assert.deepEqual(findQuestions(note.blocks), [
    { n: 1, text: "Почему гильза отталкивается?" },
    { n: 2, text: "А трение?" },
  ]);
});

test("sources: only pages the answer cited and the library found; a corrected page counts, a found-only page does not", () => {
  // 19 — процитирована и найдена; 12 — процитирована, но не найдена (выдумка);
  // 63 — названа поправкой после «→» и найдена; 84 — только найдена поиском.
  assert.deepEqual(findCitedSources(note.blocks), [
    { path: BOOK, pages: [19, 63] },
  ]);
});

test("a page the summary cites but nobody cited gets a mark", () => {
  const sources = [{ path: BOOK, pages: [19, 63] }];
  assert.equal(
    markUncitedPages("- заряд [Landsberg, стр. 19]", sources),
    "- заряд [Landsberg, стр. 19]",
  );
  assert.equal(
    markUncitedPages("- заряды [Purcell, стр. 178, 84]", sources),
    "- заряды [Purcell, стр. 178, 84] ⚠ не цитировалось: стр. 178, 84",
  );
});

test("the summary gets both sections, and squeezing it again keeps them", () => {
  const summary = addSummaryFacts("- электроны уходят на палочку", note.blocks);
  assert.match(
    summary,
    /#### Мои вопросы\n\n- \[1\] Почему гильза отталкивается\?\n- \[2\] А трение\?/,
  );
  assert.match(
    summary,
    /#### Источники\n\n- library\/landsberg.pdf: стр\. 19, 63$/,
  );

  const again = parseNote(`# Электричество

<!-- wb:summary s1 1,2 2026-12-14T19:05:35.440Z 2026-12-14T19:09:57.181Z 2026-12-14T19:49:10.582Z -->
### [s1] Выжимка

${summary}
`);
  const twice = addSummaryFacts("- короче", again.blocks);
  assert.match(
    twice,
    /- \[1\] Почему гильза отталкивается\?\n- \[2\] А трение\?/,
  );
  assert.match(twice, /- library\/landsberg.pdf: стр\. 19, 63$/);
});

// Прогон 2026-12-15: повторный /squeeze переписал заголовок прежней выжимки «[s1] Выжимка ходов 1–8»
// и вывел свой «### Расчёты и источники» с найденными, но не процитированными страницами.
const squeezedAgain = parseNote(`# Электричество

<!-- wb:summary s1 1,2 2026-12-14T19:05:35.440Z 2026-12-14T19:09:57.181Z 2026-12-14T19:49:10.582Z -->
### [s1] Выжимка ходов 1–2 · 15 декабря 2026, 00:05 – 00:09 · сжато 00:49

- электроны уходят на палочку [Landsberg, стр. 19]

### Расчёты и источники
- 📚 [1] ${OTHER}, стр. 84

#### Мои вопросы

- [1] Почему гильза отталкивается?

#### Источники

- ${BOOK}: стр. 19

<!-- wb:turn 3 user 2026-12-15T04:25:13.222Z -->
### [3] Я · 15 декабря 2026, 09:25

Что такое диэлектрик?

<!-- wb:turn 3 assistant 2026-12-15T04:26:15.785Z -->
### [3] Модель · 15 декабря 2026, 09:26

Стекло — диэлектрик [Purcell, стр. 102].

<details><summary>Расчёты и источники</summary>

- 📚 [1] ${OTHER}, стр. 102
- 📚 [2] ${OTHER}, стр. 178
</details>
`);

test("squeezing again: the model sees the old summary without its title, code sections and found-only pages", () => {
  const prompt = buildSummaryPromptText(squeezedAgain.blocks);
  assert.match(prompt, /^Прежняя выжимка:\n- электроны уходят на палочку/);
  assert.match(prompt, /Стекло — диэлектрик \[Purcell, стр\. 102\]/);
  assert.doesNotMatch(prompt, /\[s1\] Выжимка ходов/);
  assert.doesNotMatch(
    prompt,
    /Мои вопросы|#### Источники|📚|стр\. 84|стр\. 178/,
  );
});

test("the model's own title echo and found-pages list do not reach the summary", () => {
  const answer = `[s1] Выжимка ходов 1–3 · 15 декабря 2026, 00:05 – 00:09 · сжато 00:49

- электроны уходят на палочку [Landsberg, стр. 19]
- стекло — диэлектрик [Purcell, стр. 102]

### Расчёты и источники
- 📚 [1] ${OTHER}, стр. 10, 178

### Открытые вопросы
- механизм перехода электронов`;
  const cleaned = cleanModelSummary(answer);
  assert.doesNotMatch(cleaned, /Выжимка ходов|Расчёты и источники|178/);
  assert.match(cleaned, /^- электроны уходят на палочку/);
  assert.match(
    cleaned,
    /### Открытые вопросы\n- механизм перехода электронов$/,
  );

  const summary = addSummaryFacts(answer, squeezedAgain.blocks);
  assert.match(
    summary,
    /- \[1\] Почему гильза отталкивается\?\n- \[3\] Что такое диэлектрик\?/,
  );
  assert.match(
    summary,
    /- library\/landsberg.pdf: стр\. 19\n- library\/purcell.pdf: стр\. 102$/,
  );
});
