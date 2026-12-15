/**
 * Тесты /squeeze по одному ходу: прежняя выжимка остаётся дословно, новые ходы дописываются.
 *
 * Зачем: если сломается, модель снова будет пересказывать готовую выжимку и терять её пункты.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { appendMissingDiagrams } from "../src/diagrams/notes.js";
import { parseNote, type SummaryBlock } from "../src/notes.js";
import {
  appendPreviousDiagrams,
  buildAppendedSummary,
  buildTurnPromptText,
  buildTurnSection,
  hasTurns,
  splitSqueezeParts,
  splitOpenQuestions,
} from "../src/squeeze-parts.js";

const note = parseNote(`# Электричество

<!-- wb:summary s1 1,2 2026-12-14T19:05:35.440Z 2026-12-14T19:27:04.629Z 2026-12-15T04:14:02.773Z -->
### [s1] Выжимка ходов 1–2 · 15 декабря 2026, 00:05 – 00:27 · сжато 15 декабря 2026, 09:14

### Физика электризации
*   **Перенос заряда**: электроны уходят на палочку [Landsberg, стр. 25].
*   **Геометрия и потенциал**: маленькая палочка быстро достигает своего потенциала.

### Расчёты и источники
- 📚 [1] library/landsberg.pdf, стр. 26

### Открытые вопросы
- Механизм перехода электронов до конца не выяснен.

#### Мои вопросы

- [1] Почему гильза отталкивается?
- [2] Куда уходят электроны?

#### Источники

- library/landsberg.pdf: стр. 25

#### Схемы

Из [2]:

\`\`\`mermaid
graph LR
  A --> B
\`\`\`

<!-- wb:turn 3 user 2026-12-15T04:19:54.441Z -->
### [3] Я · 15 декабря 2026, 09:19

Что такое диэлектрик?

<!-- wb:turn 3 assistant 2026-12-15T04:21:08.728Z -->
### [3] Модель · 15 декабря 2026, 09:21

Диэлектрик — тело без свободных зарядов.

- 📚 [1] library/borisov.pdf, стр. 10

<!-- wb:turn 4 user 2026-12-15T04:25:13.222Z -->
### [4] Я · 15 декабря 2026, 09:25

А полупроводник?
`);

const summaryBlock = note.blocks[0] as SummaryBlock;

test("части: выжимка отдельно, вопрос и ответ одного хода вместе", () => {
  const parts = splitSqueezeParts(note.blocks);
  const shape = parts.map((part) =>
    part.kind === "summary"
      ? `s${part.block.id}`
      : `${part.n}:${part.blocks.length}`,
  );
  assert.deepEqual(shape, ["s1", "3:2", "4:1"]);
  assert.equal(hasTurns(parts), true);
  assert.equal(hasTurns(splitSqueezeParts([summaryBlock])), false);
});

test("модель получает один ход без строк найденного поиском", () => {
  const parts = splitSqueezeParts(note.blocks);
  const turn = parts[1]!;
  if (turn.kind !== "turn") throw new Error("ожидался ход");
  const prompt = buildTurnPromptText(turn.blocks);
  assert.match(prompt, /^Ниже один ход разговора/);
  assert.match(prompt, /Что такое диэлектрик\?/);
  assert.doesNotMatch(prompt, /📚/);
  assert.doesNotMatch(prompt, /Геометрия и потенциал/);
});

test("ход: первая строка — тема в заголовке, свои заголовки модели — жирным", () => {
  const section = buildTurnSection(
    3,
    "**Диэлектрики:**\n### Детали\n- нет свободных зарядов",
  );
  assert.equal(
    section,
    "### [3] Диэлектрики\n\n**Детали**\n- нет свободных зарядов",
  );
  assert.equal(
    buildTurnSection(4, "- только пункт"),
    "### [4]\n\n- только пункт",
  );
});

test("пункт «Открытые вопросы: …» — вопрос, а пустой «—» выбрасывается", () => {
  const split = splitOpenQuestions(
    "- пункт\n- Открытые вопросы: —\n- **Открытые вопросы:** почему стекло?\n\n### Открытые вопросы\n- нет",
  );
  assert.equal(split.text, "- пункт");
  assert.deepEqual(split.questions, ["- почему стекло?"]);
});

test("открытые вопросы вынимаются из любого вида раздела", () => {
  const split = splitOpenQuestions(
    "- пункт\n\n**Открытые вопросы:**\n* почему так?\n\nДальше текст",
  );
  assert.deepEqual(split.questions, ["- почему так?"]);
  assert.equal(split.text, "- пункт\n\nДальше текст");
});

test("прежняя выжимка дословно, новые ходы дописаны, открытые вопросы — одним разделом в конце", () => {
  const appended = buildAppendedSummary([
    { kind: "summary", block: summaryBlock },
    {
      kind: "turn",
      n: 3,
      summary:
        "Диэлектрики\n- нет свободных зарядов [Borisov, стр. 10]\n\n### Открытые вопросы\n- что такое поляризация?",
    },
  ]);
  assert.equal(
    appended.body,
    [
      "### Физика электризации",
      "*   **Перенос заряда**: электроны уходят на палочку [Landsberg, стр. 25].",
      "*   **Геометрия и потенциал**: маленькая палочка быстро достигает своего потенциала.",
      "",
      "### [3] Диэлектрики",
      "",
      "- нет свободных зарядов [Borisov, стр. 10]",
      "",
      "### Открытые вопросы",
      "",
      "- Механизм перехода электронов до конца не выяснен.",
      "- что такое поляризация?",
    ].join("\n"),
  );
  assert.match(appended.diagrams, /^Из \[2\]:/);
});

test("схемы прежней выжимки остаются с подписью, новые идут под тем же заголовком", () => {
  const appended = buildAppendedSummary([
    { kind: "summary", block: summaryBlock },
  ]);
  const withPrevious = appendPreviousDiagrams(appended.body, appended.diagrams);
  const newDiagram = "```mermaid\ngraph TD\n  C --> D\n```";
  const sources = [
    { label: { kind: "summary", id: 1 } as const, text: summaryBlock.text },
    { label: { kind: "turn", n: 3 } as const, text: newDiagram },
  ];
  const result = appendMissingDiagrams(withPrevious, sources);
  assert.equal(result.match(/^#### Схемы$/gm)?.length, 1);
  assert.match(result, /Из \[2\]:/);
  assert.match(result, /C --> D/);
  assert.equal(result.match(/A --> B/g)?.length, 1);
});
