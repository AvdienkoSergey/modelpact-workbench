/**
 * Тесты ссылок ответа чата: номера фрагментов → [книга, стр.], проверка «да или нет» по /review
 * и строка «ничего не нашлось», когда поиск по библиотеке пуст.
 *
 * Зачем: если сломается, ответ попадёт в конспект с номером [2], который через неделю ничего не
 * значит, с неверной страницей — или модель поставит ссылку на книгу, которой не видела.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;

before(async () => {
  fake = await startFakeOllama();
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-cites-"));
});

after(() => fake.close());

const PLATT = "library/platt-elektronika-dlya-nachinayushchih-2024.pdf";
const BORISOV = "library/borisov-yuny-radiolyubitel-1985.pdf";

const FRAGMENTS = [
  { n: 1, path: PLATT, page: 183 },
  { n: 2, path: BORISOV, page: 10 },
  { n: 3, path: PLATT, page: 185 },
];

test("fragment numbers become book cites; an unknown number stays", async () => {
  const { replaceFragmentNumbers, findFragmentPages } =
    await import("../src/citation-check.js");
  assert.equal(
    replaceFragmentNumbers(
      "Частота по формуле [1]. Диод меняет разряд [3, стр. 186]. Сноска [7].",
      FRAGMENTS,
    ),
    "Частота по формуле [Platt, стр. 183]. Диод меняет разряд [Platt, стр. 186]. Сноска [7].",
  );
  assert.deepEqual(findFragmentPages(FRAGMENTS), [
    { path: PLATT, pages: [183, 185] },
    { path: BORISOV, pages: [10] },
  ]);
});

/** Библиотека из двух страниц Платта; поиск по ней ничего не находит. */
const makeStore = () =>
  ({
    paths: () => [PLATT, BORISOV],
    pageText: (_path: string, page: number) =>
      page === 185 ? "диод параллельно R2 меняет разряд" : "формула 555",
    stats: () => ({ chunks: 0 }),
  }) as never;

test("a cite the page confirms stays, the rest are dropped, and only the first ones are asked", async () => {
  const { makeCiteFixer } = await import("../src/cite-fixer.js");
  const { CHECK_SCHEMA } = await import("../src/citation-check.js");
  const asked: string[] = [];
  const schemas: unknown[] = [];
  const fixer = makeCiteFixer({
    store: makeStore(),
    askOnce: (prompt, schema) => {
      asked.push(prompt);
      schemas.push(schema);
      const confirmed = {
        quote: "диод параллельно R2 меняет разряд",
        found: "да",
      };
      const rejected = { quote: "", found: "нет" };
      const answer = prompt.includes("диод") ? confirmed : rejected;
      return Promise.resolve(JSON.stringify(answer));
    },
    minScore: 0,
    report: { progress: () => {}, warn: () => {} },
  });
  const text = [
    "Диод параллельно R2 меняет время разряда [Platt, стр. 185].",
    "Частота задаётся резисторами и конденсатором [Platt, стр. 183].",
    "Борисов собирал мультивибратор на транзисторах [Borisov, стр. 10].",
  ].join("\n");

  const checked = await fixer.fixCitations(text, [], { limit: 2 });

  assert.ok(checked !== null);
  assert.equal(
    checked.text,
    [
      "Диод параллельно R2 меняет время разряда [Platt, стр. 185].",
      "Частота задаётся резисторами и конденсатором.",
      "Борисов собирал мультивибратор на транзисторах [Borisov, стр. 10].",
    ].join("\n"),
  );
  assert.deepEqual(
    checked.fixed.map(({ fix }) => fix.kind),
    ["keep", "drop"],
  );
  assert.equal(asked.length, 2);
  assert.deepEqual(schemas, [CHECK_SCHEMA, CHECK_SCHEMA]);
});

test("without the model the text is not checked", async () => {
  const { makeCiteFixer } = await import("../src/cite-fixer.js");
  const fixer = makeCiteFixer({
    store: makeStore(),
    askOnce: () => Promise.resolve(null),
    minScore: 0,
    report: { progress: () => {}, warn: () => {} },
  });
  const text =
    "Частота задаётся резисторами и конденсатором [Platt, стр. 183].";
  assert.equal(await fixer.fixCitations(text, []), null);
});

/** Тело запроса /api/chat, как его записала поддельная Ollama. */
interface ChatBody {
  readonly messages: readonly { role: string; content: string }[];
}

test("an empty library search tells the model so, and the note does not keep it", async () => {
  const { Workbench, plainText } = await import("../src/chat/workbench.js");
  const { defineSubject } = await import("../src/subject.js");
  const { NO_QUANTITIES } = await import("../src/chat/check.js");
  const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
  const subject = defineSubject({
    id: "test",
    title: "Тест",
    persona: "Ты помощник.",
    summaryFocus: "Сожми.",
    project: {
      noun: { one: "проект", of: "проекта", many: "проектов" },
      template: "# {{name}}",
      example: "пример",
      files: "заметки",
      sampleFile: "notes.md",
    },
    quantities: NO_QUANTITIES,
    reviewer: NO_REVIEWER_BRIEF,
    tools: () => [],
  });
  const io = {
    confirm: () => Promise.resolve(false),
    onCall: () => {},
    onResult: () => {},
    warn: () => {},
  };
  const bench = new Workbench(makeStore(), io, subject);
  assert.equal(await bench.start(), null);
  const signal = new AbortController().signal;

  await bench.ask("Как устроен таймер 555?", () => {}, signal);
  const searched = fake.chats.at(-1) as unknown as ChatBody;
  const question = searched.messages.at(-1)!.content;
  assert.match(question, /ничего не нашёл/);
  assert.equal(plainText(question), "Как устроен таймер 555?");

  await bench.ask("А теперь коротко", () => {}, signal, { sources: false });
  const unsearched = fake.chats.at(-1) as unknown as ChatBody;
  assert.ok(!unsearched.messages.at(-1)!.content.includes("<библиотека>"));
  bench.close();
});
