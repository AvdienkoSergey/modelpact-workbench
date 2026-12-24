/**
 * Курс поверх предмета: программа по книгам, урок по программе и разговор на уроке.
 *
 * Зачем: если сломается, в мастерской без своих уроков (электроника) учиться будет не по чему, а в
 * чате без программы курс начнёт отвечать вместо обычной модели.
 */
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { AuthoringLab } from "../src/course/lab-author.js";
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
    { problems: [] },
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
  await command("course", "edit добавь закон Ома");
  assert.match(prompts[1]!, /пропала тема «Ток» \(id 01-tok\)/);
  await say("отлично, так и оставим");
  const saved = await readFile(join(dir, "program.json"), "utf8");
  assert.match(saved, /"id": "01-tok"[\s\S]*"title": "Закон Ома"/);
});

test("a new program over an old one: everything stays until «да», then the old course goes to the archive whole", async () => {
  const dir = await mkdtemp(join(HOME, "replace-"));
  const old = {
    title: "Старый",
    blocks: [
      {
        title: "Б",
        topics: [{ id: "a", title: "А", books: ["Платт, стр. 10"] }],
      },
    ],
  };
  await mkdir(join(dir, "lessons", "a"), { recursive: true });
  await writeFile(join(dir, "program.json"), JSON.stringify(old));
  await writeFile(
    join(HOME, "progress.json"),
    JSON.stringify({ version: 2, passed: { a: "2026-01-01" }, open: null }),
  );
  const { command, say } = await openWorkshop(
    [
      plan("Вот.", TWO_TOPICS),
      plan("Вот.", TWO_TOPICS),
      plan("Убрал закон Ома.", [TWO_TOPICS[0]!]),
    ],
    { course: { dir } },
  );
  const readOld = () => readFile(join(dir, "program.json"), "utf8");

  assert.match(await command("course", "new с нуля"), /уйдут в архив/);
  assert.match((await say("убери закон Ома"))!.text, /уйдут в архив/);
  assert.match(await readOld(), /Старый/);

  assert.match(
    (await say("да"))!.text,
    /Прежний курс лежит в .*archive[\s\S]*Конспекты из чата/,
  );
  assert.match(await readOld(), /Электроника с нуля/);
  assert.match(await command("course"), /сдано 0 из 1/);
  const [day] = await readdir(join(dir, "archive"));
  const archived = await readdir(join(dir, "archive", day!));
  for (const part of ["lessons", "program.json", "progress.json"])
    assert.ok(archived.includes(part), part);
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

/** Урок с опытами: язык `set` записывает «имя=значение», проверка спрашивает, есть ли такая запись. */
const labLesson = (
  changes: { experiment?: string; solution?: string; wrong?: string } = {},
) => {
  const {
    experiment = "set\n# не заголовок\nток=20",
    solution = "лампа=да",
    wrong = "лампа=тусклая",
  } = changes;
  const base = lesson("Платт, стр. 10–12");
  return {
    ...base,
    setup: "цепь=есть",
    steps: [
      {
        ...step("Платт, стр. 10–12"),
        explanation: `Смотрите.\n\n\`\`\`${experiment}\n\`\`\`\n\nТок виден.`,
        practice: {
          text: "Зажгите лампу.",
          accept: "",
          check: "лампа=да",
          solution,
          wrong,
        },
        pitfalls: [
          {
            belief: "Цепи нет.",
            fact: "Есть.",
            experiment: "show",
            shows: "цепь=есть",
          },
        ],
      },
    ],
    tasks: [
      {
        text: "Погасите.",
        accept: "",
        check: "лампа=нет",
        solution: "лампа=нет",
        wrong: "лампа=да",
      },
      {
        text: "Расскажите.",
        accept: "Оценить: есть почему.",
        check: "",
        solution: "",
        wrong: "",
      },
    ],
  };
};

/** Лаборатория в памяти: `records` — то, что лежало бы в базе. */
function makeLab(mustBeReady = (): Promise<void> => Promise.resolve()) {
  let records: readonly string[] = [];
  const write = (code: string): Promise<string> => {
    const lines = code.split("\n").filter((line) => !line.startsWith("#"));
    if (lines.some((line) => !line.includes("=")))
      return Promise.reject(new Error(`не понимаю: ${code}`));
    records = [...records, ...lines];
    return Promise.resolve(`записано: ${lines.join()}`);
  };
  const lab: AuthoringLab = {
    prepare: async ({ dir }) => {
      records = [];
      await write((await readFile(join(dir, "setup.txt"), "utf8")).trim());
    },
    enter: () => undefined,
    runExperiment: async ({ code }) =>
      write(code).then(
        (text) => ({ errorCode: null, text }),
        (error: unknown) => ({ errorCode: "BAD", text: String(error) }),
      ),
    runCheck: (code) =>
      Promise.resolve(
        records.includes(code)
          ? { kind: "done" }
          : { kind: "not-done", reason: null },
      ),
    runTrial: () => Promise.resolve(records.join("  ")),
    authoring: {
      rules: "ПРАВИЛА ОПЫТОВ",
      setupFile: "setup.txt",
      mustBeReady,
      runSolution: write,
    },
  };
  return { lab, listRecords: () => records };
}

/** Программа из одной темы: составлена и сверена со страницами. */
const SETTLED_PLAN = [1, 2].map(() => plan("Вот.", [TWO_TOPICS[0]!]));

/** Прогресс у всех проб общий: открытый урок прошлой здесь не нужен. */
const forgetProgress = (): Promise<void> =>
  rm(join(HOME, "progress.json"), { force: true });

const openLabWorkshop = async (
  answers: readonly object[],
  lab: AuthoringLab,
): Promise<Workshop> => {
  await forgetProgress();
  const workshop = await openWorkshop([...SETTLED_PLAN, ...answers], {
    course: { lab },
  });
  await workshop.command("course", "new ток");
  await workshop.say("да");
  return workshop;
};

test("a lesson with experiments: the program runs it, the author fixes what failed, the learner starts clean", async () => {
  const { lab, listRecords } = makeLab();
  const { prompts, command } = await openLabWorkshop(
    [
      labLesson({ experiment: "set\nсломано", solution: "лампа=нет" }),
      labLesson(),
      { problems: [] },
    ],
    lab,
  );
  const opened = await command("lesson");
  const [fix, review] = prompts.slice(-2);
  assert.match(fix!, /шаг 1: опыт должен закончиться иначе[\s\S]*сломано/);
  assert.match(fix!, /шаг 1, практика: с решением проверка .* не засчитывает/);
  assert.match(fix!, /задание 1: проверка засчитывает задание ещё до решения/);
  assert.match(review!, /<результаты опытов>[\s\S]*записано: ток=20/);
  assert.match(opened, /Урок 1\. Что такое ток/);
  // Записи пробы стёрты: у ученика только подготовка урока.
  assert.deepEqual(listRecords(), ["цепь=есть"]);
  assert.match(
    await command("next"),
    /# не заголовок\nток=20[\s\S]*записано: ток=20/,
  );
});

test("a check that accepts a typical mistake goes back to the author", async () => {
  const { prompts, command } = await openLabWorkshop(
    [
      labLesson({ wrong: "" }),
      labLesson({ wrong: "искра=1\nлампа=да" }),
      labLesson(),
      { problems: [] },
    ],
    makeLab().lab,
  );
  await command("lesson");
  const [untested, accepted] = prompts.slice(-3);
  assert.match(untested!, /шаг 1, практика: .* нужно неверное решение/);
  assert.match(accepted!, /засчитывает неверное решение:[\s\S]*искра/);
});

test("a lesson that never works is not saved, and an unready lab costs no request", async () => {
  const broken = labLesson({ experiment: "set\nсломано" });
  const failing = await openLabWorkshop(
    [broken, broken, broken],
    makeLab().lab,
  );
  await assert.rejects(failing.command("lesson"), /урок не получился: шаг 1/);

  const { lab } = makeLab(() => Promise.reject(new Error("сервер выключен")));
  const { prompts, command } = await openLabWorkshop([], lab);
  const asked = prompts.length;
  await assert.rejects(command("lesson"), /сервер выключен/);
  assert.equal(prompts.length, asked);
});

test("a lab that does not say how to write experiments keeps its lessons handwritten", async () => {
  const { authoring, ...lab } = makeLab().lab;
  assert.ok(authoring);
  await forgetProgress();
  const { command, say } = await openWorkshop(SETTLED_PLAN, {
    course: { lab },
  });
  await command("course", "new ток");
  await say("да");
  await assert.rejects(command("lesson"), /ещё не написан/);
});
