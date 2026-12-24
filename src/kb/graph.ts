/**
 * Граф знаний по книгам библиотеки: узел — понятие, ребро — «сначала пойми это».
 *
 * Зачем: даёт путь учёбы от простого к сложному с настоящими страницами. Уровень узла выводится из
 * рёбер (1 — без предпосылок), так что порядок — топологический, а не мнение модели. Каждый источник —
 * раздел оглавления книги с настоящими страницами PDF; источник без такого раздела не сохраняется.
 *
 * Как: хранится в knowledge/граф.json (данные) и knowledge/граф.md (для чтения), оба в git. Пересборку
 * видно через git diff, а ручные правки в JSON переживают пересборку.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { config } from "../config.js";
import { shortTitle } from "./catalog.js";
import type { BookToc, TocEntry, TocSource } from "./toc.js";
import { replaceNulls } from "./pdf-text.js";
import { describeError } from "../errors.js";

export type Role = "теория" | "закрепление" | "практика" | "лабораторная";
export const ROLES: readonly Role[] = [
  "теория",
  "закрепление",
  "практика",
  "лабораторная",
];

export interface Source {
  readonly book: string;
  readonly section: string;
  readonly from: number;
  readonly to: number;
  readonly role: Role;
}

export interface Lab {
  readonly goal: string;
  readonly parts: readonly string[];
  readonly steps: readonly string[];
  readonly measure: readonly string[];
  readonly safety: string;
}

export interface Concept {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** id понятий, которые надо понять сначала. */
  readonly requires: readonly string[];
  readonly sources: readonly Source[];
  readonly lab?: Lab;
  /** Темы сборки, в которых есть понятие (`wb graph build реле`). */
  readonly topics: readonly string[];
  /** Проверено человеком (`/graph verify`): пересборка темы этот узел не удаляет и не меняет. */
  readonly verified?: boolean;
}

export interface Graph {
  readonly concepts: readonly Concept[];
}

export const graphFile = (): string =>
  resolve(config.paths.knowledge, "граф.json");
export const tocFile = (): string =>
  resolve(config.paths.knowledge, "оглавления.json");

export const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();

const TRANSLIT: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};
/** «Магнитное поле тока» → `magnitnoe-pole-toka`: устойчивый id, по нему узлы сливаются при пересборке. */
export const slug = (title: string): string =>
  norm(title)
    .split("")
    .map((c) => TRANSLIT[c] ?? c)
    .join("")
    .replace(/\s+/g, "-")
    .slice(0, 60);

export async function loadGraph(): Promise<Graph> {
  const file = graphFile();
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { concepts: [] };
    throw error;
  }
  // Битый граф — ошибка, а не пустой граф: иначе сборка или проверка затёрли бы ручные правки.
  return parseGraph(parseJson(text, file), "граф.json");
}

/** Оглавления — производные данные: если файла нет или он битый, они собираются заново. */
export async function loadTocs(): Promise<BookToc[] | null> {
  try {
    const text = await readFile(tocFile(), "utf8");
    // Оглавления, собранные до replaceNulls, лежат на диске с нулевыми символами.
    const tocs: unknown = JSON.parse(text, (_, value: unknown) =>
      typeof value === "string" ? replaceNulls(value) : value,
    );
    return parseTocs(tocs, "оглавления.json");
  } catch {
    return null;
  }
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: не JSON (${describeError(error)})`, {
      cause: error,
    });
  }
}

const isMissingFile = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

// ── Разбор JSON с диска ──

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readObject(value: unknown, where: string): JsonObject {
  if (!isObject(value)) throw new Error(`${where}: ожидался объект`);
  return value;
}

function readArray(value: unknown, where: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${where}: ожидался список`);
  return value;
}

function readString(value: unknown, where: string): string {
  if (typeof value !== "string")
    throw new Error(
      `${where}: ожидалась строка, получено ${JSON.stringify(value)}`,
    );
  return value;
}

function readNumber(value: unknown, where: string): number {
  if (typeof value !== "number")
    throw new Error(
      `${where}: ожидалось число, получено ${JSON.stringify(value)}`,
    );
  return value;
}

const readStrings = (value: unknown, where: string): string[] =>
  readArray(value, where).map((item, i) => readString(item, `${where}[${i}]`));

function readRole(value: unknown, where: string): Role {
  const role = ROLES.find((r) => r === value);
  if (role === undefined)
    throw new Error(
      `${where}: роль ${JSON.stringify(value)} — бывает: ${ROLES.join(", ")}`,
    );
  return role;
}

function parseSource(value: unknown, where: string): Source {
  const o = readObject(value, where);
  return {
    book: readString(o.book, `${where}.book`),
    section: readString(o.section, `${where}.section`),
    from: readNumber(o.from, `${where}.from`),
    to: readNumber(o.to, `${where}.to`),
    role: readRole(o.role, `${where}.role`),
  };
}

function parseLab(value: unknown, where: string): Lab {
  const o = readObject(value, where);
  return {
    goal: readString(o.goal, `${where}.goal`),
    parts: readStrings(o.parts, `${where}.parts`),
    steps: readStrings(o.steps, `${where}.steps`),
    measure: readStrings(o.measure, `${where}.measure`),
    safety: readString(o.safety, `${where}.safety`),
  };
}

function parseConcept(value: unknown, where: string): Concept {
  const o = readObject(value, where);
  const sources = readArray(o.sources, `${where}.sources`).map((s, i) =>
    parseSource(s, `${where}.sources[${i}]`),
  );
  const lab = o.lab === undefined ? undefined : parseLab(o.lab, `${where}.lab`);
  if (o.verified !== undefined && typeof o.verified !== "boolean")
    throw new Error(`${where}.verified: ожидалось true или false`);
  return {
    id: readString(o.id, `${where}.id`),
    title: readString(o.title, `${where}.title`),
    summary: readString(o.summary, `${where}.summary`),
    requires: readStrings(o.requires, `${where}.requires`),
    sources,
    ...(lab !== undefined ? { lab } : {}),
    topics: readStrings(o.topics, `${where}.topics`),
    ...(o.verified !== undefined ? { verified: o.verified } : {}),
  };
}

function parseGraph(value: unknown, where: string): Graph {
  const o = readObject(value, where);
  const concepts = readArray(o.concepts, `${where}.concepts`).map((c, i) =>
    parseConcept(c, `${where}.concepts[${i}]`),
  );
  return { concepts };
}

function parseTocEntry(value: unknown, where: string): TocEntry {
  const o = readObject(value, where);
  return {
    title: readString(o.title, `${where}.title`),
    level: readNumber(o.level, `${where}.level`),
    from: readNumber(o.from, `${where}.from`),
    to: readNumber(o.to, `${where}.to`),
  };
}

function parseTocSource(o: JsonObject, where: string): TocSource {
  switch (o.source) {
    case "outline":
      return { source: "outline" };
    case "text":
      return { source: "text", note: readString(o.note, `${where}.note`) };
    case "none":
      // У оглавлений.json от старой версии заметки нет.
      return {
        source: "none",
        note:
          o.note === undefined
            ? "оглавление не найдено"
            : readString(o.note, `${where}.note`),
      };
    default:
      throw new Error(
        `${where}.source: ожидалось outline, text или none, получено ${JSON.stringify(o.source)}`,
      );
  }
}

function parseBookToc(value: unknown, where: string): BookToc {
  const o = readObject(value, where);
  const entries = readArray(o.entries, `${where}.entries`).map((e, i) =>
    parseTocEntry(e, `${where}.entries[${i}]`),
  );
  return {
    id: readString(o.id, `${where}.id`),
    file: readString(o.file, `${where}.file`),
    title: readString(o.title, `${where}.title`),
    pages: readNumber(o.pages, `${where}.pages`),
    entries,
    ...parseTocSource(o, where),
  };
}

const parseTocs = (value: unknown, where: string): BookToc[] =>
  readArray(value, where).map((t, i) => parseBookToc(t, `${where}[${i}]`));

export async function saveGraph(
  graph: Graph,
  tocs: readonly BookToc[],
): Promise<void> {
  await mkdir(config.paths.knowledge, { recursive: true });
  const ordered = {
    concepts: [...graph.concepts].sort((a, b) => a.id.localeCompare(b.id)),
  };
  await writeFile(graphFile(), `${JSON.stringify(ordered, null, 1)}\n`, "utf8");
  await writeFile(
    resolve(config.paths.knowledge, "граф.md"),
    renderGraph(ordered, tocs),
    "utf8",
  );
}

/** Раздел оглавления, куда попадает страница: самый глубокий из содержащих её. */
export function sectionAt(toc: BookToc, page: number): TocEntry | undefined {
  return toc.entries
    .filter((e) => e.from <= page && page <= e.to)
    .sort((a, b) => b.level - a.level || a.to - a.from - (b.to - b.from))[0];
}

/** Раздел по имени: точное совпадение или (для имён от 6 букв) часть заголовка. */
function findSection(toc: BookToc, section: string): TocEntry | undefined {
  const wanted = norm(section);
  const exact = toc.entries.find((e) => norm(e.title) === wanted);
  if (exact !== undefined) return exact;
  return toc.entries.find(
    (e) => norm(e.title).includes(wanted) && wanted.length >= 6,
  );
}

/**
 * Источник честный, если книга есть, раздел есть в её оглавлении, а страницы внутри раздела.
 * Возвращает текст ошибки (для модели и человека) или null.
 */
export function checkSource(
  source: Source,
  tocs: readonly BookToc[],
): string | null {
  const toc = tocs.find((t) => t.id === source.book);
  if (toc === undefined)
    return `нет книги «${source.book}» — есть: ${tocs.map((t) => t.id).join(", ")}`;
  const entry = findSection(toc, source.section);
  if (entry === undefined)
    return `в оглавлении ${toc.id} нет раздела «${source.section}»`;
  if (
    source.from < entry.from ||
    source.to > entry.to ||
    source.from > source.to
  )
    return `${toc.id}, «${entry.title}»: страницы ${source.from}–${source.to} вне раздела (${entry.from}–${entry.to})`;
  return null;
}

/** Уровни узлов: 1 + наибольший уровень предпосылок. Цикл — ошибка со списком его узлов. */
export function levels(graph: Graph): {
  level: Map<string, number>;
  errors: string[];
  cycles: string[][];
} {
  const byId = new Map(graph.concepts.map((c) => [c.id, c]));
  const level = new Map<string, number>();
  const cycles: string[][] = [];
  const visiting = new Set<string>();
  const visit = (id: string, trail: string[]): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) {
      cycles.push([...trail.slice(trail.indexOf(id)), id]);
      return 1;
    }
    visiting.add(id);
    const concept = byId.get(id);
    const deps = (concept?.requires ?? []).filter(
      (r) => byId.has(r) && r !== id,
    );
    const value = 1 + Math.max(0, ...deps.map((d) => visit(d, [...trail, id])));
    visiting.delete(id);
    level.set(id, value);
    return value;
  };
  for (const c of graph.concepts) visit(c.id, []);
  const cycleErrors = cycles.map(describeCycle);
  const missingErrors = findMissingRequires(graph, byId);
  return { level, errors: [...cycleErrors, ...missingErrors], cycles };
}

export const describeCycle = (cycle: readonly string[]): string =>
  `цикл: ${cycle.join(" → ")}`;

function findMissingRequires(
  graph: Graph,
  byId: ReadonlyMap<string, Concept>,
): string[] {
  return graph.concepts.flatMap((c) =>
    c.requires
      .filter((r) => !byId.has(r))
      .map((r) => `${c.id}: предпосылка «${r}» — нет такого узла`),
  );
}

/** Убирает рёбра, замыкающие циклы (последнее добавленное ребро цикла), — порядок существует всегда. */
export function breakCycles(graph: Graph): { graph: Graph; removed: string[] } {
  let current = graph;
  const removed: string[] = [];
  for (let guard = 0; guard < 50; guard++) {
    const cycle = levels(current).cycles[0];
    if (cycle === undefined) break;
    const [from, to] = [cycle.at(-2)!, cycle.at(-1)!];
    removed.push(`${from} → ${to}`);
    current = removeRequirement(current, from, to);
  }
  return { graph: current, removed };
}

const removeRequirement = (graph: Graph, from: string, to: string): Graph => ({
  concepts: graph.concepts.map((c) =>
    c.id === from ? { ...c, requires: c.requires.filter((r) => r !== to) } : c,
  ),
});

/** Добавить или слить узел: источники и предпосылки объединяются; текст обновляется, если новый не пуст. */
export function upsert(graph: Graph, concept: Concept): Graph {
  const old = graph.concepts.find((c) => c.id === concept.id);
  if (old === undefined) return { concepts: [...graph.concepts, concept] };
  const key = (s: Source): string => `${s.book}|${s.section}|${s.role}`;
  const oldKeys = new Set(old.sources.map(key));
  const sources = [
    ...old.sources,
    ...concept.sources.filter((s) => !oldKeys.has(key(s))),
  ];
  const lab = concept.lab ?? old.lab;
  const merged: Concept = {
    ...old,
    summary: concept.summary.trim() === "" ? old.summary : concept.summary,
    requires: [...new Set([...old.requires, ...concept.requires])].filter(
      (r) => r !== old.id,
    ),
    sources,
    topics: [...new Set([...old.topics, ...concept.topics])],
    ...(lab !== undefined ? { lab } : {}),
  };
  return {
    concepts: graph.concepts.map((c) => (c.id === concept.id ? merged : c)),
  };
}

const stems = (text: string): string[] =>
  norm(text)
    .split(" ")
    .filter((w) => w.length >= 3)
    .map((w) => w.slice(0, Math.max(4, w.length - 2)));

/** Понятия темы: тема сборки совпадает с запросом или содержит его; иначе — по названию. */
export function topicConcepts(graph: Graph, topic: string): Concept[] {
  const q = norm(topic);
  const byTopic = graph.concepts.filter((c) =>
    c.topics.some((t) => norm(t) === q || norm(t).includes(q)),
  );
  return byTopic.length > 0 ? byTopic : findConcepts(graph, topic);
}

/** Узлы для запроса: по id, по теме сборки или по совпадению основ слов в названии. */
export function findConcepts(graph: Graph, query: string): Concept[] {
  const q = norm(query);
  const exact = graph.concepts.filter(
    (c) =>
      c.id === query ||
      norm(c.title) === q ||
      c.topics.some((t) => norm(t) === q),
  );
  if (exact.length > 0) return exact;
  // Сначала по названию понятия: длинная тема («…сумматор на реле со светодиодами») иначе совпала бы
  // с любым словом цели и затянула бы в план всю тему.
  const want = stems(query);
  const rank = (textOf: (c: Concept) => string): Concept[] =>
    graph.concepts
      .map((c) => ({
        c,
        score: want.filter((w) => norm(textOf(c)).includes(w)).length,
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.c);
  const byTitle = rank((c) => c.title);
  return byTitle.length > 0 ? byTitle : rank((c) => c.topics.join(" "));
}

/** Цель и всё, что надо понять до неё, от простого к сложному. */
export function pathTo(graph: Graph, goal: readonly Concept[]): Concept[] {
  const byId = new Map(graph.concepts.map((c) => [c.id, c]));
  const need = new Set<string>();
  const add = (id: string): void => {
    if (need.has(id) || !byId.has(id)) return;
    need.add(id);
    for (const r of byId.get(id)!.requires) add(r);
  };
  for (const g of goal) add(g.id);
  const { level } = levels(graph);
  return [...need]
    .map((id) => byId.get(id)!)
    .sort(
      (a, b) =>
        (level.get(a.id) ?? 1) - (level.get(b.id) ?? 1) ||
        a.title.localeCompare(b.title),
    );
}

/** Короткое имя книги в граф.md: «Платт», если название из каталога предмета, иначе название целиком. */
const bookTitle = (tocs: readonly BookToc[], id: string): string =>
  shortTitle(tocs.find((t) => t.id === id)?.title ?? id);
const ORDER: Record<Role, number> = {
  теория: 0,
  закрепление: 1,
  практика: 2,
  лабораторная: 3,
};

function sourceLines(concept: Concept, tocs: readonly BookToc[]): string[] {
  return [...concept.sources]
    .sort((a, b) => ORDER[a.role] - ORDER[b.role])
    .map(
      (s) =>
        `- ${s.role}: ${bookTitle(tocs, s.book)} — «${s.section}», стр. ${s.from}${s.to > s.from ? `–${s.to}` : ""}`,
    );
}

/** Лабораторная для понятия, которого нет ни в одной практической книге библиотеки, — сверх них. */
const isBeyondPractice = (concept: Concept): boolean =>
  !concept.sources.some((s) => s.role === "практика");

function labLines(lab: Lab, beyondPractice: boolean): string[] {
  return [
    `- **Лабораторная${beyondPractice ? " (вне практических книг библиотеки)" : ""}:** ${lab.goal}`,
    ...(lab.parts.length > 0 ? [`  - детали: ${lab.parts.join(", ")}`] : []),
    ...lab.steps.map((s, i) => `  ${i + 1}. ${s}`),
    ...(lab.measure.length > 0
      ? [`  - измерить: ${lab.measure.join("; ")}`]
      : []),
    ...(lab.safety.trim() !== "" ? [`  - безопасность: ${lab.safety}`] : []),
  ];
}

/** План уроков к цели: одно понятие на урок, источники по ролям, лабораторная, где есть. */
export function lessonPlan(
  graph: Graph,
  tocs: readonly BookToc[],
  goal: string,
): string {
  const goals = findConcepts(graph, goal);
  if (goals.length === 0)
    return `В графе нет понятий по «${goal}». Соберите их: /graph build ${goal}`;
  const path = pathTo(graph, goals);
  const { level } = levels(graph);
  const found = `_По цели нашлось в графе: ${goals.map((c) => c.title).join(", ")}. Чего нет в этом списке, в графе нет — соберите: /graph build <тема>._`;
  const lines = [
    `# План: ${goal}`,
    "",
    found,
    "",
    `_${path.length} уроков от простого к сложному; источники — разделы оглавлений с настоящими страницами PDF (knowledge/граф.json)._`,
    "",
  ];
  path.forEach((c, i) => {
    lines.push(
      `## Урок ${i + 1}. ${c.title} _(уровень ${level.get(c.id) ?? 1})_`,
      "",
      c.summary,
      "",
    );
    if (c.requires.length > 0)
      lines.push(
        `Опирается на: ${c.requires.map((r) => graph.concepts.find((x) => x.id === r)?.title ?? r).join(", ")}`,
        "",
      );
    lines.push(
      ...(c.sources.length > 0
        ? sourceLines(c, tocs)
        : ["- источников в библиотеке не нашлось"]),
    );
    if (c.lab !== undefined)
      lines.push(...labLines(c.lab, isBeyondPractice(c)));
    lines.push("");
  });
  return lines.join("\n");
}

/** Весь граф по уровням — для knowledge/граф.md. */
export function renderGraph(graph: Graph, tocs: readonly BookToc[]): string {
  const { level, errors } = levels(graph);
  const max = Math.max(0, ...level.values());
  const lines = [
    "# Граф знаний библиотеки",
    "",
    "_Понятия по уровням: уровень 1 — без предпосылок, каждый следующий опирается на предыдущие. Данные — knowledge/граф.json, собирает `wb graph build <тема>`._",
    "",
  ];
  if (errors.length > 0)
    lines.push("**Ошибки графа:**", ...errors.map((e) => `- ${e}`), "");
  for (let l = 1; l <= max; l++) {
    lines.push(`## Уровень ${l}`, "");
    for (const c of graph.concepts
      .filter((x) => level.get(x.id) === l)
      .sort((a, b) => a.title.localeCompare(b.title))) {
      lines.push(
        `### ${c.title} \`${c.id}\`${c.verified === true ? " ✓ проверено" : ""}`,
        "",
        c.summary,
        "",
      );
      if (c.requires.length > 0)
        lines.push(
          `Опирается на: ${c.requires.map((r) => `\`${r}\``).join(", ")}`,
          "",
        );
      lines.push(...sourceLines(c, tocs));
      if (c.lab !== undefined)
        lines.push(...labLines(c.lab, isBeyondPractice(c)));
      lines.push("");
    }
  }
  return lines.join("\n");
}
