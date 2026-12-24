/**
 * Достаёт текст из файла для индекса библиотеки.
 *
 * Зачем: ответ должен ссылаться на страницу книги, поэтому PDF читается постранично. Остальные
 * файлы читаются как обычный текст, неизвестные форматы пропускаются.
 */
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

import { replaceNulls } from "./pdf-text.js";

export interface Page {
  /** Номер страницы PDF с 1; у текстовых файлов не задан. */
  readonly page?: number;
  readonly text: string;
}

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".text",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".ino",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".py",
  ".ts",
  ".js",
  ".rs",
  ".go",
  ".html",
  ".htm",
  ".xml",
  ".ini",
  ".cfg",
  ".toml",
  ".sql",
  ".log",
  ".kicad_sch",
  ".net",
  ".cir",
  ".sp",
]);

export const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
]);

export const isReadable = (path: string): boolean => {
  const extension = extname(path).toLowerCase();
  return extension === ".pdf" || TEXT_EXTENSIONS.has(extension);
};

export const isImage = (path: string): boolean =>
  IMAGE_EXTENSIONS.has(extname(path).toLowerCase());

/** `&amp;` раскрывается последним: иначе `&amp;lt;` раскроется дважды и станет `<`. */
const stripHtml = (html: string): string =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ");

export async function extractPages(path: string): Promise<Page[]> {
  const extension = extname(path).toLowerCase();
  if (extension === ".pdf") return extractPdfPages(path);
  if (!TEXT_EXTENSIONS.has(extension)) return [];
  const raw = await readFile(path, "utf8");
  const text = isHtml(extension) ? stripHtml(raw) : stripNoteMarkup(raw);
  return [{ text }];
}

async function extractPdfPages(path: string): Promise<Page[]> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const bytes = await readFile(path);
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((pageText, index) => ({
    page: index + 1,
    text: replaceNulls(pageText),
  }));
}

const isHtml = (extension: string): boolean =>
  extension === ".html" || extension === ".htm";

/** Поиску не нужна служебная разметка конспектов (<!-- wb:… -->). */
const stripNoteMarkup = (text: string): string =>
  text.replace(/^<!-- wb:[^>]*-->\n?/gm, "");
