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
  assert.equal(latexToText("10^{3}\\,\\Omega"), "10^3 Ω");
  assert.equal(latexToText("\\frac{U}{R}"), "U/R");
  assert.equal(latexToText("V_{CC} \\approx 5\\text{ В}"), "V_CC ≈ 5 В");
});

test("powers are printed with ^, a compound exponent in brackets", () => {
  assert.equal(latexToText("10^{18}"), "10^18");
  assert.equal(latexToText("10^{-6} \\text{ м}^2"), "10^-6 м^2");
  assert.equal(latexToText("e^{-t/RC}"), "e^(-t/RC)");
  assert.equal(latexToText("90^{\\circ}"), "90°");
});

test("fractions and roots with powers inside keep their numerator and denominator", () => {
  assert.equal(
    latexToText("F_{new} = \\frac{9 \\cdot 10^{18}}{10^2} = 9 \\cdot 10^{16}"),
    "F_new = (9 · 10^18)/(10^2) = 9 · 10^16",
  );
  assert.equal(
    latexToText("\\sqrt{\\frac{G \\cdot 10^{-11}}{k}}"),
    "√((G · 10^-11)/k)",
  );
  assert.equal(latexToText("\\frac{\\frac{a^{2}}{b}}{c}"), "((a^2)/b)/c");
});

test("a long calculation in dollars is a formula too, even when it comes in pieces", () => {
  const formula =
    "$V = \\frac{4}{3}\\pi R^3 = \\frac{4}{3} \\cdot 3,14 \\cdot (25 \\cdot 10^{-6})^3 \\approx 6,54 \\cdot 10^{-14} \\text{ м}^3$";
  assert.equal(
    render(formula).trim(),
    "V = 4/3π R^3 = 4/3 · 3,14 · (25 · 10^-6)^3 ≈ 6,54 · 10^-14 м^3",
  );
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
