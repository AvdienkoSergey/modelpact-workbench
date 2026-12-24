/**
 * Цикл чата: вопрос → ответ модели → снимок для боковой панели.
 *
 * Зачем: это цикл, с которым говорит человек. Он связывает все части хода: сессию модели
 * (workbench.ts), проверки ответа (check.ts, review.ts, auto-review.ts), экран и боковую панель.
 *
 * Как: полная проверка ответа — по /review или автоматически по правилам quality.ts. Слэш-команды —
 * в commands/chat.ts, вывод — в screen.ts, ввод — в input-reader.ts.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import { createChatCommands, type ChatContext } from "../commands/chat.js";
import { cloudSettings, config, HOME } from "../config.js";
import { out, paint, preview } from "../console.js";
import * as diagrams from "../diagrams/index.js";
import { describeError } from "../errors.js";
import { indexFile, indexProjectReadme, pruneMissing } from "../kb/ingest.js";
import { cite } from "../kb/search.js";
import type { KnowledgeStore } from "../kb/store.js";
import {
  appendToNote,
  createNote,
  listNotes,
  type Remark,
  titleFromFirstQuestion,
} from "../notes.js";
import { readOllamaHealth } from "../ollama.js";
import { shouldSuggestGhostty } from "../platform/ghostty.js";
import {
  detectOs,
  detectTerminal,
  findProgram,
  isInsideTmux,
} from "../platform/system.js";
import { findGhostty } from "../ghostty.js";
import { runCommand as runProgram } from "../platform/command.js";
import { opensByItself } from "../platform/split.js";
import {
  closeOutdatedPanel,
  detectSplitMethod,
  openSplit,
  panelRunning,
} from "../side.js";
import { isCalculated } from "../tools/calculate.js";
import { loadCurrentProject } from "../tools/workspace.js";
import { MarkdownStream } from "../ui/markdown.js";
import {
  accent,
  attachmentLine,
  bad,
  buildSnapshot,
  columnsOf,
  good,
  isTerminal,
  muted,
  plural,
  statusLine,
  strong,
  terminal,
  warn,
  writeSnapshot,
  type ChatFacts,
  type Line,
  type Session,
  type Snapshot,
} from "../ui/index.js";
import { findPaths, loadAttachment } from "./attachments.js";
import {
  findBookBackedClaims,
  buildUnsourcedNote,
  checkAnswer,
  isNumberFinding,
  judgeRecompute,
  judgeRefutedFix,
  quantities,
  type Finding,
  type NumberFinding,
  type QuantityRules,
  type RecomputeVerdict,
} from "./check.js";
import { createCloud, describeLink } from "../cloud.js";
import {
  describeBookClaims,
  isMisplaced,
  makeAskFound,
  makeSearchPages,
  settleBookClaims,
} from "./book-claims.js";
import {
  buildClaims,
  describeEscalation,
  escalateClaims,
  buildFixRequest,
  makeAskLayer,
  refutedRaws,
  type AskLayer,
  type ClaimOutcome,
} from "./layers.js";
import { describeFormulaIssue, type FormulaReview } from "./formulas.js";
import {
  buildSolutionFixRequest,
  checkSolution,
  chooseStrictness,
  describeFix,
  describeVerdict,
  findSolutionProblem,
  judgeSolutionFix,
  listWrongConclusions,
  listSolutionRuns,
  reviewFixedFormulas,
  type SolutionProblem,
  type SolutionVerdict,
} from "./solution.js";
import {
  findReviewReasons,
  formatCorrection,
  saveVerdict,
  verdictRecord,
} from "./auto-review.js";
import { findUnbackedFileClaim } from "./claims.js";
import { makeCiteFixer } from "../cite-fixer.js";
import {
  describeCiteFix,
  findFragmentPages,
  replaceFragmentNumbers,
} from "../citation-check.js";
import { createLeakFilter } from "./leaks.js";
import {
  isSerious,
  reviewAnswer,
  reviewInCloud,
  type Checker,
  type Issue,
  type Review,
} from "./review.js";
import {
  DEFAULT_REVIEW_WORDS,
  loadQuality,
  QUALITY_FILE,
  withReviewWords,
} from "../quality/config.js";
import { guessCommand, resultLine } from "./hints.js";
import { createKeyboardInput } from "./keys.js";
import { createChatScreen, isYesAnswer } from "./screen.js";
import { describeStartupProblems } from "./startup.js";
import { createRewarmer, planWarmUp, runWarmUp } from "./warmup.js";
import {
  thinkingReason,
  Workbench,
  type AnsweredTurn,
  type RemarkPlace,
} from "./workbench.js";
import type { Conversation } from "./conversation.js";
import { BackgroundJobs } from "./jobs.js";
import { requests, withLayer } from "../requests.js";
import { publishQueue } from "../ui/requests.js";
import { attachCourse } from "../course/attach.js";
import type { Subject } from "../subject.js";

/** Строка человека — команда, а не вопрос: `/имя`, но не `//` и не абсолютный путь к файлу. */
function isSlashCommand(text: string): boolean {
  const looksLikePath =
    /^\/(Users|Volumes|private|tmp|var|home|mnt|media|opt|srv|root)\//.test(
      text,
    );
  return text.startsWith("/") && !text.startsWith("//") && !looksLikePath;
}

/** Одно замечание проверки моделью в одну строку: «утверждение — проблема → как верно». */
function formatIssue(issue: Issue): string {
  const repeatsClaim =
    issue.problem.startsWith(issue.claim) || issue.claim.trim() === "";
  const what = repeatsClaim
    ? issue.problem
    : `${issue.claim} — ${issue.problem}`;
  const fix = issue.correct.trim() === "" ? "" : ` → ${issue.correct}`;
  return `${issue.severity === "danger" ? "⚠" : "•"} ${what}${fix}`;
}

/** Кто проверял, для строки итога: «☁ sonnet · $0.030» или имя локальной модели. */
function describeChecker(checker: Checker): string {
  if (checker.kind !== "cloud") return checker.model;
  return checker.costUsd > 0
    ? `☁ ${checker.side} · $${checker.costUsd.toFixed(3)}`
    : `☁ ${checker.side}`;
}

/** Исправленное решение и что показала сверка его формул. */
interface FixedSolution {
  readonly turn: AnsweredTurn;
  readonly formulas: FormulaReview | null;
}

/** Ход для проверки после пересчёта: вопрос и фрагменты — из первого хода, калькуляторы — из обоих. */
function mergeRecomputedTurn(
  first: AnsweredTurn,
  second: AnsweredTurn,
): AnsweredTurn {
  const tools = [...first.tools, ...second.tools];
  return {
    ...second,
    question: first.question,
    signals: first.signals,
    tools,
    fragments: first.fragments,
    attachments: first.attachments,
    context: first.context,
    rules: first.rules,
  };
}

/** Вернул ли калькулятор этого хода число: calculate может дать его и без единицы. */
const hasCalculation = (turn: AnsweredTurn, rules: QuantityRules): boolean =>
  turn.tools.some(
    (t) => isCalculated(t) || quantities(t.result, rules).length > 0,
  );

/** Почему пересчитанный ответ не оставлен — для экрана. */
function describeRejection(
  verdict: Exclude<RecomputeVerdict, { readonly kind: "keep" }>,
): string {
  if (verdict.kind === "no-calculator") return "модель не вызвала калькулятор";
  if (verdict.kind === "answer-missing")
    return `в нём нет верного ответа (${verdict.expected})`;
  if (verdict.kind === "formula-wrong") return verdict.problem;
  return `сомнительных чисел было ${verdict.before}, осталось ${verdict.after}`;
}

const toFixRemark = (text: string): Remark => ({ kind: "fix", text });

const findingText = (f: Finding): string =>
  `${f.level === "danger" ? "⚠" : "!"} ${f.text}`;

async function readProjectReadme(project: string | null): Promise<string> {
  if (project === null) return "";
  return readFile(
    resolve(config.paths.projects, project, "README.md"),
    "utf8",
  ).catch(() => "");
}

/** Каждая автопроверка: вопрос, ответ, причины, вердикт — база, по которой подстраивать quality.ts. */
/** Сколько ссылок ответа проверять по /review: каждая — один-четыре запроса к модели. */
const MAX_ANSWER_CITES = 6;
const VERDICTS_FILE = resolve(config.paths.data, "reviews.jsonl");

const isQuitCommand = (text: string): boolean =>
  text === "/quit" || text === "/exit" || text === "/q";

/** Поток ответа модели: размеченный Markdown или как есть при WB_MARKDOWN=off. */
interface AnswerStream {
  readonly push: (delta: string) => void;
  readonly end: () => void;
}

export async function chat(
  store: KnowledgeStore,
  renderer: diagrams.MermaidCliRenderer,
  diagramsDir: string,
  baseSubject: Subject,
  firstQuestion?: string,
): Promise<void> {
  const course = attachCourse(baseSubject, store);
  const { subject } = course;
  const tty = isTerminal(process.stdin);
  // В терминале Shift+Enter и вставка из буфера переносят строку: клавиши идут через декодер.
  const keyboard = tty
    ? createKeyboardInput(process.stdin, process.stdout)
    : null;
  const input = keyboard?.input ?? process.stdin;
  const rl = createInterface({
    input,
    output: process.stdout,
    terminal: tty,
  });
  rl.on("close", () => keyboard?.restore());
  const screen = createChatScreen(rl, input, tty);
  const { ask, line, write } = screen;
  const imageSupport = diagrams.detectImageSupport();
  const os = detectOs();

  /** Картинка инструмента или команды предмета (график симуляции): в терминале или путём к файлу. */
  const showImage = async (
    png: string,
    caption: readonly string[],
  ): Promise<void> => {
    if (imageSupport.kind === "supported")
      write(
        await diagrams.readImageForTerminal(
          png as diagrams.PngPath,
          columnsOf(process.stdout, 80),
          "full",
        ),
      );
    else line(muted(`▣ картинка: ${png}`));
    for (const text of caption) line(text);
  };
  const subjectCommands = subject.commands?.({
    currentProject: () => bench.project,
    note: (text) => line(muted(text)),
    warn: (text) => line(warn(`! ${text}`)),
    success: (text) => line(good(`✓ ${text}`)),
    showImage,
    openFile: async (path) => {
      await runProgram(diagrams.planOpenFile(os, path));
    },
    // Записывает курс: он подставляет своё, когда отдаёт контекст командам предмета.
    recordRun: () => Promise.resolve(null),
  });

  // Без поля words в quality.ts проверку запускают слова ядра и слова предмета.
  const qualityDefaults = withReviewWords([
    ...(subject.reviewWords ?? []),
    ...DEFAULT_REVIEW_WORDS,
  ]);
  /** Фоновые задачи к ответам: результат ложится к своему ответу, даже если разговор сменился. */
  const jobs = new BackgroundJobs();
  /** Разговор сменился: задачи к ответам, которые не сохранены ни в один конспект, больше некуда доставить. */
  const abandonUnsavedJobs = (ended: Conversation): void => {
    const abandoned = jobs.abandonUnsaved(ended);
    if (abandoned > 0)
      line(
        muted(
          "☁ фоновая проверка отменена: её ответ не сохранён в конспект, класть её некуда",
        ),
      );
  };
  const bench = new Workbench(
    store,
    {
      confirm: async (question) => {
        line(warn(`? ${question} [y/N]`));
        const answer = await ask(muted("  › "));
        return isYesAnswer(answer);
      },
      onCall: (name, args) => line(muted(`  ⚙ ${name}(${preview(args)})`)),
      onResult: (name, ok, text) =>
        line(
          muted("  "),
          ok ? good("✓") : bad("✗"),
          muted(` ${preview(resultLine(text), 90)}`),
        ),
      warn: (text) => line(warn(`! ${text}`)),
      showImage,
      endConversation: abandonUnsavedJobs,
    },
    subject,
  );

  let busy: AbortController | null = null;
  /** Ссылки ответа на книги сверяются с библиотекой по /review. */
  const citeFixer = makeCiteFixer({
    store,
    askOnce: (prompt) => withLayer("ссылки", () => bench.askOnce(prompt)),
    minScore: config.rag.minScore,
    report: {
      progress: (text) => line(muted(text)),
      warn: (text) => line(warn(text)),
    },
  });
  /** Облачные модели для проверки; null при WB_CLOUD=off — тогда ничего не уходит с этого компьютера. */
  const cloud = config.cloud.enabled ? createCloud(cloudSettings()) : null;
  /** Схемы этого чата: /diagram <номер>. Значение заменяется после каждого хода. */
  let diagramSession = diagrams.createDiagramSession();
  const diagramDeps: diagrams.DiagramDeps = {
    render: renderer.render,
    askModelOnce: (prompt) => withLayer("схема", () => bench.askOnce(prompt)),
    readLastAnswer: () => bench.readLastAnswer(),
    rewriteLastAnswer: (content) => bench.rewriteLastAnswer(content),
    screen: {
      note: (text) => line(muted(text)),
      warn: (text) => line(warn(`! ${text}`)),
      success: (text) => line(good(`✓ ${text}`)),
      raw: (text) => write(text),
      eraseLastLine: () => void process.stdout.write(terminal.eraseLineAbove),
      columns: () => columnsOf(process.stdout, 80),
    },
    imageSupport,
    openInBrowser: diagrams.makeBrowserOpener(diagramsDir),
    maxRepairAttempts: 2,
  };
  rl.on("SIGINT", () => {
    if (busy !== null) {
      busy.abort();
      line("\n", warn("(прервано)"));
    } else {
      screen.discardInput();
      screen.aside(muted("(выход — /quit или Ctrl+D)"));
    }
  });

  // Удалённые и переименованные руками конспекты уходят из индекса, иначе /search notes находит ходы из пустоты.
  const pruned = pruneMissing(store, existsSync);
  out(
    strong(subject.title),
    " ",
    muted(
      `· ${config.models.main} · в библиотеке файлов: ${store.stats().docs} · /help — команды`,
    ),
  );
  if (pruned.length > 0)
    line(muted(`из индекса убраны удалённые файлы: ${pruned.join(", ")}`));
  if (
    config.ghosttyHint &&
    tty &&
    firstQuestion === undefined &&
    shouldSuggestGhostty(detectTerminal(), isInsideTmux(), findGhostty())
  )
    line(
      muted(
        "Ghostty установлен: /ghostty откроет мастерскую в нём — с картинками и боковой панелью (WB_GHOSTTY_HINT=off — не напоминать)",
      ),
    );
  const health = await readOllamaHealth();
  const remembered = await loadCurrentProject();
  const problem =
    remembered === null
      ? await bench.start()
      : await bench.setProject(remembered);
  const startupProblems = describeStartupProblems({
    os,
    host: config.host,
    health,
    ollamaInstalled: findProgram("ollama", os) !== null,
    sessionProblem: problem,
  });
  if (startupProblems.length > 0) screen.show(startupProblems);

  /** Всё, что мы знаем о чате сейчас, одним снимком: из него рисуются и строка состояния, и боковая панель. */
  const snapshot = async (
    session: Session = { kind: "open", answering: screen.isAnswering() },
  ): Promise<Snapshot> => {
    const notes = await listNotes(bench.project);
    const readme = await readProjectReadme(bench.project);
    const { all, active } = bench.skills();
    const facts: ChatFacts = {
      session,
      model: config.models.main,
      project: bench.project,
      readme,
      notes,
      linkedNote: bench.note?.path ?? null,
      unsaved: bench.note === null ? 0 : bench.unsavedTurns(),
      skills: all,
      activeSkills: active,
      usage: bench.usage(),
      attachments: bench.pendingCount(),
      autoSearch: bench.sourcesOn,
      think: bench.thinkMode,
    };
    return buildSnapshot(facts);
  };
  /** Снимок для боковой панели (wb side). Ошибка записи не останавливает чат: панель покажет прошлый. */
  const publish = async (session?: Session): Promise<void> => {
    await snapshot(session)
      .then(writeSnapshot)
      .catch(() => undefined);
  };

  /** Путь конспекта для экрана: от папки мастерской. */
  const showPath = (path: string): string => path.slice(HOME.length + 1);

  const saveUnsaved = async (): Promise<void> => {
    if (bench.note === null) return;
    const { messages, times } = bench.unsaved();
    const path = bench.note.path;
    const problems: diagrams.NoteProblem[] = [];
    const added = await appendToNote(
      path,
      messages,
      times,
      async (text, n, role) => {
        if (role !== "assistant") return text;
        const done = await diagrams.addImageLinks(
          text,
          { kind: "turn", n },
          path,
          renderer.render,
        );
        problems.push(...done.problems);
        return done.text;
      },
    );
    bench.markSaved(path, added?.turns ?? []);
    for (const problem of problems)
      line(
        warn(`! ${diagrams.describeNoteProblem(problem)}`),
        muted(" — текст схемы в конспекте сохранён"),
      );
    await indexFile(store, path).catch(() => "skipped");
    await indexProjectReadme(store, bench.project);
    const where = showPath(path);
    if (added === null) {
      line(muted(`нового для сохранения нет (${where})`));
      return;
    }
    const turns =
      added.from === added.to
        ? String(added.from)
        : `${added.from}–${added.to}`;
    line(good(`✓ ${where}: дописаны ходы ${turns}`));
  };
  /**
   * Замечания к ответу — туда, где ответ живёт сейчас: в память разговора или в файл конспекта.
   * Если места нет, говорим об этом, а не теряем молча.
   */
  const keepRemarks = async (
    facts: AnsweredTurn,
    remarks: readonly Remark[],
  ): Promise<RemarkPlace> => {
    const place = await bench.remark(facts, remarks);
    if (place.kind === "note")
      await indexFile(store, place.path).catch(() => "skipped");
    if (place.kind === "lost")
      line(muted(`замечания проверки не записаны: ${place.reason}`));
    return place;
  };

  const hasUnsaved = (): boolean =>
    bench.note !== null && bench.unsaved().messages.length > 0;
  const saveIfUnsaved = async (): Promise<void> => {
    if (hasUnsaved()) await saveUnsaved();
  };
  /**
   * Перед тем как разговор сменится (/new, /project, /open, выход): с конспектом новые ходы
   * дописываются, без него — вопрос «сохранить?». Enter и конец ввода — да: потерять дороже, чем лишний файл.
   */
  const keepUnsaved = async (): Promise<void> => {
    const turns = bench.unsavedTurns();
    if (turns === 0) return;
    if (bench.note !== null) return saveUnsaved();
    const reply = await ask(
      warn(
        `разговор не сохранён (${plural(turns, ["ход", "хода", "ходов"])}) — сохранить в конспект? [Y/n] `,
      ),
    );
    if (/^(n|no|н|нет)$/i.test((reply ?? "").trim())) {
      line(muted("не сохранено"));
      return;
    }
    const title =
      titleFromFirstQuestion(bench.unsaved().messages) || "Разговор";
    bench.linkNote(await createNote(bench.project, title));
    await saveUnsaved();
  };

  /** Ответ на экране: просочившиеся метки Gemma убираются до того, как их увидит Markdown. */
  const startAnswer = (hideMermaid: boolean): AnswerStream => {
    if (process.env.WB_MARKDOWN === "off") {
      return createLeakFilter(write);
    }
    const markdown = new MarkdownStream(write, {
      color: paint.color,
      width: columnsOf(process.stdout, 80),
      hideMermaid,
    });
    const filter = createLeakFilter((text) => markdown.push(text));
    return {
      push: filter.push,
      end: () => {
        filter.end();
        markdown.end();
      },
    };
  };

  const status = async (): Promise<void> => {
    const current = await snapshot();
    screen.show(statusLine(current));
  };

  const attach = async (paths: readonly string[]): Promise<void> => {
    for (const path of paths) {
      try {
        const attachment = await loadAttachment(path);
        bench.attach(attachment);
        line(attachmentLine(attachment));
      } catch (error) {
        line(bad(`  ✗ ${describeError(error)}`));
      }
    }
  };

  const unsourcedOf = (facts: AnsweredTurn): readonly NumberFinding[] =>
    checkAnswer(facts, subject.quantities).filter(isNumberFinding);

  /** Облачные слои идут через бюджет проверки; при WB_CLOUD=off спрашиваются только локальные. */
  const layersCloud =
    cloud ?? createCloud({ ...cloudSettings(), enabled: false });
  const askLayerFor = (signal: AbortSignal): AskLayer =>
    makeAskLayer({
      chatModel: config.models.main,
      askChat: (prompt, schema) => bench.askOnce(prompt, schema),
      cloud: layersCloud,
      signal,
    });

  /**
   * Числа со ссылкой на книгу: говорит ли фрагмент то же самое (chat/book-claims.ts). Если фрагмент
   * о другом — модель исправляет ответ по найденной странице, и исправленный ответ заменяет прежний.
   * Идёт до слоёв: число, которое не подтвердилось нигде, слои потом увидят как число без источника.
   */
  const settleBookNumbers = async (signal: AbortSignal): Promise<void> => {
    const facts = bench.lastFacts();
    if (facts === null) return;
    const claims = findBookBackedClaims(facts, subject.quantities);
    if (claims.length === 0) return;
    const { quality } = await loadQuality(QUALITY_FILE, qualityDefaults);
    if (quality.bookCheck.length === 0) return;
    const checkers = quality.bookCheck.map(describeLink).join(" → ");
    line(muted(`📖 сверяю числа со ссылкой по фрагментам (${checkers})…`));
    const settlement = await settleBookClaims(
      facts,
      claims,
      {
        askFound: makeAskFound(quality.bookCheck, {
          chatModel: config.models.main,
          askChat: (prompt, schema) => bench.askOnce(prompt, schema),
          cloud: layersCloud,
          signal,
        }),
        searchPages: makeSearchPages(store, config.rag.minScore),
        askOnce: (prompt) => bench.askOnce(prompt),
        replaceAnswer: async (answer, fragments) => {
          await bench.replaceLastAnswer(answer, fragments);
        },
      },
      config.checkRetry,
    );
    if (settlement.kind === "nothing") return;
    if (settlement.kind === "unavailable") {
      line(warn("! числа со ссылкой не сверены: модель проверки не ответила"));
      return;
    }
    const summary = describeBookClaims(settlement.outcomes);
    const misplaced = settlement.outcomes.some(isMisplaced);
    line(misplaced ? warn(`⚠ ${summary}`) : muted(`ℹ ${summary}`));
    const { fix } = settlement;
    if (fix.kind === "rejected")
      line(
        warn(
          `↻ исправление не принято: ${fix.reason} — остаётся исходный ответ`,
        ),
      );
    if (fix.kind === "kept") {
      line(muted("↻ ответ исправлен по найденной странице:"));
      const answer = startAnswer(false);
      answer.push(fix.answer);
      answer.end();
      line("");
    }
    if (misplaced) await keepRemarks(facts, [{ kind: "note", text: summary }]);
  };

  /** Слои решают задачу сами (chat/solution.ts); null — считать нечего или слои выключены. */
  const solveByLayers = async (
    facts: AnsweredTurn,
    signal: AbortSignal,
  ): Promise<SolutionVerdict | null> => {
    const strictness = chooseStrictness(facts, facts.signals);
    if (strictness === "none") return null;
    const { quality } = await loadQuality(QUALITY_FILE, qualityDefaults);
    if (quality.layers.length === 0) return null;
    const route = quality.layers.map(describeLink).join(", ");
    const what =
      strictness === "strict"
        ? "расчётная задача: сверяю формулы, счёт и итог"
        : "сверяю итог расчёта";
    line(muted(`🧮 ${what} (${route})…`));
    const { verdict, skipped } = await checkSolution(
      facts,
      strictness,
      quality.layers,
      config.models.main,
      askLayerFor(signal),
    );
    for (const { layer, reason } of skipped)
      line(muted(`  ${layer} пропущен: ${reason}`));
    if (verdict.kind === "unsolved")
      line(warn("! решение не проверено: ни один слой не решил задачу"));
    return verdict;
  };

  /**
   * Задача на расчёт: код сверяет счёт в равенствах, слои — ход решения и итог. Неверное решение
   * модель один раз делает заново. Не вышло — верный ответ слоёв всё равно идёт человеку и в конспект.
   */
  const settleSolution = async (signal: AbortSignal): Promise<void> => {
    const facts = bench.lastFacts();
    if (facts === null) return;
    const verdict = await solveByLayers(facts, signal);
    if (signal.aborted) return;
    const problem = findSolutionProblem(facts, verdict);
    for (const error of problem?.errors ?? [])
      line(warn(`! ошибка в счёте: ${error}`));
    const remark = verdict === null ? null : describeVerdict(verdict);
    if (remark !== null) {
      const isFix = remark.kind === "fix";
      line(isFix ? warn(`⚠ ${remark.text}`) : muted(`ℹ ${remark.text}`));
    }

    const fixed =
      problem === null
        ? null
        : await fixSolution(facts, problem, verdict, signal);
    if (fixed !== null) {
      const wrong = listWrongConclusions(fixed.formulas);
      for (const text of wrong) line(warn(`⚠ ${text}`));
      const note: Remark = { kind: "note", text: describeFix(verdict) };
      await keepRemarks(fixed.turn, [note, ...wrong.map(toFixRemark)]);
      return;
    }
    const wrong =
      verdict?.kind === "confirmed"
        ? listWrongConclusions(verdict.formulas)
        : [];
    for (const text of wrong) line(warn(`⚠ ${text}`));
    const errors = (problem?.errors ?? []).map((error) =>
      toFixRemark(`ошибка в счёте: ${error}`),
    );
    const remarks = remark === null ? errors : [...errors, remark];
    await keepRemarks(facts, [...remarks, ...wrong.map(toFixRemark)]);
  };

  /** Сверка формул исправленного решения; null — это не расчётная задача или сверять не с чем. */
  const reviewFix = async (
    candidate: AnsweredTurn,
    verdict: SolutionVerdict | null,
    signal: AbortSignal,
  ): Promise<FormulaReview | null> => {
    const strictness = chooseStrictness(candidate, candidate.signals);
    if (strictness !== "strict") return null;
    const { quality } = await loadQuality(QUALITY_FILE, qualityDefaults);
    return reviewFixedFormulas(
      candidate.answer,
      verdict,
      quality.layers,
      askLayerFor(signal),
    );
  };

  /** Новое решение вместо неверного; null — модель не справилась, в истории остаётся исходное. */
  const fixSolution = async (
    facts: AnsweredTurn,
    problem: SolutionProblem,
    verdict: SolutionVerdict | null,
    signal: AbortSignal,
  ): Promise<FixedSolution | null> => {
    if (!config.checkRetry || signal.aborted) return null;
    line(muted("↻ прошу модель решить задачу заново…"));
    let formulas: FormulaReview | null = null;
    // Исправление остаётся, если верны итог и счёт, а у расчётной задачи — ещё и формулы.
    const judge = async (
      _second: AnsweredTurn,
      candidate: AnsweredTurn,
    ): Promise<RecomputeVerdict> => {
      const judged = judgeSolutionFix(problem, candidate);
      if (judged.kind !== "keep") return judged;
      formulas = await reviewFix(candidate, verdict, signal);
      return formulas?.kind === "different"
        ? {
            kind: "formula-wrong",
            problem: describeFormulaIssue(formulas.issues[0]),
          }
        : judged;
    };
    const request = buildSolutionFixRequest(problem);
    const merged = await askForFix(facts, request, judge, signal);
    if (merged === null) return null;
    const runs =
      problem.solution === null ? [] : listSolutionRuns(problem.solution);
    const turn = await bench.mergeFixedTurn(facts, {
      answer: merged.answer,
      tools: [...merged.tools, ...runs],
    });
    return turn === null ? null : { turn, formulas };
  };

  /**
   * Числа из общих знаний модели сверяют слои цикла уточнений (quality.ts → layers, chat/layers.ts);
   * итог — на экран и в конспект под ответом. Без слоёв числа только помечаются.
   */
  const settleUnsourced = async (signal: AbortSignal): Promise<void> => {
    const facts = bench.lastFacts();
    if (facts === null) return;
    const findings = unsourcedOf(facts);
    const note = buildUnsourcedNote(findings);
    if (note === null) return;
    const { quality } = await loadQuality(QUALITY_FILE, qualityDefaults);
    if (quality.layers.length === 0) {
      line(muted(`ℹ ${note} — /review пересчитает или сверит`));
      await keepRemarks(facts, [{ kind: "note", text: note }]);
      return;
    }

    const raws = findings.flatMap((f) =>
      f.kind === "unsourced" ? [f.raw] : [],
    );
    const claims = buildClaims(facts.answer, raws);
    const route = quality.layers.map(describeLink).join(" → ");
    line(
      muted(
        `⇡ сверяю числа без источника (${claims.map((c) => c.raw).join(", ")}): ${route}…`,
      ),
    );
    const escalation = await escalateClaims(
      claims,
      facts,
      quality.layers,
      askLayerFor(signal),
    );

    for (const skipped of escalation.skipped)
      line(muted(`  ${skipped.layer} пропущен: ${skipped.reason}`));
    const remarks = describeEscalation(escalation);
    for (const remark of remarks)
      if (remark.kind !== "checked")
        line(
          remark.kind === "fix"
            ? warn(`⚠ ${remark.text}`)
            : muted(`ℹ ${remark.text}`),
        );
    await keepRemarks(facts, remarks);
    await fixRefuted(facts, escalation.outcomes, signal);
  };

  /** Опровергнутые слоем числа: один раз просим модель исправить ответ — расчёт калькулятором, факт по проверке. */
  const fixRefuted = async (
    facts: AnsweredTurn,
    outcomes: readonly ClaimOutcome[],
    signal: AbortSignal,
  ): Promise<void> => {
    const request = buildFixRequest(outcomes);
    if (request === null || !config.checkRetry || signal.aborted) return;
    const refuted = refutedRaws(outcomes);
    line(
      muted(
        `↻ опровергнуто: ${refuted.join(", ")} — прошу модель пересчитать и исправить ответ…`,
      ),
    );
    await askForFix(
      facts,
      request,
      (second) => judgeRefutedFix(refuted, second.answer),
      signal,
    );
  };

  /**
   * Вся математика — через калькулятор: если в ответе есть числа без источника (посчитаны в уме или
   * выдуманы), один раз просим модель пересчитать их инструментом и дать исправленный ответ. Он
   * остаётся, только если стал лучше — калькулятор вызван и чисел без источника меньше; иначе ход
   * откатывается и проверяется исходный ответ. Исправление не показывается потоком: худший ответ
   * на экран не попадает. Второй попытки нет, чтобы чат не тормозил.
   */
  const recompute = async (
    facts: AnsweredTurn,
    signal: AbortSignal,
  ): Promise<AnsweredTurn | null> => {
    if (!config.checkRetry) return null;
    const unsourced = unsourcedOf(facts);
    if (unsourced.length === 0) return null;
    const numbers = unsourced.map((f) => f.raw).join(", ");
    line(
      muted(
        `↻ числа без источника: ${numbers} — прошу модель посчитать калькулятором и исправить ответ…`,
      ),
    );
    return askForFix(
      facts,
      `[автопроверка] В твоём ответе числа без источника: ${numbers}. Каждое из них посчитай калькулятором (инструментом), ` +
        "а если это цитата из книги — сверь с фрагментом. Дай исправленный ответ целиком, без извинений.",
      (second, merged) =>
        judgeRecompute(
          unsourced.length,
          unsourcedOf(merged).length,
          hasCalculation(second, subject.quantities),
        ),
      signal,
    );
  };

  /**
   * Один служебный ход с просьбой исправить ответ. Исправление показывается и остаётся, только если
   * `judge` говорит, что стало лучше; иначе ход откатывается. Второй попытки нет, чтобы чат не тормозил.
   */
  const askForFix = async (
    facts: AnsweredTurn,
    request: string,
    judge: (
      second: AnsweredTurn,
      merged: AnsweredTurn,
    ) => RecomputeVerdict | Promise<RecomputeVerdict>,
    signal: AbortSignal,
  ): Promise<AnsweredTurn | null> => {
    const result = await withLayer("пересчёт", () =>
      bench.ask(request, () => undefined, signal, { sources: false }),
    );
    const second = result.ok ? bench.lastFacts() : null;
    if (second === null || second === facts) return null;
    const merged = mergeRecomputedTurn(facts, second);
    const verdict = await judge(second, merged);
    if (verdict.kind !== "keep") {
      line(
        warn(
          `↻ исправление не принято: ${describeRejection(verdict)} — остаётся исходный ответ`,
        ),
      );
      const problem = await bench.undoLastTurn(facts);
      if (problem !== null) line(bad(`✗ ${problem}`));
      return null;
    }
    const answer = startAnswer(false);
    answer.push(second.answer);
    answer.end();
    line("");
    return merged;
  };

  /** Слой 2: проверка моделью. Серьёзные замечания идут в конспект, мелкие — только на экран. */
  const reviewByModel = async (
    facts: AnsweredTurn,
    findings: readonly Finding[],
    signal: AbortSignal,
  ): Promise<void> => {
    line(
      muted(
        cloud === null
          ? "🔎 проверяю ответ моделью…"
          : `🔎 проверяю ответ: ☁ ${config.cloud.chain}…`,
      ),
    );
    const review = await reviewAnswer(
      facts,
      findings,
      subject.reviewer,
      cloud,
      signal,
    );
    lastVerdict = { facts, review };
    const { quality } = await loadQuality(QUALITY_FILE, qualityDefaults);
    if (quality.autoReview.kind === "on" && quality.autoReview.saveVerdicts)
      await keepVerdict(facts, ["/review"], review);
    if (review.checker.kind === "fallback")
      line(
        warn(
          `☁ облако не проверило: ${review.checker.reason} — проверяет локальная модель`,
        ),
      );
    const time = `${review.seconds.toFixed(0)} с · ${describeChecker(review.checker)}`;
    await keepRemarks(facts, remarksOf(review));
    if (review.issues.length === 0) {
      line(good(`✓ проверено моделью (${time})`));
      return;
    }
    const head = review.issues.some(isSerious)
      ? bad(`🔎 проверка моделью: есть ошибки (${time})`)
      : warn(`🔎 проверка моделью: неточности (${time})`);
    line(head, ...review.issues.map((issue) => `\n  ${formatIssue(issue)}`));
  };

  /** Слой 1: числа проверяет код, без модели. Замечания идут на экран и в конспект. */
  const reviewByCode = async (
    facts: AnsweredTurn,
  ): Promise<readonly Finding[]> => {
    const findings = checkAnswer(facts, subject.quantities);
    for (const f of findings)
      line(f.level === "danger" ? bad(findingText(f)) : warn(findingText(f)));
    if (findings.length > 0)
      await keepRemarks(
        facts,
        findings.map((f) => ({ kind: "fix", text: findingText(f) })),
      );
    return findings;
  };

  /** Ответ, ссылки которого уже сверены: /review не спрашивает модель о них второй раз. */
  let citesCheckedFor: AnsweredTurn | null = null;

  /**
   * Ссылки ответа на книги: номера фрагментов — ссылками [книга, стр.], каждая ссылка — узким
   * вопросом «есть ли это на странице». Неверная заменяется найденной страницей или убирается;
   * исправленный ответ идёт в память чата и в конспект, итог — замечаниями под ответом.
   */
  const reviewCitations = async (facts: AnsweredTurn): Promise<void> => {
    citesCheckedFor = facts;
    const named = replaceFragmentNumbers(facts.answer, facts.fragments);
    const known = findFragmentPages(facts.fragments);
    const checked = await citeFixer.fixCitations(named, known, {
      limit: MAX_ANSWER_CITES,
    });
    if (checked === null || checked.text === facts.answer) return;

    const replaced = await bench.replaceLastAnswer(checked.text);
    if (replaced === null) return;
    citesCheckedFor = replaced;
    if (lastVerdict?.facts === facts)
      lastVerdict = { ...lastVerdict, facts: replaced };
    line(good("✓ ссылки в ответе исправлены — так он и попадёт в конспект"));

    const corrected = checked.fixed.filter(({ fix }) => fix.kind !== "keep");
    const remarks = corrected.map(({ check, fix }) => ({
      kind: "fix" as const,
      text: `ссылка ${check.cite.raw}: ${describeCiteFix(check, fix)}`,
    }));
    if (remarks.length > 0) await keepRemarks(replaced, remarks);
  };

  /** /review: пересчёт калькулятором, если есть числа без источника → проверка чисел кодом → проверка моделью → ссылки на книги. */
  const review = async (arg: string): Promise<void> => {
    await finishAutoCheck();
    const facts = bench.lastFacts();
    if (facts === null) {
      line(muted("проверять пока нечего — сначала задайте вопрос"));
      return;
    }
    // Фоновая проверка уже прошла: смысл не проверяем снова, а ссылки на книги она не сверяла.
    const done = lastVerdict?.facts === facts ? lastVerdict.review : null;
    const reviewed = done !== null && arg.trim() !== "again";
    if (reviewed) showDoneReview(done);
    busy = new AbortController();
    try {
      if (!reviewed) await reviewMeaning(facts, busy.signal);
      const answered = bench.lastFacts();
      const citesPending = answered !== null && citesCheckedFor !== answered;
      if (!busy.signal.aborted && citesPending) await reviewCitations(answered);
    } catch (error) {
      if (!busy.signal.aborted)
        line(bad(`✗ проверка не удалась: ${describeError(error)}`));
    } finally {
      busy = null;
    }
    await status();
  };

  /** Вердикт, который уже есть у этого ответа: /review его показывает, а не платит снова. */
  const showDoneReview = (done: Review): void => {
    const what =
      done.issues.length === 0
        ? "ошибок нет"
        : `замечаний: ${done.issues.length}, они выше и в конспекте`;
    line(
      muted(
        `этот ответ уже проверен (${describeChecker(done.checker)}): ${what} — /review again проверит заново`,
      ),
    );
  };

  /** Числа и смысл: пересчёт калькулятором, проверка чисел кодом, проверка моделью. */
  const reviewMeaning = async (
    facts: AnsweredTurn,
    signal: AbortSignal,
  ): Promise<void> => {
    const recomputed = await recompute(facts, signal);
    if (signal.aborted) return;
    const final = recomputed ?? facts;
    const findings = await reviewByCode(final);
    await reviewByModel(final, findings, signal);
  };

  /**
   * «Я обновил README» без вызова инструмента: человеку говорим, что файл не изменился, а модели
   * даём один шанс вызвать инструмент (он, как обычно, спросит [y/N]).
   */
  const recheckFileClaim = async (signal: AbortSignal): Promise<void> => {
    const facts = bench.lastFacts();
    if (facts === null) return;
    const claim = findUnbackedFileClaim(facts.answer, facts.tools);
    if (claim === null) return;
    const warning = `! модель пишет «${claim}», но инструмент записи не вызывался — файл не изменён`;
    line(warn(warning));
    await keepRemarks(facts, [{ kind: "fix", text: warning }]);
    line(muted("↻ прошу модель записать файл инструментом…"));
    const answer = startAnswer(false);
    const result = await bench.ask(
      `[автопроверка] Ты написал «${claim}», но инструмент write_project_file не вызывался — файл не изменён. ` +
        "Если запись нужна, вызови write_project_file сейчас. Если нет — скажи коротко, что файл не изменён.",
      answer.push,
      signal,
      { sources: false },
    );
    answer.end();
    line("");
    const retry = result.ok ? bench.lastFacts() : null;
    if (retry === null || retry === facts) return;
    const again = findUnbackedFileClaim(retry.answer, retry.tools);
    if (again !== null)
      line(warn(`! и снова без инструмента: «${again}» — файл не изменён`));
  };

  // Автопроверка в фоне (правила: chat/auto-review.ts, quality.ts).
  // Только облако: локальная проверка заняла бы модель, нужную для следующего вопроса.
  // Задача привязана к своему ответу (chat/jobs.ts): после /open её вердикт ложится в прошлый конспект.

  /** Последний вердикт и к какому ответу он: /review по тому же ответу показывает его, а не платит снова. */
  let lastVerdict: {
    readonly facts: AnsweredTurn;
    readonly review: Review;
  } | null = null;
  /** Об отказе облака говорим один раз за сессию, а не после каждого ответа. */
  let cloudFailureTold = false;

  /** Строка в data/reviews.jsonl; ошибка записи не мешает разговору. */
  const keepVerdict = async (
    facts: AnsweredTurn,
    reasons: readonly string[],
    review: Review,
  ): Promise<void> => {
    const record = verdictRecord(
      facts,
      reasons,
      review,
      new Date().toISOString(),
    );
    await saveVerdict(VERDICTS_FILE, record).catch(() => undefined);
  };

  /** Вердикт для конспекта: ошибки — поправка, неточности — уточнения, без замечаний — кто проверил. */
  const remarksOf = (review: Review): Remark[] => {
    if (review.issues.length === 0)
      return [{ kind: "checked", by: describeChecker(review.checker) }];
    return review.issues.map((issue) => ({
      kind: isSerious(issue) ? "fix" : "note",
      text: formatIssue(issue),
    }));
  };

  /** Вердикт к ответу открытого разговора — на экран и к следующему вопросу. */
  const showReview = (review: Review): void => {
    const time = `${review.seconds.toFixed(0)} с · ${describeChecker(review.checker)}`;
    const serious = review.issues.filter(isSerious);
    const minor = review.issues.filter((issue) => !isSerious(issue));
    if (review.issues.length === 0)
      screen.aside(muted(`☁ ответ проверен (${time}): ошибок нет`));
    if (serious.length > 0)
      screen.aside(
        bad(`☁ Поправка к ответу (${time}):`),
        ...serious.map((issue) => `\n  ${formatIssue(issue)}`),
      );
    // Неточности не опасны, но ученику важны: «сила Лоренца» вместо закона Ленца — уже ошибка в понимании.
    if (minor.length > 0)
      screen.aside(
        warn(`ℹ Уточнение к ответу${serious.length > 0 ? "" : ` (${time})`}:`),
        ...minor.map((issue) => `\n  ${formatIssue(issue)}`),
      );
    const correction = formatCorrection(review.issues);
    if (correction !== null) bench.carryCorrection(correction);
  };

  /**
   * Вердикт к ответу прошлого разговора (после /open, /new, /project): на экран — одна строка,
   * замечания уже в его конспекте. К следующему вопросу он не идёт: у этого разговора другой ответ.
   */
  const showElsewhereReview = (review: Review, place: RemarkPlace): void => {
    if (place.kind !== "note") return;
    const verdict =
      review.issues.length === 0
        ? "ошибок нет"
        : `замечаний: ${review.issues.length}`;
    screen.aside(
      muted(
        `☁ проверка ответа из прошлого разговора (${verdict}) дописана в ${showPath(place.path)}`,
      ),
    );
  };

  /** Вердикт — в конспект его ответа; на экран и к вопросу — только если разговор тот же. */
  const deliverReview = async (
    facts: AnsweredTurn,
    review: Review,
  ): Promise<void> => {
    const place = await keepRemarks(facts, remarksOf(review));
    if (facts.conversation !== bench.conversation) {
      showElsewhereReview(review, place);
      return;
    }
    lastVerdict = { facts, review };
    showReview(review);
  };

  const runAutoCheck = async (
    facts: AnsweredTurn,
    reasons: readonly string[],
    signal: AbortSignal,
    saveVerdicts: boolean,
  ): Promise<void> => {
    if (cloud === null) return;
    const findings = checkAnswer(facts, subject.quantities);
    const checked = await reviewInCloud(
      facts,
      findings,
      subject.reviewer,
      cloud,
      signal,
    );
    if (signal.aborted) return;
    if (checked.kind === "unavailable") {
      if (!cloudFailureTold)
        screen.aside(
          muted(
            `☁ автопроверка не прошла: ${checked.reason} — /review проверит локальной моделью`,
          ),
        );
      cloudFailureTold = true;
      return;
    }
    if (saveVerdicts) await keepVerdict(facts, reasons, checked.review);
    await deliverReview(facts, checked.review);
  };

  /** Запускает проверку, если так велят правила. Без терминала (скрипт, тест) ждёт её: порядок вывода должен быть постоянным. */
  const startAutoCheck = async (): Promise<void> => {
    if (cloud === null || !config.answerReview.enabled) return;
    const facts = bench.lastFacts();
    if (facts === null) return;
    const { quality, problem } = await loadQuality(
      QUALITY_FILE,
      qualityDefaults,
    );
    if (problem !== null)
      line(warn(`! ${problem} — беру настройки по умолчанию`));
    if (quality.autoReview.kind === "off") return;
    const reasons = findReviewReasons(
      facts,
      checkAnswer(facts, subject.quantities),
      quality.autoReview,
      subject.quantities,
    );
    if (reasons.length === 0) return;
    line(muted(`☁ проверяю ответ в фоне (${reasons.join(", ")})…`));
    const saveVerdicts = quality.autoReview.saveVerdicts;
    const run = async (signal: AbortSignal): Promise<void> => {
      try {
        await runAutoCheck(facts, reasons, signal, saveVerdicts);
      } catch (error) {
        if (!signal.aborted)
          screen.aside(warn(`! автопроверка: ${describeError(error)}`));
      }
    };
    // Фоновая задача видна в очереди панели отдельно от следующего вопроса.
    const done = jobs.start(facts, (signal) =>
      withLayer("фон: автопроверка", () => run(signal)),
    );
    if (!tty) await done;
  };

  /** Следующий вопрос ждёт проверку прошлого ответа этого разговора: её поправка должна уйти вместе с ним. */
  const finishAutoCheck = async (): Promise<void> => {
    const conversation = bench.conversation;
    if (jobs.countRunning(conversation) > 0)
      line(muted("☁ дожидаюсь проверки прошлого ответа…"));
    await jobs.settle(conversation);
  };

  /**
   * Выход: фоновые проверки уже оплачены, их замечания дописываются в конспект. Ответы без конспекта
   * ждать незачем. Ctrl+C бросает всё.
   */
  const finishAllJobs = async (): Promise<void> => {
    abandonUnsavedJobs(bench.conversation);
    if (jobs.countAll() === 0) return;
    line(muted("☁ дожидаюсь фоновой проверки… (Ctrl+C — бросить)"));
    busy = new AbortController();
    busy.signal.addEventListener("abort", () => jobs.abortAll());
    await jobs.drain();
    busy = null;
  };

  /** Строка ожидания с секундами: новый `show` заканчивает прежнюю, `stop` — последнюю. */
  const createWaiting = () => {
    let finishCurrent = (): void => undefined;
    const stop = (): void => {
      finishCurrent();
      finishCurrent = () => undefined;
    };
    const show = (label: string): void => {
      stop();
      const describeWait = (seconds: number): Line => [
        muted(`${label} · ${seconds.toFixed(0)} с`),
      ];
      const progress = screen.progress(describeWait);
      finishCurrent = () => progress.finish(describeWait);
    };
    return { show, stop };
  };

  /** Ответ предмета (наставник урока) на экран; false — предмет молчит, отвечает модель чата. */
  const answerBySubject = async (text: string): Promise<boolean> => {
    if (subject.respond === undefined) return false;
    busy = new AbortController();
    const { signal } = busy;
    const waiting = createWaiting();
    screen.startAnswering();
    try {
      const reply = await withLayer("ответ предмета", () =>
        bench.askSubject(text, waiting.show, signal),
      );
      waiting.stop();
      if (reply === null) return signal.aborted;
      write("\n");
      const answer = startAnswer(false);
      answer.push(reply.text);
      answer.end();
      line("");
      line(muted(`отвечает ${reply.by}`));
    } catch (error) {
      waiting.stop();
      if (!signal.aborted) line(bad(`✗ ${describeError(error)}`));
    } finally {
      busy = null;
      screen.finishAnswering();
    }
    await status();
    return true;
  };

  const turn = async (text: string): Promise<void> => {
    await finishAutoCheck();
    const answered = await answerBySubject(text);
    if (!answered) await answerByModel(text);
  };

  const answerByModel = async (text: string): Promise<void> => {
    busy = new AbortController();
    screen.startAnswering();
    void publish();
    write("\n");
    let answered = false;
    // Схему рисуем и чиним только после «Нужна схема»; непрошеный блок mermaid остаётся текстом.
    const diagramAsked = diagrams.isDiagramRequested(text);
    const thinking = thinkingReason(text, bench.thinkMode);
    if (thinking !== null)
      line(muted(`🧠 думаю (${thinking}) — ответ будет дольше`));
    // История и конспект хранят Markdown; размечается только вывод на экран.
    const answer = startAnswer(
      diagramAsked && diagramDeps.imageSupport.kind === "supported",
    );
    try {
      const result = await bench.ask(
        text,
        (delta) => {
          answered = true;
          answer.push(delta);
        },
        busy.signal,
      );
      answer.end();
      if (!result.ok && !busy.signal.aborted) line(bad(`✗ ${result.error}`));
      // `answered` is set inside the delta callback, which TypeScript does not follow.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (answered) line("");
      if (result.ok && result.truncated)
        line(
          warn(
            `! ответ обрезан по длине — упёрся в потолок ${config.maxTokens} токенов (WB_MAX_TOKENS; 0 — без потолка). Попросите «продолжи», если нужно дальше.`,
          ),
        );
      if (result.ok && diagramAsked) {
        try {
          diagramSession = await diagrams.drawDiagramsInLastAnswer(
            diagramSession,
            diagramDeps,
          );
        } catch (error) {
          line(warn(`! схема: ${describeError(error)}`));
        }
      }
      if (result.sources.length > 0)
        line(
          muted(
            `📚 ${result.sources.map((s, i) => `[${i + 1}] ${cite(s)}`).join("  ")}`,
          ),
        );
      const { signal } = busy;
      if (result.ok && !signal.aborted)
        await withLayer("запись файла", () => recheckFileClaim(signal));
      // Решение — раньше чисел: исправленный ответ заменяет прежний, и сверять нужно уже его.
      if (result.ok && !signal.aborted)
        await withLayer("решение задачи", () => settleSolution(signal));
      if (result.ok && !signal.aborted)
        await withLayer("сверка чисел", () => settleBookNumbers(signal));
      if (result.ok && !signal.aborted)
        await withLayer("слои чисел", () => settleUnsourced(signal));
      if (result.ok && !busy.signal.aborted) await startAutoCheck();
    } finally {
      busy = null;
      screen.finishAnswering();
    }
    await status();
  };

  const context: ChatContext = {
    bench,
    store,
    screen,
    render: renderer.render,
    diagramDeps,
    diagramSession: () => diagramSession,
    snapshot: () => snapshot(),
    status,
    attach,
    saveUnsaved,
    saveIfUnsaved,
    keepUnsaved,
    describeCloud: () =>
      cloud === null
        ? "облако: выключено (WB_CLOUD=off)"
        : `облако (${config.cloud.chain}): потрачено $${cloud.spent().toFixed(2)} из $${config.cloud.budgetUsd.toFixed(2)} за сессию`,
    review,
    printMarkdown: (text) => {
      const answer = startAnswer(false);
      answer.push(text);
      answer.end();
    },
    ask: turn,
    subjectCommands: subjectCommands ?? {},
    subjectHelp: subject.help === undefined ? [] : [subject.help],
    course,
  };
  const commands = createChatCommands(context);

  /** `/имя аргументы`: ошибка команды печатается, и чат продолжается. */
  const runCommand = async (text: string): Promise<void> => {
    const [name = "", ...rest] = text.slice(1).split(" ");
    const command = commands[name];
    if (command === undefined) {
      const guess = guessCommand(name, Object.keys(commands));
      line(
        bad(`нет команды /${name}`),
        muted(
          guess === null
            ? " — /help"
            : ` — может, /${guess}? Все команды: /help`,
        ),
      );
      return;
    }
    try {
      await withLayer(`/${name}`, () => command(rest.join(" ")));
    } catch (error) {
      line(bad(`✗ ${describeError(error)}`));
    }
  };

  // Очередь запросов к моделям — в data/requests.json для боковой панели, всё время чата.
  const stopQueue = publishQueue(requests);

  // Прогрев — до панели и приглашения: первый вопрос не ждёт загрузку модели и чтение инструкции.
  const warmUpOn = config.warmUp && tty;
  const rewarm = warmUpOn ? createRewarmer(bench) : () => undefined;
  if (warmUpOn && firstQuestion === undefined && problem === null) {
    busy = new AbortController();
    await runWarmUp(planWarmUp(bench, store), screen, busy.signal);
    busy = null;
  }

  // Боковая панель открывается сама там, где терминал умеет открыть сплит командой и панель
  // ещё не открыта (при WB_SIDE=off — только по /side). Панель от прошлой версии wb закрывается
  // и открывается заново: старый код не знает новых блоков.
  const autoSplit =
    config.side &&
    tty &&
    firstQuestion === undefined &&
    opensByItself(detectSplitMethod());
  if (autoSplit && closeOutdatedPanel())
    await new Promise((done) => setTimeout(done, 300));
  const opensPanel = autoSplit && !panelRunning();
  if (opensPanel) {
    await publish();
    const outcome = await openSplit();
    if (outcome.kind === "failed")
      line(
        muted(
          `боковая панель не открылась: ${outcome.reason} — /side попробует ещё раз`,
        ),
      );
  }

  if (firstQuestion !== undefined) await turn(firstQuestion);
  else await status();

  for (;;) {
    rewarm();
    await publish();
    const input = await screen.askQuestion(accent("› "), muted("… "));
    if (input === null) {
      await keepUnsaved();
      break;
    }
    const trimmed = input.trim();
    if (trimmed === "") continue;
    if (isQuitCommand(trimmed)) {
      await keepUnsaved();
      break;
    }
    if (isSlashCommand(trimmed)) {
      await runCommand(trimmed);
      continue;
    }
    const found = findPaths(trimmed);
    if (found.paths.length > 0) await attach(found.paths);
    if (found.text.trim() === "" && found.paths.length > 0) {
      line(
        muted(
          "файл приложен — напишите вопрос (или Enter, чтобы просто показать его модели)",
        ),
      );
      const follow = await ask(accent("› "));
      if (follow === null) break;
      await turn(follow);
      continue;
    }
    await turn(found.text);
  }
  await finishAllJobs();
  stopQueue();
  await publish({ kind: "closed" });
  bench.close();
  rl.close();
  out(muted("до встречи в мастерской 👋"));
}
