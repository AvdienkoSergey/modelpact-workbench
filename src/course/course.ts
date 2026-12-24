/**
 * Курс в чате: ведёт ученика по урокам обычным разговором. К предмету не привязан: опыты, проверку
 * заданий и книги даёт CourseSubject.
 *
 * Зачем: говорит наставник, а порядок тем и этапов, опыты и сдачу держит код. Поэтому разговор может
 * уйти куда угодно, а урок остаётся на месте и продолжается с него же, даже завтра.
 *
 * Как: каждая реплика уходит наставнику вместе с уроком, журналом и страницами книг. Он отвечает и
 * может попросить следующий этап; программа показывает его под ответом. Команды нужны только для
 * того, чего словами не сделать быстрее.
 */
import type {
  SubjectCommand,
  SubjectCommandContext,
  SubjectReply,
  SubjectTurn,
} from "../subject.js";
import type { HelpRow } from "../ui/help.js";

import {
  checkTasks,
  DONE,
  findAnsweredTasks,
  findWrongAnswers,
  formatTasks,
  formatWrongAnswers,
  keepReviewed,
  NOT_DONE,
  parseAnswers,
  type RunCheck,
  type TaskVerdict,
} from "./exam.js";
import {
  appendEntry,
  endsWithQuestion,
  hasSpokenOnStage,
  readJournal,
  type JournalEntry,
} from "./journal.js";
import type { Work } from "./expert.js";
import type { LabAuthoring } from "./lab-author.js";
import type { WriteLesson } from "./lesson-author.js";
import { sortTalk, type AskOwn } from "./local-first.js";
import { readLesson, type Lesson } from "./lesson.js";
import type { Practice } from "./lesson-text.js";
import { formatSummary, recallConversation, recallMistakes } from "./memory.js";
import { readProgram, type Program, type Topic } from "./program.js";
import {
  findNextTopic,
  isPassed,
  markPassed,
  readProgress,
  saveProgress,
  type OpenLesson,
  type Progress,
} from "./progress.js";
import { formatBookCommand, parseReading, type Reading } from "./reading.js";
import {
  formatCode,
  showAnswer,
  showExplanation,
  showLab,
  showPractice,
  showReading,
  showTest,
  showTrial,
  type PracticeHints,
  type RunExperiment,
} from "./show-step.js";
import {
  describeCurrentStage,
  describeLesson,
  describeUpcoming,
  listProofs,
  type StageChecks,
} from "./situation.js";
import {
  findNextStage,
  FIRST_STAGE,
  isStepStage,
  type Stage,
} from "./stage.js";
import { hasRightNumber } from "./task-check.js";
import {
  teach,
  type AskTeacher,
  type Move,
  type RunTrial,
  type TaughtReply,
  type TeacherReply,
} from "./teacher.js";

/** Предмет, где опыты ставит и проверяет программа: базы данных, код. */
export interface CourseLab {
  /** Подготовить всё для опытов урока с чистого листа. */
  readonly prepare: (lesson: Lesson) => Promise<void>;
  /** Дальше человек работает с данными урока: и после перезапуска чата тоже. */
  readonly enter: () => void;
  readonly runExperiment: RunExperiment;
  readonly runCheck: RunCheck;
  /** null — программа не может поставить опыт сама: предмет из рук и приборов. */
  readonly runTrial: RunTrial | null;
  /** Без него уроки с опытами пишут заранее, руками; с ним — Claude, а программа проверяет каждый. */
  readonly authoring?: LabAuthoring;
}

/** Что курсу нужно от предмета и мастерской. */
export interface CourseSubject extends CourseLab {
  /** null — уроки пишут заранее, руками. */
  readonly writeLesson: WriteLesson | null;
  /** Файл с нужными страницами книги. */
  readonly findReading: (reading: Reading) => Promise<string>;
  /** Текст страниц книги для наставника; пустой — книга не проиндексирована. */
  readonly readPages: (reading: Reading) => string;
  /** Фрагменты книг, похожие на реплику. */
  readonly searchBooks: (message: string) => Promise<string>;
  readonly teacherRules: string;
  readonly hints: PracticeHints;
  /** Пример для подсказки: «рогов 81-85». */
  readonly bookExample: string;
}

export interface CourseFiles {
  readonly courseDir: string;
  readonly progressFile: string;
  /** Папка с журналами уроков. */
  readonly journalDir: string;
}

/** Кто отвечает за наставника в этом ходе. Без открытого урока запасная модель не обязана: ответит обычный чат. */
export type StartTeacher = (
  turn: SubjectTurn,
  isLessonOpen: boolean,
) => AskTeacher;

/** Чем сортировать реплики вне урока; null — все они для наставника. */
export type StartSorting = ((turn: SubjectTurn) => AskOwn) | null;

/** Открытый конспект: с какого он урока; null — без урока. */
export interface TalkNote {
  readonly lesson: string | null;
}

/** О чём идёт разговор. `undecided` — ещё ничего не сказано: урок, если он открыт, продолжится. */
type Talk =
  | { readonly kind: "undecided" }
  | { readonly kind: "lesson"; readonly id: string }
  | { readonly kind: "other" };

export interface Course {
  readonly commands: (
    ctx: SubjectCommandContext,
  ) => Readonly<Record<string, SubjectCommand>>;
  /** null — реплика простая и не об уроке: ответит обычный чат. */
  readonly respond: (turn: SubjectTurn) => Promise<SubjectReply | null>;
  /** Ученик выполнил команду предмета. Возвращает, что сказать ему об этом, или null. */
  readonly recordRun: (
    command: string,
    output: string,
  ) => Promise<string | null>;
  /**
   * Разговор начался или сменился: новый чат (null) продолжает открытый урок, конспект — только если
   * он с этого урока, иначе урок на паузе. Возвращает, что сказать ученику; null — урок не открыт.
   */
  readonly followTalk: (note: TalkNote | null) => Promise<string | null>;
  /** id урока, на котором идёт разговор: им помечается конспект. null — разговор не об уроке. */
  readonly findTalkLesson: () => string | null;
  readonly help: readonly HelpRow[];
}

/** Курс целиком: что пройдено и где ученик сейчас. */
interface CourseState {
  readonly program: Program;
  readonly progress: Progress;
}

/** Урок, который идёт сейчас. */
interface ActiveLesson extends CourseState {
  readonly topic: Topic;
  readonly lesson: Lesson;
  readonly open: OpenLesson;
}

const NO_CHECKS: StageChecks = { practice: null, lab: [] };

export function createCourse(
  files: CourseFiles,
  subject: CourseSubject,
  startTeacher: StartTeacher,
  startSorting: StartSorting,
): Course {
  let talk: Talk = { kind: "undecided" };

  /** Разговор теперь об уроке, а команды человека работают с его данными. */
  const enterLesson = (id: string): void => {
    talk = { kind: "lesson", id };
    subject.enter();
  };

  const readState = async (): Promise<CourseState> => ({
    program: await readProgram(files.courseDir),
    progress: await readProgress(files.progressFile),
  });

  const findActive = async ({
    program,
    progress,
  }: CourseState): Promise<ActiveLesson | null> => {
    const { open } = progress;
    if (open === null) return null;
    const topic = program.topics.find(({ id }) => id === open.id);
    if (topic === undefined)
      throw new Error(
        `темы ${open.id} больше нет в программе. Откройте урок заново: /lesson`,
      );
    const lesson = await readLesson(program.lessonsDir, open.id);
    return { program, progress, topic, lesson, open };
  };

  const mustFindActive = async (): Promise<ActiveLesson> => {
    const active = await findActive(await readState());
    if (active === null) throw new Error("урок не открыт. Открыть: /lesson");
    return active;
  };

  const log = (
    { topic }: Pick<ActiveLesson, "topic">,
    entry: JournalEntry,
  ): Promise<void> =>
    appendEntry(files.journalDir, topic.id, entry, new Date());

  const saveOpen = async (
    active: ActiveLesson,
    open: OpenLesson,
  ): Promise<ActiveLesson> => {
    await saveProgress(files.progressFile, { ...active.progress, open });
    return { ...active, open };
  };

  /** Новый этап: опыты объяснения выполняются здесь, один раз. */
  const enterStage = async (
    active: ActiveLesson,
    stage: Stage,
  ): Promise<ActiveLesson> => {
    const { lesson, open } = active;
    const screens =
      stage.kind === "explain"
        ? [
            ...open.screens,
            await showExplanation(
              lesson.steps[stage.step - 1]!,
              subject.runExperiment,
            ),
          ]
        : open.screens;
    const entered = await saveOpen(active, { ...open, stage, screens });
    await log(entered, { kind: "stage", title: describeStage(lesson, stage) });
    return entered;
  };

  /** Текущий этап на экран; ничего не выполняет. */
  const showStage = ({ lesson, open }: ActiveLesson): string => {
    const { stage, screens, accepted } = open;
    const { steps, test } = lesson;
    switch (stage.kind) {
      case "read":
        return showReading(steps[stage.step - 1]!, stage.step, steps.length);
      case "explain":
        return screens.at(-1)!;
      case "practice":
        return showPractice(steps[stage.step - 1]!, subject.hints);
      case "test":
        return showTest(test);
      case "lab":
        return showLab(
          test,
          listVerdicts(test.tasks.length, accepted),
          subject.hints,
        );
    }
  };

  const canOpen = (topic: Topic | null): topic is Topic =>
    topic !== null && (topic.written || subject.writeLesson !== null);

  /** Урока темы ещё нет — его сейчас напишет Claude. */
  const ensureWritten = async (
    { program }: CourseState,
    topic: Topic,
    work: Work,
  ): Promise<void> => {
    if (topic.written) return;
    if (subject.writeLesson === null)
      throw new Error(`урок «${topic.title}» ещё не написан`);
    const pastMistakes = await recallOtherLessons(program, topic);
    await subject.writeLesson({ program, topic, pastMistakes }, work);
  };

  const openLesson = async (
    topic: Topic,
    state: CourseState,
    work: Work,
  ): Promise<ActiveLesson> => {
    await ensureWritten(state, topic, work);
    const lesson = await readLesson(state.program.lessonsDir, topic.id);
    await subject.prepare(lesson);
    enterLesson(topic.id);
    const open: OpenLesson = {
      id: topic.id,
      stage: FIRST_STAGE,
      screens: [],
      accepted: [],
    };
    return enterStage({ ...state, topic, lesson, open }, FIRST_STAGE);
  };

  const startLesson = async (
    ctx: SubjectCommandContext,
    arg: string,
  ): Promise<void> => {
    const state = await readState();
    const { number, isReset } = parseLessonRequest(arg);
    const topic = chooseTopic(state, number);
    const resumed = !isReset && state.progress.open?.id === topic.id;
    if (!isReset) forbidLosingPlace(state, topic);
    const active = resumed
      ? await mustFindActive()
      : await openLesson(topic, state, { say: ctx.note, signal: null });
    enterLesson(topic.id);
    ctx.note(`${introduceLesson(active, resumed)}\n\n${showStage(active)}`);
  };

  /** Программа сама проверяет практику шага, если это поручено не наставнику. */
  const checkPractice = async (
    { check }: Practice,
    message: string,
  ): Promise<TaskVerdict | null> => {
    switch (check.kind) {
      case "program":
        return subject.runCheck(check.code, message);
      case "number":
        return hasRightNumber(check, message) ? DONE : NOT_DONE;
      case "review":
        return null;
    }
  };

  /** Проверяет задания лабораторной и запоминает зачтённые: переделывать их ради новой проверки не нужно. */
  const checkLab = async (
    active: ActiveLesson,
    message: string,
  ): Promise<{
    readonly active: ActiveLesson;
    readonly verdicts: readonly TaskVerdict[];
  }> => {
    const { tasks } = active.lesson.test;
    const known = [
      ...active.open.accepted,
      ...findAnsweredTasks(tasks, message),
    ];
    const verdicts = await checkTasks(tasks, known, (code) =>
      subject.runCheck(code, message),
    );
    const accepted = verdicts.flatMap((verdict, index) =>
      verdict.kind === "done" ? [index + 1] : [],
    );
    return {
      active: await saveOpen(active, { ...active.open, accepted }),
      verdicts,
    };
  };

  const runStageChecks = async (
    active: ActiveLesson,
    message: string,
  ): Promise<{
    readonly active: ActiveLesson;
    readonly checks: StageChecks;
  }> => {
    const { stage } = active.open;
    if (stage.kind === "practice") {
      const practice = await checkPractice(
        active.lesson.steps[stage.step - 1]!.practice,
        message,
      );
      return { active, checks: { ...NO_CHECKS, practice } };
    }
    if (stage.kind !== "lab") return { active, checks: NO_CHECKS };
    const checked = await checkLab(active, message);
    return {
      active: checked.active,
      checks: { ...NO_CHECKS, lab: checked.verdicts },
    };
  };

  /** Лабораторная сделана целиком — урок сдан. null — ещё не всё. */
  const finishLesson = async (active: ActiveLesson): Promise<string | null> => {
    const { topic, lesson, open, progress, program } = active;
    const isFinished =
      open.stage.kind === "lab" &&
      open.accepted.length === lesson.test.tasks.length;
    if (!isFinished) return null;
    const passed = { ...markPassed(progress, topic.id, today()), open: null };
    await saveProgress(files.progressFile, passed);
    await log(active, {
      kind: "result",
      text: "лабораторная сделана, урок сдан",
    });
    const next = findNextTopic(program, passed);
    const ending =
      next === null
        ? "Это была последняя тема курса."
        : `Следующий: «${next.title}». Напишите, когда будете готовы, или наберите /lesson.`;
    return `**Лабораторная сделана, урок «${topic.title}» сдан.** ${ending}`;
  };

  /** Ответы на вопросы проверки: верность знает только код. */
  const gradeTest = async (
    active: ActiveLesson,
    answers: readonly number[],
  ): Promise<string> => {
    const { questions } = active.lesson.test;
    const wrong = findWrongAnswers(questions, answers);
    const report =
      wrong.length === 0
        ? "Все ответы верны."
        : `Верно ${questions.length - wrong.length} из ${questions.length}.\n\n${formatWrongAnswers(questions, wrong)}`;
    await log(active, {
      kind: "result",
      text: `ответы на проверку: ${answers.join(" ")}. ${report}`,
    });
    if (wrong.length > 0)
      return `${report}\n\nОбсудим их или ответьте ещё раз на все вопросы.`;
    const lab = await enterStage(active, { kind: "lab" });
    return `${report}\n\n${showStage(lab)}`;
  };

  /** Просьба наставника идти дальше; пустая строка — остаёмся. */
  const followMove = async (
    active: ActiveLesson,
    move: Move,
  ): Promise<string> => {
    const { lesson, open } = active;
    if (move === "stay" || !isStepStage(open.stage)) return "";
    const target =
      move === "test"
        ? ({ kind: "test" } as const)
        : findNextStage(open.stage, lesson.steps.length);
    return target === null ? "" : showStage(await enterStage(active, target));
  };

  /** Что показать под ответом наставника: зачтённую лабораторную или следующий этап. */
  const continueLesson = async (
    active: ActiveLesson,
    { move, accepted }: TeacherReply,
  ): Promise<string> => {
    if (active.open.stage.kind !== "lab") return followMove(active, move);
    const reviewed = keepReviewed(active.lesson.test.tasks, accepted);
    const all = [...new Set([...active.open.accepted, ...reviewed])];
    return (
      (await finishLesson(
        await saveOpen(active, { ...active.open, accepted: all }),
      )) ?? ""
    );
  };

  const findPages = async (
    message: string,
    active: ActiveLesson | null,
  ): Promise<string> => {
    if (!needsBooks(message)) return "";
    const current = active === null ? null : findStepReading(active);
    const reading = current === null ? null : parseReading(current);
    const assigned = reading === null ? "" : subject.readPages(reading);
    const parts = [
      assigned === "" ? "" : `Ученик читает ${current}:\n${assigned}`,
      await subject.searchBooks(message),
    ];
    return parts.filter((part) => part !== "").join("\n\n");
  };

  /** Ошибки изо всех уроков, кроме текущего: его журнал наставник видит и так. */
  const recallOtherLessons = async (
    { topics }: Program,
    current: Topic | null,
  ): Promise<string> => {
    const others = topics.filter(({ id }) => id !== current?.id);
    const journals = await Promise.all(
      others.map(async ({ id, title }) => ({
        title,
        journal: await readJournal(files.journalDir, id),
      })),
    );
    return recallMistakes(journals);
  };

  const talkInLesson = async (
    opened: ActiveLesson,
    turn: SubjectTurn,
    message: string,
  ): Promise<SubjectReply> => {
    enterLesson(opened.topic.id);
    const { active, checks } = await runStageChecks(opened, message);
    const { program, topic, lesson, open } = active;
    const next = isStepStage(open.stage)
      ? findNextStage(open.stage, lesson.steps.length)
      : null;
    const journal = await readJournal(files.journalDir, topic.id);
    const answer = await teach(
      {
        courseTitle: program.title,
        subjectRules: subject.teacherRules,
        pastMistakes: await recallOtherLessons(program, topic),
        lesson: describeLesson(lesson, topic.title, open.screens),
        situation: describeCurrentStage(lesson, open.stage, checks),
        upcoming: describeUpcoming(lesson, next),
        conversation: recallConversation(turn.history, journal),
        pages: await findPages(message, active),
        readings: listReadings(program),
        message,
        simple: {
          reading: describeReading(active),
          awaitsAnswer: isAwaitingAnswer(open.stage, journal),
        },
        proofs: listProofs(lesson, open.screens.length),
      },
      startTeacher(turn, true),
      subject.runTrial,
    );
    const reply = formatReply(answer);
    await log(active, {
      kind: "talk",
      message,
      reply,
      by: answer.by,
      notes: answer.notes,
    });
    const shown = await continueLesson(active, answer);
    return { text: joinParts(reply, shown), by: answer.by };
  };

  /** «Ещё не написан» важно, только если урок писать некому. */
  const describeProgram = ({ program, progress }: CourseState): string =>
    formatProgram(program, progress, canOpen);

  /** Программа курса и место, где ученик остановился. */
  const showCourse = async (state: CourseState): Promise<string> => {
    const active = await findActive(state);
    const place =
      active === null
        ? ""
        : `Вы остановились: урок ${findNumber(state.program, active.topic)}, ${describeStage(active.lesson, active.open.stage)}.\nПродолжить: /lesson`;
    return joinParts(
      describeProgram(state),
      place,
      "Конспект урока, ваши заметки и ошибки: /course <номер>",
    );
  };

  /** Конспект урока: что наставник записал по ходу разговора. */
  const showSummary = async (
    { program, progress }: CourseState,
    number: string,
  ): Promise<string> => {
    const topic = findByNumber(program, number);
    const passedOn = progress.passed[topic.id];
    const title = `**Урок ${findNumber(program, topic)}. ${topic.title}**${passedOn === undefined ? "" : `, сдан ${passedOn}`}`;
    const summary = formatSummary(
      await readJournal(files.journalDir, topic.id),
    );
    return joinParts(
      title,
      summary === ""
        ? "Заметок пока нет: Claude записывает их по ходу разговора на уроке."
        : summary,
    );
  };

  const openByWords = async (
    state: CourseState,
    topic: Topic,
    { showWaiting, signal }: SubjectTurn,
  ): Promise<string> => {
    if (state.progress.open?.id === topic.id) {
      const paused = await mustFindActive();
      enterLesson(topic.id);
      return joinParts(introduceLesson(paused, true), showStage(paused));
    }
    const work: Work = { say: showWaiting, signal };
    const opened = await openLesson(topic, state, work);
    return joinParts(introduceLesson(opened, false), showStage(opened));
  };

  const talkBetweenLessons = async (
    state: CourseState,
    turn: SubjectTurn,
    message: string,
  ): Promise<SubjectReply | null> => {
    const next = findTopicToStudy(state);
    const kind =
      startSorting === null
        ? "hard"
        : await sortTalk(message, turn.history, startSorting(turn));
    turn.signal.throwIfAborted();
    if (kind === "simple") return null;
    if (kind === "start" && canOpen(next))
      return { text: await openByWords(state, next, turn), by: "программа" };
    if (kind === "course")
      return { text: formatCode(await showCourse(state)), by: "программа" };
    return askBetweenLessons(state, next, turn, message);
  };

  const askBetweenLessons = async (
    state: CourseState,
    next: Topic | null,
    turn: SubjectTurn,
    message: string,
  ): Promise<SubjectReply> => {
    const { program } = state;
    const isNextReady = canOpen(next);
    const answer = await teach(
      {
        courseTitle: program.title,
        subjectRules: subject.teacherRules,
        pastMistakes: await recallOtherLessons(program, null),
        lesson: "",
        situation: `Урок сейчас не открыт, идёт обычный разговор. Программа курса:\n${describeProgram(state)}`,
        upcoming: isNextReady
          ? `next: откроется урок «${next.title}». Проси, только если ученик хочет начать или продолжить курс.`
          : null,
        conversation: recallConversation(turn.history, ""),
        pages: await findPages(message, null),
        readings: listReadings(program),
        message,
        simple: null,
        proofs: [],
      },
      startTeacher(turn, false),
      subject.runTrial,
    );
    const reply = formatReply(answer);
    if (answer.move !== "next" || !isNextReady)
      return { text: reply, by: answer.by };
    return {
      text: joinParts(reply, await openByWords(state, next, turn)),
      by: answer.by,
    };
  };

  const respond = async (turn: SubjectTurn): Promise<SubjectReply | null> => {
    const message = [turn.question, ...turn.attachments].join("\n\n");
    const state = await readState();
    const active = await findActive(state);
    if (active === null || talk.kind === "other")
      return talkBetweenLessons(state, turn, message);
    const answers =
      active.open.stage.kind === "test"
        ? parseAnswers(message, active.lesson.test.questions)
        : null;
    if (answers?.kind === "ok")
      return {
        text: await gradeTest(active, answers.answers),
        by: "программа",
      };
    return talkInLesson(active, turn, message);
  };

  /** Практика, о которой ученику уже сказали «выполнено»: повторять это после каждого запроса незачем. */
  let announced: string | null = null;

  const announcePractice = (
    { id, stage }: OpenLesson,
    verdict: TaskVerdict | null,
  ): string | null => {
    const practice = `${id} ${JSON.stringify(stage)}`;
    const isNews = announced !== practice;
    announced = verdict?.kind === "done" ? practice : null;
    return announced !== null && isNews
      ? "Задание шага выполнено. Напишите, что заметили, или «дальше»."
      : null;
  };

  const recordRun = async (
    command: string,
    output: string,
  ): Promise<string | null> => {
    if (talk.kind === "other") return null;
    const opened = await findActive(await readState());
    if (opened === null) return null;
    await log(opened, { kind: "run", command, output });
    const { active, checks } = await runStageChecks(opened, "");
    if (active.open.stage.kind === "practice")
      return announcePractice(active.open, checks.practice);
    if (active.open.stage.kind !== "lab") return null;
    const hasProgress =
      active.open.accepted.length > opened.open.accepted.length;
    return (
      (await finishLesson(active)) ??
      (hasProgress
        ? `Лабораторная:\n${formatTasks(active.lesson.test.tasks, checks.lab)}`
        : null)
    );
  };

  const followTalk = async (note: TalkNote | null): Promise<string | null> => {
    // Отметка прежнего урока не должна попасть в конспект, который открыли после него.
    talk = { kind: note === null ? "undecided" : "other" };
    const active = await findActive(await readState());
    if (active === null) return null;
    const { program, topic, lesson, open } = active;
    const name = `урок ${findNumber(program, topic)} «${topic.title}»`;
    if (note !== null && note.lesson !== topic.id)
      return `У этого конспекта нет отметки открытого урока, поэтому ${name} на паузе. Вернуться к нему: /lesson`;
    enterLesson(topic.id);
    return `Идёт ${name}. ${describeStage(lesson, open.stage)}. Отвечайте прямо здесь, а задание ещё раз покажет /step`;
  };

  const goNext = async (ctx: SubjectCommandContext): Promise<void> => {
    const active = await mustFindActive();
    enterLesson(active.topic.id);
    const { stage } = active.open;
    if (!isStepStage(stage))
      throw new Error(
        stage.kind === "test"
          ? "сначала ответьте на вопросы проверки"
          : "урок закончится, когда сделаны все задания лабораторной",
      );
    const answer =
      stage.kind === "explain"
        ? showAnswer(active.lesson.steps[stage.step - 1]!)
        : "";
    ctx.note(joinParts(answer, await followMove(active, "next")));
  };

  const repeatStep = async (
    ctx: SubjectCommandContext,
    arg: string,
  ): Promise<void> => {
    const active = await mustFindActive();
    if (arg === "") {
      ctx.note(showStage(active));
      return;
    }
    const { lesson, open } = active;
    const number = Number(arg);
    const screen = open.screens[number - 1];
    if (screen === undefined)
      throw new Error(
        `шаг «${arg}» ещё не показан, показано шагов: ${open.screens.length}`,
      );
    const isAnswering =
      open.stage.kind === "explain" && open.stage.step === number;
    ctx.note(
      isAnswering
        ? screen
        : joinParts(screen, showAnswer(lesson.steps[number - 1]!)),
    );
  };

  const openBook = async (
    ctx: SubjectCommandContext,
    arg: string,
  ): Promise<void> => {
    const reading =
      parseReading(arg) ??
      chooseReading(await mustFindActive(), arg, subject.bookExample);
    const file = await subject.findReading(reading);
    await ctx.openFile(file);
    ctx.note(`Открыто: ${file}`);
  };

  const takeTest = async (
    ctx: SubjectCommandContext,
    arg: string,
  ): Promise<void> => {
    const active = await mustFindActive();
    if (active.open.stage.kind === "lab")
      throw new Error("вопросы уже сданы, осталась лабораторная: /step");
    enterLesson(active.topic.id);
    const testing =
      active.open.stage.kind === "test"
        ? active
        : await enterStage(active, { kind: "test" });
    const parsed = parseAnswers(arg, testing.lesson.test.questions);
    if (parsed.kind === "invalid") throw new Error(parsed.reason);
    ctx.note(
      parsed.kind === "none"
        ? showStage(testing)
        : await gradeTest(testing, parsed.answers),
    );
  };

  return {
    respond,
    recordRun,
    followTalk,
    findTalkLesson: () => (talk.kind === "lesson" ? talk.id : null),
    commands: (ctx) => ({
      course: async (arg) => {
        const state = await readState();
        const number = arg.trim();
        ctx.note(
          number === ""
            ? await showCourse(state)
            : await showSummary(state, number),
        );
      },
      lesson: (arg) => startLesson(ctx, arg.trim()),
      book: (arg) => openBook(ctx, arg.trim()),
      next: () => goNext(ctx),
      step: (arg) => repeatStep(ctx, arg.trim()),
      test: (arg) => takeTest(ctx, arg.trim()),
    }),
    help: [
      {
        usage: "просто пишите",
        text: "отвечайте, спрашивайте, спорьте: наставник видит урок и помнит весь разговор",
      },
      {
        usage: "/course",
        text: "программа курса, что уже сдано и где вы остановились",
      },
      {
        usage: "/course <номер>",
        text: "конспект урока: заметки и ваши ошибки",
      },
      {
        usage: "/lesson",
        text: "открыть следующий урок или продолжить начатый; /lesson reset — начать его заново",
      },
      {
        usage: "/lesson <номер>",
        text: "повторить сданный урок; /lesson <номер> reset — с начала, даже если открыт другой",
      },
      {
        usage: "/book",
        text: `открыть страницы, которые читаем сейчас; любые другие: /book ${subject.bookExample}`,
      },
      {
        usage: "/next",
        text: "идти дальше без разговора: покажет ответ на вопрос и где легко ошибиться",
      },
      {
        usage: "/step [номер]",
        text: "показать ещё раз, где мы сейчас, или прошлый шаг с ответом",
      },
      {
        usage: "/test",
        text: "сразу к вопросам проверки, если тема знакома; после них лабораторная",
      },
    ],
  };
}

/** Урок на паузе важнее следующего: открыть другой значило бы потерять в нём место. */
const findTopicToStudy = ({ program, progress }: CourseState): Topic | null =>
  program.topics.find(({ id }) => id === progress.open?.id) ??
  findNextTopic(program, progress);

const joinParts = (...parts: readonly string[]): string =>
  parts.filter((part) => part !== "").join("\n\n");

/** Ответ наставника и над ним опыты, на которые он ссылается. */
const formatReply = ({ shown, reply }: TaughtReply): string =>
  joinParts(...shown.map(showTrial), reply);

const listVerdicts = (
  count: number,
  accepted: readonly number[],
): TaskVerdict[] =>
  Array.from({ length: count }, (_, index) =>
    accepted.includes(index + 1) ? DONE : NOT_DONE,
  );

const STAGE_NAMES = {
  read: "чтение",
  explain: "объяснение и вопрос",
  practice: "практика",
} as const;

function describeStage({ steps }: Lesson, stage: Stage): string {
  if (stage.kind === "test") return "Проверка";
  if (stage.kind === "lab") return "Лабораторная";
  return `Шаг ${stage.step}. ${steps[stage.step - 1]!.title}: ${STAGE_NAMES[stage.kind]}`;
}

/** Команда открывает страницы и без номера урока. */
const listReadings = ({ topics }: Program): string[] =>
  topics.flatMap((topic) =>
    topic.books.map(
      (text) => `- ${topic.title}: ${text}. ${formatBookCommand(text)}`,
    ),
  );

const FEWEST_WORDS_FOR_BOOKS = 5;

/** Страницы книг — самая большая часть запроса к модели, а на «понял, дальше» отвечают и без них. */
const needsBooks = (message: string): boolean =>
  message.includes("?") ||
  message.trim().split(/\s+/).length >= FEWEST_WORDS_FOR_BOOKS;

/** Что читать на текущем шаге; в практике, проверке и лабораторной прочитанное уже разобрано. */
const findStepReading = ({ lesson, open }: ActiveLesson): string | null =>
  open.stage.kind === "read" || open.stage.kind === "explain"
    ? lesson.steps[open.stage.step - 1]!.reading.pages
    : null;

/** Висит ли вопрос: заданный уроком или самим наставником. */
const isAwaitingAnswer = (stage: Stage, journal: string): boolean =>
  (stage.kind === "explain" && !hasSpokenOnStage(journal)) ||
  endsWithQuestion(journal);

const formatPages = (pages: string): string =>
  `${pages}. Открыть: \`${formatBookCommand(pages)}\`.`;

/** Ответ на «где это в книге»: страницы шага, а после шагов — вся тема. */
const describeReading = (active: ActiveLesson): string => {
  const { stage } = active.open;
  if (isStepStage(stage))
    return `Это ${formatPages(active.lesson.steps[stage.step - 1]!.reading.pages)}`;
  return [
    "Вся тема:",
    ...active.topic.books.map((pages) => `- ${formatPages(pages)}`),
  ].join("\n");
};

export const today = (): string => new Date().toLocaleDateString("sv-SE");

interface LessonRequest {
  /** null — открытый урок, а без него следующий. */
  readonly number: string | null;
  readonly isReset: boolean;
}

/** «», «reset», «3» или «3 reset». */
function parseLessonRequest(arg: string): LessonRequest {
  const match = /^(\d+)?\s*(reset)?$/.exec(arg);
  if (match === null)
    throw new Error(
      `не понимаю «${arg}». Продолжить урок: /lesson, выбрать: /lesson <номер>, начать заново: /lesson reset`,
    );
  return { number: match[1] ?? null, isReset: match[2] !== undefined };
}

/** Открыт бывает один урок. Другой стёр бы место, где ученик остановился, поэтому об этом просят явно. */
function forbidLosingPlace(
  { program, progress }: CourseState,
  topic: Topic,
): void {
  const open = findOpenTopic(program, progress);
  if (open === undefined || open === topic) return;
  throw new Error(
    `открыт урок «${open.title}», его место потеряется. Продолжить его: /lesson. Всё равно начать другой: /lesson ${findNumber(program, topic)} reset`,
  );
}

/** Без номера — открытая тема, а без неё следующая; с номером — сданная или следующая. */
function chooseTopic(
  { program, progress }: CourseState,
  number: string | null,
): Topic {
  const next = findNextTopic(program, progress);
  const topic =
    number === null
      ? (findOpenTopic(program, progress) ?? next)
      : findByNumber(program, number);
  if (topic === null)
    throw new Error("все уроки сданы. Повторить любой: /lesson <номер>");
  const isLocked = topic !== next && !isPassed(progress, topic);
  if (isLocked)
    throw new Error(
      `урок «${topic.title}» ещё закрыт, сначала «${next?.title}»: /lesson`,
    );
  return topic;
}

const findNumber = ({ topics }: Program, topic: Topic): number =>
  topics.indexOf(topic) + 1;

function findByNumber(program: Program, number: string): Topic {
  const topic = program.topics[Number(number) - 1];
  if (topic === undefined)
    throw new Error(
      `урока «${number}» нет, в курсе ${program.topics.length} уроков: /course`,
    );
  return topic;
}

/** Без номера — страницы текущего шага, с номером — книга из списка урока. */
function chooseReading(
  active: ActiveLesson,
  arg: string,
  example: string,
): Reading {
  const { books } = active.topic;
  const text =
    arg === "" ? (findStepReading(active) ?? books[0]) : books[Number(arg) - 1];
  const reading = text === undefined ? null : parseReading(text);
  if (reading === null)
    throw new Error(
      `не понимаю «${arg}». Страницы шага: /book, книги урока: /book 1…${books.length}, любая страница: /book ${example}`,
    );
  return reading;
}

const findOpenTopic = (
  program: Program,
  progress: Progress,
): Topic | undefined =>
  program.topics.find((topic) => topic.id === progress.open?.id);

function markTopic(
  topic: Topic,
  next: Topic | null,
  progress: Progress,
): string {
  if (isPassed(progress, topic)) return "✓";
  if (topic === next) return "▶";
  return "·";
}

/** `canOpen` — можно ли открыть урок темы, когда до неё дойдёт очередь. */
export function formatProgram(
  program: Program,
  progress: Progress,
  canOpen: (topic: Topic) => boolean,
): string {
  const next = findNextTopic(program, progress);
  const passed = program.topics.filter((topic) =>
    isPassed(progress, topic),
  ).length;
  const lines = program.topics.flatMap((topic, index) => {
    const isFirstInBlock = program.topics[index - 1]?.block !== topic.block;
    const draft = canOpen(topic) ? "" : " (ещё не написан)";
    const line = `  ${markTopic(topic, next, progress)} ${index + 1}. ${topic.title}${draft}`;
    return isFirstInBlock ? [topic.block, line] : [line];
  });
  return [
    `${program.title}: сдано ${passed} из ${program.topics.length}`,
    ...lines,
  ].join("\n");
}

/** Начало урока. Когда ученик возвращается к начатому, вступление он уже читал. */
const introduceLesson = (
  { program, topic, lesson }: ActiveLesson,
  resumed: boolean,
): string =>
  [
    `**Урок ${findNumber(program, topic)}. ${topic.title}**`,
    lesson.goal,
    ...(resumed ? [] : [lesson.context]),
    `Весь материал темы: ${topic.books.map((book, index) => `${book} (\`/book ${index + 1}\`)`).join("; ")}. Читать всё сразу не нужно: пойдём по частям.`,
  ].join("\n\n");
