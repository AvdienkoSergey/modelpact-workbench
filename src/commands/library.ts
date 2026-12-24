/**
 * Библиотека: команды `wb index`, `wb search`, `wb add`, `wb toc` и индексация при старте чата.
 *
 * Зачем: чат сам находит файлы, которые человек положил в library/, поэтому индексация нужна
 * и ему, и командам оболочки: она в одном модуле, а не в двух копиях.
 */
import { resolve } from "node:path";

import { config, HOME } from "../config.js";
import { out, show } from "../console.js";
import { addBook, type AddBookOutcome } from "../kb/add-book.js";
import type { SubjectLibrary } from "../kb/catalog.js";
import { extractPages } from "../kb/extract.js";
import { indexAll, type IndexReport } from "../kb/ingest.js";
import { cite, searchKnowledge } from "../kb/search.js";
import type { Hit, KnowledgeStore } from "../kb/store.js";
import { buildAllTocs } from "../kb/toc-store.js";
import {
  findTurnOf,
  type Note,
  noteTitle,
  readNote,
  turnText,
} from "../notes.js";
import { findCommand, runCommand } from "../platform/command.js";
import { detectOs } from "../platform/system.js";
import {
  bad,
  good,
  muted,
  nonEmpty,
  plural,
  searchHits,
  strong,
  warn,
  type HitRow,
} from "../ui/index.js";

/** Итог индексации одной строкой: сколько файлов добавлено, пропущено, с ошибкой. */
function describeIndexSummary(
  report: IndexReport,
  stats: { readonly docs: number; readonly chunks: number },
): string {
  const counts = [
    `новых/изменённых: ${report.added.length}`,
    `без изменений: ${report.unchanged}`,
    `удалено: ${report.removed.length}`,
    `пропущено (формат): ${report.skipped.length}`,
  ];
  const withFailures =
    report.failed.length > 0
      ? [...counts, `с ошибкой: ${report.failed.length}`]
      : counts;
  return ` ${withFailures.join(", ")}. Всего файлов ${stats.docs}, фрагментов ${stats.chunks}. `;
}

/** Индексирует библиотеку и конспекты; false — если хоть один файл не проиндексировался. */
export async function indexLibrary(store: KnowledgeStore): Promise<boolean> {
  out(muted(`Индексирую library/ и journal/ моделью ${config.models.embed}…`));
  const started = Date.now();
  const report = await indexAll(store, {
    info: (line) => out(muted(line)),
    warn: (line) => out(warn(line)),
  });
  const stats = store.stats();
  const seconds = (Date.now() - started) / 1000;

  // Пропуски и ошибки — до итога: итог последней строкой, и «✓» не стоит над ошибками.
  for (const skipped of report.skipped) out(muted(`  пропущен: ${skipped}`));
  for (const failure of report.failed)
    out(bad(`  ошибка ${failure.path}: ${failure.error}`));
  const succeeded = report.failed.length === 0;
  out(
    succeeded ? good("✓") : bad("✗"),
    describeIndexSummary(report, stats),
    muted(`${seconds.toFixed(1)} с`),
  );
  return succeeded;
}

/**
 * Новые и изменённые файлы — в поиск при старте чата. Если менять нечего, молчит; `signal` (Ctrl+C)
 * откладывает оставшиеся файлы до следующего запуска.
 */
export async function indexNewFiles(
  store: KnowledgeStore,
  signal: AbortSignal,
): Promise<void> {
  const log = {
    info: (text: string) => out(muted(`${text} (Ctrl+C — отложить)`)),
    warn: (text: string) => out(warn(text)),
  };
  const report = await indexAll(store, log, signal);
  for (const { path, error } of report.failed)
    out(warn(`! ${path} не попал в поиск: ${error}`));
  if (report.added.length > 0)
    out(good("✓"), muted(` теперь есть в поиске: ${report.added.join(", ")}`));
}

/**
 * `wb add <pdf> [имя]`: книга в library/ (скан — через OCR), затем индекс и оглавления.
 * false — книга не добавлена (не PDF, имя занято, нужен ocrmypdf) или индекс не собрался.
 */
export async function addBookCommand(
  args: readonly string[],
  store: KnowledgeStore,
  library: SubjectLibrary,
): Promise<boolean> {
  const [source, ...nameWords] = args;
  if (source === undefined) {
    out(
      muted(
        "wb add <путь к pdf> [имя] — например: wb add ~/Downloads/book.pdf book",
      ),
    );
    return false;
  }
  const os = detectOs();
  const outcome = await addBook(
    source,
    nameWords.length === 0 ? undefined : nameWords.join(" "),
    {
      libraryDir: config.paths.library,
      backupDir: resolve(config.paths.data, "scans"),
      os,
      readPageTexts: async (pdf) =>
        (await extractPages(pdf)).map((page) => page.text),
      findOcr: (ocrArgs) => findCommand("ocrmypdf", ocrArgs, os),
      run: (cmd) => runCommand(cmd, { maxBuffer: 64 * 1024 * 1024 }),
      say: (line) => out(muted(line)),
    },
  );
  showAddOutcome(outcome);
  if (outcome.kind !== "added") return false;
  const indexed = await indexLibrary(store);
  await tocCommand(library);
  return indexed;
}

function showAddOutcome(outcome: AddBookOutcome): void {
  switch (outcome.kind) {
    case "added": {
      const how = outcome.recognized
        ? "распознана OCR"
        : `текст есть на ${outcome.layer.withText} из ${outcome.layer.total} страниц`;
      out(
        good("✓"),
        ` ${outcome.file} — id книги `,
        strong(outcome.id),
        muted(` (${how})`),
      );
      return;
    }
    case "needs-ocr":
      out(
        warn(
          `! скан без OCR: текст только на ${outcome.layer.withText} из ${outcome.layer.total} страниц. Нужен ocrmypdf с русским языком:`,
        ),
      );
      out(`  ${outcome.install}`);
      out(muted("  затем снова wb add с теми же аргументами"));
      if (outcome.manual !== null)
        out(muted(`  или вручную: ${outcome.manual}`));
      return;
    case "refused":
      out(bad(`✗ ${outcome.reason}`));
  }
}

/** Сколько результатов показывает `wb search`. */
const MAX_RESULTS = 5;

const toHitRow = (hit: Hit): HitRow => ({
  cite: cite(hit),
  score: hit.score,
  text: hit.text,
});

async function searchBooks(
  store: KnowledgeStore,
  query: string,
): Promise<HitRow[]> {
  const hits = await searchKnowledge(store, query, MAX_RESULTS);
  return hits.map(toHitRow);
}

/** `notes <запрос>` ищет в конспектах (journal/ и notes/ проектов); иначе — в книгах и даташитах. */
export async function searchLibrary(
  store: KnowledgeStore,
  query: string,
): Promise<void> {
  const trimmed = query.trim();
  const notesPrefix = /^(notes|конспекты)\s+/i.exec(trimmed);
  const found =
    notesPrefix === null
      ? await searchBooks(store, trimmed)
      : await searchNoteTurns(store, trimmed.slice(notesPrefix[0].length));
  const rows = nonEmpty(found);
  if (rows === null) out("Ничего не найдено.");
  else show(searchHits(rows));
}

/** Где лежит конспект: проект или журнал — по пути `projects/<проект>/notes/…`. */
const noteHome = (path: string): string =>
  /^projects\/([^/]+)\//.exec(path)?.[1] ?? "журнал";

/** Найденный ход конспекта (или фрагмент, ход которого не узнали) — до склейки повторов. */
interface FoundTurn {
  /** Ход или фрагмент: несколько фрагментов одного хода — один результат. */
  readonly turnKey: string;
  /** Вопрос хода без регистра и лишних пробелов; null — ход не узнан. */
  readonly question: string | null;
  readonly row: HitRow;
}

/** Результат wb search notes и сколько ещё раз в других ходах задавали тот же вопрос. */
interface NoteResult {
  readonly turn: FoundTurn;
  readonly repeats: number;
}

/**
 * Конспекты ищутся по ходам: несколько фрагментов одного хода — один результат с лучшей похожестью,
 * в строке — проект, название и номер хода.
 * Один и тот же вопрос, заданный в разных ходах, — один результат (лучший) с пометкой, сколько
 * ещё раз его задавали: иначе повторы вытесняют из пяти мест другие ответы.
 */
async function searchNoteTurns(
  store: KnowledgeStore,
  query: string,
): Promise<HitRow[]> {
  const fragments = await searchKnowledge(store, query, 15, 0, "notes");
  const found = await findTurns(fragments);
  const distinct = dropRepeatedTurns(found);
  const results = mergeSameQuestions(distinct);
  const best = results.slice(0, MAX_RESULTS);
  return best.map(describeNoteResult);
}

/** Фрагменты → ходы конспектов; каждый конспект читается один раз. */
async function findTurns(fragments: readonly Hit[]): Promise<FoundTurn[]> {
  const notes = new Map<string, Note | null>();
  const turns: FoundTurn[] = [];
  for (const fragment of fragments) {
    if (!notes.has(fragment.path)) {
      const note = await readNote(resolve(HOME, fragment.path)).catch(
        () => null,
      );
      notes.set(fragment.path, note);
    }
    const turn = describeFragmentTurn(
      fragment,
      notes.get(fragment.path) ?? null,
    );
    turns.push(turn);
  }
  return turns;
}

function describeFragmentTurn(fragment: Hit, note: Note | null): FoundTurn {
  const n = note === null ? null : findTurnOf(note, fragment.text);
  if (note === null || n === null) {
    return {
      turnKey: `${fragment.path}#${fragment.text}`,
      question: null,
      row: toHitRow(fragment),
    };
  }
  const label = `${noteHome(fragment.path)} · «${noteTitle(note, fragment.path)}» · ход ${n}`;
  const text = turnText(note, n);
  return {
    turnKey: `${fragment.path}#${n}`,
    question: findQuestion(note, n),
    row: {
      cite: label,
      score: fragment.score,
      text: text.replace(/[#*]+/g, ""),
    },
  };
}

/** Первый (лучший) фрагмент каждого хода; фрагментов не больше 15, поэтому findIndex. */
function dropRepeatedTurns(turns: readonly FoundTurn[]): FoundTurn[] {
  return turns.filter(
    (turn, i) =>
      turns.findIndex((other) => other.turnKey === turn.turnKey) === i,
  );
}

/** Ходы с одним вопросом — один результат: лучший ход и число остальных. */
function mergeSameQuestions(turns: readonly FoundTurn[]): NoteResult[] {
  const sameQuestion =
    (turn: FoundTurn) =>
    (other: FoundTurn): boolean =>
      turn.question !== null && other.question === turn.question;
  const isFirstAsked = (turn: FoundTurn, i: number): boolean =>
    turn.question === null || turns.findIndex(sameQuestion(turn)) === i;
  const firsts = turns.filter(isFirstAsked);
  return firsts.map((turn) => ({
    turn,
    repeats:
      turns.filter(sameQuestion(turn)).length -
      (turn.question === null ? 0 : 1),
  }));
}

function describeNoteResult({ turn, repeats }: NoteResult): HitRow {
  if (repeats === 0) return turn.row;
  const cite = `${turn.row.cite} · этот вопрос ещё в ${plural(repeats, ["ходе", "ходах", "ходах"])}`;
  return { ...turn.row, cite };
}

/** Вопрос хода без регистра и лишних пробелов — по нему узнаём повтор. */
function findQuestion(note: Note, n: number): string | null {
  const asked = note.blocks.find(
    (b) => b.kind === "turn" && b.role === "user" && b.n === n,
  );
  return asked === undefined
    ? null
    : asked.text.replace(/\s+/g, " ").trim().toLocaleLowerCase("ru");
}

/** `wb toc`: оглавления всех книг library/ → knowledge/. */
export async function tocCommand(library: SubjectLibrary): Promise<void> {
  out(muted("собираю оглавления книг из library/…"));
  const tocs = await buildAllTocs((text) => out(muted(text)), library);
  out(good(`✓ ${tocs.length} книг → knowledge/оглавления.md`));
}
