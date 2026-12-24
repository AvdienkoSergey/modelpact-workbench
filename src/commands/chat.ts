/**
 * Слэш-команды чата: `/имя аргументы`.
 *
 * Зачем: команда видит только `ChatContext`, а не весь чат, поэтому команды не зависят от того,
 * как устроен цикл чата (chat/repl.ts) внутри.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  type DocumentAttachment,
  expandPath,
  splitWords,
} from "../chat/attachments.js";
import { type ChatScreen, isYesAnswer } from "../chat/screen.js";
import type { Workbench } from "../chat/workbench.js";
import { config, HOME } from "../config.js";
import type { AttachedCourse } from "../course/attach.js";
import { paint, preview } from "../console.js";
import {
  applyDeletion,
  type DeletionPlan,
  type DeletionTarget,
  type MergedTurn,
  parseDeletion,
  planDeletion,
} from "../delete-turns.js";
import * as diagrams from "../diagrams/index.js";
import { describeGhosttyOutcome, openInGhostty } from "../ghostty.js";
import { indexFile, indexProjectReadme, keyFor } from "../kb/ingest.js";
import { cite, isNote } from "../kb/search.js";
import type { Hit, KnowledgeStore } from "../kb/store.js";
import {
  backupNote,
  blockLabel,
  dropBackup,
  nextSummaryId,
  noteTitle,
  type Block as NoteBlock,
  createNote,
  formatSpan,
  formatTurns,
  formatWhen,
  isSelected,
  listNotes,
  parseSelection,
  parseSqueezeRequest,
  readNote,
  replaceWithSummary,
  restoreBackup,
  type Selection,
  toScreenText,
  titleFromFirstQuestion,
  verdictMark,
  toHistory,
  fitNote,
  type FittedNote,
  type Note,
  type SummaryBlock,
  writeNote,
} from "../notes.js";
import { runCommand } from "../platform/command.js";
import {
  type CaptureKind,
  describeEmptyClipboard,
  planCapture,
} from "../platform/capture.js";
import { detectOs, findProgram } from "../platform/system.js";
import { reviewNote } from "../review-note.js";
import type { BookPages } from "../book-ref.js";
import { makeCiteFixer } from "../cite-fixer.js";
import {
  type AppendedSummary,
  appendPreviousDiagrams,
  buildAppendedSummary,
  buildTurnPromptText,
  hasTurns,
  type SqueezedPart,
  type SqueezePart,
  splitSqueezeParts,
} from "../squeeze-parts.js";
import {
  addSummaryFacts,
  buildSummaryPromptText,
  type CitedFile,
  findCitedFiles,
  findCitedSources,
  findKnownFiles,
  mergeCitedFiles,
} from "../summary-facts.js";
import { describeSplitOutcome, openSplit } from "../side.js";
import type { Rule } from "../rules.js";
import { estimateTokens } from "../skills.js";
import { tokens as contextTokens } from "../ui/context.js";
import { createProject, listProjects, slugify } from "../tools/workspace.js";
import {
  accent,
  attachmentLine,
  bad,
  clampCount,
  extra,
  good,
  HELP,
  helpView,
  studyHelpView,
  type HelpSection,
  labelOr,
  muted,
  nonEmpty,
  notesList,
  plain,
  plural,
  skillsList,
  strong,
  warn,
  type Part,
  type Line,
  type Snapshot,
} from "../ui/index.js";
import { describeError } from "../errors.js";
import { withLayer } from "../requests.js";
import { libraryOf, placeholderGoal } from "../subject.js";
import {
  graphCommand,
  indexLibrary,
  planCommand,
  searchLibrary,
} from "./library.js";

/** Что командам нужно от чата: модель, библиотека, экран и действия чата. */
export interface ChatContext {
  readonly bench: Workbench;
  readonly store: KnowledgeStore;
  readonly screen: ChatScreen;
  readonly render: diagrams.Renderer;
  readonly diagramDeps: diagrams.DiagramDeps;
  readonly diagramSession: () => diagrams.DiagramSession;
  readonly snapshot: () => Promise<Snapshot>;
  readonly status: () => Promise<void>;
  readonly attach: (paths: readonly string[]) => Promise<void>;
  readonly saveUnsaved: () => Promise<void>;
  readonly saveIfUnsaved: () => Promise<void>;
  /** Перед сменой разговора: дописать в конспект или спросить, сохранить ли. */
  readonly keepUnsaved: () => Promise<void>;
  /** Облачная проверка одной строкой: какая цепочка и сколько бюджета сессии ушло. */
  readonly describeCloud: () => string;
  /** Проверить последний ответ (/review); «again» — заново, даже если он уже проверен. */
  readonly review: (arg: string) => Promise<void>;
  /** Напечатать Markdown так же, как ответ модели: выжимку или ход конспекта. */
  readonly printMarkdown: (text: string) => void;
  /** Задать модели вопрос, как будто его набрал человек. */
  readonly ask: (question: string) => Promise<void>;
  /** Команды предмета (/kicad) и их раздел в /help. */
  readonly subjectCommands: Readonly<Record<string, ChatCommand>>;
  readonly subjectHelp: readonly HelpSection[];
  readonly course: Pick<AttachedCourse, "help" | "isStarted">;
}

export type ChatCommand = (arg: string) => Promise<void> | void;

/** Переключатель из аргумента команды: on/вкл/1/да, off/выкл/0/нет; остальное даёт null. */
function parseSwitch(word: string): "on" | "off" | null {
  if (/^(on|вкл|1|да)$/i.test(word)) return "on";
  if (/^(off|выкл|0|нет)$/i.test(word)) return "off";
  return null;
}

/** Текст для одной строки /note: без разметки ** и ### и без пометок вложений. */
const previewText = (text: string): string =>
  text
    .replace(/\[вложение:[^\]]*\]/g, "")
    .replace(/[#*]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Строка одного блока конспекта в /note: номер и время хода или номер выжимки и что она охватывает. */
function noteBlockLabel(block: NoteBlock): Line {
  if (block.kind === "turn")
    return [strong(`[${block.n}]`), plain(" "), muted(formatWhen(block.at))];
  return [
    extra(`[s${block.id}]`),
    plain(" "),
    muted(
      `выжимка ходов ${formatTurns(block.turns)} · ${formatSpan(block.from, block.to)}`,
    ),
  ];
}

async function captureImage(kind: CaptureKind): Promise<string> {
  const os = detectOs();
  const dir = resolve(config.paths.data, "shots");
  await mkdir(dir, { recursive: true });
  const file = resolve(
    dir,
    `${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
  );
  const plan = planCapture(
    kind,
    os,
    file,
    (name) => findProgram(name, os) !== null,
  );
  if (plan.kind === "unsupported") throw new Error(plan.hint);
  try {
    await runCommand(plan.command);
  } catch (error) {
    if (kind === "paste")
      throw new Error(describeEmptyClipboard(os), { cause: error });
    throw error;
  }
  // Отменённый выбор не оставляет файла (или оставляет пустой): так и говорим, а не прикладываем пустоту.
  const size = await stat(file).then(
    (info) => info.size,
    () => 0,
  );
  if (size === 0)
    throw new Error(
      kind === "paste" ? describeEmptyClipboard(os) : "скриншот отменён",
    );
  return file;
}

/** Конспект открыт в чате: сколько сообщений взято и влез ли он целиком; problem — сессия не открылась. */
interface OpenedNote {
  readonly problem: string | null;
  readonly loaded: number;
  readonly fitted: FittedNote;
}

/** «✓ открыт «Реле»: 12 сообщений в контексте…» */
function describeOpened(title: string, loaded: number): string {
  const messages = plural(loaded, ["сообщение", "сообщения", "сообщений"]);
  return `✓ открыт «${title}»: ${messages} в контексте, /save будет дописывать сюда`;
}

/** Строка о том, что конспект не влез в окно целиком. */
const describeCut = (fitted: FittedNote & { kind: "cut" }): Part[] => [
  warn(
    `! в окно ${contextTokens(config.contextWindow)} влезли ходы с ${fitted.firstKept} — ${plural(fitted.dropped, ["ранний блок", "ранних блока", "ранних блоков"])} только в файле`,
  ),
  muted(" — /squeeze сожмёт их в выжимку"),
];

/** Слова модели для выжимки и проверены ли в них ссылки (без модели — нет). */
type ModelSummary = AppendedSummary & { readonly citationsChecked: boolean };

/** Итог /squeeze: новая выжимка, копия оригинала и картинки, нарисованные для выжимки. */
interface SqueezedNote {
  readonly made: SummaryBlock | null;
  readonly backup: string;
  /** Новые PNG выжимки (абсолютные пути): при откате их тоже убираем. */
  readonly drawn: readonly string[];
  /** Чат не открылся заново из конспекта. */
  readonly problem: string | null;
}

/** Итог /del: конспект до и после, копия оригинала и чат, открытый заново. */
interface DeletedFromNote {
  readonly original: Note;
  readonly updated: Note;
  readonly backup: string;
  readonly opened: OpenedNote;
}

/** Ответ на вопрос об откате /squeeze и /del: Enter и всё, кроме «да», — оставить; конец ввода — ничего не трогать. */
type RollbackChoice = "roll-back" | "keep" | "no-answer";

const parseRollbackChoice = (reply: string | null): RollbackChoice => {
  if (reply === null) return "no-answer";
  return isYesAnswer(reply) ? "roll-back" : "keep";
};

/** `/squeeze` и его аргументы, если они есть: эхо команды на очищенном экране и в подсказке. */
const formatSqueezeCommand = (arg: string): string =>
  arg.trim() === "" ? "/squeeze" : `/squeeze ${arg.trim()}`;

/** «сжимаю моделью: 12 блоков…» и пожелание, если оно есть. */
function describeSqueezeStart(count: number, wish: string): string {
  const blocks = plural(count, ["блок", "блока", "блоков"]);
  const withWish = wish === "" ? "" : ` с пожеланием «${wish}»`;
  return `сжимаю моделью: ${blocks}${withWish}…`;
}

/** Картинки под схемами текста: пути из ссылок `![Схема …](…)`. */
const imageLinksIn = (text: string): string[] =>
  diagrams
    .findMermaidBlocks(text)
    .flatMap((block) => (block.image === null ? [] : [block.image.path]));

/** Картинки выжимки, которых не было в сжатых блоках: их нарисовали для неё; абсолютные пути рядом с конспектом. */
function findDrawnImages(
  selected: readonly NoteBlock[],
  summary: string,
  notePath: string,
): string[] {
  const oldLinks = selected.flatMap((block) => imageLinksIn(block.text));
  const old = new Set(oldLinks);
  const fresh = imageLinksIn(summary).filter((link) => !old.has(link));
  return fresh.map((link) => resolve(dirname(notePath), link));
}

/** Строка «что будет удалено» для вопроса /del. */
function describeTarget(target: DeletionTarget): Line {
  switch (target.kind) {
    case "turn":
      return [
        strong(`[${target.n}]`),
        plain(`  ${preview(previewText(target.text), 70)}`),
      ];
    case "summary":
      return noteBlockLabel(target.block);
    case "section":
      return [
        strong(`[${target.n}]`),
        plain(`  ${target.title}`),
        muted(` — раздел выжимки [s${target.summaryId}]`),
      ];
    default: {
      const unhandled: never = target;
      return unhandled;
    }
  }
}

/** Почему ход не удалить отдельно и что можно сделать вместо этого. */
const describeMerged = ({ n, summaryId }: MergedTurn): Part[] => [
  warn(`! [${n}] пересказан в [s${summaryId}] вместе с другими ходами`),
  muted(
    ` — удалить всю выжимку: /del s${summaryId}, переписать её: /squeeze s${summaryId} убери …`,
  ),
];

/** Адрес блока конспекта для схем: ход или выжимка. */
const toBlockRef = (block: NoteBlock): diagrams.NoteBlockRef =>
  block.kind === "turn"
    ? { kind: "turn", n: block.n }
    : { kind: "summary", id: block.id };

/** Строка /rules: имя, где правило действует и откуда оно; ● — сработало на последний вопрос. */
function describeRule(rule: Rule, fired: boolean): string {
  const mark = fired ? "●" : rule.enabled ? "·" : "○";
  const where =
    rule.kind === "instruction"
      ? "инструкция"
      : `${rule.kind === "turn" ? "ход" : "образец"}, признак: ${rule.signals.join(", ")}`;
  const origin = rule.origin === "core" ? "ядро" : "предмет";
  const off = rule.enabled ? "" : ", выключено";
  return `  ${mark} ${rule.name} — ${where} (${origin}${off})`;
}

export function createChatCommands(
  ctx: ChatContext,
): Readonly<Record<string, ChatCommand>> {
  const { bench, store, screen } = ctx;
  const { line, ask } = screen;
  /** Результаты последнего /search — для /use. */
  let lastHits: Hit[] = [];

  /** Конспект для /review-note: пусто — текущий, число — номер из /notes, остальное — путь (с ~). */
  const findReviewPath = async (arg: string): Promise<string | undefined> => {
    if (arg === "") return bench.note?.path;
    if (/^\d+$/.test(arg)) {
      const notes = await listNotes(bench.project);
      return notes[Number(arg) - 1]?.path;
    }
    return resolve(expandPath(arg));
  };
  const showNotes = async (): Promise<void> => {
    const snapshot = await ctx.snapshot();
    screen.show(notesList(snapshot, formatWhen));
  };
  /**
   * Имя конспекта: заданное человеком, иначе первые слова первого несохранённого вопроса. Не моделью:
   * granite4:350m давала «Конспект по вида-питанию с помощью терمологии» — с арабской буквой внутри.
   */
  const titleOrFirstQuestion = (given: string): string => {
    if (given !== "") return given;
    return titleFromFirstQuestion(bench.unsaved().messages) || "Разговор";
  };

  /** /diagram без аргумента: ход «Нужна схема» к последнему ответу — обычный ход рисует и чинит схему. */
  const requestDiagram = async (): Promise<void> => {
    if (bench.lastFacts() === null) {
      line(muted("рисовать пока не к чему — сначала задайте вопрос"));
      return;
    }
    await ctx.ask("Нужна схема к твоему последнему ответу.");
  };

  /** /save: привязать чат к конспекту (в первый раз спросит, к какому) и дописать новые ходы. */
  const save = async (arg: string): Promise<void> => {
    const words = arg.trim();
    const notes = await listNotes(bench.project);
    const creating = /^(new|новый)(\s+|$)/i.exec(words);
    if (creating !== null) {
      const title = titleOrFirstQuestion(
        words.slice(creating[0].length).trim(),
      );
      const path = await createNote(bench.project, title);
      bench.linkNote(path);
    } else if (/^\d+$/.test(words)) {
      const picked = notes[Number(words) - 1];
      if (picked === undefined) {
        line(bad(`✗ нет конспекта №${words}`), muted(" — /notes"));
        return;
      }
      bench.linkNote(picked.path);
    } else if (words !== "") {
      const existing = notes.find(
        (n) => n.title.toLowerCase() === words.toLowerCase(),
      );
      const path =
        existing === undefined
          ? await createNote(bench.project, words)
          : existing.path;
      bench.linkNote(path);
    } else if (bench.note === null) {
      if (notes.length > 0) await showNotes();
      const reply = await ask(
        accent(
          "номер конспекта, имя нового или Enter (имя — по первому вопросу): ",
        ),
      );
      const answer = (reply ?? "").trim();
      if (/^\d+$/.test(answer)) {
        const picked = notes[Number(answer) - 1];
        if (picked === undefined) {
          line(bad(`✗ нет конспекта №${answer}`));
          return;
        }
        bench.linkNote(picked.path);
      } else {
        const title = titleOrFirstQuestion(answer);
        const path = await createNote(bench.project, title);
        bench.linkNote(path);
      }
    }
    await ctx.saveUnsaved();
  };

  /** Начать чат с конспекта: в историю идёт столько последних ходов, сколько влезает в окно модели. */
  const openNote = async (path: string, note: Note): Promise<OpenedNote> => {
    const fitted = fitNote(note, bench.historyBudget(), estimateTokens);
    const { messages, times } = toHistory(fitted.note);
    const problem = await bench.start(messages, times);
    bench.linkNote(path, messages.length);
    return { problem, loaded: messages.length, fitted };
  };

  /** Другой проект — другой разговор: ходы этого сохраняются, чат начинается заново. null — без проекта (journal/). */
  const switchProject = async (slug: string | null): Promise<void> => {
    await ctx.keepUnsaved();
    bench.linkNote(null);
    const problem = await bench.setProject(slug);
    if (problem !== null) {
      line(bad(`✗ ${problem}`));
      return;
    }
    await indexProjectReadme(store, slug);
    const { project, notes } = await ctx.snapshot();
    const where =
      project.kind === "none"
        ? "без проекта, конспекты в journal/"
        : `проект ${project.name}`;
    line(
      good(
        `✓ ${where} · ${plural(notes.items.length, ["конспект", "конспекта", "конспектов"])} · разговор начат заново`,
      ),
    );
  };

  /** Файлы библиотеки без конспектов: по ним узнаётся книга ссылки. */
  const findLibraryPaths = (): string[] =>
    store.paths().filter((path) => !isNote(path));

  /** Ссылки выжимки сверяются с библиотекой: верные остаются, неверные заменяются или убираются. */
  const citeFixer = makeCiteFixer({
    store,
    askOnce: (prompt) => bench.askOnce(prompt),
    minScore: config.rag.minScore,
    report: {
      progress: (text) => line(muted(text)),
      warn: (text) => line(warn(text)),
    },
  });

  /** Текст выжимки с проверенными ссылками; null — модель недоступна, текст не проверен. */
  const fixCitations = async (
    text: string,
    known: readonly BookPages[],
  ): Promise<string | null> => {
    const checked = await citeFixer.fixCitations(text, known);
    return checked === null ? null : checked.text;
  };

  /** Каждый ход — отдельным запросом к модели; прежние выжимки — как есть. */
  const squeezeTurns = async (
    parts: readonly SqueezePart[],
    wish: string,
  ): Promise<{ squeezed: SqueezedPart[]; citationsChecked: boolean }> => {
    const turnCount = parts.filter((part) => part.kind === "turn").length;
    const squeezed: SqueezedPart[] = [];
    let turnsDone = 0;
    let citationsChecked = true;
    for (const part of parts) {
      if (part.kind === "summary") {
        squeezed.push(part);
        continue;
      }
      turnsDone += 1;
      line(muted(`  ход ${part.n} — ${turnsDone} из ${turnCount}…`));
      const prompt = buildTurnPromptText(part.blocks);
      const summary = await withLayer(`ход ${part.n}`, () =>
        bench.summarize(prompt, wish),
      );
      const known = findKnownFiles(part.blocks);
      const checked = await fixCitations(summary, known);
      if (checked === null) citationsChecked = false;
      squeezed.push({ kind: "turn", n: part.n, summary: checked ?? summary });
    }
    return { squeezed, citationsChecked };
  };

  /**
   * Слова модели для выжимки. С новыми ходами — по одному ходу, дописывая к прежним выжимкам;
   * только выжимки — пересказ заново (так человек просит переписать выжимку с пожеланием).
   * Ссылки в словах модели проверены и исправлены, если модель была доступна.
   */
  const buildModelSummary = async (
    selected: readonly NoteBlock[],
    wish: string,
  ): Promise<ModelSummary> => {
    const parts = splitSqueezeParts(selected);
    if (!hasTurns(parts)) {
      const prompt = buildSummaryPromptText(selected);
      const summary = await bench.summarize(prompt, wish);
      const known = findKnownFiles(selected);
      const checked = await fixCitations(summary, known);
      const body = checked ?? summary;
      return { body, diagrams: "", citationsChecked: checked !== null };
    }
    const { squeezed, citationsChecked } = await squeezeTurns(parts, wish);
    return { ...buildAppendedSummary(squeezed), citationsChecked };
  };

  /**
   * Источники выжимки. Ссылки проверены — прежние «Источники» и страницы, на которые выжимка
   * ссылается теперь; не проверены — процитированное в ответах, как раньше.
   */
  const findSummarySources = (
    summarized: ModelSummary,
    selected: readonly NoteBlock[],
  ): CitedFile[] => {
    if (!summarized.citationsChecked) return findCitedSources(selected);
    const previous = selected.filter((block) => block.kind === "summary");
    const previousSources = findCitedSources(previous);
    const known = findKnownFiles(selected);
    const ownSources = findCitedFiles(
      summarized.body,
      findLibraryPaths(),
      known,
    );
    return mergeCitedFiles([...previousSources, ...ownSources]);
  };

  /**
   * Текст выжимки: слова модели (с пожеланием человека), вопросы и процитированные страницы —
   * кодом, схемы сжатых ходов — как есть, с картинками.
   */
  const buildSqueezedText = async (
    path: string,
    selected: readonly NoteBlock[],
    wish: string,
    id: number,
  ): Promise<string> => {
    const summarized = await buildModelSummary(selected, wish);
    // Вопросы и процитированные страницы берёт код: модель их теряла и придумывала.
    const summarySources = findSummarySources(summarized, selected);
    const withFacts = addSummaryFacts(
      summarized.body,
      selected,
      summarySources,
    );
    const withPrevious = appendPreviousDiagrams(withFacts, summarized.diagrams);
    // Модель не пересказывает схемы: переносим их из сжатых ходов как есть.
    const sources = selected.map((b) => ({
      label: toBlockRef(b),
      text: b.text,
    }));
    const withDiagrams = diagrams.appendMissingDiagrams(withPrevious, sources);
    const label = { kind: "summary", id } as const;
    const linked = await diagrams.addImageLinks(
      withDiagrams,
      label,
      path,
      ctx.render,
    );
    return linked.text;
  };

  /** Сжать выбранные блоки в выжимку и записать конспект; копия оригинала — в notes/.history/. */
  const squeezeNote = async (
    path: string,
    note: Note,
    selected: readonly NoteBlock[],
    wish: string,
  ): Promise<SqueezedNote> => {
    const id = nextSummaryId(note);
    const text = await buildSqueezedText(path, selected, wish, id);
    const drawn = findDrawnImages(selected, text, path);

    const backup = await backupNote(path);
    const updated = replaceWithSummary(note, selected, text);
    await writeNote(path, updated);
    await indexFile(store, path).catch(() => "skipped");

    const made =
      updated.blocks.find(
        (b): b is SummaryBlock => b.kind === "summary" && b.id === id,
      ) ?? null;
    // Перезагрузить чат из конспекта: сжатые ходы освобождают контекст.
    const { problem } = await openNote(path, updated);
    return { made, backup, drawn, problem };
  };

  /** Экран после сжатия: только команда, итог и сама выжимка — чтобы решить, оставить ли её. */
  const showSqueezed = async (
    arg: string,
    squeezed: SqueezedNote,
    backupLine: "with-backup" | "without-backup",
  ): Promise<void> => {
    screen.clear();
    line(muted(`› ${formatSqueezeCommand(arg)}`));
    const { made } = squeezed;
    line(good(`✓ ${made === null ? "сжато" : blockLabel(made)}`));
    if (backupLine === "with-backup")
      line(muted(`  оригинал: ${squeezed.backup.slice(HOME.length + 1)}`));
    if (squeezed.problem !== null) line(bad(`✗ ${squeezed.problem}`));
    await ctx.status();
    if (made !== null) ctx.printMarkdown(made.text);
  };

  /** Вернуть всё как до /squeeze: конспект из копии, без копии и без новых картинок; чат — из оригинала. */
  const rollBackSqueeze = async (
    path: string,
    original: Note,
    squeezed: SqueezedNote,
  ): Promise<void> => {
    await restoreBackup(path, squeezed.backup);
    for (const image of squeezed.drawn) await rm(image, { force: true });
    await indexFile(store, path).catch(() => "skipped");
    const { problem } = await openNote(path, original);
    if (problem !== null) line(bad(`✗ ${problem}`));
  };

  /** Блоки конспекта на экране: подпись хода или выжимки и текст, как ответ модели. */
  const printBlocks = (blocks: readonly NoteBlock[]): void => {
    for (const block of blocks) {
      line("");
      line(strong(blockLabel(block)));
      ctx.printMarkdown(toScreenText(block.text));
    }
  };

  /** Экран после /open: конспект на чистом экране, итог открытия — внизу, у приглашения к вопросу. */
  const showOpenedNote = async (
    arg: string,
    title: string,
    note: Note,
    opened: OpenedNote,
  ): Promise<void> => {
    screen.clear();
    line(muted(`› /open ${arg.trim()}`));
    line(strong(title));
    printBlocks(note.blocks);
    line("");
    line(good(describeOpened(title, opened.loaded)));
    if (opened.fitted.kind === "cut") line(...describeCut(opened.fitted));
    await ctx.status();
  };

  /**
   * Обновить конспект в поиске. Без эмбеддингов его не переиндексировать; тогда он уходит из индекса
   * целиком: лучше не найти конспект, чем найти удалённое.
   */
  const reindexEditedNote = async (path: string): Promise<void> => {
    try {
      await indexFile(store, path);
    } catch (error) {
      store.remove(keyFor(path));
      line(
        warn(`! конспект убран из поиска: ${describeError(error)}`),
        muted(" — /index вернёт его"),
      );
    }
  };

  const reportNoSuchTurns = (): void =>
    line(
      bad("✗ таких ходов в конспекте нет"),
      muted(" — /note покажет номера"),
    );

  /** План /del: ходы, которые отдельно не удалить, и то, что будет удалено. */
  const showDeletionPlan = ({ targets, merged }: DeletionPlan): void => {
    for (const turn of merged) line(...describeMerged(turn));
    if (targets.length === 0) {
      if (merged.length === 0) reportNoSuchTurns();
      return;
    }
    line(strong("будет удалено из конспекта:"));
    for (const target of targets) line("  ", describeTarget(target));
  };

  const askRollback = async (question: string): Promise<RollbackChoice> => {
    const reply = await ask(accent(`${question} Y/N (Enter — нет): `), true);
    return parseRollbackChoice(reply);
  };

  /** Удалить выбранное из файла, поиска и памяти чата; копия до удаления — в notes/.history/. */
  const deleteFromNote = async (
    path: string,
    selection: Selection,
  ): Promise<DeletedFromNote> => {
    // Файл читается заново: пока человек отвечал, фоновая проверка могла дописать в него замечания.
    const original = await readNote(path);
    const plan = planDeletion(original, selection);
    const updated = applyDeletion(original, plan);

    const backup = await backupNote(path);
    await writeNote(path, updated);
    await reindexEditedNote(path);
    // Среди найденного раньше могут быть удалённые ходы: /use отдал бы их модели.
    lastHits = [];

    const opened = await openNote(path, updated);
    return { original, updated, backup, opened };
  };

  /** Экран после удаления: конспект без удалённого, итог — внизу, у вопроса об откате. */
  const showDeleted = async (
    arg: string,
    path: string,
    deleted: DeletedFromNote,
  ): Promise<void> => {
    const { updated, backup, opened } = deleted;
    screen.clear();
    line(muted(`› /del ${arg.trim()}`));
    line(strong(noteTitle(updated, path)));
    printBlocks(updated.blocks);
    line("");
    line(good("✓ удалено; номера остальных ходов прежние"));
    line(muted(`  копия до удаления: ${backup.slice(HOME.length + 1)}`));
    if (opened.problem !== null) line(bad(`✗ ${opened.problem}`));
    if (opened.fitted.kind === "cut") line(...describeCut(opened.fitted));
    await ctx.status();
  };

  /** Вернуть всё как до /del: конспект из копии, поиск и память чата — из него же. */
  const rollBackDeletion = async (
    path: string,
    { original, updated, backup }: DeletedFromNote,
  ): Promise<void> => {
    await restoreBackup(path, backup);
    await reindexEditedNote(path);
    const { problem } = await openNote(path, original);

    const untouched = new Set(updated.blocks);
    const restored = original.blocks.filter((block) => !untouched.has(block));
    screen.clear();
    line(good("↩ удаление отменено: конспект и чат как были"));
    printBlocks(restored);
    line("");
    if (problem !== null) line(bad(`✗ ${problem}`));
    await ctx.status();
  };

  /** Спросить, откатить ли удаление, и сделать, как ответил человек. */
  const settleDeletion = async (
    path: string,
    deleted: DeletedFromNote,
  ): Promise<void> => {
    const choice = await askRollback("Откатить удаление?");
    switch (choice) {
      case "roll-back":
        await rollBackDeletion(path, deleted);
        return;
      case "keep":
        await dropBackup(deleted.backup);
        line(muted("удаление оставлено, копия убрана"));
        return;
      case "no-answer":
        // Ввод закончился (файл, труба): удаление остаётся, копия оригинала тоже.
        return;
      default: {
        const unhandled: never = choice;
        return unhandled;
      }
    }
  };

  /** Экран после отката: сжатые ходы как были и как сжать заново с пожеланием. */
  const showRolledBack = async (
    selected: readonly NoteBlock[],
    selectionArg: string,
  ): Promise<void> => {
    screen.clear();
    line(good("↩ сжатие отменено: конспект и чат как были"));
    printBlocks(selected);
    const again = formatSqueezeCommand(selectionArg);
    line("");
    line(
      muted("сжать заново с пожеланием: "),
      accent(`${again} <что сохранить или убрать>`),
    );
    await ctx.status();
  };

  return {
    ...ctx.subjectCommands,
    help: async (arg) => {
      const isStudying = await ctx.course.isStarted();
      const studySections = [ctx.course.help, ...ctx.subjectHelp];
      const isShort = isStudying && !/^(all|все)$/i.test(arg.trim());
      screen.show(
        isShort
          ? studyHelpView(studySections)
          : helpView([...HELP, ...studySections]),
      );
    },
    diagram: (arg) =>
      diagrams.runDiagramCommand(ctx.diagramSession(), arg, {
        ...ctx.diagramDeps,
        requestDiagram,
      }),
    side: async () => {
      const outcome = await openSplit();
      line(...describeSplitOutcome(outcome));
    },
    ghostty: async () => {
      const outcome = await openInGhostty();
      line(
        ...describeGhosttyOutcome(outcome, "продолжайте там, а здесь /quit"),
      );
    },
    ctx: async () => {
      await ctx.status();
      const history = bench.history();
      line(
        muted(
          `  сообщений в истории: ${history.length}, символов: ${history.reduce((n, m) => n + m.content.length, 0)}`,
        ),
      );
      const cost = bench.rulesCost();
      const { all, active } = bench.skills();
      line(
        muted(
          `  agent.md: ≈${cost.agent} ток. · каталог навыков (${all.length - active.size}): ≈${cost.catalog} · включённые навыки (${[...active].join(", ") || "нет"}): ≈${cost.active}`,
        ),
      );
      line(
        muted(
          `  инструменты: ${bench.toolsEnabled ? "включены" : "выключены (модель их не поддерживает)"}; автопоиск по библиотеке: ${bench.sourcesOn ? "вкл" : "выкл"}`,
        ),
      );
      line(muted(`  ${ctx.describeCloud()}`));
    },
    new: async () => {
      await ctx.keepUnsaved();
      bench.linkNote(null);
      const problem = await bench.start();
      line(
        problem === null
          ? good("✓ новый разговор (конспект отвязан)")
          : bad(`✗ ${problem}`),
      );
    },
    compact: async () => {
      // Без конспекта исходные ходы живут только в памяти: сжатие их потеряет.
      if (bench.note === null && bench.history().length > 0) {
        const reply = await ask(
          warn(
            "разговор не сохранён в конспект — после сжатия исходные ходы пропадут. Сохранить сначала? [Y/n] ",
          ),
        );
        if (!/^(n|no|н|нет)$/i.test((reply ?? "").trim())) await save("");
      }
      await ctx.saveIfUnsaved();
      line(muted("сжимаю разговор в памяти модели…"));
      const problem = await bench.compact();
      line(
        problem === null
          ? good("✓ контекст освобождён; конспект на диске не изменился")
          : bad(`✗ ${problem}`),
      );
    },
    skill: async (arg) => {
      const words = arg.trim().normalize("NFC");
      const { all, active } = bench.skills();
      if (words === "") {
        if (all.length === 0) {
          line(muted("навыков нет — создайте skills/<имя>.md (см. README)"));
          return;
        }
        const rows = nonEmpty(
          all.map((sk) => ({
            name: labelOr(sk.name, "навык"),
            description: sk.description,
            tokens: clampCount(estimateTokens(sk.body)),
            active: active.has(sk.name),
          })),
        );
        if (rows !== null) screen.show(skillsList(rows));
        return;
      }
      const off = /^(off|выкл)\s+/i.exec(words);
      const name = off === null ? words : words.slice(off[0].length).trim();
      if (!all.some((s) => s.name === name)) {
        line(bad(`✗ нет навыка ${name}`), muted(" — /skill покажет список"));
        return;
      }
      const problem = await bench.toggleSkill(name, off === null);
      line(
        problem === null
          ? good(`✓ навык «${name}» ${off === null ? "включён" : "выключен"}`)
          : bad(`✗ ${problem}`),
      );
    },
    rules: () => {
      const { all, problems, fired, signals } = bench.rules();
      const signalList = signals.length === 0 ? "нет" : signals.join(", ");
      line(muted(`признаки последнего вопроса: ${signalList}`));
      line(muted("правила модели (● — сработало на последний вопрос):"));
      for (const rule of all)
        line(describeRule(rule, fired.includes(rule.name)));
      for (const problem of problems) line(warn(`  ! rules.md: ${problem}`));
      const tools = bench.toolNames();
      const toolList = tools.length === 0 ? "нет" : tools.join(", ");
      line(muted(`инструменты последнего хода: ${toolList}`));
    },
    notes: showNotes,
    save: (arg) => save(arg),
    open: async (arg) => {
      const notes = await listNotes(bench.project);
      const picked = notes[Number(arg.trim()) - 1];
      if (picked === undefined) {
        line(
          bad(`✗ нет конспекта №${arg.trim()}`),
          muted(
            notes.length === 0
              ? " — конспектов пока нет, /save создаст"
              : ` — есть 1–${notes.length}, список: /notes`,
          ),
        );
        return;
      }
      await ctx.keepUnsaved();
      const note = await readNote(picked.path);
      const opened = await openNote(picked.path, note);
      if (opened.problem !== null) {
        line(bad(`✗ ${opened.problem}`));
        return;
      }
      await showOpenedNote(arg, picked.title, note, opened);
    },
    note: async () => {
      if (bench.note === null) {
        line(muted("разговор не привязан к конспекту — /save или /open"));
        return;
      }
      const note = await readNote(bench.note.path);
      line(strong(/^#\s+(.+)$/m.exec(note.header)?.[1] ?? bench.note.path));
      for (const block of note.blocks) {
        if (block.kind === "turn" && block.role === "assistant") continue;
        const answer =
          block.kind === "turn"
            ? note.blocks.find(
                (b) =>
                  b.kind === "turn" &&
                  b.role === "assistant" &&
                  b.n === block.n,
              )
            : undefined;
        const mark = answer === undefined ? "" : verdictMark(answer.text);
        line(
          "  ",
          noteBlockLabel(block),
          `  ${preview(previewText(block.text), 70)}`,
          ...(mark === "" ? [] : [muted(`  ${mark}`)]),
        );
      }
      const pending = bench.unsavedTurns();
      if (pending > 0)
        line(
          warn(
            `  ещё не сохранено: ${plural(pending, ["ход", "хода", "ходов"])} — /save`,
          ),
        );
      line(
        muted(
          "сжать: /squeeze 3-10 (ходы), /squeeze 3-10 -7 (кроме 7), /squeeze s1 12 (выжимка и ход), /squeeze (всё); после номеров — пожелание к выжимке",
        ),
      );
      line(
        muted("удалить: /del 7 (ход), /del 3-5 9 (ходы), /del s1 (выжимку)"),
      );
    },
    squeeze: async (arg) => {
      if (bench.note === null) {
        line(muted("сначала откройте конспект: /open <номер> или /save"));
        return;
      }
      await ctx.saveIfUnsaved();
      const path = bench.note.path;
      const note = await readNote(path);
      const request = parseSqueezeRequest(arg);
      const selection = parseSelection(request.selection, note);
      const selected = note.blocks.filter((b) => isSelected(b, selection));
      if (selected.length === 0) {
        reportNoSuchTurns();
        return;
      }
      line(muted(describeSqueezeStart(selected.length, request.wish)));

      const squeezed = await squeezeNote(path, note, selected, request.wish);
      await showSqueezed(arg, squeezed, "with-backup");

      const choice = await askRollback("Откатить результат сжатия?");
      switch (choice) {
        case "roll-back":
          await rollBackSqueeze(path, note, squeezed);
          await showRolledBack(selected, request.selection);
          return;
        case "keep":
          await dropBackup(squeezed.backup);
          await showSqueezed(arg, squeezed, "without-backup");
          return;
        case "no-answer":
          // Ввод закончился (файл, труба): выжимка остаётся, копия оригинала тоже.
          return;
        default: {
          const unhandled: never = choice;
          return unhandled;
        }
      }
    },
    del: async (arg) => {
      if (bench.note === null) {
        line(muted("сначала откройте конспект: /open <номер> или /save"));
        return;
      }
      await ctx.saveIfUnsaved();
      const path = bench.note.path;
      const note = await readNote(path);
      const selection = parseDeletion(arg, note);
      if (selection === null) {
        line(
          muted(
            "что удалить: /del 7 (ход), /del 3-5 9 (ходы), /del s1 (выжимку) — номера покажет /note",
          ),
        );
        return;
      }

      const plan = planDeletion(note, selection);
      showDeletionPlan(plan);
      if (plan.targets.length === 0) return;

      const reply = await ask(warn("Удалить? [y/N] "));
      if (!isYesAnswer(reply)) {
        line(muted("ничего не удалено"));
        return;
      }

      const deleted = await deleteFromNote(path, selection);
      await showDeleted(arg, path, deleted);
      await settleDeletion(path, deleted);
    },
    attach: async (arg) => {
      const paths = splitWords(arg).map((p) => resolve(expandPath(p)));
      if (paths.length === 0) {
        line(muted("укажите путь: /attach ~/Desktop/схема.png"));
        return;
      }
      await ctx.attach(paths);
    },
    shot: async () => {
      line(muted("выделите область экрана (Esc — отмена)…"));
      try {
        const file = await captureImage("shot");
        await ctx.attach([file]);
      } catch (error) {
        line(bad(`✗ ${describeError(error)}`));
      }
    },
    paste: async () => {
      try {
        await ctx.attach([await captureImage("paste")]);
      } catch (error) {
        line(bad(`✗ ${describeError(error)}`));
      }
    },
    drop: () => {
      bench.clearPending();
      line(muted("вложения убраны"));
    },
    index: async () => {
      await indexLibrary(store);
    },
    library: () => {
      const docs = store.docs();
      if (docs.length === 0) {
        line(
          muted(
            "библиотека пуста: положите PDF/MD/TXT в library/ и выполните /index",
          ),
        );
        return;
      }
      for (const doc of docs) line(`  ${doc.path} `, muted(`(${doc.chunks})`));
    },
    search: async (arg) => {
      if (arg.trim() === "") {
        line(
          muted(
            "/search <запрос> — в книгах и документах; /search notes <запрос> — в конспектах",
          ),
        );
        return;
      }
      lastHits = await searchLibrary(store, arg, true);
      if (lastHits.length > 0)
        line(
          muted(
            "отправить модели вместе со следующим вопросом: /use 1 3 (номера) или /use (все)",
          ),
        );
    },
    use: (arg) => {
      if (lastHits.length === 0) {
        line(muted("сначала найдите что-нибудь: /search <запрос>"));
        return;
      }
      const numbers =
        arg.trim() === ""
          ? lastHits.map((_, i) => i + 1)
          : arg
              .split(/[\s,]+/)
              .filter(Boolean)
              .map(Number);
      for (const n of numbers) {
        const hit = lastHits[n - 1];
        if (!Number.isInteger(n) || hit === undefined) {
          line(
            bad(`  ✗ нет результата №${n}`),
            muted(` (есть 1–${lastHits.length})`),
          );
          continue;
        }
        const fragment: DocumentAttachment = {
          kind: "text",
          path: cite(hit),
          text: hit.text,
          origin: { kind: "hit", n },
        };
        bench.attach(fragment);
        line(attachmentLine(fragment));
      }
      line(muted("теперь задайте вопрос — фрагменты уйдут вместе с ним"));
    },
    think: (arg) => {
      const word = arg.trim().toLowerCase();
      const mode = /^(auto|авто)$/.test(word) ? "auto" : parseSwitch(word);
      if (mode !== null) bench.thinkMode = mode;
      else if (word !== "") {
        line(muted("/think on | off | auto"));
        return;
      }
      const what = {
        on: "на каждом ходе (медленнее, для сложной отладки)",
        off: "только по «Подумай» в вопросе",
        auto: "по «Подумай», ключевым словам (не работает, греется, что выбрать…) и длинным вопросам",
      };
      line(muted(`рассуждения: ${what[bench.thinkMode]}`));
    },
    "review-note": async (arg) => {
      const path = await findReviewPath(arg.trim());
      if (path === undefined) {
        line(
          muted(
            "/review-note [номер из /notes | путь] — без аргумента проверяется текущий конспект",
          ),
        );
        return;
      }
      if (bench.note?.path === path) await ctx.saveIfUnsaved();
      const fixed = await reviewNote(path, {
        ...screen.report,
        color: paint.color,
        store,
        reviewer: bench.subject.reviewer,
      });
      if (fixed > 0 && bench.note?.path === path)
        line(
          muted(
            "этот конспект открыт: /open, чтобы продолжить разговор с исправленным текстом",
          ),
        );
    },
    graph: async (arg) =>
      graphCommand(arg, store, screen.report, libraryOf(bench.subject)),
    plan: async (arg) => planCommand(arg, line, libraryOf(bench.subject)),
    review: (arg) => ctx.review(arg),
    sources: (arg) => {
      const word = arg.trim();
      bench.sourcesOn =
        word === "" ? !bench.sourcesOn : parseSwitch(word) === "on";
      line(
        muted(`автопоиск по библиотеке: ${bench.sourcesOn ? "вкл" : "выкл"}`),
      );
    },
    project: async (arg) => {
      const projects = await listProjects();
      const trimmed = arg.trim();
      if (trimmed === "" && projects.length === 0) {
        line(muted("проектов нет — создайте: /project new <имя>"));
        return;
      }
      if (trimmed === "") {
        const current =
          bench.project === null ? "" : ` · текущий: ${bench.project}`;
        line(`проекты: ${projects.join(", ")}${current}`);
        return;
      }
      if (/^(off|-|выкл|нет)$/i.test(trimmed)) return switchProject(null);
      const creating = /^(new|новый|создать)\s+/i.exec(trimmed);
      if (creating !== null) {
        const name = trimmed.slice(creating[0].length).trim();
        if (name === "") {
          line(
            muted(
              `/project new <имя>, например /project new ${bench.subject.project.example}`,
            ),
          );
          return;
        }
        const reply = await ask(muted("цель проекта (Enter — пропустить): "));
        const goal = (reply ?? "").trim();
        const { project } = bench.subject;
        const slug = await createProject(
          name,
          goal === "" ? placeholderGoal(project.noun) : goal,
          project.template,
        );
        line(good(`✓ создан projects/${slug}/README.md`));
        return switchProject(slug);
      }
      const slug = projects.includes(trimmed) ? trimmed : slugify(trimmed);
      if (!projects.includes(slug)) {
        line(
          bad(`✗ нет проекта ${slug}`),
          muted(
            ` — создать: /project new ${trimmed}; выйти из проекта: /project off`,
          ),
        );
        return;
      }
      await switchProject(slug);
    },
  };
}
