/**
 * Общие инструменты, которые модель вызывает сама (нативные вызовы инструментов Ollama через
 * modelpact-providers): библиотека, навыки, проекты, конспекты. Предмет добавляет свои.
 *
 * Зачем: модель работает с файлами и библиотекой, а человек должен держать всё под контролем.
 * Обёртка (показ вызова, ошибка текстом, обрезка длинного результата) — в define.ts;
 * инструмент, который меняет что-то на диске, спрашивает разрешения (кроме журнала).
 */
import { appendFile } from "node:fs/promises";

import type { Tool } from "modelpact";
import {
  listFilesTool,
  readFileTool,
  searchFilesTool,
  writeFileTool,
  type FilesKitConfig,
} from "modelpact-tools/files";

import { config } from "../config.js";
import { lessonPlan, loadGraph, loadTocs, norm } from "../kb/graph.js";
import { indexFile, keyFor } from "../kb/ingest.js";
import { formatHits, searchKnowledge } from "../kb/search.js";
import type { BookToc, TocEntry } from "../kb/toc.js";
import { createNote } from "../notes.js";
import type { Subject } from "../subject.js";
import {
  defineTool,
  objectSchema as schema,
  readOptionalString,
  requireString,
  wrapTool,
  type ToolArgs as Args,
  type ToolContext,
  type ToolSpec,
} from "./define.js";
import { calculateTool } from "./calculate.js";
import { createProject, listProjects, resolveWithin } from "./workspace.js";

export type { ToolContext } from "./define.js";

// ── Оглавления ─────────────────────────────────────────────────────────────

/** Слова темы → основы слов для поиска в заголовках: без коротких слов и окончаний. */
const toTopicStems = (topic: string): string[] =>
  norm(topic)
    .split(" ")
    .filter((word) => word.length >= 3)
    .map((word) => word.slice(0, Math.max(4, word.length - 2)));

/** С темой — разделы с её словами; без темы — вся книга или только главы всех книг. */
function pickTocEntries(
  entries: readonly TocEntry[],
  stems: readonly string[],
  wholeBook: boolean,
): readonly TocEntry[] {
  if (stems.length > 0)
    return entries.filter((entry) =>
      stems.some((stem) => norm(entry.title).includes(stem)),
    );
  return wholeBook ? entries : entries.filter((entry) => entry.level <= 1);
}

const formatTocEntry = (entry: TocEntry): string =>
  `${"  ".repeat(Math.max(0, entry.level - 1))}- ${entry.title}: стр. ${entry.from}–${entry.to}`;

function formatTocSection(
  toc: BookToc,
  entries: readonly TocEntry[],
): string[] {
  if (entries.length === 0) return [];
  const shown = entries.slice(0, 80);
  return [`${toc.id} — ${toc.title}`, ...shown.map(formatTocEntry)];
}

const listBookIds = (tocs: readonly BookToc[]): string =>
  tocs.map((toc) => toc.id).join(", ");

function describeMissingBook(
  asked: string,
  tocs: readonly BookToc[] | null,
): string {
  const hint =
    tocs === null
      ? " (оглавления не собраны: /graph toc)"
      : `. Есть: ${listBookIds(tocs)}`;
  return `Нет книги «${asked}»${hint}`;
}

/** Страницы от `from` до `to`: не больше трёх и не дальше конца книги. */
function pickPageRange(
  fromArg: unknown,
  toArg: unknown,
  bookPages: number,
): number[] {
  const from = Math.max(1, Math.floor(Number(fromArg)));
  const to = Math.min(
    bookPages,
    from + 2,
    Math.floor(Number(toArg ?? fromArg)) || from,
  );
  const pages: number[] = [];
  for (let page = from; page <= Math.max(from, to); page++) pages.push(page);
  return pages;
}

// ── Инструменты ────────────────────────────────────────────────────────────

/** Инструмент, которым модель подключает навык из списка в инструкции. */
export const LOAD_SKILL_TOOL = "load_skill";

/** Инструменты ядра (библиотека, проекты) и предмета (калькуляторы и т. п.) порознь. */
export interface ToolGroups {
  readonly core: Tool[];
  readonly subject: Tool[];
}

/** Инструменты ядра и предмета порознь, в одной обёртке: подбор под вопрос берёт из каждой группы. */
export function makeToolGroups(ctx: ToolContext, subject: Subject): ToolGroups {
  const wrap = (spec: ToolSpec): Tool => wrapTool(spec, ctx);
  const core = [
    calculateTool,
    ...libraryTools(ctx),
    ...projectTools(ctx, subject),
  ];
  return {
    core: core.map(wrap),
    subject: subject.tools(ctx).map(wrap),
  };
}

/** Общие инструменты и инструменты предмета, все в одной обёртке. Инструменты предмета идут после list_library. */
export function makeTools(ctx: ToolContext, subject: Subject): Tool[] {
  const specs = [
    calculateTool,
    ...libraryTools(ctx),
    ...subject.tools(ctx),
    ...projectTools(ctx, subject),
  ];
  return specs.map((spec) => wrapTool(spec, ctx));
}

const tool = (
  name: string,
  description: string,
  inputSchema: ToolSpec["inputSchema"],
  run: ToolSpec["run"],
): ToolSpec => defineTool({ name, description, inputSchema, run });

function libraryTools(ctx: ToolContext): ToolSpec[] {
  return [
    tool(
      "search_library",
      "Поиск по личной библиотеке (книги, документы; конспекты разговоров сюда не входят). Возвращает фрагменты с источником. Используй, когда нужен факт из книги или документа.",
      schema({
        properties: {
          query: { type: "string", description: "что искать, своими словами" },
        },
        required: ["query"],
      }),
      async (args) => {
        const query = requireString(args.query, "query");
        const hits = await searchKnowledge(ctx.store, query, 5);
        return hits.length === 0
          ? "Ничего не найдено. Библиотека пуста или в ней нет ничего по теме."
          : formatHits(hits);
      },
    ),
    tool(
      "book_toc",
      "Оглавление книги библиотеки с настоящими страницами PDF: главы, разделы, эксперименты. Без book — список книг и их главы; с topic — только разделы по теме. Страницы для ссылок бери отсюда, а не из памяти.",
      schema({
        properties: {
          book: {
            type: "string",
            description:
              "id книги — первое слово имени её файла; без book — список книг",
          },
          topic: {
            type: "string",
            description: "слова для поиска в заголовках",
          },
        },
        required: [],
      }),
      async (args) => {
        const tocs = await loadTocs();
        if (tocs === null)
          return "Оглавлений ещё нет. Человек может собрать их командой /graph toc.";
        const book =
          typeof args.book === "string" ? args.book.trim().toLowerCase() : "";
        const stems =
          typeof args.topic === "string" ? toTopicStems(args.topic) : [];
        const books =
          book === "" ? tocs : tocs.filter((toc) => toc.id === book);
        if (books.length === 0)
          return `Нет книги «${book}». Есть: ${listBookIds(tocs)}`;
        const lines = books.flatMap((toc) =>
          formatTocSection(
            toc,
            pickTocEntries(toc.entries, stems, book !== ""),
          ),
        );
        return lines.length === 0
          ? "По этим словам разделов в оглавлениях нет."
          : lines.join("\n");
      },
    ),
    tool(
      "read_pages",
      "Прочитать страницы книги библиотеки целиком (до 3 страниц за раз), например раздел из book_toc. Цитируй как [книга, стр. N].",
      schema({
        properties: {
          book: { type: "string" },
          from: { type: "number" },
          to: { type: "number" },
        },
        required: ["book", "from"],
      }),
      async (args) => {
        const tocs = await loadTocs();
        const bookId =
          typeof args.book === "string" ? args.book.trim().toLowerCase() : "";
        const toc = tocs?.find((t) => t.id === bookId);
        if (toc === undefined)
          return describeMissingBook(String(args.book), tocs);
        const pageNumbers = pickPageRange(args.from, args.to, toc.pages);
        const pages = pageNumbers.map(
          (page) =>
            `[${toc.id}, стр. ${page}]\n${ctx.store.pageText(toc.file, page) || "(текста нет)"}`,
        );
        return pages.join("\n\n");
      },
    ),
    tool(
      "graph_plan",
      "План уроков к цели по графу знаний библиотеки: понятия от простого к сложному, у каждого — что читать по ролям (теория, закрепление, практика) с настоящими страницами и лабораторная. Используй, когда просят план изучения темы.",
      schema({
        properties: {
          goal: { type: "string", description: "цель или тема урока" },
        },
        required: ["goal"],
      }),
      async (args) => {
        const graph = await loadGraph();
        const tocs = await loadTocs();
        const goal = requireString(args.goal, "goal");
        return lessonPlan(graph, tocs ?? [], goal);
      },
    ),
    tool(
      LOAD_SKILL_TOOL,
      "Подключить навык (правила человека по теме) из списка навыков в инструкции. Вызывай, когда вопрос по теме навыка, до ответа.",
      schema({ properties: { name: { type: "string" } }, required: ["name"] }),
      (args) => {
        const body = ctx.loadSkill(requireString(args.name, "name"));
        return body === null
          ? "Такого навыка нет."
          : `Навык подключён, соблюдай его:\n${body}`;
      },
    ),
    tool(
      "list_library",
      "Список файлов в библиотеке и журнале, которые проиндексированы для поиска.",
      schema({ properties: {}, required: [] }),
      () => {
        const docs = ctx.store.docs();
        return docs.length === 0
          ? "Библиотека пуста."
          : docs.map((d) => `${d.path} (${d.chunks} фрагм.)`).join("\n");
      },
    ),
  ];
}

function projectTools(ctx: ToolContext, subject: Subject): ToolSpec[] {
  const { noun } = subject.project;
  const projectOf = (args: Args): string => {
    const asked = readOptionalString(args.project) ?? ctx.currentProject();
    if (asked === null)
      throw new Error(
        "проект не выбран: укажите project или создайте проект через create_project",
      );
    return asked;
  };

  /**
   * Файлы проекта идут через modelpact-tools/files: корень — папка проекта (проект может смениться
   * между вызовами, поэтому инструмент собирается на каждый вызов); пути не выходят из неё, ссылки тоже.
   * Что такое «проект» (шаблон README, текущий проект) — забота wb.
   */
  const inProject = (
    project: string,
    confirm?: FilesKitConfig["confirm"],
  ): FilesKitConfig => ({
    root: resolveWithin(config.paths.projects, project),
    maxChars: config.maxToolChars,
    ...(confirm === undefined ? {} : { confirm }),
  });

  return [
    tool(
      "list_projects",
      `Список проектов-${noun.many} и файлов текущего проекта.`,
      schema({ properties: {}, required: [] }),
      async (_args, signal) => {
        const projects = await listProjects();
        if (projects.length === 0) return "Проектов пока нет.";
        const current = ctx.currentProject();
        const lines = [
          `Проекты: ${projects.join(", ")}`,
          `Текущий: ${current ?? "не выбран"}`,
        ];
        if (current !== null) {
          const listing = await listFilesTool(inProject(current)).tool.execute(
            {},
            signal,
          );
          const files = listing;
          if (files !== "") lines.push(`Файлы текущего:\n${files}`);
        }
        return lines.join("\n");
      },
    ),
    tool(
      "create_project",
      `Создать папку нового ${noun.of} с README (цель, компоненты, соединения, журнал) и сделать его текущим.`,
      schema({
        properties: { name: { type: "string" }, goal: { type: "string" } },
        required: ["name", "goal"],
      }),
      async (args) => {
        const name = requireString(args.name, "name");
        const allowed = await ctx.confirm(`Создать проект «${name}»?`);
        if (!allowed) return "Человек отказался создавать проект.";
        const slug = await createProject(
          name,
          requireString(args.goal, "goal"),
          subject.project.template,
        );
        ctx.setProject(slug);
        return `Создан projects/${slug}/README.md, проект стал текущим.`;
      },
    ),
    tool(
      "read_project_file",
      `Прочитать файл проекта (по умолчанию текущего), например README.md или ${subject.project.sampleFile}. Длинный файл — частями: fromLine.`,
      schema({
        properties: {
          path: { type: "string" },
          fromLine: { type: "number", description: "с какой строки, от 1" },
          project: { type: "string" },
        },
        required: ["path"],
      }),
      async (args, signal) => {
        const kit = inProject(projectOf(args));
        const input = {
          path: requireString(args.path, "path"),
          ...(args.fromLine === undefined ? {} : { fromLine: args.fromLine }),
        };
        const output = await readFileTool(kit).tool.execute(input, signal);
        return output;
      },
    ),
    tool(
      "search_project_files",
      "Найти текст в файлах проекта (по умолчанию текущего): строки с совпадением, с путём и номером строки.",
      schema({
        properties: {
          query: { type: "string", description: "что искать" },
          project: { type: "string" },
        },
        required: ["query"],
      }),
      async (args, signal) => {
        const kit = inProject(projectOf(args));
        const output = await searchFilesTool(kit).tool.execute(
          { query: requireString(args.query, "query") },
          signal,
        );
        return output;
      },
    ),
    tool(
      "write_project_file",
      `Записать файл в проект (по умолчанию текущий): ${subject.project.files}. mode=append дописывает в конец.`,
      schema({
        properties: {
          path: { type: "string" },
          content: { type: "string" },
          mode: { type: "string", enum: ["write", "append"] },
          project: { type: "string" },
        },
        required: ["path", "content"],
      }),
      async (args, signal) => {
        const project = projectOf(args);
        // Путь и размер в вопрос подставляет библиотека.
        const confirm: FilesKitConfig["confirm"] = (request) => {
          const action = request.mode === "append" ? "Дописать в" : "Записать";
          return ctx.confirm(
            `${action} projects/${project}/${request.path} (${request.chars} символов)?`,
          );
        };
        const content = typeof args.content === "string" ? args.content : "";
        const mode = args.mode === "append" ? "append" : "write";
        const input = { path: requireString(args.path, "path"), content, mode };
        const output = await writeFileTool(
          inProject(project, confirm),
        ).tool.execute(input, signal);
        return output;
      },
    ),
    tool(
      "save_lesson_note",
      "Сохранить короткий конспект урока или важный вывод отдельной заметкой (в папку конспектов текущего проекта или в общий журнал). Человек найдёт её командой /search notes.",
      schema({
        properties: {
          title: { type: "string" },
          text: { type: "string", description: "конспект в Markdown" },
        },
        required: ["title", "text"],
      }),
      async (args) => {
        const file = await createNote(
          ctx.currentProject(),
          requireString(args.title, "title"),
        );
        await appendFile(
          file,
          `\n${requireString(args.text, "text")}\n`,
          "utf8",
        );
        // Если индексация не удалась, конспект всё равно сохранён.
        await indexFile(ctx.store, file).catch(() => "skipped");
        return `Сохранено: ${keyFor(file)}`;
      },
    ),
  ];
}
