/**
 * Команды библиотеки и графа знаний (`/index`, `/search`, `/graph`, `/plan`).
 *
 * Зачем: одни и те же команды работают в двух местах — `wb …` в оболочке и в чате, — поэтому они
 * в одном модуле, а не в двух копиях.
 */
import { resolve } from "node:path";

import { config, HOME } from "../config.js";
import { out, paint, plainReport, show } from "../console.js";
import { addBook, type AddBookOutcome } from "../kb/add-book.js";
import type { SubjectLibrary } from "../kb/catalog.js";
import { extractPages } from "../kb/extract.js";
import { buildAllTocs, buildTopic, ollamaJson } from "../kb/graph-build.js";
import {
  type Graph,
  lessonPlan,
  levels,
  loadGraph,
  loadTocs,
  saveGraph,
  topicConcepts,
} from "../kb/graph.js";
import { reviewGraph } from "../kb/graph-review.js";
import { indexAll, type IndexReport } from "../kb/ingest.js";
import { cite, searchKnowledge } from "../kb/search.js";
import type { Hit, KnowledgeStore } from "../kb/store.js";
import type { BookToc } from "../kb/toc.js";
import {
  findTurnOf,
  type Note,
  noteTitle,
  readNote,
  turnText,
} from "../notes.js";
import { findCommand, runCommand } from "../platform/command.js";
import { detectOs } from "../platform/system.js";
import { listSkills } from "../skills.js";
import {
  accent,
  bad,
  good,
  muted,
  nonEmpty,
  plural,
  searchHits,
  strong,
  warn,
  type HitRow,
  type Part,
  type Report,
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
  await graphCommand("toc", store, plainReport, library);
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

/** `notes <запрос>` ищет в конспектах (journal/ и notes/ проектов); иначе — в книгах и даташитах. */
export async function searchLibrary(
  store: KnowledgeStore,
  query: string,
  numbered = false,
): Promise<Hit[]> {
  const notesPrefix = /^(notes|конспекты)\s+/i.exec(query.trim());
  const found =
    notesPrefix === null
      ? (await searchKnowledge(store, query, 5)).map((hit) => ({
          hit,
          row: { cite: cite(hit), score: hit.score, text: hit.text },
        }))
      : await searchNoteTurns(store, query.trim().slice(notesPrefix[0].length));
  const rows = nonEmpty(found.map((f) => f.row));
  if (rows === null) out("Ничего не найдено.");
  else show(searchHits(rows, numbered));
  return found.map((f) => f.hit);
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
  readonly hit: Hit;
  readonly row: HitRow;
}

/** Результат /search notes и сколько ещё раз в других ходах задавали тот же вопрос. */
interface NoteResult {
  readonly turn: FoundTurn;
  readonly repeats: number;
}

const MAX_NOTE_RESULTS = 5;

/**
 * Конспекты ищутся по ходам: несколько фрагментов одного хода — один результат с лучшей похожестью,
 * в строке — проект, название и номер хода, а /use отдаёт модели ход целиком (вопрос и ответ).
 * Один и тот же вопрос, заданный в разных ходах, — один результат (лучший) с пометкой, сколько
 * ещё раз его задавали: иначе повторы вытесняют из пяти мест другие ответы.
 */
async function searchNoteTurns(
  store: KnowledgeStore,
  query: string,
): Promise<{ hit: Hit; row: HitRow }[]> {
  const fragments = await searchKnowledge(store, query, 15, 0, "notes");
  const found = await findTurns(fragments);
  const distinct = dropRepeatedTurns(found);
  const results = mergeSameQuestions(distinct);
  const best = results.slice(0, MAX_NOTE_RESULTS);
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
      hit: fragment,
      row: { cite: cite(fragment), score: fragment.score, text: fragment.text },
    };
  }
  const label = `${noteHome(fragment.path)} · «${noteTitle(note, fragment.path)}» · ход ${n}`;
  const text = turnText(note, n);
  const hit = {
    path: `${fragment.path} · ход ${n}`,
    page: null,
    text,
    score: fragment.score,
  };
  return {
    turnKey: `${fragment.path}#${n}`,
    question: findQuestion(note, n),
    hit,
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

function describeNoteResult({ turn, repeats }: NoteResult): {
  hit: Hit;
  row: HitRow;
} {
  if (repeats === 0) return { hit: turn.hit, row: turn.row };
  const cite = `${turn.row.cite} · этот вопрос ещё в ${plural(repeats, ["ходе", "ходах", "ходах"])}`;
  return { hit: turn.hit, row: { ...turn.row, cite } };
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

/** Методика графа — тело навыка skills/граф-знаний.md (чат следует ей же). */
async function loadGraphSkill(): Promise<string> {
  const skills = await listSkills();
  return skills.find((s) => s.name === "граф-знаний")?.body ?? "";
}

/** Оглавления книг; пусто, если их ещё не собирали. */
async function loadTocsOrEmpty(): Promise<BookToc[]> {
  const tocs = await loadTocs();
  return tocs ?? [];
}

/**
 * `/graph verify|unverify <что>`: пометка «проверено» на понятиях темы или на одном понятии.
 * Пересборка темы не удаляет и не меняет проверенный узел — так правки после проверки и ручные
 * правки не теряются.
 */
async function markVerified(
  what: string,
  verified: boolean,
  say: Report["say"],
): Promise<void> {
  const graph = await loadGraph();
  const matched = [
    ...topicConcepts(graph, what),
    ...graph.concepts.filter((c) => c.id === what),
  ];
  const ids = new Set(matched.map((c) => c.id));
  if (ids.size === 0) {
    say(warn(`! в графе нет «${what}»`));
    return;
  }
  const concepts = graph.concepts.map((c) =>
    ids.has(c.id) ? { ...c, verified } : c,
  );
  const tocs = await loadTocsOrEmpty();
  await saveGraph({ concepts }, tocs);
  const titles = graph.concepts
    .filter((c) => ids.has(c.id))
    .map((c) => c.title);
  say(
    good(
      `✓ ${verified ? "отмечено проверенным" : "снята отметка"}: ${titles.join(", ")}`,
    ),
  );
}

/** Сводка графа: понятия по уровням, темы и ошибки порядка. */
function showGraphSummary(graph: Graph, say: Report["say"]): void {
  const { level, errors } = levels(graph);
  const max = Math.max(...level.values());
  say(
    strong(`граф знаний: ${graph.concepts.length} понятий, ${max} уровней`),
    muted(" · knowledge/граф.md"),
  );
  for (let l = 1; l <= max; l++) {
    const titles = graph.concepts
      .filter((c) => level.get(c.id) === l)
      .map((c) => `${c.title}${c.verified === true ? " ✓" : ""}`);
    say("  ", accent(String(l)), ` ${titles.join(" · ")}`);
  }
  const topics = [...new Set(graph.concepts.flatMap((c) => c.topics))];
  say(
    muted(
      `темы: ${topics.map((t) => `«${t}»`).join(", ")} · ✓ — проверено (/graph verify), пересборка не трогает`,
    ),
  );
  for (const e of errors) say(warn(`  ! ${e}`));
}

/** `/graph`, `wb graph …`: без аргумента — сводка; `toc` — оглавления; `build <тема>` — собрать граф; `review` — проверить облачной моделью; `render` — граф.md из граф.json. */
export async function graphCommand(
  arg: string,
  store: KnowledgeStore,
  report: Report,
  library: SubjectLibrary,
): Promise<void> {
  const say = report.say;
  const [sub = "", ...rest] = arg.trim().split(/\s+/);
  if (sub === "toc") {
    say("собираю оглавления книг из library/…");
    const tocs = await buildAllTocs(say, library);
    say(good(`✓ ${tocs.length} книг → knowledge/оглавления.md`));
    return;
  }
  if (sub === "review") {
    await reviewGraph(
      { ...report, color: paint.color },
      rest.join(" "),
      library,
    );
    return;
  }
  if (sub === "verify" || sub === "unverify") {
    const what = rest.join(" ").trim();
    if (what === "") {
      say(muted(`/graph ${sub} <тема | понятие | id>`));
      return;
    }
    await markVerified(what, sub === "verify", say);
    return;
  }
  if (sub === "render") {
    // После ручных правок или git restore -p граф.json пересобрать читаемый граф.md.
    const graph = await loadGraph();
    const tocs = await loadTocsOrEmpty();
    await saveGraph(graph, tocs);
    say(good("✓ knowledge/граф.md пересобран из граф.json"));
    return;
  }
  if (sub === "build") {
    const topic = rest.join(" ").trim();
    if (topic === "") {
      say(
        muted(
          `/graph build <тема> — например: /graph build ${library.topicExample}`,
        ),
      );
      return;
    }
    const skill = await loadGraphSkill();
    const stats = await buildTopic(topic, {
      ask: ollamaJson,
      store,
      out: say,
      skill,
      library,
    });
    say(
      good(
        `✓ «${topic}»: ${stats.concepts} понятий, ${stats.sources} источников, ${stats.seconds.toFixed(0)} с → knowledge/граф.md`,
      ),
    );
    for (const r of stats.rejected) say(warn(`  ! ${r}`));
    for (const c of stats.cyclesBroken)
      say(warn(`  ! убрана стрелка, замыкавшая цикл: ${c}`));
    say(muted(`план уроков: /plan ${topic}`));
    return;
  }
  const graph = await loadGraph();
  if (graph.concepts.length === 0) {
    say(muted("граф пуст — /graph build <тема> (оглавления: /graph toc)"));
    return;
  }
  showGraphSummary(graph, say);
}

export async function planCommand(
  goal: string,
  say: (...parts: Part[]) => void,
  library: SubjectLibrary,
): Promise<void> {
  if (goal.trim() === "") {
    say(muted(`/plan <цель> — например: /plan ${library.goalExample}`));
    return;
  }
  const tocs = await loadTocsOrEmpty();
  const graph = await loadGraph();
  say(lessonPlan(graph, tocs, goal.trim()));
}
