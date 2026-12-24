/**
 * Страницы книг: открыть в программе для PDF и дать текстом наставнику.
 *
 * Как: нужные страницы копируются в отдельный PDF, и открывается он. Preview в macOS не умеет открыть
 * большую книгу сразу на нужной странице, а здесь первая страница и есть нужная.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { PDFDocument } from "pdf-lib";

import {
  findKnownBook,
  shortTitle,
  type SubjectLibrary,
} from "../kb/catalog.js";
import { formatHits, searchKnowledge } from "../kb/search.js";
import type { KnowledgeStore } from "../kb/store.js";
import { bookId } from "../kb/toc.js";
import { formatRange, type PageRange, type Reading } from "./reading.js";

export interface NamedBook {
  /** Первое слово имени файла в library/: platt. */
  readonly id: string;
  /** Имя в уроках и в /book, одним словом: «Платт». */
  readonly name: string;
}

export interface BookFolders {
  readonly libraryDir: string;
  /** Куда складывать вырезанные страницы. */
  readonly extractsDir: string;
}

/** Имя из каталога предмета; незнакомую книгу и имя из нескольких слов заменяет id: /book ждёт одно слово. */
export function nameBook(library: SubjectLibrary, id: string): string {
  const known = findKnownBook(library, id);
  const name = known === undefined ? id : shortTitle(known.title);
  return /\s/.test(name) ? id : name;
}

const isPdf = (file: string): boolean => file.toLowerCase().endsWith(".pdf");

/** Книги каталога и всё, что лежит в папке. */
function listBooks(
  library: SubjectLibrary,
  files: readonly string[],
): readonly NamedBook[] {
  const catalogued = library.books.map(({ id }) => id);
  const ids = new Set([...catalogued, ...files.filter(isPdf).map(bookId)]);
  return [...ids].map((id) => ({ id, name: nameBook(library, id) }));
}

function findBookId(books: readonly NamedBook[], asked: string): string {
  const word = asked.toLowerCase();
  const book = books.find(
    ({ id, name }) => id === word || name.toLowerCase() === word,
  );
  if (book !== undefined) return book.id;
  const names = books.map(({ name }) => name.toLowerCase()).join(", ");
  throw new Error(`книги «${asked}» нет, есть: ${names}`);
}

const listPages = ({ first, last }: PageRange): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** Вырезает страницы книги и возвращает путь к готовому PDF. Уже вырезанные берёт готовыми. */
export async function extractReading(
  library: SubjectLibrary,
  folders: BookFolders,
  { book, ranges }: Reading,
): Promise<string> {
  const files = await readdir(folders.libraryDir).catch(() => []);
  const id = findBookId(listBooks(library, files), book);
  const pagesLabel = ranges.map((range) => formatRange(range, "-")).join("_");
  const target = join(folders.extractsDir, `${id}-${pagesLabel}.pdf`);
  const ready = await readFile(target).catch(() => null);
  if (ready !== null) return target;

  const file = files.find((name) => isPdf(name) && bookId(name) === id);
  if (file === undefined)
    throw new Error(`книги «${book}» нет в library/. Добавить: wb add <pdf>`);
  const source = await PDFDocument.load(
    await readFile(join(folders.libraryDir, file)),
    { updateMetadata: false },
  );
  const total = source.getPageCount();
  if (ranges.some(({ last }) => last > total))
    throw new Error(`в книге ${total} страниц`);

  const extract = await PDFDocument.create();
  const indexes = ranges.flatMap(listPages).map((page) => page - 1);
  const pages = await extract.copyPages(source, indexes);
  for (const page of pages) extract.addPage(page);
  const bytes = await extract.save();

  await mkdir(folders.extractsDir, { recursive: true });
  await writeFile(target, bytes);
  return target;
}

/** Пара находок по реплике: каждая реплика платит за них заново, а лишнее наставнику мешает. */
const HITS = 2;
const MAX_HITS_CHARS = 5_000;
const MIN_SCORE = 0.5;

/** Текст страниц из индекса библиотеки (wb index); книга не проиндексирована — пустой. */
export function readBookPages(
  library: SubjectLibrary,
  store: KnowledgeStore,
  { book, ranges }: Reading,
  maxChars: number,
): string {
  const paths = store.paths().filter((path) => path.startsWith("library/"));
  const id = findBookId(listBooks(library, paths), book);
  const path = paths.find((name) => isPdf(name) && bookId(name) === id);
  if (path === undefined) return "";
  const pages = ranges
    .flatMap(listPages)
    .map((page) => ({ page, text: store.pageText(path, page) }));
  const found = pages
    .filter(({ text }) => text !== "")
    .map(({ page, text }) => `[${book}, стр. ${page}]\n${text}`);
  return found.join("\n\n").slice(0, maxChars);
}

/** Без Ollama поиска нет, но разговор от этого не прерывается. */
export async function searchBooks(
  store: KnowledgeStore,
  message: string,
): Promise<string> {
  const hits = await searchKnowledge(store, message, HITS, MIN_SCORE).catch(
    () => [],
  );
  return hits.length === 0
    ? ""
    : `Найдено в книгах по реплике:\n${formatHits(hits).slice(0, MAX_HITS_CHARS)}`;
}
