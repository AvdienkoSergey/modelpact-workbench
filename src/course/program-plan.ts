/**
 * Программа, которую составляет Claude: форма ответа, проверка страниц и запись в program.json.
 *
 * Зачем: модель выбирает темы и порядок, а книги и страницы сверяет код: страница, которой нет в
 * книге, не попадёт к ученику.
 */
import { slug } from "../kb/graph.js";
import type { BookToc } from "../kb/toc.js";
import { objectSchema } from "../tools/define.js";
import type { NamedBook } from "./books.js";
import { parseList, parseObject, parseText } from "./json.js";
import type { ProgramSource, TopicSource } from "./program.js";
import { formatRange, parseReading, type PageRange } from "./reading.js";

/** Книга, по которой можно составлять программу: как её зовёт ученик и что в ней где. */
export interface CourseBook extends NamedBook {
  readonly role: string | null;
  readonly toc: BookToc;
}

interface PlannedReading extends PageRange {
  /** Имя книги: «Платт». */
  readonly book: string;
}

interface PlannedTopic {
  /** id темы из прежней программы; null — тема новая. */
  readonly id: string | null;
  readonly title: string;
  readonly readings: readonly PlannedReading[];
}

interface PlannedBlock {
  readonly title: string;
  readonly topics: readonly PlannedTopic[];
}

export interface ProgramPlan {
  readonly title: string;
  readonly blocks: readonly PlannedBlock[];
}

const READING_SCHEMA = objectSchema({
  properties: {
    book: { type: "string" },
    first: { type: "integer" },
    last: { type: "integer" },
  },
  required: ["book", "first", "last"],
});

const TOPIC_SCHEMA = objectSchema({
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    readings: { type: "array", items: READING_SCHEMA },
  },
  required: ["id", "title", "readings"],
});

export const BLOCKS_SCHEMA = {
  type: "array",
  items: objectSchema({
    properties: {
      title: { type: "string" },
      topics: { type: "array", items: TOPIC_SCHEMA },
    },
    required: ["title", "topics"],
  }),
} as const;

function parsePage(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new Error(`${where}: ожидался номер страницы`);
  return value;
}

function parsePlannedReading(value: unknown, where: string): PlannedReading {
  const reading = parseObject(value, where);
  return {
    book: parseText(reading.book, `${where}.book`),
    first: parsePage(reading.first, `${where}.first`),
    last: parsePage(reading.last, `${where}.last`),
  };
}

function parsePlannedTopic(value: unknown, where: string): PlannedTopic {
  const topic = parseObject(value, where);
  const isNew = typeof topic.id !== "string" || topic.id.trim() === "";
  return {
    id: isNew ? null : parseText(topic.id, `${where}.id`),
    title: parseText(topic.title, `${where}.title`),
    readings: parseList(
      topic.readings,
      `${where}.readings`,
      parsePlannedReading,
    ),
  };
}

function parsePlannedBlock(value: unknown, where: string): PlannedBlock {
  const block = parseObject(value, where);
  return {
    title: parseText(block.title, `${where}.title`),
    topics: parseList(block.topics, `${where}.topics`, parsePlannedTopic),
  };
}

export const parsePlan = (title: unknown, blocks: unknown): ProgramPlan => ({
  title: parseText(title, "title"),
  blocks: parseList(blocks, "blocks", parsePlannedBlock),
});

/** Больше за один урок не прочитать. */
const MAX_TOPIC_PAGES = 45;

const countPages = ({ first, last }: PageRange): number => last - first + 1;

function findReadingProblem(
  { book, first, last }: PlannedReading,
  books: readonly CourseBook[],
): string | null {
  const known = books.find(({ name }) => name === book);
  if (known === undefined)
    return `книги «${book}» нет, есть: ${books.map(({ name }) => name).join(", ")}`;
  const isInside = first >= 1 && last >= first && last <= known.toc.pages;
  return isInside
    ? null
    : `«${book}», страницы ${first}–${last}: в книге страницы 1–${known.toc.pages}`;
}

function findTopicProblems(
  topic: PlannedTopic,
  books: readonly CourseBook[],
): readonly string[] {
  const problems = topic.readings.flatMap(
    (reading) => findReadingProblem(reading, books) ?? [],
  );
  const pages = topic.readings.reduce(
    (sum, reading) => sum + countPages(reading),
    0,
  );
  const isTooLong = problems.length === 0 && pages > MAX_TOPIC_PAGES;
  const length = isTooLong
    ? [`${pages} страниц, это больше одного урока (до ${MAX_TOPIC_PAGES})`]
    : [];
  return [...problems, ...length].map(
    (problem) => `тема «${topic.title}»: ${problem}`,
  );
}

const listTopics = ({ blocks }: ProgramPlan): readonly PlannedTopic[] =>
  blocks.flatMap(({ topics }) => topics);

/** Темы, которые нельзя выбросить: их уроки уже написаны или сданы. */
function findLostTopics(
  plan: ProgramPlan,
  kept: readonly TopicSource[],
): readonly string[] {
  const ids = new Set(listTopics(plan).map(({ id }) => id));
  return kept
    .filter(({ id }) => !ids.has(id))
    .map(
      ({ id, title }) =>
        `пропала тема «${title}» (id ${id}): её урок уже написан, верни её с тем же id`,
    );
}

/** Что в плане не сходится с книгами и с уже написанными уроками; пусто — годится. */
export const findPlanProblems = (
  plan: ProgramPlan,
  books: readonly CourseBook[],
  kept: readonly TopicSource[],
): readonly string[] => [
  ...listTopics(plan).flatMap((topic) => findTopicProblems(topic, books)),
  ...findLostTopics(plan, kept),
];

const formatReading = ({ book, first, last }: PlannedReading): string =>
  `${book}, стр. ${formatRange({ first, last }, "–")}`;

/** Свободный id: у тем с похожими названиями он не должен совпасть, по нему хранится прогресс. */
function chooseId(title: string, taken: ReadonlySet<string>): string {
  const base = slug(title);
  let id = base;
  for (let copy = 2; taken.has(id); copy++) id = `${base}-${copy}`;
  return id;
}

/** План → program.json. Прежние темы сохраняют id, новые получают свои. */
export function buildProgramSource(
  plan: ProgramPlan,
  goal: string,
  known: readonly TopicSource[],
): ProgramSource {
  const knownIds = new Set(known.map(({ id }) => id));
  const taken = new Set(knownIds);
  const used = new Set<string>();
  const nameTopic = ({ id, title }: PlannedTopic): string => {
    const isKept = id !== null && knownIds.has(id) && !used.has(id);
    const chosen = isKept ? id : chooseId(title, taken);
    taken.add(chosen);
    used.add(chosen);
    return chosen;
  };
  const blocks = plan.blocks.map(({ title, topics }) => ({
    title,
    topics: topics.map((topic) => ({
      id: nameTopic(topic),
      title: topic.title,
      books: topic.readings.map(formatReading),
    })),
  }));
  return { title: plan.title, goal, blocks };
}

/** program.json → план: так модель видит программу, которую просят поправить. */
export const describeSource = ({ title, blocks }: ProgramSource): string =>
  JSON.stringify({
    title,
    blocks: blocks.map((block) => ({
      title: block.title,
      topics: block.topics.map((topic) => ({
        id: topic.id,
        title: topic.title,
        readings: topic.books.flatMap(describeReadings),
      })),
    })),
  });

function describeReadings(text: string): readonly PlannedReading[] {
  const reading = parseReading(text);
  if (reading === null) return [];
  return reading.ranges.map((range) => ({ book: reading.book, ...range }));
}

/** Программа для человека: блоки, темы по порядку и страницы под каждой. */
export function formatSource({ title, blocks }: ProgramSource): string {
  let number = 0;
  const formatTopic = (topic: TopicSource): string => {
    number += 1;
    return `${number}. ${topic.title}\n   ${topic.books.join("; ")}`;
  };
  const parts = blocks.map(
    (block) =>
      `**${block.title}**\n${block.topics.map(formatTopic).join("\n")}`,
  );
  return [`**${title}**`, ...parts].join("\n\n");
}
