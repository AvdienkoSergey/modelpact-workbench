/**
 * Курс поверх предмета: команды, наставник и автор уроков достаются каждой мастерской с книгами.
 *
 * Зачем: предмет описывает тему, а не учит. Как устроен курс, знает эта папка, поэтому электронике и
 * базам данных не нужны свои копии. Предмет может добавить своё полем `course`.
 *
 * Как: пока программы нет, курс молчит, и чат работает как обычно. Реплику сначала видит сам предмет,
 * затем составитель программы, если есть черновик, затем наставник.
 */
import { basename, resolve } from "node:path";

import {
  findPaths,
  inlineDocuments,
  loadAttachment,
} from "../chat/attachments.js";
import { createCloud } from "../cloud.js";
import { cloudSettings, config, HOME } from "../config.js";
import { loadOrBuildTocs } from "../kb/toc-store.js";
import { findKnownBook } from "../kb/catalog.js";
import type { KnowledgeStore } from "../kb/store.js";
import {
  libraryOf,
  type Subject,
  type SubjectCommand,
  type SubjectReply,
  type SubjectTurn,
} from "../subject.js";
import type { HelpSection } from "../ui/help.js";
import { archiveCourse } from "./archive.js";
import {
  extractReading,
  nameBook,
  readBookPages,
  searchBooks,
  type BookFolders,
} from "./books.js";
import {
  createCourse,
  today,
  type Course,
  type CourseFiles,
  type CourseLab,
  type StartTeacher,
} from "./course.js";
import { createAskExpert, type AskExpert, type Work } from "./expert.js";
import { createLessonAuthor } from "./lesson-author.js";
import type { AuthoringLab } from "./lab-author.js";
import type { AskOwn } from "./local-first.js";
import { askLocalModel } from "./local-model.js";
import { readProgramSource } from "./program.js";
import {
  createProgramAuthor,
  type ProgramAuthor,
  type ProgramWish,
} from "./program-author.js";
import type { CourseBook } from "./program-plan.js";
import type { Reading } from "./reading.js";
import { withMarkdownNotes } from "./screen.js";
import type { PracticeHints } from "./show-step.js";
import {
  CloudUnavailable,
  createAskTeacher,
  type TeacherModels,
} from "./teacher-model.js";

export interface AttachedCourse {
  /** Тот же предмет, но с командами и наставником курса. */
  readonly subject: Subject;
  readonly help: HelpSection;
  /** Есть ли программа: тогда /help показывает то, что нужно для учёбы. */
  readonly isStarted: () => Promise<boolean>;
  /** См. Course.followTalk; null — программы нет или урок не открыт. */
  readonly followTalk: Course["followTalk"];
  readonly findTalkLesson: Course["findTalkLesson"];
}

/** Кто думает за курс; в тестах — заготовки. */
export interface CourseModels {
  readonly teacher: TeacherModels;
  readonly author: AskExpert;
  readonly readTocs: typeof loadOrBuildTocs;
}

function createModels(): CourseModels {
  const cloud = cloudSettings();
  const { sharesWork, teacherBudgetUsd, authorBudgetUsd, authorMaxUsdPerCall } =
    config.course;
  return {
    teacher: {
      cloud: createCloud({ ...cloud, budgetUsd: teacherBudgetUsd }),
      askLocal: askLocalModel,
      localName: config.models.main,
      // Без облака делить реплики не с кем: на все отвечает локальная.
      localFirst: cloud.enabled && sharesWork,
    },
    author: createAskExpert(
      createCloud({
        ...cloud,
        budgetUsd: authorBudgetUsd,
        maxUsdPerCall: authorMaxUsdPerCall,
      }),
    ),
    readTocs: loadOrBuildTocs,
  };
}

/** Страницы шага: наставник получает их с каждым вопросом ученика. */
const MAX_STEP_PAGES_CHARS = 12_000;

/** Опыты ставит сам ученик: руками, на бумаге или в своей программе. */
const NO_LAB: CourseLab = {
  prepare: () => Promise.resolve(),
  enter: () => undefined,
  runExperiment: () =>
    Promise.reject(new Error("опыты этого предмета программа не выполняет")),
  runCheck: () =>
    Promise.reject(new Error("задания этого предмета программа не проверяет")),
  runTrial: null,
};

const canAuthor = (lab: CourseLab): lab is AuthoringLab =>
  lab.authoring !== undefined;

const HANDS_ON_HINTS: PracticeHints = {
  practice: "Сделайте и напишите, что получилось.",
  lab: "Делайте задания в любом порядке и пишите, что получилось.",
};

const buildTeacherRules = (subject: Subject): string => {
  const { topic, rules } = subject.reviewer;
  return [
    `Курс по ${topic}. Какой бывает практика: ${libraryOf(subject).labRule}.`,
    ...rules.map((rule) => `- ${rule}`),
  ].join("\n");
};

const buildHelp = (course: Course): HelpSection => ({
  title: "Курс",
  rows: [
    ...course.help,
    {
      usage: "/course new <цель>",
      text: "составить программу по книгам из library/: напишите, чему хотите научиться и что уже умеете;\nготовый план можно приложить: перетащите файл в окно после команды;\nпрежний курс, если он есть, уйдёт в архив, но только после вашего «да»",
    },
    {
      usage: "/course edit <что>",
      text: "поправить программу: что убрать, добавить или переставить; /course drop — забыть черновик",
    },
  ],
});

/** План читает Claude, у него окно больше, чем у модели чата. */
const MAX_PLAN_CHARS = 60_000;

/** Просьба о программе вместе с файлами, которые в ней названы: готовый план удобнее приложить, чем пересказать. */
async function readWish(line: string): Promise<ProgramWish> {
  const { text, paths } = findPaths(line);
  const attachments = await Promise.all(
    paths.map((path) => loadAttachment(path, MAX_PLAN_CHARS)),
  );
  const names = paths.map((path) => `«${basename(path)}»`).join(", ");
  const words = text === "" && names !== "" ? `пройти план ${names}` : text;
  return { words, attached: inlineDocuments(attachments) };
}

/** `/course new …`, `edit …`, `drop` — о программе; остальное — о самом курсе. */
const createCourseCommand = (
  author: ProgramAuthor,
  showCourse: SubjectCommand,
  note: (text: string) => void,
): SubjectCommand => {
  const work: Work = { say: note, signal: null };
  return async (arg) => {
    const [action = ""] = arg.trim().split(/\s+/);
    const wish = arg.trim().slice(action.length).trim();
    switch (action) {
      case "new":
        note(await author.start(await readWish(wish), work));
        return;
      case "edit":
        note(await author.edit(await readWish(wish), work));
        return;
      case "drop":
        note(await author.drop());
        return;
    }
    const draft = action === "" ? await author.show() : null;
    if (draft === null) await showCourse(arg);
    else note(draft);
  };
};

const startSorting =
  ({ askLocal, localName }: TeacherModels) =>
  (turn: SubjectTurn): AskOwn => {
    turn.showWaiting(`${localName} читает реплику`);
    return (task, schema) => askLocal(task, schema, turn.signal);
  };

export function attachCourse(
  subject: Subject,
  store: KnowledgeStore,
  models: CourseModels = createModels(),
): AttachedCourse {
  const library = libraryOf(subject);
  const { lab, hints, dir } = subject.course ?? {};
  const courseDir = dir ?? resolve(HOME, "course");
  const teacherRules =
    subject.course?.teacherRules ?? buildTeacherRules(subject);
  const files: CourseFiles = {
    courseDir,
    progressFile: resolve(HOME, "progress.json"),
    journalDir: resolve(HOME, "lesson-journal"),
  };
  const folders: BookFolders = {
    libraryDir: config.paths.library,
    extractsDir: resolve(config.paths.data, "reading"),
  };

  const readBooks = async (
    say: Work["say"],
  ): Promise<readonly CourseBook[]> => {
    const tocs = await models.readTocs(say, library);
    return tocs.map((toc) => ({
      id: toc.id,
      name: nameBook(library, toc.id),
      role: findKnownBook(library, toc.id)?.role ?? null,
      toc,
    }));
  };
  const readPages = (reading: Reading, maxChars: number): string =>
    readBookPages(library, store, reading, maxChars);
  const author = createProgramAuthor({
    courseDir,
    subjectRules: teacherRules,
    readBooks,
    readPages,
    ask: models.author,
    archiveCourse: () => archiveCourse(files, today()),
  });
  const writeLesson = createLessonAuthor({
    // Правила наставника говорят и о его собственных опытах, а они устроены иначе, чем опыты урока.
    subjectRules: lab === undefined ? teacherRules : buildTeacherRules(subject),
    readPages,
    ask: models.author,
    lab: lab !== undefined && canAuthor(lab) ? lab : null,
  });

  const startTeacher: StartTeacher = (turn, isLessonOpen) =>
    createAskTeacher(models.teacher, { ...turn, localAllowed: isLessonOpen });
  const [firstBook] = library.books;
  const course = createCourse(
    files,
    {
      ...(lab ?? NO_LAB),
      // Предмет ставит опыты, но не сказал, как их писать: такие уроки готовят заранее.
      writeLesson: lab === undefined || canAuthor(lab) ? writeLesson : null,
      findReading: (reading) => extractReading(library, folders, reading),
      readPages: (reading) => readPages(reading, MAX_STEP_PAGES_CHARS),
      searchBooks: (message) => searchBooks(store, message),
      teacherRules,
      hints: hints ?? HANDS_ON_HINTS,
      bookExample: `${firstBook === undefined ? "книга" : nameBook(library, firstBook.id).toLowerCase()} 81-85`,
    },
    startTeacher,
    config.course.sharesWork ? startSorting(models.teacher) : null,
  );

  const isStarted = async (): Promise<boolean> =>
    (await readProgramSource(courseDir)) !== null;

  /** На простое вне урока, а без облака и на сложное, отвечает обычная модель чата: у неё есть инструменты и поиск. */
  const askTeacher = (turn: SubjectTurn): Promise<SubjectReply | null> =>
    course.respond(turn).catch((error: unknown) => {
      if (error instanceof CloudUnavailable) return null;
      throw error;
    });

  const respond = async (turn: SubjectTurn): Promise<SubjectReply | null> => {
    const own = (await subject.respond?.(turn)) ?? null;
    if (own !== null) return own;
    const aboutDraft = await author.respond(turn);
    if (aboutDraft !== null) return aboutDraft;
    return (await isStarted()) ? askTeacher(turn) : null;
  };

  const recordRun: Course["recordRun"] = async (command, output) =>
    (await isStarted()) ? course.recordRun(command, output) : null;

  const followTalk: Course["followTalk"] = async (note) =>
    (await isStarted()) ? course.followTalk(note) : null;

  const commands: Subject["commands"] = (ctx) => {
    const lessonCtx = withMarkdownNotes(ctx);
    const courseCommands = course.commands(lessonCtx);
    return {
      ...courseCommands,
      course: createCourseCommand(
        author,
        courseCommands.course!,
        lessonCtx.note,
      ),
      ...subject.commands?.({ ...ctx, recordRun }),
    };
  };

  return {
    subject: { ...subject, respond, commands },
    help: buildHelp(course),
    isStarted,
    followTalk,
    findTalkLesson: course.findTalkLesson,
  };
}
