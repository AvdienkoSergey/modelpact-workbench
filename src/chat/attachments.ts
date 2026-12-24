/**
 * Даёт приложить файлы к вопросу, перетащив их в окно терминала.
 *
 * Зачем: в большинстве терминалов (Ghostty, iTerm2, Windows Terminal, GNOME Terminal) файл можно
 * перетащить в окно, и терминал вставит его путь (с экранированными пробелами или в кавычках; на
 * Windows — `C:\…` в кавычках). Без этого модуля модель получила бы только путь, а не файл.
 *
 * Как: находим такие пути в сообщении, убираем их из текста и прикладываем файлы:
 * - картинки (png, jpg, webp, gif) идут модели картинками;
 * - PDF и текст вставляются в сообщение (с ограничением длины).
 */
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "../config.js";
import { detectOs, type Os } from "../platform/system.js";
import { extractPages, isImage, isReadable, type Page } from "../kb/extract.js";

export interface ImageAttachment {
  readonly kind: "image";
  readonly path: string;
  readonly base64: string;
  readonly bytes: number;
}

/** Откуда текст: файл (`totalChars` — длина до обрезки) или фрагмент №`n` из `/search`. */
export type DocumentOrigin =
  | {
      readonly kind: "file";
      readonly totalChars: number;
      readonly isCut: boolean;
    }
  | { readonly kind: "hit"; readonly n: number };

export interface DocumentAttachment {
  readonly kind: "text";
  /** Путь к файлу или, для фрагмента из `/use`, ссылка на источник. */
  readonly path: string;
  readonly text: string;
  readonly origin: DocumentOrigin;
}

export type Attachment = ImageAttachment | DocumentAttachment;

type Quote = "'" | '"';

/**
 * Делит строку как оболочка: кавычки и `\ ` склеивают слова.
 * На Windows `\` — разделитель папок, а не экранирование: там слова склеивают только кавычки.
 */
export function splitWords(
  line: string,
  escapes: boolean = detectOs() !== "windows",
): string[] {
  const words: string[] = [];
  let current = "";
  let quote: Quote | null = null;
  let hasWord = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (escapes && ch === "\\" && i + 1 < line.length) {
      i++;
      current += line[i]!;
      hasWord = true;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      hasWord = true;
    } else if (/\s/.test(ch)) {
      if (hasWord || current !== "") words.push(current);
      current = "";
      hasWord = false;
    } else {
      current += ch;
    }
  }
  if (hasWord || current !== "") words.push(current);
  return words;
}

/** `~/x` → домашняя папка, `file:///x` → `/x` (`file:///C:/x` → `C:\\x` на Windows); остальное как есть. */
export function expandPath(word: string): string {
  if (word.startsWith("~/") || word.startsWith("~\\"))
    return resolve(homedir(), word.slice(2));
  if (word.startsWith("file://")) return pathFromFileUrl(word);
  return word;
}

function pathFromFileUrl(url: string): string {
  try {
    return fileURLToPath(url);
  } catch {
    return decodeURI(url.slice("file://".length));
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
};

/** Быстрая проверка перед разбором: есть ли слово, похожее на начало пути (`/`, `~/`, `file://`, `C:\\`, `\\\\server`). */
const PATH_START = /(^|\s)(['"]?)(~[/\\]|\/|file:\/\/|[A-Za-z]:[\\/]|\\\\)/;

/** Где читаются пути: правила ОС и проверка файла (тесты передают свою). */
export interface PathPlace {
  readonly os: Os;
  readonly isFile: (path: string) => boolean;
}

/** Находит в сообщении пути к существующим файлам. Текст без путей остаётся вопросом. */
export function findPaths(
  line: string,
  place: PathPlace = { os: detectOs(), isFile },
): { text: string; paths: string[] } {
  if (!PATH_START.test(line)) return { text: line, paths: [] };
  const isAbsoluteHere =
    place.os === "windows" ? win32.isAbsolute : posix.isAbsolute;
  const paths: string[] = [];
  const rest: string[] = [];
  for (const word of splitWords(line, place.os !== "windows")) {
    const path = expandPath(word);
    const isAttachable = isAbsoluteHere(path) && place.isFile(path);
    if (isAttachable) paths.push(path);
    else rest.push(word);
  }
  if (paths.length === 0) return { text: line, paths: [] };
  return { text: rest.join(" "), paths };
}

const joinPages = (pages: readonly Page[]): string =>
  pages
    .map((p) =>
      p.page === undefined ? p.text : `--- стр. ${p.page} ---\n${p.text}`,
    )
    .join("\n\n")
    .trim();

/** Обрезает текст до `limit` знаков и помечает обрезку в самом тексте. */
const truncate = (
  full: string,
  limit: number,
): { text: string; isCut: boolean } => {
  if (full.length <= limit) return { text: full, isCut: false };
  const text = `${full.slice(0, limit)}\n…[обрезано: показано ${limit} из ${full.length} символов]`;
  return { text, isCut: true };
};

async function loadImage(path: string): Promise<ImageAttachment> {
  const bytes = await readFile(path);
  return {
    kind: "image",
    path,
    base64: bytes.toString("base64"),
    bytes: bytes.length,
  };
}

async function loadDocument(
  path: string,
  maxChars: number,
): Promise<DocumentAttachment> {
  const pages = await extractPages(path);
  const full = joinPages(pages);
  const { text, isCut } = truncate(full, maxChars);
  return {
    kind: "text",
    path,
    text,
    origin: { kind: "file", totalChars: full.length, isCut },
  };
}

/** `maxChars` — сколько знаков текста взять: по умолчанию столько, сколько по силам модели чата. */
export async function loadAttachment(
  path: string,
  maxChars: number = config.maxAttachChars,
): Promise<Attachment> {
  if (isImage(path)) return loadImage(path);
  if (isReadable(path)) return loadDocument(path, maxChars);
  throw new Error(
    `не умею читать ${basename(path)}: поддерживаются картинки, PDF и текстовые файлы`,
  );
}

/** Вставляет текстовые вложения прямо в сообщение человека. */
export const inlineDocuments = (attachments: readonly Attachment[]): string =>
  attachments
    .filter((a) => a.kind === "text")
    .map(
      (a) =>
        `\n\n<вложение файл="${isAbsolute(a.path) ? basename(a.path) : a.path}">\n${a.text}\n</вложение>`,
    )
    .join("");
