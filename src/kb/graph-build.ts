/**
 * Строит граф знаний по теме: процесс ведёт код, модель отвечает на маленькие вопросы JSON-ом.
 *
 * Зачем: 12B-модель не удерживает в голове пять книг и десятки вызовов инструментов и выдумывает
 * номера страниц. Поэтому модель отвечает только на маленькие вопросы, остальное делает код.
 *
 * Как: (1) модель называет понятия темы от простого к сложному; (2) код находит для каждого
 * разделы-кандидаты в оглавлениях (по словам в заголовках и по смыслу текста страниц); (3) модель
 * выбирает кандидатов по номерам и пишет идею и лабораторную; (4) код ставит настоящие страницы,
 * проверяет предпосылки и циклы и записывает граф. Методика: skills/граф-знаний.md.
 */
import { readdir, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { config } from "../config.js";
import { findKnownBook, NO_LIBRARY, type SubjectLibrary } from "./catalog.js";
import { keyFor } from "./ingest.js";
import { searchKnowledge } from "./search.js";
import type { KnowledgeStore } from "./store.js";
import { buildToc, renderTocs, type BookToc, type TocEntry } from "./toc.js";
import {
  breakCycles,
  checkSource,
  levels,
  loadGraph,
  loadTocs,
  norm,
  ROLES,
  saveGraph,
  sectionAt,
  slug,
  tocFile,
  upsert,
  type Concept,
  type Graph,
  type Lab,
  type Role,
  type Source,
} from "./graph.js";

/** Вопрос модели; ответ должен идти по JSON-схеме (`format` в Ollama). */
export type AskJson = (
  system: string,
  user: string,
  schema: object,
) => Promise<unknown>;

export const ollamaJson: AskJson = async (system, user, schema) => {
  const response = await fetch(`${config.host}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: config.models.main,
      stream: false,
      think: false,
      format: schema,
      // То же окно, что у чата: другой num_ctx перезагрузил бы модель.
      options: {
        num_ctx: config.contextWindow,
        num_predict: 3_000,
        temperature: 0.2,
      },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Ollama ${response.status}: ${detail.slice(0, 200)}`);
  }
  const body: unknown = await response.json();
  const content = asRecord(asRecord(body).message).content;
  return JSON.parse(typeof content === "string" ? content : "") as unknown;
};

// ── Разбор ответов модели: каждое поле необязательно, мусор отбрасывается ──

/** Объект или пустой объект: модель может не послушаться схемы. */
const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Непустые строки списка без пробелов по краям; не список даёт пустой. */
export const parseStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((x): x is string => typeof x === "string" && x.trim() !== "")
        .map((x) => x.trim())
    : [];

export const parseRole = (value: unknown): Role | null =>
  ROLES.find((r) => r === value) ?? null;

/** Лабораторная из ответа модели; без цели лабораторной нет. */
export function parseModelLab(value: unknown): Lab | null {
  const lab = asRecord(value);
  if (typeof lab.goal !== "string" || lab.goal.trim() === "") return null;
  return {
    goal: lab.goal.trim(),
    parts: parseStringList(lab.parts),
    steps: parseStringList(lab.steps),
    measure: parseStringList(lab.measure),
    safety: typeof lab.safety === "string" ? lab.safety.trim() : "",
  };
}

const SKIP =
  /предислов|оглавлен|содержан|указател|литератур|ответы и решения|благодарност|посвящен|аннотац|обложк|титул/i;

// ── Оглавления ──

/** Оглавления всех PDF библиотеки → knowledge/оглавления.json и .md. */
export async function buildAllTocs(
  out: (text: string) => void,
  library: SubjectLibrary = NO_LIBRARY,
): Promise<BookToc[]> {
  const files = await readdir(config.paths.library);
  const names = files.filter((n) => n.toLowerCase().endsWith(".pdf")).sort();
  const tocs: BookToc[] = [];
  for (const name of names) {
    const file = resolve(config.paths.library, name);
    const toc = await buildToc(file, keyFor(file), library);
    out(
      `  ${toc.id}: ${toc.entries.length} разделов (${describeBuiltToc(toc)})`,
    );
    tocs.push(toc);
  }
  await saveTocs(tocs);
  return tocs;
}

function describeBuiltToc(toc: BookToc): string {
  switch (toc.source) {
    case "outline":
      return "закладки PDF";
    case "text":
      return toc.note;
    case "none":
      return toc.note;
  }
}

async function saveTocs(tocs: readonly BookToc[]): Promise<void> {
  await mkdir(config.paths.knowledge, { recursive: true });
  await writeFile(tocFile(), `${JSON.stringify(tocs, null, 1)}\n`, "utf8");
  await writeFile(
    resolve(config.paths.knowledge, "оглавления.md"),
    renderTocs(tocs),
    "utf8",
  );
}

export async function loadOrBuildTocs(
  out: (text: string) => void,
  library: SubjectLibrary,
): Promise<BookToc[]> {
  const saved = await loadTocs();
  if (saved !== null) return saved;
  out("оглавлений ещё нет — собираю…");
  return buildAllTocs(out, library);
}

// ── Кандидаты ──

export interface Candidate {
  readonly id: string;
  readonly book: string;
  readonly entry: TocEntry;
  readonly score: number;
}

interface ScoredSection {
  readonly book: string;
  readonly entry: TocEntry;
  readonly score: number;
}

const stems = (text: string): string[] => [
  ...new Set(
    norm(text)
      .split(" ")
      .filter((w) => w.length >= 3)
      .map((w) => w.slice(0, Math.max(4, w.length - 2))),
  ),
];

/** Разделы-кандидаты для понятия: основы слов совпали с заголовком + страницы, найденные по смыслу. */
export async function candidatesFor(
  concept: string,
  keywords: readonly string[],
  tocs: readonly BookToc[],
  store: KnowledgeStore | null,
): Promise<Candidate[]> {
  const want = stems([concept, ...keywords].join(" "));
  const byTitle = scoreByTitle(want, tocs);
  const byMeaning =
    store === null
      ? []
      : await scoreByMeaning(`${concept}. ${keywords.join(", ")}`, tocs, store);
  const scored = sumScores([...byTitle, ...byMeaning]);
  return pickCandidates(scored);
}

/** Два очка за каждую основу слова в заголовке; разделы ниже уровня главы получают чуть больше. */
function scoreByTitle(
  want: readonly string[],
  tocs: readonly BookToc[],
): ScoredSection[] {
  return tocs.flatMap((toc) =>
    toc.entries.flatMap((entry) => {
      const title = norm(entry.title);
      const hits = want.filter((w) => title.includes(w)).length;
      return hits > 0
        ? [
            {
              book: toc.id,
              entry,
              score: hits * 2 + (entry.level >= 2 ? 0.5 : 0),
            },
          ]
        : [];
    }),
  );
}

/** Разделы, где есть близкие по смыслу фрагменты книги; очки — похожесть. */
async function scoreByMeaning(
  query: string,
  tocs: readonly BookToc[],
  store: KnowledgeStore,
): Promise<ScoredSection[]> {
  const hits = await searchKnowledge(store, query, 15, 0.45).catch(() => []);
  return hits.flatMap((hit) => {
    const toc = tocs.find((t) => t.file === hit.path);
    const entry =
      toc === undefined || hit.page === null
        ? undefined
        : sectionAt(toc, hit.page);
    return toc !== undefined && entry !== undefined
      ? [{ book: toc.id, entry, score: hit.score }]
      : [];
  });
}

/** Очки одного раздела складываются; служебные разделы и части книги отбрасываются. */
function sumScores(sections: readonly ScoredSection[]): ScoredSection[] {
  const summed = new Map<string, ScoredSection>();
  for (const s of sections) {
    if (SKIP.test(s.entry.title) || s.entry.level < 1) continue;
    const key = `${s.book}|${s.entry.title}|${s.entry.from}`;
    const old = summed.get(key);
    summed.set(key, { ...s, score: (old?.score ?? 0) + s.score });
  }
  return [...summed.values()];
}

/** Лучшие по очкам: не больше трёх на книгу и десяти всего, с номерами c1, c2… */
function pickCandidates(scored: readonly ScoredSection[]): Candidate[] {
  const perBook = new Map<string, number>();
  const picked: Candidate[] = [];
  for (const c of [...scored].sort((a, b) => b.score - a.score)) {
    const taken = perBook.get(c.book) ?? 0;
    if (taken >= 3 || picked.length >= 10) continue;
    perBook.set(c.book, taken + 1);
    picked.push({ id: `c${picked.length + 1}`, ...c });
  }
  return picked;
}

const CONCEPTS_SCHEMA = {
  type: "object",
  properties: {
    concepts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          keywords: { type: "array", items: { type: "string" } },
          requires: { type: "array", items: { type: "string" } },
        },
        required: ["title", "keywords", "requires"],
      },
    },
  },
  required: ["concepts"],
};

const NODE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          role: { type: "string", enum: [...ROLES] },
        },
        required: ["id", "role"],
      },
    },
    requires: { type: "array", items: { type: "string" } },
    lab: {
      type: ["object", "null"],
      properties: {
        goal: { type: "string" },
        parts: { type: "array", items: { type: "string" } },
        steps: { type: "array", items: { type: "string" } },
        measure: { type: "array", items: { type: "string" } },
        safety: { type: "string" },
      },
      required: ["goal", "parts", "steps", "measure", "safety"],
    },
  },
  required: ["summary", "sources", "requires", "lab"],
};

export interface BuildStats {
  readonly concepts: number;
  readonly sources: number;
  /** Ссылки модели на несуществующих кандидатов и источники, не прошедшие проверку. */
  readonly rejected: readonly string[];
  readonly cyclesBroken: readonly string[];
  readonly seconds: number;
}

/** Понятие темы, как его назвала модель. */
interface ConceptDraft {
  readonly title: string;
  readonly keywords: readonly string[];
  readonly requires: readonly string[];
}

const parseConceptList = (value: unknown): ConceptDraft[] => {
  const concepts = asRecord(value).concepts;
  const items = Array.isArray(concepts) ? concepts : [];
  return items.flatMap((item) => {
    const x = asRecord(item);
    if (typeof x.title !== "string" || x.title.trim() === "") return [];
    return [
      {
        title: x.title.trim(),
        keywords: parseStringList(x.keywords),
        requires: parseStringList(x.requires),
      },
    ];
  });
};

/** Ответ модели о понятии: идея, выбранные кандидаты, предпосылки, лабораторная. */
interface NodeAnswer {
  readonly summary: string;
  readonly sources: readonly {
    readonly id: string;
    readonly role: Role | null;
  }[];
  readonly requires: readonly string[];
  readonly lab: Lab | null;
}

function parseNodeAnswer(value: unknown): NodeAnswer {
  const answer = asRecord(value);
  const sources = Array.isArray(answer.sources) ? answer.sources : [];
  return {
    summary: typeof answer.summary === "string" ? answer.summary.trim() : "",
    sources: sources.map((s) => ({
      id: String(asRecord(s).id),
      role: parseRole(asRecord(s).role),
    })),
    requires: parseStringList(answer.requires),
    lab: parseModelLab(answer.lab),
  };
}

// ── Порядок понятий и совпадения ──

const PREPOSITION = /^(на|со|с|для|из|в|во|по|от|до|и)$/;

/** Пункт кончается на первом предлоге: «двоичный сумматор на реле со светодиодами» → «двоичный сумматор». */
const cutAtPreposition = (words: readonly string[]): string[] => {
  const cut = words.findIndex((w, i) => i > 0 && PREPOSITION.test(w));
  return cut < 0 ? [...words] : words.slice(0, cut);
};

/**
 * Если человек перечислил шаги в теме («повторитель, инвертор, И, ИЛИ, сумматор»), его порядок
 * главнее: названные в теме понятия встают в этом порядке на места, которые у них уже были.
 */
export function orderByTopic<T extends { title: string }>(
  concepts: readonly T[],
  topic: string,
): T[] {
  // Список идёт после двоеточия, через запятую: «реле и логика: повторитель, инвертор, И, ИЛИ, сумматор».
  const list = topic.includes(":")
    ? topic.slice(topic.indexOf(":") + 1)
    : topic;
  const items = list
    .split(/,|;|\s→\s/)
    .map((x) => cutAtPreposition(norm(x).split(" ")))
    .filter((w) => w.length > 0 && w[0] !== "");
  if (items.length < 2) return [...concepts];
  // Понятие совпадает с пунктом, если последнее слово его названия — слово пункта: «логический элемент И» ↔ «и».
  const itemOf = (c: T): number =>
    items.findIndex((words) =>
      words.includes(norm(c.title).split(" ").at(-1)!),
    );
  const named = concepts
    .map((c, i) => ({ c, i, item: itemOf(c) }))
    .filter((x) => x.item >= 0);
  const slots = named.map((x) => x.i);
  const sorted = [...named].sort((a, b) => a.item - b.item || a.i - b.i);
  const result = [...concepts];
  for (const [k, slot] of slots.entries()) result[slot] = sorted[k]!.c;
  return result;
}

/** Роль книги из каталога предмета; книги не из каталога — undefined. */
const bookRole = (library: SubjectLibrary, id: string): Role | undefined =>
  findKnownBook(library, id)?.role;

/**
 * Подсказка модели, какая книга библиотеки какую роль играет: только книги, что есть в library/.
 * У книги не из каталога предмета роль выбирает модель по содержанию раздела.
 */
export function describeBookRoles(
  tocs: readonly BookToc[],
  library: SubjectLibrary,
): string {
  const books = tocs.map((toc) => toc.id);
  const known = ROLES.filter((role) => role !== "лабораторная").flatMap(
    (role) => {
      const ids = books.filter((id) => bookRole(library, id) === role);
      return ids.length === 0 ? [] : [`${role} (${ids.join(", ")})`];
    },
  );
  const others = books.filter((id) => bookRole(library, id) === undefined);
  const rest =
    others.length === 0
      ? []
      : [
          `у ${others.join(", ")} — теория, закрепление или практика по содержанию раздела`,
        ];
  return [...known, ...rest, "лабораторная"].join(", ");
}

/** Роль задаёт книга, а не модель: 12B-модель путает «теорию» с практикой. Лабораторная — какую выбрала модель. */
export function roleOf(
  book: string,
  asked: Role | null,
  library: SubjectLibrary,
): Role {
  if (asked === "лабораторная") return "лабораторная";
  return bookRole(library, book) ?? asked ?? "теория";
}

const STOP_WORD = /^(для|на|в|во|с|со|и|из|по|от|до)$/;
const LOGIC_WORD = /^(и|или|не)$/;

/** Значимые слова названия (логические «и/или/не» считаются); у длинных отрезается окончание. */
const significantStems = (title: string): string[] =>
  norm(title)
    .split(" ")
    .filter((w) => (w !== "" && !STOP_WORD.test(w)) || LOGIC_WORD.test(w))
    .map((w) => (w.length >= 5 ? w.slice(0, w.length - 2) : w));

/**
 * Известное понятие с тем же смыслом: названия совпадают полностью или одно уточняет другое
 * («закон Ома для участка цепи» ⊃ «закон Ома», не больше двух лишних слов). Короткие слова должны
 * совпасть точно, иначе «логический элемент И» слился бы с «логический элемент ИЛИ».
 */
export function sameConcept(
  title: string,
  known: readonly string[],
): string | undefined {
  const mine = significantStems(title);
  for (const other of known) {
    if (norm(other) === norm(title)) return other;
    const theirs = significantStems(other);
    const [small, big] =
      mine.length <= theirs.length ? [mine, theirs] : [theirs, mine];
    if (small.length === 0 || big.length - small.length > 2) continue;
    if (
      small.every((w) => big.includes(w)) &&
      small.length >= Math.min(2, big.length)
    )
      return other;
  }
  return undefined;
}

// ── Шаг 1: понятия темы ──

interface Model {
  readonly ask: AskJson;
  readonly system: string;
}

const describeChapters = (tocs: readonly BookToc[]): string =>
  tocs
    .map(
      (t) =>
        `${t.id}: ${t.entries
          .filter((e) => e.level === 1 && !SKIP.test(e.title))
          .map((e) => e.title)
          .join("; ")}`,
    )
    .join("\n");

const describeKnown = (known: readonly string[]): string =>
  known.length === 0
    ? ""
    : `\n\nУже есть в графе понятия: ${known.join("; ")}. Если понятие темы совпадает по смыслу с одним из них — назови его ТОЧНО так же.`;

async function askConceptDraft(
  model: Model,
  topic: string,
  chapters: string,
  knownNote: string,
): Promise<ConceptDraft[]> {
  const answer = await model.ask(
    model.system,
    `Тема: ${topic}\n\nГлавы книг библиотеки:\n${chapters}${knownNote}\n\n` +
      "Перечисли 10–16 понятий, которые нужно понять по порядку, чтобы освоить тему, — от самого простого к самому сложному. " +
      "Начни с основ (ток, напряжение, цепь), если тема на них опирается, и не пропускай промежуточные шаги: каждое следующее понятие " +
      "должно быть объяснимо через предыдущие. Если в теме названы конкретные узлы (повторитель, инвертор, И, ИЛИ, сумматор) — каждый отдельным понятием. " +
      "Опирайся на то, что есть в этих книгах. Для каждого: title — название понятия; keywords — 3–6 слов для поиска по заголовкам книг " +
      "(существительные, как в заголовках книг); requires — названия понятий, стоящих в списке ВЫШЕ, без которых его не понять.",
    CONCEPTS_SCHEMA,
  );
  const draft = parseConceptList(answer);
  if (draft.length === 0)
    throw new Error("модель не назвала ни одного понятия");
  return draft;
}

/** Второй проход: с первого раза 12B-модель пропускает ступеньки и путает порядок (И раньше повторителя). */
async function askConceptReview(
  model: Model,
  topic: string,
  draft: readonly ConceptDraft[],
  knownNote: string,
): Promise<ConceptDraft[]> {
  const answer = await model
    .ask(
      model.system,
      `Тема: ${topic}\n\nЧерновик понятий по порядку:\n${draft.map((c, i) => `${i + 1}. ${c.title}`).join("\n")}${knownNote}\n\n` +
        "Проверь черновик как учитель: (1) нет ли пропущенных ступенек — понятия, без которого следующее не объяснить " +
        "(например, магнитное поле тока между током и электромагнитом); (2) идёт ли каждое понятие после всех, на которые опирается " +
        "(простое раньше сложного: повторитель и инвертор раньше И и ИЛИ, двоичная система раньше сумматора); (3) нет ли лишнего вне темы. " +
        "Верни исправленный список того же вида (10–16 понятий), с keywords и requires (только понятия выше по списку).",
      CONCEPTS_SCHEMA,
    )
    .catch(() => ({ concepts: [] }));
  return parseConceptList(answer);
}

/** Модель может назвать известное понятие чуть иначе («закон Ома для участка цепи») — сводим к существующему. */
function mergeWithKnown(
  drafts: readonly ConceptDraft[],
  known: readonly string[],
): { concepts: ConceptDraft[]; merged: string[] } {
  const merged: string[] = [];
  const concepts = drafts.map((c) => {
    const same = sameConcept(c.title, known);
    if (same === undefined || same === c.title) return c;
    merged.push(`«${c.title}» → «${same}»`);
    return { ...c, title: same };
  });
  return { concepts, merged };
}

const dropRepeatedTitles = (
  concepts: readonly ConceptDraft[],
): ConceptDraft[] =>
  concepts.filter(
    (c, i) => concepts.findIndex((x) => norm(x.title) === norm(c.title)) === i,
  );

async function listConcepts(
  model: Model,
  topic: string,
  tocs: readonly BookToc[],
  known: readonly string[],
  out: (text: string) => void,
): Promise<ConceptDraft[]> {
  const chapters = describeChapters(tocs);
  const knownNote = describeKnown(known);
  const draft = await askConceptDraft(model, topic, chapters, knownNote);
  const refined = await askConceptReview(model, topic, draft, knownNote);
  // Если проверка потеряла больше двух понятий, она скорее сломала список, чем исправила.
  const chosen = refined.length >= draft.length - 2 ? refined : draft;
  const { concepts: canonical, merged } = mergeWithKnown(chosen, known);
  const unique = dropRepeatedTitles(canonical);
  const concepts = orderByTopic(unique, topic);
  out(`   ${concepts.map((c) => c.title).join(" → ")}`);
  if (merged.length > 0)
    out(`   совпадают с уже известными понятиями: ${merged.join(", ")}`);
  return concepts;
}

// ── Шаг 2: источники и узлы ──

/** Пересборка темы заменяет её узлы: иначе старые плохие источники копились бы с новыми. Узлы, проверенные человеком, остаются. */
function dropTopicNodes(graph: Graph, topic: string): Graph {
  const isOwn = (c: Concept): boolean =>
    c.verified !== true &&
    c.topics.length === 1 &&
    norm(c.topics[0]!) === norm(topic);
  return {
    concepts: graph.concepts
      .filter((c) => !isOwn(c))
      .map((c) => ({
        ...c,
        topics: c.topics.filter((t) => norm(t) !== norm(topic)),
      }))
      .map((c) => (c.topics.length === 0 ? { ...c, topics: [topic] } : c)),
  };
}

/** Предпосылки по имени → id. Список идёт от простого к сложному: стрелка ведёт только к понятию выше по списку. */
function makeRequiresResolver(
  graph: Graph,
  concepts: readonly ConceptDraft[],
): (index: number, titles: readonly string[]) => string[] {
  const position = new Map(concepts.map((c, i) => [slug(c.title), i] as const));
  const titleToId = new Map<string, string>([
    ...graph.concepts.map((c) => [norm(c.title), c.id] as const),
    ...concepts.map((c) => [norm(c.title), slug(c.title)] as const),
  ]);
  const idOf = (title: string): string | undefined =>
    titleToId.get(norm(title)) ??
    [...titleToId.entries()].find(
      ([t]) => t.includes(norm(title)) || norm(title).includes(t),
    )?.[1];
  return (index, titles) => {
    const found = titles.map(idOf).filter((x): x is string => x !== undefined);
    const ids = [...new Set(found)].filter((id) => {
      const at = position.get(id);
      // Понятие этой темы — только если оно выше по списку; понятие из другой темы графа подходит.
      return at === undefined
        ? id !== slug(concepts[index]!.title)
        : at < index;
    });
    // Если ничего не указано, понятие зависит от предыдущего в списке — так цепочка не рвётся.
    return ids.length === 0 && index > 0
      ? [slug(concepts[index - 1]!.title)]
      : ids;
  };
}

/** Кандидаты для модели: номер, книга, раздел, его глава и начало текста. */
function describeCandidates(
  candidates: readonly Candidate[],
  tocs: readonly BookToc[],
  store: KnowledgeStore | null,
): string {
  return candidates
    .map((c) => {
      const toc = tocs.find((t) => t.id === c.book)!;
      // Глава раздела: «Глава 23. LGT8F328P…» сразу показывает, что раздел о другом.
      const chapter = toc.entries
        .filter(
          (e) =>
            e.level < c.entry.level &&
            e.from <= c.entry.from &&
            c.entry.to <= e.to,
        )
        .at(-1);
      const text = (store?.pageText(toc.file, c.entry.from) ?? "")
        .replace(/\s+/g, " ")
        .slice(0, 400);
      return `${c.id} [${c.book}] «${c.entry.title}»${chapter === undefined ? "" : ` (в главе «${chapter.title}»)`}, стр. ${c.entry.from}–${c.entry.to}${text === "" ? "" : `\n   начало: ${text}`}`;
    })
    .join("\n");
}

function askNode(
  model: Model,
  topic: string,
  concept: ConceptDraft,
  concepts: readonly ConceptDraft[],
  list: string,
  roles: string,
): Promise<unknown> {
  return model.ask(
    model.system,
    `Тема: ${topic}\nПонятие: ${concept.title}\nДругие понятия темы: ${concepts
      .map((c) => c.title)
      .filter((t) => t !== concept.title)
      .join("; ")}\n\n` +
      `Разделы книг — кандидаты:\n${list === "" ? "(не нашлось)" : list}\n\n` +
      "summary — 1–2 предложения: что человек должен понять. sources — только номера кандидатов (c1, c2…), где это понятие — главная тема раздела " +
      "(не просто встречается слово; эффект Холла не источник про электромагнит, игральные кости — не про сумматор), " +
      `или на нём строится опыт, с ролью: ${roles}. ` +
      "Не подходят — пустой список. requires — названия других понятий темы, без которых это не понять. " +
      "lab — лабораторная начального уровня по навыку, если понятие можно проверить руками, иначе null.",
    NODE_SCHEMA,
  );
}

/** Целая глава, когда в книге есть разделы мельче (Ревич, Парселл), — слишком общий источник. */
function isWholeChapter(
  candidate: Candidate,
  candidates: readonly Candidate[],
  tocs: readonly BookToc[],
): boolean {
  const { entry } = candidate;
  const finer = candidates.some(
    (c) =>
      c.book === candidate.book &&
      c.entry.level > entry.level &&
      c.entry.from >= entry.from &&
      c.entry.to <= entry.to,
  );
  const bookHasSections = tocs
    .find((t) => t.id === candidate.book)!
    .entries.some((e) => e.level >= 2);
  return (
    entry.level <= 1 && entry.to - entry.from > 12 && (finer || bookHasSections)
  );
}

/** Источники из кандидатов, выбранных моделью; всё отклонённое — с причиной. */
function pickSources(
  conceptTitle: string,
  refs: NodeAnswer["sources"],
  candidates: readonly Candidate[],
  tocs: readonly BookToc[],
  library: SubjectLibrary,
): { sources: Source[]; rejected: string[] } {
  const sources: Source[] = [];
  const rejected: string[] = [];
  for (const ref of refs) {
    const candidate = candidates.find((c) => c.id === ref.id);
    if (candidate === undefined) {
      rejected.push(
        `${conceptTitle}: ссылка на «${ref.id}» — такого кандидата не было`,
      );
      continue;
    }
    const { entry } = candidate;
    if (isWholeChapter(candidate, candidates, tocs)) {
      rejected.push(
        `${conceptTitle}: «${entry.title}» — целая глава (${entry.to - entry.from + 1} стр.), нужен раздел`,
      );
      continue;
    }
    const source: Source = {
      book: candidate.book,
      section: entry.title,
      from: entry.from,
      to: entry.to,
      role: roleOf(candidate.book, ref.role, library),
    };
    const problem = checkSource(source, tocs);
    if (problem !== null) {
      rejected.push(`${conceptTitle}: ${problem}`);
      continue;
    }
    const duplicate = sources.some(
      (x) => x.book === source.book && x.section === source.section,
    );
    // Не больше двух источников на роль: короткое «что почитать» лучше, чем каждая глава.
    const roleFull = sources.filter((x) => x.role === source.role).length >= 2;
    if (!duplicate && !roleFull) sources.push(source);
  }
  return { sources, rejected };
}

/** Проверенный узел не меняется — только запоминает, что он есть и в этой теме. */
const addTopic = (graph: Graph, id: string, topic: string): Graph => ({
  concepts: graph.concepts.map((c) =>
    c.id === id ? { ...c, topics: [...new Set([...c.topics, topic])] } : c,
  ),
});

const describeSources = (node: Concept): string =>
  `${node.sources.length === 0 ? "источников нет" : node.sources.map((s) => `${s.book} ${s.from}–${s.to}`).join(", ")}${node.lab === undefined ? "" : " + лабораторная"}`;

// ── Сборка целиком ──

/** Собрать (или дополнить) граф по теме. */
export async function buildTopic(
  topic: string,
  opts: {
    ask: AskJson;
    store: KnowledgeStore | null;
    out: (text: string) => void;
    skill: string;
    library: SubjectLibrary;
  },
): Promise<BuildStats> {
  const started = Date.now();
  const tocs = await loadOrBuildTocs(opts.out, opts.library);
  // Известные понятия идут в подсказку модели: одно понятие должно называться одинаково в разных темах.
  const knownGraph = await loadGraph();
  const known = knownGraph.concepts.map((c) => c.title);
  const model: Model = {
    ask: opts.ask,
    system: `${opts.skill}\n\nОтвечай только JSON по заданной схеме, по-русски.`,
  };

  opts.out(`1/3 понятия темы «${topic}»…`);
  const concepts = await listConcepts(model, topic, tocs, known, opts.out);

  const loaded = await loadGraph();
  let graph = dropTopicNodes(loaded, topic);
  const requiresFor = makeRequiresResolver(graph, concepts);
  const rejected: string[] = [];
  let sourceCount = 0;

  opts.out(`2/3 источники по оглавлениям (${concepts.length} понятий)…`);
  for (const [i, concept] of concepts.entries()) {
    const progress = `   ${i + 1}/${concepts.length} ${concept.title}`;
    // Тема идёт в запрос поиска по смыслу: «повторитель» в релейной логике — не катодный повторитель на лампе.
    const candidates = await candidatesFor(
      `${concept.title} (${topic})`,
      concept.keywords,
      tocs,
      opts.store,
    );
    const list = describeCandidates(candidates, tocs, opts.store);
    const raw = await askNode(
      model,
      topic,
      concept,
      concepts,
      list,
      describeBookRoles(tocs, opts.library),
    );
    const answer = parseNodeAnswer(raw);
    const picked = pickSources(
      concept.title,
      answer.sources,
      candidates,
      tocs,
      opts.library,
    );
    rejected.push(...picked.rejected);
    sourceCount += picked.sources.length;
    const node: Concept = {
      id: slug(concept.title),
      title: concept.title,
      summary: answer.summary,
      requires: requiresFor(i, [...concept.requires, ...answer.requires]),
      sources: picked.sources,
      topics: [topic],
      ...(answer.lab !== null ? { lab: answer.lab } : {}),
    };
    const existing = graph.concepts.find((c) => c.id === node.id);
    if (existing?.verified === true) {
      graph = addTopic(graph, node.id, topic);
      opts.out(`${progress}: проверено — оставляю как есть`);
      continue;
    }
    graph = upsert(graph, node);
    opts.out(`${progress}: ${describeSources(node)}`);
  }

  opts.out("3/3 проверка порядка и запись…");
  const fixed = breakCycles(graph);
  const { errors } = levels(fixed.graph);
  rejected.push(...errors);
  await saveGraph(fixed.graph, tocs);
  return {
    concepts: concepts.length,
    sources: sourceCount,
    rejected,
    cyclesBroken: fixed.removed,
    seconds: (Date.now() - started) / 1000,
  };
}
