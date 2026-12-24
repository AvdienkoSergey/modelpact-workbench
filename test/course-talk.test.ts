/**
 * Урок разговором в двух других предметах: электроника (руки, прибор, безопасность) и математика (нет
 * ни опытов, ни приборов). Наставник здесь — заготовленные ответы.
 *
 * Зачем: ведение урока не должно ничего знать о базах данных. Если эти уроки перестанут идти без
 * правок в src/course, значит, предмет туда просочился.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { SubjectCommandContext, SubjectTurn } from "../src/subject.js";

import {
  createCourse,
  type Course,
  type CourseSubject,
} from "../src/course/course.js";
import type { AskOwn } from "../src/course/local-first.js";
import type { TeacherRequest } from "../src/course/teacher.js";

interface Scripted {
  readonly reply?: string;
  readonly move?: string;
  readonly experiments?: readonly string[];
  readonly unsettled?: readonly string[];
  readonly show?: readonly number[];
  readonly accepted?: readonly number[];
  readonly note?: string;
  readonly mistake?: string;
}

const NO_TOOLS: CourseSubject = {
  prepare: async () => {},
  enter: () => {},
  runExperiment: async () => ({ errorCode: null, text: "" }),
  runCheck: async () => ({ kind: "not-done", reason: null }),
  runTrial: null,
  writeLesson: null,
  findReading: async () => "page.pdf",
  readPages: () => "",
  searchBooks: async () => "",
  teacherRules: "ПРАВИЛА ПРЕДМЕТА",
  hints: { practice: "Делайте.", lab: "Делайте всё." },
  bookExample: "платт 10",
};

const formatLesson = (
  practice: string,
  safety: string,
): string => `Цель: понять.

ВСТУПЛЕНИЕ

## Шаг 1. Первый

### Чтение
Платт, стр. 10–12
На что смотреть: на суть?

### Объяснение
ОБЪЯСНЕНИЕ

### Вопрос
Почему так?

### Ответ
ЭТАЛОН
${safety}
### Практика
${practice}

### Подводные камни
- Кажется: ЗАБЛУЖДЕНИЕ
  На деле: ФАКТ
`;

interface Classroom {
  readonly course: Course;
  readonly requests: TeacherRequest[];
  readonly home: string;
  /** Ученик пишет `message`, наставник отвечает заготовками по очереди. */
  readonly say: (
    message: string,
    ...script: readonly Scripted[]
  ) => Promise<string>;
}

/** `sort` — как своя модель сортирует реплики вне урока; null — не сортирует. */
async function openClassroom(
  subject: Partial<CourseSubject>,
  lesson: string,
  tasks: readonly object[],
  sort: AskOwn | null = null,
): Promise<Classroom> {
  const home = await mkdtemp(join(tmpdir(), "course-talk-"));
  const lessonDir = join(home, "course", "lessons", "01");
  await mkdir(lessonDir, { recursive: true });
  const program = {
    title: "Курс",
    blocks: [
      {
        title: "Блок",
        topics: [
          { id: "01", title: "Тема", books: ["Платт, стр. 10–20"] },
          { id: "02", title: "Вторая", books: ["Платт, стр. 30"] },
        ],
      },
    ],
  };
  const questions = [
    { text: "?", options: ["да", "нет"], correct: 2, step: 1 },
  ];
  await writeFile(
    join(home, "course", "program.json"),
    JSON.stringify(program),
  );
  await writeFile(join(lessonDir, "lesson.md"), lesson);
  await writeFile(
    join(lessonDir, "test.json"),
    JSON.stringify({ tasks, questions }),
  );

  const requests: TeacherRequest[] = [];
  const queue: Scripted[] = [];
  const files = {
    courseDir: join(home, "course"),
    progressFile: join(home, "progress.json"),
    journalDir: join(home, "journal"),
  };
  const course = createCourse(
    files,
    { ...NO_TOOLS, ...subject },
    () => async (request) => {
      requests.push(request);
      const text = JSON.stringify({
        analysis: "",
        reply: "ОТВЕТ",
        move: "stay",
        experiments: [],
        unsettled: [],
        show: [],
        accepted: [],
        note: "",
        mistake: "",
        ...queue.shift(),
      });
      assert.ok(request.accept(text));
      return { text, by: "claude" };
    },
    sort === null ? null : () => sort,
  );

  const history: SubjectTurn["history"][number][] = [];
  const say = async (
    message: string,
    ...script: readonly Scripted[]
  ): Promise<string> => {
    queue.push(...script);
    const answered = await course.respond({
      question: message,
      history: [...history],
      attachments: [],
      showWaiting: () => {},
      signal: new AbortController().signal,
    });
    const text = answered?.text ?? "ОБЫЧНЫЙ ЧАТ";
    history.push({ role: "user", text: message }, { role: "assistant", text });
    return text;
  };
  return { course, requests, home, say };
}

test("electronics: from a greeting to a passed lesson by talking, with safety, a measurement and a review", async () => {
  const lesson = formatLesson(
    "Измерьте напряжение.\nСверить: 3.3 ± 0.1 В",
    "\n### Безопасность\nНЕ ЗАМЫКАЙТЕ АККУМУЛЯТОР\n",
  );
  const tasks = [
    { text: "Измерьте ток.", accept: "Сверить: 20 ± 2 мА" },
    { text: "Расскажите о пайке.", accept: "Оценить: блестит, без перемычек" },
  ];
  const { course, requests, home, say } = await openClassroom(
    {},
    lesson,
    tasks,
  );

  const opened = await say("давай начнём", { reply: "Начнём.", move: "next" });
  assert.match(
    opened,
    /^Начнём\.[\s\S]*Урок 1\. Тема[\s\S]*ВСТУПЛЕНИЕ[\s\S]*Прочитайте: Платт, стр\. 10–12/,
  );
  assert.match(
    await say("прочитал", { reply: "Связка.", move: "next" }),
    /^Связка\.\n\nОБЪЯСНЕНИЕ\n\n\*\*Вопрос:\*\* Почему так\?$/,
  );

  // Обычный разговор посреди урока: урок стоит, наставник помнит сказанное и знает эталон.
  assert.equal(await say("а при чём тут погода?"), "ОТВЕТ");
  assert.equal(await say("тогда вернёмся"), "ОТВЕТ");
  const { prompt, system } = requests.at(-1)!;
  assert.match(prompt, /ЭТАЛОН[\s\S]*ЗАБЛУЖДЕНИЕ[\s\S]*при чём тут погода/);
  assert.equal(prompt.match(/при чём тут погода/g)?.length, 1);
  assert.match(system, /ПРАВИЛА ПРЕДМЕТА/);
  // Первая реплика после вопроса шага — ещё не сказанный ответ, дальше разговор уже идёт.
  assert.deepEqual(
    requests.slice(-2).map(({ simple }) => simple?.awaitsAnswer),
    [true, false],
  );
  assert.equal(
    requests.at(-1)!.simple?.reading,
    "Это Платт, стр. 10–12. Открыть: `/book платт 10-12`.",
  );

  assert.match(
    await say("потому что…", { move: "next" }),
    /Безопасность\.\*\* НЕ ЗАМЫКАЙТЕ АККУМУЛЯТОР[\s\S]*Измерьте напряжение\.\n/,
  );
  assert.match(await say("3,32 В", { move: "next" }), /Проверка[\s\S]*1\) да/);
  assert.match(
    requests.at(-1)!.prompt,
    /Проверка программой сейчас: выполнено/,
  );

  // Просьбой пройти дальше проверку не сдать: только верными ответами.
  assert.equal(await say("давай дальше", { move: "next" }), "ОТВЕТ");
  assert.match(await say("1"), /Верно 0 из 1/);
  assert.match(await say("2"), /Все ответы верны[\s\S]*Лабораторная/);

  // Измерение сверяет код: наставник не может зачесть его сам.
  assert.equal(await say("ток не мерил", { accepted: [1] }), "ОТВЕТ");
  assert.equal(await say("вышло 21 мА"), "ОТВЕТ");
  assert.match(
    await say("пайка блестит, перемычек нет", { accepted: [2] }),
    /урок «Тема» сдан/,
  );

  assert.match(
    await readFile(join(home, "progress.json"), "utf8"),
    /"01": "\d{4}/,
  );
  assert.match(
    await readFile(join(home, "journal", "01.md"), "utf8"),
    /Шаг 1\. Первый: чтение[\s\S]*Ученик\*\*.*прочитал[\s\S]*Лабораторная/,
  );
  assert.equal(await course.recordRun("x", "y"), null);
});

test("maths: the program checks the student's message itself, no experiments are offered", async () => {
  const runCheck: CourseSubject["runCheck"] = async (code, message) =>
    message.includes(code)
      ? { kind: "done" }
      : { kind: "not-done", reason: null };
  const { requests, say } = await openClassroom(
    { runCheck },
    formatLesson("Упростите √2/2.\n```check\n1/√2\n```", ""),
    [
      { text: "log₂8", accept: "Сверить: 3 ± 0" },
      { text: "cos 45°", check: "√2/2" },
    ],
  );

  await say("начнём", { move: "next" });
  await say("к практике", { move: "next" });
  await say("дальше", { move: "next" });
  await say("это 1/√2");
  assert.match(
    requests.at(-1)!.prompt,
    /Проверка программой сейчас: выполнено/,
  );
  assert.match(requests.at(-1)!.task, /Опыты сейчас недоступны/);
  await say("сразу проверку", { move: "test" });
  await say("2");
  assert.equal(await say("cos 45° = √2/2 и не меньше"), "ОТВЕТ");
  assert.match(await say("log₂8 = 3"), /урок «Тема» сдан/);
});

test("the teacher sees real results before the answer, and stops asking for more", async () => {
  const asked: string[] = [];
  const runTrial = async (query: string): Promise<string> => {
    asked.push(query);
    return "РЕЗУЛЬТАТ";
  };
  const { requests, say } = await openClassroom(
    { runTrial },
    formatLesson("Сделайте.\nОценить: сделано", ""),
    [{ text: "т", accept: "Оценить: да" }],
  );
  assert.equal(
    await say(
      "правда ли?",
      { experiments: ["опыт 1"], reply: "" },
      { reply: "Да, видно." },
    ),
    "Да, видно.",
  );
  assert.deepEqual(asked, ["опыт 1"]);
  assert.match(requests.at(-1)!.prompt, /опыт 1\nРЕЗУЛЬТАТ/);

  await say(
    "а это?",
    { experiments: ["2"], reply: "" },
    { experiments: ["3"], reply: "" },
    { reply: "Хватит." },
  );
  assert.match(requests.at(-1)!.task, /Опыты сейчас недоступны/);
});

test("the student sees the experiments the reply leans on: the lesson's own ones without another round", async () => {
  const runTrial = async (query: string): Promise<string> => `ИТОГ ${query}`;
  const lesson = `${formatLesson("Сделайте.\nОценить: сделано", "")}  Опыт: ДОКАЗАТЕЛЬСТВО\n  Видно: да\n`;
  const { requests, say } = await openClassroom({ runTrial }, lesson, [
    { text: "т", accept: "Оценить: да" },
  ]);
  await say("начнём", { move: "next" });
  await say("прочитал", { move: "next" });

  const proven = await say("так ли?", {
    show: [1, 1, 7],
    reply: "Видно выше.",
  });
  assert.equal(
    proven,
    "```\nДОКАЗАТЕЛЬСТВО\n```\n\nРезультат:\n\n```\nИТОГ ДОКАЗАТЕЛЬСТВО\n```\n\nВидно выше.",
  );
  assert.match(requests.at(-1)!.prompt, /Опыт 1: ДОКАЗАТЕЛЬСТВО/);

  const own = await say(
    "а так?",
    { experiments: ["СВОЙ"], reply: "" },
    { show: [2], reply: "И тут." },
  );
  assert.match(requests.at(-1)!.prompt, /Опыт 2:\nСВОЙ\nИТОГ СВОЙ/);
  assert.match(own, /^```\nСВОЙ\n[\s\S]*ИТОГ СВОЙ[\s\S]*И тут\.$/);
});

test("the notes go to the journal, not to the chat, and other lessons remember the mistakes", async () => {
  const { requests, home, say } = await openClassroom(
    {},
    formatLesson("Сделайте.\nОценить: сделано", ""),
    [{ text: "т", accept: "Оценить: да" }],
  );
  await say("начнём", { move: "next" });
  const text = await say("прочитал, ток это заряд", {
    reply: "Не совсем.",
    note: "прочитал про ток",
    mistake: "думал, что ток это заряд; на деле его поток",
  });
  assert.equal(text, "Не совсем.");
  assert.match(
    await readFile(join(home, "journal", "01.md"), "utf8"),
    /Не совсем\.\n\n\*\*Заметка\*\*: прочитал про ток\n\n\*\*Ошибка\*\*: думал/,
  );
  assert.equal(await say("ясно"), "ОТВЕТ");
  assert.match(requests.at(-1)!.prompt, /<ошибки прошлых уроков>\nНе записаны/);

  await writeFile(
    join(home, "journal", "02.md"),
    "**Ошибка**: ПРОШЛАЯ ОШИБКА\n\n",
  );
  await say("а дальше?");
  assert.match(requests.at(-1)!.prompt, /Урок «Вторая»:\n- ПРОШЛАЯ ОШИБКА/);

  // К проверке первый разговор доходит только заметками.
  await say("понятно", { move: "next" });
  await say("к практике", { move: "next" });
  await say("сделал", { move: "next" });
  await say("а что я путал?");
  const { prompt } = requests.at(-1)!;
  assert.match(
    prompt,
    /<разговор до этого>[\s\S]*\*\*Заметка\*\*: прочитал про ток[\s\S]*\*\*Ошибка\*\*: думал, что ток это заряд[\s\S]*## Проверка/,
  );
  assert.doesNotMatch(prompt, /Не совсем\./);
});

test("book pages go to the teacher with a question, not with a nod or in practice", async () => {
  const books: Partial<CourseSubject> = {
    readPages: () => "СТРАНИЦЫ УРОКА",
    searchBooks: async () => "НАХОДКИ",
  };
  const { requests, say } = await openClassroom(
    books,
    formatLesson("Сделайте.\nОценить: сделано", ""),
    [{ text: "т", accept: "Оценить: да" }],
  );
  await say("начнём", { move: "next" });
  await say("а зачем?");
  assert.match(requests.at(-1)!.prompt, /СТРАНИЦЫ УРОКА[\s\S]*НАХОДКИ/);
  await say("прочитал", { move: "next" });
  assert.doesNotMatch(requests.at(-1)!.prompt, /СТРАНИЦЫ УРОКА|НАХОДКИ/);
  await say("к практике", { move: "next" });
  await say("а зачем?");
  assert.match(requests.at(-1)!.prompt, /НАХОДКИ/);
  assert.doesNotMatch(requests.at(-1)!.prompt, /СТРАНИЦЫ УРОКА/);
});

test("outside a lesson simple messages go to the chat model or the program, hard ones to the teacher", async () => {
  const kinds = new Map([
    ["покажи таблицы", "simple"],
    ["что я прошёл?", "course"],
    ["почему так?", "hard"],
    ["сломай сортировку", "неизвестный"],
    ["поехали", "start"],
  ]);
  const sort: AskOwn = async (task) => {
    const [, message] = /<реплика>\n(.*)\n<\/реплика>/.exec(task)!;
    return JSON.stringify({ kind: kinds.get(message!) });
  };
  const { requests, say } = await openClassroom(
    {},
    formatLesson("Сделайте.\nОценить: сделано", ""),
    [{ text: "т", accept: "Оценить: да" }],
    sort,
  );
  assert.equal(await say("покажи таблицы"), "ОБЫЧНЫЙ ЧАТ");
  assert.match(await say("что я прошёл?"), /сдано 0 из 2/);
  assert.equal(requests.length, 0);
  assert.equal(await say("почему так?"), "ОТВЕТ");
  assert.equal(await say("сломай сортировку"), "ОТВЕТ");
  assert.match(
    await say("поехали"),
    /^\*\*Урок 1\. Тема[\s\S]*Прочитайте: Платт/,
  );
  assert.equal(requests.length, 2);
  // Урок открыт: теперь любая реплика — часть урока.
  assert.equal(await say("покажи таблицы"), "ОТВЕТ");
});

test("the lesson does not move on while the student's mistake is unsettled", async () => {
  const { say } = await openClassroom(
    {},
    formatLesson("Сделайте.\nОценить: сделано", ""),
    [{ text: "т", accept: "Оценить: да" }],
  );
  await say("начнём", { move: "next" });
  await say("прочитал", { move: "next" });
  assert.equal(
    await say("потому что ошибка", { unsettled: ["ошибка"], move: "next" }),
    "ОТВЕТ",
  );
  assert.match(await say("понял, дальше", { move: "next" }), /Попробуйте сами/);
});

test("commands: the same lesson without talking", async () => {
  const {
    course,
    home,
    say: talk,
  } = await openClassroom({}, formatLesson("Сделайте.\nОценить: сделано", ""), [
    { text: "т", accept: "Оценить: да" },
  ]);
  const said: string[] = [];
  const say = (text: string): void => void said.push(text);
  const ctx: SubjectCommandContext = {
    currentProject: () => null,
    note: say,
    warn: say,
    success: say,
    recordRun: async () => null,
    showImage: async () => {},
    openFile: async (path) => say(path),
  };
  const commands = course.commands(ctx);
  const command = async (name: string, arg = ""): Promise<string> => {
    said.length = 0;
    await commands[name]!(arg);
    return said.join("\n");
  };

  await assert.rejects(command("next"), /урок не открыт/);
  await assert.rejects(command("lesson", "2"), /ещё закрыт, сначала «Тема»/);
  await command("lesson");
  assert.match(await command("book"), /page\.pdf/);
  assert.match(await command("next"), /ОБЪЯСНЕНИЕ/);
  assert.doesNotMatch(await command("step", "1"), /ЭТАЛОН/);
  assert.match(
    await command("next"),
    /ЭТАЛОН[\s\S]*ЗАБЛУЖДЕНИЕ[\s\S]*ФАКТ[\s\S]*Попробуйте сами/,
  );
  const resumed = await command("lesson");
  assert.match(resumed, /Урок 1\. Тема[\s\S]*Попробуйте сами/);
  assert.doesNotMatch(resumed, /ВСТУПЛЕНИЕ/);
  assert.match(await command("lesson", "1"), /Попробуйте сами/);
  assert.match(await command("step", "1"), /ОБЪЯСНЕНИЕ[\s\S]*ЭТАЛОН/);
  await assert.rejects(command("step", "2"), /ещё не показан/);
  assert.match(await command("test"), /Проверка/);
  await assert.rejects(command("next"), /сначала ответьте/);
  assert.match(
    await command("test", "2"),
    /Лабораторная[\s\S]*оценит наставник/,
  );

  // После перерыва видно, где остановились и что записано.
  assert.match(
    await command("course"),
    /сдано 0 из 2[\s\S]*Вы остановились: урок 1, Лабораторная\.\nПродолжить: \/lesson/,
  );
  assert.match(
    await command("course", "1"),
    /Урок 1\. Тема\*\*\n\nЗаметок пока нет/,
  );
  await talk("пока не сделал", { note: "ПОНЯЛ", mistake: "ПУТАЛ" });
  assert.match(
    await command("course", "1"),
    /\*\*Лабораторная\*\*\n- Заметка: ПОНЯЛ\n- Ошибка: ПУТАЛ$/,
  );

  await assert.rejects(command("lesson", "первый"), /не понимаю «первый»/);
  assert.match(
    await command("lesson", "1 reset"),
    /ВСТУПЛЕНИЕ[\s\S]*Прочитайте/,
  );
  const progress = JSON.parse(
    await readFile(join(home, "progress.json"), "utf8"),
  ) as { readonly open: object };
  await writeFile(
    join(home, "progress.json"),
    JSON.stringify({
      ...progress,
      passed: { "01": "2026-01-01" },
      open: { ...progress.open, id: "02" },
    }),
  );
  await assert.rejects(
    command("lesson", "1"),
    /открыт урок «Вторая», его место потеряется[\s\S]*\/lesson 1 reset/,
  );
});

test("a new chat and the lesson's note go on with the lesson, another note pauses it without losing the place", async () => {
  let entered = 0;
  const { course, requests, home, say } = await openClassroom(
    {
      enter: () => {
        entered += 1;
      },
    },
    formatLesson("Измерьте.\nСверить: 3.3 ± 0.1 В", ""),
    [{ text: "Измерьте ток.", accept: "Сверить: 20 ± 2 мА" }],
  );
  assert.equal(await course.followTalk(null), null);
  assert.equal(course.findTalkLesson(), null);
  await say("давай начнём", { reply: "Начнём.", move: "next" });
  await say("прочитал", { reply: "Связка.", move: "next" });
  const progress = () => readFile(join(home, "progress.json"), "utf8");
  const before = await progress();

  // Перезапуск чата: данные урока выбраны ещё до первой реплики.
  entered = 0;
  assert.match(
    (await course.followTalk(null))!,
    /^Идёт урок 1 «Тема»\. Шаг 1\. Первый: объяснение/,
  );
  assert.equal(entered, 1);
  assert.equal(course.findTalkLesson(), "01");

  for (const lesson of [null, "02"]) {
    assert.match(
      (await course.followTalk({ lesson }))!,
      /«Тема» на паузе.*\/lesson/,
    );
    assert.equal(course.findTalkLesson(), null);
    assert.equal(await course.recordRun("/sql SELECT 1", "1"), null);
    await say("что такое диод?");
    assert.match(requests.at(-1)!.prompt, /Урок сейчас не открыт/);
  }
  assert.equal(entered, 1);
  assert.equal(await progress(), before);

  // «Продолжим урок» возвращает на то же место, а не начинает урок заново.
  assert.match(
    await say("вернёмся к уроку", { reply: "Да.", move: "next" }),
    /ОБЪЯСНЕНИЕ/,
  );
  assert.equal(await progress(), before);
  assert.equal(course.findTalkLesson(), "01");

  await course.followTalk({ lesson: null });
  assert.match((await course.followTalk({ lesson: "01" }))!, /^Идёт урок 1/);
});
