/**
 * Программа курса (program.json): блоки и темы по порядку. Порядок задаёт файл, а не модель.
 *
 * Тема без папки в lessons/ — запланирована, но ещё не написана.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { nullIfMissing } from "./files.js";
import { parseList, parseObject, parseText } from "./json.js";

export interface Topic {
  /** Имя папки урока: «01-tables». */
  readonly id: string;
  readonly title: string;
  /** Где читать: «Моргунов, стр. 96–117». */
  readonly books: readonly string[];
  readonly block: string;
  readonly written: boolean;
}

export interface Program {
  readonly title: string;
  readonly goal: string | null;
  readonly topics: readonly Topic[];
  readonly lessonsDir: string;
}

/** Тема, как она записана в program.json. */
export type TopicSource = Omit<Topic, "block" | "written">;

export interface BlockSource {
  readonly title: string;
  readonly topics: readonly TopicSource[];
}

/** Содержимое program.json. */
export interface ProgramSource {
  readonly title: string;
  /** Чего хочет ученик, его словами; null — программу писали без такой записи. */
  readonly goal: string | null;
  readonly blocks: readonly BlockSource[];
}

const PROGRAM_FILE = "program.json";

function parseTopic(value: unknown, where: string): TopicSource {
  const topic = parseObject(value, where);
  return {
    id: parseText(topic.id, `${where}.id`),
    title: parseText(topic.title, `${where}.title`),
    books: parseList(topic.books, `${where}.books`, parseText),
  };
}

function parseBlock(value: unknown, where: string): BlockSource {
  const block = parseObject(value, where);
  return {
    title: parseText(block.title, `${where}.title`),
    topics: parseList(block.topics, `${where}.topics`, parseTopic),
  };
}

export function parseProgramSource(value: unknown): ProgramSource {
  const program = parseObject(value, PROGRAM_FILE);
  return {
    title: parseText(program.title, "title"),
    goal: program.goal == null ? null : parseText(program.goal, "goal"),
    blocks: parseList(program.blocks, "blocks", parseBlock),
  };
}

/** null — программы ещё нет. */
export async function readProgramSource(
  courseDir: string,
): Promise<ProgramSource | null> {
  const source = await readFile(join(courseDir, PROGRAM_FILE), "utf8").catch(
    nullIfMissing,
  );
  return source === null ? null : parseProgramSource(JSON.parse(source));
}

export async function saveProgramSource(
  courseDir: string,
  source: ProgramSource,
): Promise<void> {
  await mkdir(courseDir, { recursive: true });
  const file = join(courseDir, PROGRAM_FILE);
  await writeFile(file, `${JSON.stringify(source, null, 2)}\n`, "utf8");
}

export const listTopicSources = ({
  blocks,
}: ProgramSource): readonly TopicSource[] =>
  blocks.flatMap(({ topics }) => topics);

/** Папки написанных уроков; в новом курсе их ещё нет. */
export async function listWrittenIds(
  courseDir: string,
): Promise<ReadonlySet<string>> {
  const names = await readdir(join(courseDir, "lessons")).catch(nullIfMissing);
  return new Set(names ?? []);
}

export async function readProgram(courseDir: string): Promise<Program> {
  const source = await readProgramSource(courseDir);
  if (source === null)
    throw new Error("программы курса ещё нет. Составить: /course new <цель>");
  const written = await listWrittenIds(courseDir);
  const topics = source.blocks.flatMap((block) =>
    block.topics.map((topic) => ({
      ...topic,
      block: block.title,
      written: written.has(topic.id),
    })),
  );
  return {
    title: source.title,
    goal: source.goal,
    topics,
    lessonsDir: join(courseDir, "lessons"),
  };
}
