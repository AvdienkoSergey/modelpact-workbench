/**
 * `wb doctor --models`: годятся ли модели, которые выбраны для чата и для проверки ответов.
 *
 * Зачем: doctor видит только «модель скачана». Здесь — замеры на этом компьютере и эталонные
 * задания предмета: скорость, длинный разговор, калькуляторы, знания, умение найти ошибку.
 *
 * Как: замеры по очереди (Ollama отвечает на один запрос за раз), каждая строка печатается, как
 * только готова. Итог сохраняется в data/model-check.json вместе с версией модели.
 */
import { checkAnswer } from "../chat/check.js";
import { isSerious, reviewWithModel } from "../chat/review.js";
import { config } from "../config.js";
import type { Subject } from "../subject.js";
import type { ModelCheckSet } from "./cases.js";
import { overallMark, type CheckLine } from "./judge.js";
import { describeError } from "../errors.js";
import {
  checkKnowledge,
  checkNeedle,
  checkReviewer,
  checkSpeed,
  checkTools,
  findDigest,
  judgeCapabilities,
  readDigests,
  readModelInfo,
  type ModelInfo,
  type Target,
} from "./probe.js";
import type { ModelReport, SavedChecks } from "./saved.js";

export type { CheckLine, Mark } from "./judge.js";
export { describeMark, THRESHOLDS } from "./judge.js";
export {
  judgeFreshness,
  readSavedChecks,
  saveChecks,
  type Freshness,
  type ModelReport,
  type SavedChecks,
} from "./saved.js";
export type { ModelCheckSet } from "./cases.js";

export interface CheckEvents {
  /** Модель и роль, проверка которой начинается. */
  readonly onModel: (
    role: "main" | "check",
    model: string,
    remote: boolean,
  ) => void;
  /** Замер начался: показать, что ждём. */
  readonly onStep: (name: string) => void;
  readonly onLine: (line: CheckLine) => void;
}

const makeTarget = (model: string): Target => ({
  host: config.host,
  model,
  contextWindow: config.contextWindow,
  temperature: config.temperature,
});

/** Описание модели из Ollama или почему его нет. */
type InfoRead =
  | { readonly kind: "read"; readonly info: ModelInfo }
  | { readonly kind: "unreadable"; readonly reason: string };

async function readInfo(model: string): Promise<InfoRead> {
  try {
    const info = await readModelInfo(config.host, model);
    return { kind: "read", info };
  } catch (error) {
    return { kind: "unreadable", reason: describeError(error) };
  }
}

const isRemote = (read: InfoRead): boolean =>
  read.kind === "read" && read.info.remote;

/** Собирает строки и сразу отдаёт каждую в `onLine`. */
function collector(events: CheckEvents): {
  readonly lines: CheckLine[];
  readonly add: (line: CheckLine | null) => void;
} {
  const lines: CheckLine[] = [];
  return {
    lines,
    add: (line) => {
      if (line === null) return;
      lines.push(line);
      events.onLine(line);
    },
  };
}

async function checkMain(
  model: string,
  info: ModelInfo,
  set: ModelCheckSet | undefined,
  events: CheckEvents,
): Promise<CheckLine[]> {
  const { lines, add } = collector(events);
  const t = makeTarget(model);
  judgeCapabilities(info, config.contextWindow, true).forEach(add);
  events.onStep("скорость");
  add(await checkSpeed(t));
  if (info.remote)
    add({
      name: "длинный разговор",
      mark: "skip",
      text: "облачная модель: окно и память этого компьютера ни при чём",
    });
  else {
    events.onStep(
      `длинный разговор (${Math.round(config.contextWindow * 0.75)} токенов, до пары минут)`,
    );
    const needle = await checkNeedle(t);
    add(needle.line);
    add(needle.reading);
  }
  if (set === undefined) return lines;
  events.onStep(`калькуляторы (${set.toolTasks.length} задачи)`);
  add(await checkTools(t, set.tools(), set.toolTasks));
  events.onStep(`эталонные вопросы (${set.questions.length})`);
  add(await checkKnowledge(t, set.questions));
  return lines;
}

async function checkReviewerModel(
  model: string,
  isMain: boolean,
  subject: Subject,
  events: CheckEvents,
): Promise<CheckLine[]> {
  const { lines, add } = collector(events);
  if (!isMain) {
    events.onStep("скорость");
    add(await checkSpeed(makeTarget(model)));
  }
  const set = subject.modelCheck;
  if (set === undefined || set.reviewerCases.length === 0) return lines;
  events.onStep(
    `разбор ${set.reviewerCases.length} ответов с известными ошибками`,
  );
  add(
    await checkReviewer(async (testCase) => {
      const review = await reviewWithModel(
        model,
        testCase.facts,
        checkAnswer(testCase.facts, subject.quantities),
        subject.reviewer,
      );
      return review.issues.some(isSerious);
    }, set.reviewerCases),
  );
  return lines;
}

const buildReport = (
  model: string,
  digest: string | null,
  lines: readonly CheckLine[],
): ModelReport => ({
  model,
  digest,
  checkedAt: new Date().toISOString(),
  mark: overallMark(lines),
  lines,
});

/** Основная модель: если Ollama её не описала, дальше мерить нечего. */
async function checkMainRole(
  model: string,
  read: InfoRead,
  set: ModelCheckSet | undefined,
  events: CheckEvents,
): Promise<CheckLine[]> {
  if (read.kind === "read") return checkMain(model, read.info, set, events);
  const line: CheckLine = {
    name: "модель",
    mark: "fail",
    text: `Ollama не описала модель: ${read.reason}`,
  };
  events.onLine(line);
  return [line];
}

/** Проверяет основную модель и, если автопроверка ответов включена, проверяющую. */
export async function checkModels(
  subject: Subject,
  events: CheckEvents,
): Promise<SavedChecks> {
  const digests = await readDigests(config.host).catch(
    () => new Map<string, string>(),
  );

  const main = config.models.main;
  const mainRead = await readInfo(main);
  events.onModel("main", main, isRemote(mainRead));
  const mainLines = await checkMainRole(
    main,
    mainRead,
    subject.modelCheck,
    events,
  );
  const saved = {
    main: buildReport(main, findDigest(digests, main), mainLines),
  };
  if (!config.answerReview.enabled) return saved;

  const checker = config.models.check;
  const isMain = checker === main;
  const checkerRead = isMain ? mainRead : await readInfo(checker);
  events.onModel("check", checker, isRemote(checkerRead));
  const checkLines = await checkReviewerModel(checker, isMain, subject, events);
  return {
    ...saved,
    check: buildReport(checker, findDigest(digests, checker), checkLines),
  };
}
