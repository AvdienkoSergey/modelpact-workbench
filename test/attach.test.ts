/**
 * Курс поверх предмета: программа по книгам, урок по программе и разговор на уроке.
 *
 * Зачем: если сломается, в мастерской без своих уроков (электроника) учиться будет не по чему, а в
 * чате без программы курс начнёт отвечать вместо обычной модели.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { AttachedCourse } from "../src/course/attach.js";
import type { AskExpert } from "../src/course/expert.js";
import type { KnowledgeStore } from "../src/kb/store.js";
import type { BookToc } from "../src/kb/toc.js";
import type {
  Subject,
  SubjectCommandContext,
  SubjectReply,
} from "../src/subject.js";

const HOME = await mkdtemp(join(tmpdir(), "wb-attach-"));
process.env.WB_HOME = HOME;
const { attachCourse } = await import("../src/course/attach.js");
const { NO_QUANTITIES } = await import("../src/chat/check.js");
const { NO_REVIEWER_BRIEF } = await import("../src/chat/review.js");
const { NO_LIBRARY } = await import("../src/kb/catalog.js");

const TOC: BookToc = {
  id: "platt",
  file: "platt.pdf",
  title: "Электроника",
  pages: 100,
  source: "outline",
  entries: [{ title: "Ток", level: 0, from: 10, to: 30 }],
};

const SUBJECT: Subject = {
  id: "electronics",
  title: "Электроника",
  persona: "",
  summaryFocus: "",
  project: {
    noun: { one: "", of: "", many: "" },
    template: "",
    example: "",
    files: "",
    sampleFile: "",
  },
  quantities: NO_QUANTITIES,
  reviewer: {
    ...NO_REVIEWER_BRIEF,
    topic: "электронике",
    rules: ["Литий опасен."],
  },
  library: {
    ...NO_LIBRARY,
    labRule: "до 12 В, мультиметром",
    books: [{ id: "platt", title: "Платт, «Электроника»", role: "практика" }],
  },
  tools: () => [],
};

const planTopic = (title: string, first: number, last: number, id = "") => ({
  id,
  title,
  readings: [{ book: "Платт", first, last }],
});

const plan = (reply: string, topics: readonly object[], agreed = false) => ({
  reply,
  title: "Электроника с нуля",
  blocks: topics.length === 0 ? [] : [{ title: "Основы", topics }],
  agreed,
});

const step = (pages: string) => ({
  title: "Что такое ток",
  pages,
  focus: "что движется?",
  explanation: "## Движение\nЗаряды движутся.",
  question: "Почему\nгорит лампа?",
  answer: "Потому что идёт ток.",
  safety: "",
  practice: { text: "Измерьте ток.", accept: "Сверить: 20 ± 2 мА" },
  pitfalls: [{ belief: "Ток тратится.", fact: "Ток одинаков во всей цепи." }],
});

const lesson = (pages: string) => ({
  goal: "Понять ток.",
  context: "Когда-то всё началось с лягушки.",
  steps: [step(pages)],
  questions: [{ text: "Что это?", options: ["а", "б"], correct: 2, step: 1 }],
  tasks: [{ text: "Соберите цепь.", accept: "Оценить: лампа горит." }],
});

interface Workshop {
  readonly attached: AttachedCourse;
  /** Запросы к автору программы и уроков. */
  readonly prompts: string[];
  readonly command: (name: string, arg?: string) => Promise<string>;
  readonly say: (message: string) => Promise<SubjectReply | null>;
}

/** Автор отвечает заготовками по очереди, наставник — всегда одинаково. */
async function openWorkshop(
  answers: readonly object[],
  changes: Partial<Subject> = {},
): Promise<Workshop> {
  const dir = await mkdtemp(join(HOME, "course-"));
  const queue = [...answers];
  const prompts: string[] = [];
  const author: AskExpert = ({ prompt, parse }) => {
    prompts.push(prompt);
    assert.ok(queue.length > 0, "лишний запрос к автору");
    return Promise.resolve(parse(JSON.parse(JSON.stringify(queue.shift()))));
  };
  const teacherAnswer = JSON.stringify({
    analysis: "",
    reply: "ОТВЕТ НАСТАВНИКА",
    move: "stay",
    experiments: [],
    unsettled: [],
    show: [],
    accepted: [],
    note: "",
    mistake: "",
  });
  const store = {
    paths: () => ["library/platt.pdf"],
    pageText: (_: string, page: number) => `ТЕКСТ СТРАНИЦЫ ${page}`,
  } as unknown as KnowledgeStore;
  const attached = attachCourse(
    { ...SUBJECT, ...changes, course: { dir, ...changes.course } },
    store,
    {
      teacher: {
        cloud: {
          ask: () =>
            Promise.resolve({
              kind: "answered",
              side: "claude",
              text: teacherAnswer,
              costUsd: 0,
            }),
        },
        askLocal: () => Promise.resolve(JSON.stringify({ kind: "hard" })),
        localName: "gemma",
        localFirst: false,
      },
      author,
      readTocs: () => Promise.resolve([TOC]),
    },
  );

  const printed: string[] = [];
  const print = (text: string): void => void printed.push(text);
  const ctx: SubjectCommandContext = {
    currentProject: () => null,
    note: print,
    warn: print,
    success: print,
    showImage: () => Promise.resolve(),
    openFile: () => Promise.resolve(),
    recordRun: () => Promise.resolve(null),
  };
  const commands = attached.subject.commands!(ctx);
  return {
    attached,
    prompts,
    command: async (name, arg = "") => {
      printed.length = 0;
      await commands[name]!(arg);
      return printed.join("\n");
    },
    say: (question) =>
      attached.subject.respond!({
        question,
        history: [],
        attachments: [],
        showWaiting: () => undefined,
        signal: new AbortController().signal,
      }),
  };
}

const TWO_TOPICS = [
  planTopic("Что такое ток", 10, 20),
  planTopic("Закон Ома", 21, 30),
];

test("without a program the course keeps silent and says how to get one", async () => {
  const { attached, command, say } = await openWorkshop([]);
  assert.equal(await say("что такое ток?"), null);
  assert.equal(await attached.isStarted(), false);
  await assert.rejects(command("course"), /\/course new <цель>/);
  await assert.rejects(command("course", "new"), /чему хотите научиться/);
});

test("from a goal to a lesson: a wrong page is fixed, the draft is discussed, the lesson is written and reviewed", async () => {
  const { attached, prompts, command, say } = await openWorkshop([
    plan("Вот.", [planTopic("Что такое ток", 90, 120)]),
    plan("Начнём с тока.", [planTopic("Что такое ток", 10, 25)]),
    plan("Начнём с тока.", [TWO_TOPICS[0]!]),
    plan("Добавил закон Ома.", TWO_TOPICS),
    lesson("Платт, стр. 40–41"),
    lesson("Платт, стр. 10–12"),
    { problems: ["Шаг 1: ток не 20 мА"] },
    lesson("Платт, стр. 10–12"),
  ]);

  const draft = await command("course", "new собрать усилитель, я новичок");
  assert.match(prompts[0]!, /Платт: Электроника, страниц 100, роль: практика/);
  assert.match(prompts[0]!, /Ток: 10–30/);
  assert.match(prompts[1]!, /страницы 90–120: в книге страницы 1–100/);
  assert.match(prompts[2]!, /ТЕКСТ СТРАНИЦЫ 25/);
  assert.match(
    draft,
    /Начнём с тока\.[\s\S]*1\. Что такое ток\n {3}Платт, стр\. 10–20/,
  );
  assert.equal(await attached.isStarted(), false);
  assert.match(await command("course"), /Что такое ток[\s\S]*подходит/);

  const changed = await say("добавь закон Ома");
  assert.match(changed!.text, /2\. Закон Ома/);
  assert.match(prompts[3]!, /Ученик: собрать усилитель, я новичок/);
  assert.match((await say("да"))!.text, /Программа сохранена/);
  assert.equal(await attached.isStarted(), true);
  assert.doesNotMatch(await command("course"), /ещё не написан/);

  const opened = await command("lesson");
  assert.match(prompts[4]!, /\[Платт, стр\. 10\]\nТЕКСТ СТРАНИЦЫ 10/);
  assert.match(prompts[4]!, /собрать усилитель/);
  assert.match(prompts[5]!, /Платт, стр\. 40–41/);
  assert.match(prompts[7]!, /ток не 20 мА/);
  assert.match(opened, /Урок 1\. Что такое ток[\s\S]*лягушки/);
  assert.equal((await say("а что движется?"))!.text, "ОТВЕТ НАСТАВНИКА");
  assert.match(await command("next"), /\*\*Движение\*\*/);

  // Урок уже есть: второй раз автор не нужен.
  assert.match(await command("lesson", "1 reset"), /лягушки/);
});

test("a ready plan goes to the author from its file, the goal stays short", async () => {
  const { prompts, command } = await openWorkshop([
    plan("Вот.", TWO_TOPICS),
    plan("Вот.", TWO_TOPICS),
  ]);
  const file = join(HOME, "мой план.md");
  await writeFile(file, `Неделя 1: паяльник${".".repeat(20_000)}конец плана`);
  await command("course", `new '${file}'`);
  assert.match(prompts[0]!, /<цель ученика>\nпройти план «мой план\.md»\n</);
  assert.match(
    prompts[0]!,
    /<реплика ученика>[\s\S]*Неделя 1: паяльник[\s\S]*конец плана/,
  );
});

test("a program with a written lesson does not lose it when it is changed", async () => {
  const dir = await mkdtemp(join(HOME, "edit-"));
  await mkdir(join(dir, "lessons", "01-tok"), { recursive: true });
  const source = {
    title: "Курс",
    blocks: [
      {
        title: "Основы",
        topics: [{ id: "01-tok", title: "Ток", books: ["Платт, стр. 10"] }],
      },
    ],
  };
  await writeFile(join(dir, "program.json"), JSON.stringify(source));
  const { prompts, command, say } = await openWorkshop(
    [
      plan("Готово.", [planTopic("Закон Ома", 21, 30)]),
      plan("Готово.", [
        planTopic("Ток", 10, 10, "01-tok"),
        planTopic("Закон Ома", 21, 30),
      ]),
      plan("Сохраняю.", [], true),
    ],
    { course: { dir } },
  );
  await assert.rejects(command("course", "new что-то"), /уже есть/);
  await command("course", "edit добавь закон Ома");
  assert.match(prompts[1]!, /пропала тема «Ток» \(id 01-tok\)/);
  await say("отлично, так и оставим");
  const saved = await readFile(join(dir, "program.json"), "utf8");
  assert.match(saved, /"id": "01-tok"[\s\S]*"title": "Закон Ома"/);
});

test("the subject's own commands and answers come first", async () => {
  const { command, say } = await openWorkshop([], {
    commands: ({ note, recordRun }) => ({
      sql: async (arg) => note(`${arg}: ${await recordRun(arg, "1")}`),
    }),
    respond: ({ question }) =>
      Promise.resolve(
        question === "привет" ? { text: "СВОЙ", by: "предмет" } : null,
      ),
  });
  assert.equal(await command("sql", "SELECT 1"), "SELECT 1: null");
  assert.equal((await say("привет"))!.text, "СВОЙ");
});
