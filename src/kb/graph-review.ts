/**
 * Проверяет граф знаний облачной моделью (`/graph review`) — только по просьбе человека.
 *
 * Зачем: локальная 12B-модель кладёт в граф плохие источники (эффект Холла для «магнитного поля
 * тока», приложение о реле для «напряжения») и пропускает главные (Ландсберг XII). Модель сильнее
 * находит и исправляет это.
 *
 * Как: проверяющий получает граф и оглавления всех книг с номерами разделов и предлагает правки.
 * Ссылаться он может только на номер раздела — страницы ставит код, роль задаёт книга, цикл в
 * предпосылках отклоняется. Принятые правки идут прямо в граф; прежняя версия — в индекс git, так
 * что правки отбираются через `git diff` / `git restore -p`, как у конспектов.
 */
import { existsSync } from "node:fs";
import { relative } from "node:path";

import { config } from "../config.js";
import { git, runClaude } from "../review-note.js";
import { NO_LIBRARY, type SubjectLibrary } from "./catalog.js";
import {
  describeBookRoles,
  parseModelLab,
  parseStringList,
  roleOf,
} from "./graph-build.js";
import {
  checkSource,
  describeCycle,
  graphFile,
  levels,
  loadGraph,
  loadTocs,
  norm,
  saveGraph,
  slug,
  topicConcepts,
  type Concept,
  type Graph,
  type Lab,
  type Source,
} from "./graph.js";
import type { BookToc, TocEntry } from "./toc.js";
import { bad, good, muted, type Report } from "../ui/text.js";

const GRAPH_OPS = [
  "remove_source",
  "add_source",
  "set_requires",
  "add_concept",
  "set_summary",
  "set_lab",
] as const;

interface EditTarget {
  /** id понятия или точное название (для нового понятия — название). */
  readonly concept: string;
  readonly reason: string;
}

/** Правка от проверяющего; у каждой операции только свои поля. */
export type GraphEdit = EditTarget &
  (
    | {
        readonly op: "remove_source" | "add_source";
        /** Номер раздела оглавления: `landsberg#12`. */ readonly toc: string;
      }
    | { readonly op: "set_requires"; readonly requires: readonly string[] }
    | {
        readonly op: "add_concept";
        readonly summary: string;
        readonly requires: readonly string[];
      }
    | { readonly op: "set_summary"; readonly summary: string }
    | { readonly op: "set_lab"; readonly lab: Lab | null }
  );

export type GraphOp = GraphEdit["op"];

const LAB_SCHEMA = {
  type: "object",
  properties: {
    goal: { type: "string" },
    parts: { type: "array", items: { type: "string" } },
    steps: { type: "array", items: { type: "string" } },
    measure: { type: "array", items: { type: "string" } },
    safety: { type: "string" },
  },
  required: ["goal", "parts", "steps", "measure", "safety"],
};

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    edits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: [...GRAPH_OPS] },
          concept: { type: "string" },
          toc: { type: "string" },
          requires: { type: "array", items: { type: "string" } },
          summary: { type: "string" },
          lab: LAB_SCHEMA,
          reason: { type: "string" },
        },
        required: ["op", "concept", "reason"],
      },
    },
  },
  required: ["summary", "edits"],
};

/** Промпт проверяющего граф: общие правила ядра, тема, роли книг и лабораторная — от предмета. */
export const buildGraphReviewSystem = (
  tocs: readonly BookToc[],
  library: SubjectLibrary,
): string =>
  [
    `Ты проверяешь учебный граф знаний${library.topic === "" ? "" : ` по ${library.topic}`}: понятия, стрелки «сначала нужно понять» (requires) и источники из книг. Пиши по-русски.`,
    `Роли книг: ${describeBookRoles(tocs, library)}.`,
    "Источник хорош, если понятие — главная тема раздела, а не случайное упоминание. Для каждого понятия по возможности источник каждой роли: теория, закрепление, практика.",
    "Правки: remove_source — убрать неподходящий источник (toc — его номер); add_source — добавить раздел (toc — номер из оглавлений ниже, ТОЛЬКО оттуда);",
    "set_requires — заменить предпосылки понятия (requires — id или названия понятий графа; только более простые понятия);",
    "add_concept — добавить пропущенную ступеньку (concept — название, summary, requires); источники к нему — отдельными add_source с concept = это название;",
    `set_summary — исправить суть понятия; set_lab — исправить лабораторную (${library.labRule}).`,
    // Короткие причины — главный способ ускорить ответ: ответ с 31 правкой и причинами в абзац шёл 24 минуты.
    "В reason — до 15 слов, почему. Не трогай то, что верно. Не больше 40 правок. Если правок нет — пустой список edits. В summary — 2–3 предложения об общем состоянии графа.",
  ].join("\n");

/** Номер раздела для проверяющего: книга#номер в оглавлении. */
export const tocId = (book: string, index: number): string =>
  `${book}#${index}`;

export function parseTocId(
  id: string,
  tocs: readonly BookToc[],
): { toc: BookToc; index: number } | null {
  const m = /^([a-z]+)#(\d+)$/.exec(id.trim());
  if (m === null) return null;
  const toc = tocs.find((t) => t.id === m[1]);
  const index = Number(m[2]);
  return toc?.entries[index] === undefined ? null : { toc, index };
}

/** Источник для проверяющего — номером раздела, если раздел есть в оглавлении. */
function describeSourceRef(s: Source, tocs: readonly BookToc[]): string {
  const toc = tocs.find((t) => t.id === s.book);
  const i =
    toc?.entries.findIndex((e) => e.title === s.section && e.from === s.from) ??
    -1;
  return i < 0 ? `${s.book}:«${s.section}»` : tocId(s.book, i);
}

const describeNumberedEntry = (book: string, e: TocEntry, i: number): string =>
  `${tocId(book, i)} ${"  ".repeat(Math.max(0, e.level - 1))}${e.title} — стр. ${e.from}–${e.to}`;

/** Текст запроса: граф (источники номерами разделов) и все оглавления с номерами. */
export function reviewPrompt(graph: Graph, tocs: readonly BookToc[]): string {
  const { level } = levels(graph);
  const concepts = graph.concepts.map((c) => ({
    id: c.id,
    title: c.title,
    level: level.get(c.id) ?? 1,
    summary: c.summary,
    requires: c.requires,
    sources: c.sources.map(
      (s) =>
        `${describeSourceRef(s, tocs)} ${s.role}: «${s.section}» стр. ${s.from}–${s.to}`,
    ),
    lab: c.lab?.goal ?? null,
  }));
  const tocText = tocs
    .map(
      (t) =>
        `## ${t.id} — ${t.title}\n${t.entries.map((e, i) => describeNumberedEntry(t.id, e, i)).join("\n")}`,
    )
    .join("\n\n");
  return `ГРАФ ЗНАНИЙ\n${JSON.stringify(concepts, null, 1)}\n\nОГЛАВЛЕНИЯ КНИГ (номер раздела — страницы PDF)\n${tocText}`;
}

// ── Применение правок ──

type EditOutcome =
  | { readonly kind: "applied"; readonly graph: Graph }
  | { readonly kind: "rejected"; readonly why: string };

const applied = (graph: Graph): EditOutcome => ({ kind: "applied", graph });
const rejected = (why: string): EditOutcome => ({ kind: "rejected", why });

const findConcept = (graph: Graph, ref: string): Concept | undefined =>
  graph.concepts.find((c) => c.id === ref.trim()) ??
  graph.concepts.find((c) => norm(c.title) === norm(ref));

const replaceConcept = (graph: Graph, concept: Concept): Graph => ({
  concepts: graph.concepts.map((c) => (c.id === concept.id ? concept : c)),
});

const findMissing = (graph: Graph, refs: readonly string[]): string[] =>
  refs.filter((r) => findConcept(graph, r) === undefined);

/** id понятий по ссылкам; вызывать после findMissing. */
const resolveIds = (graph: Graph, refs: readonly string[]): string[] =>
  refs.map((r) => findConcept(graph, r)!.id);

function addConcept(
  graph: Graph,
  edit: Extract<GraphEdit, { op: "add_concept" }>,
  topic: string,
): EditOutcome {
  const title = edit.concept.trim();
  if (title === "") return rejected("пустое название");
  const exists =
    findConcept(graph, title) !== undefined ||
    graph.concepts.some((c) => c.id === slug(title));
  if (exists) return rejected(`понятие «${title}» уже есть`);
  const missing = findMissing(graph, edit.requires);
  if (missing.length > 0)
    return rejected(`предпосылки не найдены: ${missing.join(", ")}`);
  const concept: Concept = {
    id: slug(title),
    title,
    summary: edit.summary,
    requires: resolveIds(graph, edit.requires),
    sources: [],
    topics: [topic],
  };
  return applied({ concepts: [...graph.concepts, concept] });
}

function editSource(
  graph: Graph,
  concept: Concept,
  edit: Extract<GraphEdit, { op: "add_source" | "remove_source" }>,
  tocs: readonly BookToc[],
  library: SubjectLibrary,
): EditOutcome {
  const ref = parseTocId(edit.toc, tocs);
  if (ref === null) return rejected(`раздела «${edit.toc}» нет в оглавлениях`);
  const entry = ref.toc.entries[ref.index]!;
  if (edit.op === "remove_source") {
    const left = concept.sources.filter(
      (s) => !(s.book === ref.toc.id && s.section === entry.title),
    );
    if (left.length === concept.sources.length)
      return rejected(`у «${concept.title}» нет источника ${edit.toc}`);
    return applied(replaceConcept(graph, { ...concept, sources: left }));
  }
  // Страницы даёт оглавление, роль — книга: проверяющий называет только раздел.
  const source: Source = {
    book: ref.toc.id,
    section: entry.title,
    from: entry.from,
    to: entry.to,
    role: roleOf(ref.toc.id, null, library),
  };
  const problem = checkSource(source, tocs);
  if (problem !== null) return rejected(problem);
  if (
    concept.sources.some(
      (s) => s.book === source.book && s.section === source.section,
    )
  )
    return rejected("такой источник уже есть");
  return applied(
    replaceConcept(graph, {
      ...concept,
      sources: [...concept.sources, source],
    }),
  );
}

function setRequires(
  graph: Graph,
  concept: Concept,
  wanted: readonly string[],
): EditOutcome {
  const missing = findMissing(graph, wanted);
  if (missing.length > 0)
    return rejected(`предпосылки не найдены: ${missing.join(", ")}`);
  const requires = [...new Set(resolveIds(graph, wanted))].filter(
    (r) => r !== concept.id,
  );
  const next = replaceConcept(graph, { ...concept, requires });
  const cycle = levels(next).cycles[0];
  return cycle === undefined ? applied(next) : rejected(describeCycle(cycle));
}

function applyEdit(
  graph: Graph,
  edit: GraphEdit,
  tocs: readonly BookToc[],
  topic: string,
  library: SubjectLibrary,
): EditOutcome {
  if (edit.op === "add_concept") return addConcept(graph, edit, topic);
  const concept = findConcept(graph, edit.concept);
  if (concept === undefined) return rejected(`нет понятия «${edit.concept}»`);
  switch (edit.op) {
    case "add_source":
    case "remove_source":
      return editSource(graph, concept, edit, tocs, library);
    case "set_requires":
      return setRequires(graph, concept, edit.requires);
    case "set_summary":
      return edit.summary === ""
        ? rejected("пустая суть")
        : applied(replaceConcept(graph, { ...concept, summary: edit.summary }));
    case "set_lab":
      return edit.lab === null
        ? rejected("лабораторная без цели")
        : applied(replaceConcept(graph, { ...concept, lab: edit.lab }));
  }
}

/** Применить правки по одной; каждая проверяется, плохая отклоняется с причиной. */
export function applyGraphEdits(
  graph: Graph,
  edits: readonly GraphEdit[],
  tocs: readonly BookToc[],
  topic: string,
  library: SubjectLibrary = NO_LIBRARY,
): {
  graph: Graph;
  applied: GraphEdit[];
  rejected: { edit: GraphEdit; why: string }[];
} {
  let current = graph;
  const done: GraphEdit[] = [];
  const refused: { edit: GraphEdit; why: string }[] = [];
  for (const edit of edits) {
    const outcome = applyEdit(current, edit, tocs, topic, library);
    if (outcome.kind === "applied") {
      current = outcome.graph;
      done.push(edit);
    } else refused.push({ edit, why: outcome.why });
  }
  return { graph: current, applied: done, rejected: refused };
}

// ── Ответ проверяющего ──

/** Отклонённая правка — чтобы показать человеку. */
interface Refusal {
  readonly label: string;
  readonly why: string;
}

const describeTarget = (op: string, concept: string, toc: string): string =>
  `${op} ${concept}${toc ? ` ${toc}` : ""}`;

const describeEdit = (edit: GraphEdit): string =>
  describeTarget(edit.op, edit.concept, "toc" in edit ? edit.toc : "");

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isGraphOp = (op: string): op is GraphOp =>
  GRAPH_OPS.some((known) => known === op);

/** Правка из ответа claude: без op или concept — пропускается, с неизвестным op — отклоняется. */
function parseGraphEdit(value: unknown): GraphEdit | Refusal | null {
  if (
    !isObject(value) ||
    typeof value.op !== "string" ||
    typeof value.concept !== "string"
  )
    return null;
  const { op, concept } = value;
  const toc = typeof value.toc === "string" ? value.toc : "";
  if (!isGraphOp(op))
    return {
      label: describeTarget(op, concept, toc),
      why: `неизвестная правка «${op}»`,
    };
  const target: EditTarget = { concept, reason: String(value.reason) };
  const summary = typeof value.summary === "string" ? value.summary.trim() : "";
  const requires = parseStringList(value.requires);
  switch (op) {
    case "remove_source":
    case "add_source":
      return { ...target, op, toc };
    case "set_requires":
      return { ...target, op, requires };
    case "add_concept":
      return { ...target, op, summary, requires };
    case "set_summary":
      return { ...target, op, summary };
    case "set_lab":
      return { ...target, op, lab: parseModelLab(value.lab) };
  }
}

function parseReviewAnswer(value: unknown): {
  summary: string;
  edits: GraphEdit[];
  refusals: Refusal[];
} {
  if (
    !isObject(value) ||
    typeof value.summary !== "string" ||
    !Array.isArray(value.edits)
  )
    throw new Error("claude -p ответил не по схеме");
  const parsed = value.edits.map(parseGraphEdit).filter((e) => e !== null);
  const edits = parsed.filter((e): e is GraphEdit => "op" in e);
  const refusals = parsed.filter((e): e is Refusal => !("op" in e));
  return { summary: value.summary, edits, refusals };
}

// ── Команда ──

export interface GraphReviewIO extends Report {
  readonly color: boolean;
}

/** Понятия темы (или весь граф) и их прямые предпосылки из других тем — как контекст. */
function selectScope(
  graph: Graph,
  topic: string,
): { scope: readonly Concept[]; context: Concept[] } {
  const scope =
    topic.trim() === "" ? graph.concepts : topicConcepts(graph, topic);
  const inScope = new Set(scope.map((c) => c.id));
  const context = graph.concepts.filter(
    (c) => !inScope.has(c.id) && scope.some((s) => s.requires.includes(c.id)),
  );
  return { scope, context };
}

const isAboutContext = (
  edit: GraphEdit,
  context: readonly Concept[],
): boolean =>
  edit.op !== "add_concept" &&
  context.some(
    (c) => c.id === edit.concept.trim() || norm(c.title) === norm(edit.concept),
  );

const elapsedSeconds = (started: number): string =>
  ((Date.now() - started) / 1000).toFixed(0);

/** Прежняя версия идёт в индекс git: тогда git diff показывает ровно правки проверяющего. */
async function stageGraphFiles(dir: string): Promise<string[]> {
  // Только существующие файлы: граф.md может ещё не быть (собран руками или удалён) — git add упал бы после ответа claude.
  const candidates = [graphFile(), graphFile().replace(/\.json$/, ".md")];
  const files = candidates
    .filter((f) => existsSync(f))
    .map((f) => relative(dir, f));
  const staged = await git(dir, ["add", "--", ...files]);
  if (staged.code !== 0)
    throw new Error(`git add не удался: ${staged.stderr.trim()}`);
  return files;
}

/**
 * Команда целиком: спросить проверяющего, применить правки к графу, показать git diff.
 * С темой проверяются только её понятия; их прямые предпосылки идут контекстом и не правятся:
 * граф растёт, а проверка всего графа из 12 понятий уже заняла 24 минуты.
 */
export async function reviewGraph(
  io: GraphReviewIO,
  topic: string,
  library: SubjectLibrary,
): Promise<void> {
  const tocs = await loadTocs();
  if (tocs === null) throw new Error("оглавлений нет — сначала /graph toc");
  const graph = await loadGraph();
  if (graph.concepts.length === 0)
    throw new Error("граф пуст — сначала /graph build <тема>");
  const dir = config.paths.knowledge;
  const root = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (root.code !== 0)
    throw new Error(
      "knowledge/ не в git-репозитории — правки негде показать и нечем откатить",
    );
  const { scope, context } = selectScope(graph, topic);
  if (scope.length === 0)
    throw new Error(
      `в графе нет понятий темы «${topic}» — /graph, чтобы посмотреть темы`,
    );

  const what =
    topic.trim() === ""
      ? `граф (${scope.length} понятий)`
      : `тему «${topic}» (${scope.length} понятий + ${context.length} предпосылок для контекста)`;
  io.say(
    muted(
      `отправляю ${what} и оглавления ${tocs.length} книг в ${config.review.model} (claude -p) — обычно несколько минут…`,
    ),
  );
  const started = Date.now();
  const shown: Graph = { concepts: [...scope, ...context] };
  const note =
    context.length === 0
      ? ""
      : `\n\nПонятия ${context.map((c) => c.id).join(", ")} — только контекст (предпосылки из других тем): их не правь.`;
  const raw = await runClaude(
    reviewPrompt(shown, tocs) + note,
    buildGraphReviewSystem(tocs, library),
    SCHEMA,
  );
  const answer = parseReviewAnswer(raw);

  // Правки только для понятий темы (и новых понятий); контекст из других тем не трогаем.
  const outside = answer.edits.filter((e) => isAboutContext(e, context));
  const allowed = answer.edits.filter((e) => !isAboutContext(e, context));
  const newTopic =
    topic.trim() !== ""
      ? topic.trim()
      : (graph.concepts[0]?.topics[0] ?? "проверка графа");
  const result = applyGraphEdits(graph, allowed, tocs, newTopic, library);
  const refusals: Refusal[] = [
    ...result.rejected.map((r) => ({
      label: describeEdit(r.edit),
      why: r.why,
    })),
    ...answer.refusals,
    ...outside.map((e) => ({
      label: describeEdit(e),
      why: "понятие из другой темы (дано для контекста) — не правлю",
    })),
  ];

  io.say(answer.summary);
  for (const r of refusals) io.say(bad(`  ✗ ${r.label}: ${r.why}`));
  if (result.applied.length === 0) {
    io.say(good(`правок нет — граф не изменён (${elapsedSeconds(started)} с)`));
    return;
  }
  const files = await stageGraphFiles(dir);
  await saveGraph(result.graph, tocs);
  for (const e of result.applied)
    io.say(good("  ✓"), ` ${describeEdit(e)} — ${e.reason}`);
  const stat = await git(dir, ["diff", "--stat", "--", ...files]);
  io.raw(stat.stdout.trimEnd());
  io.say(
    good(
      `✓ ${result.applied.length} правок записано в граф, ${refusals.length} отклонено (${elapsedSeconds(started)} с).`,
    ),
    " Прежняя версия — в индексе git:",
    "\n",
    muted("  git diff knowledge/граф.md         — посмотреть правки (читаемо)"),
    "\n",
    muted(
      "  git restore -p knowledge/граф.json — убрать ненужные, потом wb graph render — пересобрать граф.md",
    ),
    "\n",
    muted("  git restore knowledge/граф.*       — убрать все"),
  );
}
