/**
 * Урок с опытами на пробу: программа выполняет всё, что написал автор, до того, как урок увидит ученик.
 *
 * Зачем: Claude пишет запрос и его проверку, не выполняя их. Сломанный опыт или проверка, которую
 * нельзя пройти, остановили бы ученика посреди урока.
 *
 * Как: урок проходится по порядку, как его пройдёт ученик. Проверка задания обязана не засчитать его до
 * решения и засчитать после. Второй раз урок проходит ученик, который решает неверно: его решения проверка
 * обязана отклонить. К предмету не привязано: что значит «выполнить», знает CourseLab.
 */
import { describeError } from "../errors.js";
import type { CourseLab } from "./course.js";
import type { Lesson } from "./lesson.js";
import type { Experiment, LessonStep, Pitfall } from "./lesson-text.js";
import type { TaskCheck } from "./task-check.js";

/** Что предмету нужно добавить, чтобы его уроки с опытами писал Claude. */
export interface LabAuthoring {
  /** Как в предмете пишут подготовку, опыты и проверки. Читает Claude. */
  readonly rules: string;
  /** Файл в папке урока, из которого `prepare` готовит опыты: «setup.sql». */
  readonly setupFile: string;
  /** Бросает с подсказкой человеку, если опыты сейчас не поставить: например, сервер выключен. */
  readonly mustBeReady: () => Promise<void>;
  /** Выполняет решение, как это сделал бы ученик: изменения остаются. Бросает, если решение не работает. */
  readonly runSolution: (code: string) => Promise<string>;
}

export type AuthoringLab = CourseLab & { readonly authoring: LabAuthoring };

/** Что вышло на пробе. */
export interface LessonTrial {
  /** Что в уроке не работает; пусто — всё сошлось. */
  readonly problems: readonly string[];
  /** Настоящие результаты: с ними рецензент сверит объяснения и числа. */
  readonly outputs: readonly string[];
}

/** Задание с решением: практика шага или лабораторная. */
interface SolvedTask {
  readonly check: TaskCheck;
  readonly solution: string | null;
  readonly wrong: string | null;
}

/** Одна проба; `where` — место в уроке, если она упадёт. */
interface NamedTrial {
  readonly where: string;
  readonly run: () => Promise<LessonTrial>;
}

const NOTHING_FOUND: LessonTrial = { problems: [], outputs: [] };

const joinTrials = (trials: readonly LessonTrial[]): LessonTrial => ({
  problems: trials.flatMap(({ problems }) => problems),
  outputs: trials.flatMap(({ outputs }) => outputs),
});

const makeProblem = (problem: string): LessonTrial => ({
  problems: [problem],
  outputs: [],
});

const MAX_OUTPUT_CHARS = 1_500;

const formatOutput = (where: string, code: string, output: string): string =>
  `${where}\n${code}\nРезультат:\n${output.slice(0, MAX_OUTPUT_CHARS)}`;

const collapseSpaces = (text: string): string => text.replace(/\s+/g, " ");

async function tryExperiment(
  lab: CourseLab,
  experiment: Experiment,
  where: string,
): Promise<LessonTrial> {
  const { code, expectedError } = experiment;
  const { errorCode, text } = await lab.runExperiment(experiment);
  const outputs = [formatOutput(`${where}, опыт`, code, text)];
  if (errorCode === expectedError) return { problems: [], outputs };
  const expected =
    expectedError === null ? "без ошибки" : `ошибка ${expectedError}`;
  return {
    problems: [
      `${where}: опыт должен закончиться иначе (${expected}), а вышло: ${text}\n${code}`,
    ],
    outputs,
  };
}

async function tryPitfall(
  lab: CourseLab,
  { belief, proof }: Pitfall,
  where: string,
): Promise<LessonTrial> {
  if (proof === null) return NOTHING_FOUND;
  if (lab.runTrial === null)
    return makeProblem(`${where}: опыты в подводных камнях не выполняются`);
  const output = await lab.runTrial(proof.query);
  const outputs = [formatOutput(`${where}, «${belief}»`, proof.query, output)];
  const isProven = collapseSpaces(output).includes(collapseSpaces(proof.shows));
  if (isProven) return { problems: [], outputs };
  return {
    problems: [
      `${where}, «${belief}»: в результате опыта нет «${proof.shows}», а есть: ${output.slice(0, MAX_OUTPUT_CHARS)}`,
    ],
    outputs,
  };
}

/** До решения задание не должно быть зачтено. */
async function tryUnsolved(
  lab: CourseLab,
  { check }: SolvedTask,
  where: string,
): Promise<LessonTrial> {
  if (check.kind !== "program") return NOTHING_FOUND;
  const verdict = await lab.runCheck(check.code, "");
  return verdict.kind === "done"
    ? makeProblem(`${where}: проверка засчитывает задание ещё до решения`)
    : NOTHING_FOUND;
}

async function trySolution(
  lab: AuthoringLab,
  { check, solution }: SolvedTask,
  where: string,
): Promise<LessonTrial> {
  if (solution === null)
    return check.kind === "program"
      ? makeProblem(`${where}: к проверке программой нужно решение`)
      : NOTHING_FOUND;
  const output = await lab.authoring.runSolution(solution);
  const outputs = [formatOutput(`${where}, решение`, solution, output)];
  if (check.kind !== "program") return { problems: [], outputs };
  const verdict = await lab.runCheck(check.code, solution);
  if (verdict.kind === "done") return { problems: [], outputs };
  const reason = verdict.reason === null ? "" : `: ${verdict.reason}`;
  return {
    problems: [`${where}: с решением проверка задание не засчитывает${reason}`],
    outputs,
  };
}

/** Неверное решение не засчитывается, даже если выполнилось без ошибки. */
async function tryWrong(
  lab: AuthoringLab,
  { check, wrong }: SolvedTask,
  where: string,
): Promise<LessonTrial> {
  if (check.kind !== "program" || wrong === null) return NOTHING_FOUND;
  await lab.authoring.runSolution(wrong).catch(() => undefined);
  const verdict = await lab.runCheck(check.code, wrong);
  return verdict.kind === "done"
    ? makeProblem(`${where}: проверка засчитывает неверное решение:\n${wrong}`)
    : NOTHING_FOUND;
}

/** Всё, что в уроке можно выполнить, в том порядке, в каком это встретит ученик. */
const listTrials = (
  lab: AuthoringLab,
  { steps, test }: Lesson,
): readonly NamedTrial[] => {
  const tasks = test.tasks.map((task, index) => ({
    task,
    where: `задание ${index + 1}`,
  }));
  return [
    ...steps.flatMap((step, index) =>
      listStepTrials(lab, step, `шаг ${index + 1}`),
    ),
    ...tasks.map(({ task, where }) => ({
      where,
      run: () => tryUnsolved(lab, task, where),
    })),
    ...tasks.map(({ task, where }) => ({
      where,
      run: () => trySolution(lab, task, where),
    })),
  ];
};

function listStepTrials(
  lab: AuthoringLab,
  { parts, pitfalls, practice }: LessonStep,
  where: string,
): readonly NamedTrial[] {
  const experiments = parts.filter((part) => part.kind === "experiment");
  const inPractice = `${where}, практика`;
  return [
    ...experiments.map((experiment) => ({
      where,
      run: () => tryExperiment(lab, experiment, where),
    })),
    ...pitfalls.map((pitfall) => ({
      where,
      run: () => tryPitfall(lab, pitfall, where),
    })),
    { where: inPractice, run: () => tryUnsolved(lab, practice, inPractice) },
    { where: inPractice, run: () => trySolution(lab, practice, inPractice) },
  ];
}

/** Ошибка кода урока — замечание автору, а не сбой. */
const runTrial = ({ where, run }: NamedTrial): Promise<LessonTrial> =>
  run().catch((error: unknown) =>
    makeProblem(`${where}: ${describeError(error)}`),
  );

/** Те же опыты, но задания решены неверно. Чужие ошибки здесь не в счёт: опыт мог споткнуться о неверное решение. */
async function tryMistakes(
  lab: AuthoringLab,
  { steps, test }: Lesson,
  signal: AbortSignal | null,
): Promise<readonly LessonTrial[]> {
  const tryTask = (task: SolvedTask, where: string): Promise<LessonTrial> =>
    runTrial({ where, run: () => tryWrong(lab, task, where) });

  const trials: LessonTrial[] = [];
  for (const [index, { parts, practice }] of steps.entries()) {
    signal?.throwIfAborted();
    for (const part of parts)
      if (part.kind === "experiment")
        await lab.runExperiment(part).catch(() => undefined);
    trials.push(await tryTask(practice, `шаг ${index + 1}, практика`));
  }
  for (const [index, task] of test.tasks.entries())
    trials.push(await tryTask(task, `задание ${index + 1}`));
  return trials;
}

const hasMistakes = ({ steps, test }: Lesson): boolean =>
  [...steps.map(({ practice }) => practice), ...test.tasks].some(
    ({ wrong }) => wrong !== null,
  );

async function runAll(
  trials: readonly NamedTrial[],
  signal: AbortSignal | null,
): Promise<readonly LessonTrial[]> {
  const results: LessonTrial[] = [];
  for (const trial of trials) {
    signal?.throwIfAborted();
    results.push(await runTrial(trial));
  }
  return results;
}

/** Готовит урок с чистого листа и проходит его целиком. Данные прошлого урока при этом заменяются. */
export async function tryLesson(
  lab: AuthoringLab,
  lesson: Lesson,
  signal: AbortSignal | null,
): Promise<LessonTrial> {
  const { setupFile, mustBeReady } = lab.authoring;
  const prepared = await runTrial({
    where: setupFile,
    run: async () => {
      await lab.prepare(lesson);
      return NOTHING_FOUND;
    },
  });
  // Без подготовки каждый опыт дал бы ту же ошибку ещё раз.
  const isPrepared = prepared.problems.length === 0;
  const right = isPrepared ? await runAll(listTrials(lab, lesson), signal) : [];
  const mistakes: LessonTrial[] = [];
  if (isPrepared && hasMistakes(lesson)) {
    await lab.prepare(lesson);
    mistakes.push(...(await tryMistakes(lab, lesson, signal)));
  }
  const trial = joinTrials([prepared, ...right, ...mistakes]);
  // Сервер мог выключиться посреди пробы: это не ошибка урока, и платить за его правку незачем.
  if (trial.problems.length > 0) await mustBeReady();
  return trial;
}
