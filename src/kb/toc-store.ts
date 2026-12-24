/**
 * Оглавления книг библиотеки на диске: knowledge/оглавления.json (данные) и .md (для чтения).
 *
 * Зачем: по ним составляется программа курса, а модель находит страницы. Строятся один раз из PDF
 * (`wb toc`, `wb add`) и потом читаются с диска.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { config } from "../config.js";
import { NO_LIBRARY, type SubjectLibrary } from "./catalog.js";
import { keyFor } from "./ingest.js";
import { replaceNulls } from "./pdf-text.js";
import {
  buildToc,
  renderTocs,
  type BookToc,
  type TocEntry,
  type TocSource,
} from "./toc.js";

export const tocFile = (): string =>
  resolve(config.paths.knowledge, "оглавления.json");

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
