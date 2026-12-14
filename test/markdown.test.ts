/**
 * Тесты показа Markdown в терминале, пока ответ идёт потоком.
 *
 * Зачем: ответ приходит кусками любой длины; если сломается, человек увидит сырую разметку или
 * разъехавшиеся таблицы.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  latexToText,
  MarkdownStream,
  renderTable,
} from "../src/ui/markdown.js";

/** Подаёт текст кусками разной длины — так приходит ответ модели. */
const render = (
  text: string,
  options: { color?: boolean; width?: number; hideMermaid?: boolean } = {},
  step = 3,
): string => {
  let out = "";
  const md = new MarkdownStream((t) => (out += t), {
    color: false,
    width: 80,
    hideMermaid: true,
    ...options,
  });
  for (let i = 0; i < text.length; i += step) md.push(text.slice(i, i + step));
  md.end();
  return out;
};

test("LaTeX turns into plain symbols", () => {
  assert.equal(latexToText("\\rightarrow"), "→");
  assert.equal(latexToText("U = I \\cdot R"), "U = I · R");
  assert.equal(latexToText("10^{3}\\,\\Omega"), "10³ Ω");
  assert.equal(latexToText("\\frac{U}{R}"), "U/R");
  assert.equal(latexToText("V_{CC} \\approx 5\\text{ В}"), "V_CC ≈ 5 В");
});

test("headings, bold, lists and formulas without markup — for any split into pieces", () => {
  const text =
    "### Схема реле\n* **Катушка**: Вывод 1 $\\rightarrow$ Вывод 2\n*Примечание:* цена $5 и $10, `GPIO5`\n";
  for (const step of [1, 2, 3, 7, 100]) {
    assert.equal(
      render(text, {}, step),
      "Схема реле\n• Катушка: Вывод 1 → Вывод 2\nПримечание: цена $5 и $10, GPIO5\n",
      `step ${step}`,
    );
  }
});

test("in color: real styling and a reset at the end of the line", () => {
  const out = render("Это **важно**\n## Заголовок\n", { color: true });
  // Стиль переключается целиком (сброс + коды темы): жирный, потом обратно обычный текст.
  assert.match(out, /Это \x1b\[0;1mважно\x1b\[0m\n/);
  // Заголовок 2-го уровня: акцентный тон темы, жирный и подчёркнутый.
  assert.match(out, /\x1b\[0;36;1;4mЗаголовок\x1b\[0m\n/);
});

test("a table — in a frame, with alignment and wrapping", () => {
  const out = render(
    "| Что | Откуда $\\rightarrow$ Куда |\n| :--- | :--- |\n| **Катушка** | Вход 1 $\\rightarrow$ Выход 2 |\nПосле таблицы\n",
  );
  assert.equal(
    out,
    [
      "┌─────────┬──────────────────┐",
      "│ Что     │ Откуда → Куда    │",
      "├─────────┼──────────────────┤",
      "│ Катушка │ Вход 1 → Выход 2 │",
      "└─────────┴──────────────────┘",
      "После таблицы",
      "",
    ].join("\n"),
  );
  const narrow = renderTable(
    ["| a | очень длинное описание соединения |", "|---|---|", "| 1 | x |"],
    { color: false, width: 24 },
  );
  for (const line of narrow.trimEnd().split("\n"))
    assert.ok([...line].length <= 24, line);
});

test("mermaid folds into one line, other code is printed", () => {
  const text =
    "Схема:\n```mermaid\nflowchart LR\n  A --> B\n```\n```c\nint x;\n```\nКонец\n";
  assert.equal(
    render(text),
    "Схема:\n▣ схема mermaid (2 стр.) — картинка под ответом, текст сохранится в конспекте\n  ┄ c\n  int x;\nКонец\n",
  );
  assert.match(
    render(text, { hideMermaid: false }),
    /┄ mermaid\n {2}flowchart LR\n {2} {2}A --> B\n/,
  );
});

test("an unfinished (stopped) answer is printed to the end", () => {
  assert.equal(render("Текст с **жирным", {}, 4), "Текст с жирным");
});

test("short math in dollars: a number with a unit and a name like R1 lose the dollars, prices stay", () => {
  assert.equal(
    render("на нём падает $0.5 В$, ток $943$ мкА через $R1$ и $V_{out}$\n"),
    "на нём падает 0.5 В, ток 943 мкА через R1 и V_out\n",
  );
  assert.equal(render("стоит $5 и $10\n"), "стоит $5 и $10\n");
});
