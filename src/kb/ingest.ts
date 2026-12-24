/**
 * Строит поисковый индекс библиотеки: книги, конспекты и файлы проектов.
 *
 * Зачем: чат находит фрагменты книг по смыслу, а для этого каждый файл сначала надо нарезать на
 * фрагменты и превратить в векторы.
 *
 * Как: обходим library/, journal/ и projects/, новые и изменённые файлы режем на фрагменты, берём
 * эмбеддинги у bge-m3 и сохраняем в SQLite. Удалённые файлы уходят из индекса. Повторный запуск
 * трогает только изменённое.
 */
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";

import { config, HOME } from "../config.js";
import { embed } from "../ollama.js";
import {
  findServicePages,
  isScanWithoutOcr,
  measureTextLayer,
} from "./book-pages.js";
import { chunkSentences, chunkText } from "./chunk.js";
import { extractPages, isReadable, type Page } from "./extract.js";
import { cleanPdfText } from "./pdf-text.js";
import { chunkKey, type DocMeta, type KnowledgeStore } from "./store.js";
import { describeError } from "../errors.js";

/** Где искать: книги, общий журнал и проекты (их README, код и конспекты в notes/). Папки с точки (.history) пропускаются. */
export const INDEX_ROOTS = [
  config.paths.library,
  config.paths.journal,
  config.paths.projects,
];

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = resolve(dir, entry.name);
    const kind = await kindOf(entry, full);
    if (kind === "dir") yield* walk(full);
    else if (kind === "file") yield full;
  }
}

/** Ссылка на книгу (library/x.pdf → ~/Books/x.pdf) индексируется как сама книга; битая ссылка пропускается. */
async function kindOf(
  entry: Dirent,
  full: string,
): Promise<"dir" | "file" | "other"> {
  const target = entry.isSymbolicLink()
    ? await stat(full).catch(() => null)
    : entry;
  if (target === null) return "other";
  if (target.isDirectory()) return "dir";
  return target.isFile() ? "file" : "other";
}

export interface IndexReport {
  added: string[];
  skipped: string[];
  removed: string[];
  failed: { path: string; error: string }[];
  unchanged: number;
}

export type IndexOutcome = "added" | "unchanged" | "skipped";

/**
 * Версия нарезки. Поднять, когда меняется, как файл режется на фрагменты: следующий wb index
 * перенарежет всё (векторы неизменившихся фрагментов, например конспектов, возьмёт из индекса).
 * 1 — страницы PDF чистятся cleanPdfText и режутся по предложениям, служебные помечены.
 * 2 — нулевые символы PDF заменены: на них SQLite обрывал текст фрагмента.
 */
export const INDEX_FORMAT = 2;

/** Путь в индексе — от корня проекта, с прямыми слэшами: `library/platt.pdf`. */
export const keyFor = (fullPath: string): string =>
  relative(HOME, fullPath).split(sep).join("/");

/** Куда индексация пишет: ход работы — приглушённо, предупреждения — заметно. */
export interface IndexLog {
  readonly info: (line: string) => void;
  readonly warn: (line: string) => void;
}

const SILENT: IndexLog = { info: () => {}, warn: () => {} };

interface Piece {
  readonly page: number | null;
  readonly text: string;
  readonly service: boolean;
}

/** У PDF страница чистится и режется по предложениям, остальные файлы — по абзацам. */
function chunkPage(page: Page): string[] {
  const { chunkChars, overlapChars } = config.rag;
  if (page.page === undefined)
    return chunkText(page.text, chunkChars, overlapChars);
  return chunkSentences(cleanPdfText(page.text), chunkChars, overlapChars);
}

function splitPages(pages: readonly Page[]): Piece[] {
  const service = findServicePages(pages.map((page) => page.text));
  return pages.flatMap((page) => {
    const number = page.page ?? null;
    const isService = number !== null && service.has(number);
    return chunkPage(page).map((text) => ({
      page: number,
      text,
      service: isService,
    }));
  });
}

/** Предупреждение о скане без OCR; null — текст есть. */
function describeMissingText(
  key: string,
  pages: readonly Page[],
): string | null {
  const isPdf = pages.some((page) => page.page !== undefined);
  if (!isPdf) return null;
  const layer = measureTextLayer(pages.map((page) => page.text));
  if (!isScanWithoutOcr(layer)) return null;
  return `  ! ${key}: скан без OCR: текст только на ${layer.withText} из ${layer.total} страниц — выполните wb add ${key} или ocrmypdf`;
}

export async function indexFile(
  store: KnowledgeStore,
  fullPath: string,
  log: IndexLog = SILENT,
  signal?: AbortSignal,
): Promise<IndexOutcome> {
  if (!isReadable(fullPath)) return "skipped";
  const info = await stat(fullPath);
  const key = keyFor(fullPath);
  const meta: DocMeta = {
    mtime: info.mtimeMs,
    size: info.size,
    model: config.models.embed,
    format: INDEX_FORMAT,
  };
  if (store.isFresh(key, meta)) return "unchanged";

  const pages = await extractPages(fullPath);
  const missingText = describeMissingText(key, pages);
  if (missingText !== null) log.warn(missingText);
  const pieces = splitPages(pages);
  if (pieces.length === 0) {
    store.replace(key, meta, []);
    if (missingText === null) log.info(`  ${key}: текста не найдено`);
    return "added";
  }
  // Фрагменты, которые уже были в индексе с тем же текстом, берут старый вектор: /save дописал
  // в конспект пару ходов — эмбеддинги считаются только для них, а не для всего файла.
  const known = readReusableVectors(store, key, meta);
  const fresh = pieces.filter(
    (piece) => !known.has(chunkKey(piece.page, piece.text)),
  );
  if (fresh.length > 0)
    log.info(
      `  ${key}: ${fresh.length} из ${pieces.length} фрагм. новые, считаю эмбеддинги…`,
    );
  const computed = await embedPieces(basename(fullPath), fresh, signal);
  const vectors = new Map([...known, ...computed]);
  const chunks = pieces.map((piece) => ({
    ...piece,
    vec: vectors.get(chunkKey(piece.page, piece.text))!,
  }));
  store.replace(key, meta, chunks);
  return "added";
}

/** Векторы файла, которые можно взять снова; векторы другой модели эмбеддингов несравнимы с новыми — тогда пусто. */
function readReusableVectors(
  store: KnowledgeStore,
  key: string,
  meta: DocMeta,
): Map<string, Float32Array> {
  const sameModel = store.modelOf(key) === meta.model;
  return sameModel ? store.vectorsOf(key) : new Map<string, Float32Array>();
}

/** Эмбеддинги фрагментов по ключу фрагмента. Имя файла в начале помогает поиску: «даташит ESP32» находит и сам файл. */
async function embedPieces(
  title: string,
  pieces: readonly Piece[],
  signal?: AbortSignal,
): Promise<Map<string, Float32Array>> {
  if (pieces.length === 0) return new Map();
  const vectors = await embed(
    pieces.map((piece) => `${title}\n${piece.text}`),
    signal,
  );
  return new Map(
    pieces.map((piece, i) => [chunkKey(piece.page, piece.text), vectors[i]!]),
  );
}

/** Конспекты и файлы проектов, которых больше нет на диске: их фрагменты уходят из индекса (книги не трогаем — ими ведает wb index). */
export function pruneMissing(
  store: KnowledgeStore,
  exists: (fullPath: string) => boolean,
): string[] {
  const isWorkFile = (key: string): boolean =>
    key.startsWith("journal/") || key.startsWith("projects/");
  const gone = store
    .paths()
    .filter((key) => isWorkFile(key) && !exists(resolve(HOME, key)));
  for (const key of gone) store.remove(key);
  return gone;
}

/** `signal` прерывает обход: проиндексированное остаётся, остальное ждёт следующего запуска. */
export async function indexAll(
  store: KnowledgeStore,
  log: IndexLog = SILENT,
  signal?: AbortSignal,
): Promise<IndexReport> {
  const report: IndexReport = {
    added: [],
    skipped: [],
    removed: [],
    failed: [],
    unchanged: 0,
  };
  const isStopped = (): boolean => signal?.aborted === true;
  const seen = new Set<string>();
  for (const root of INDEX_ROOTS) {
    for await (const fullPath of walk(root)) {
      if (isStopped()) return report;
      const key = keyFor(fullPath);
      seen.add(key);
      try {
        const outcome = await indexFile(store, fullPath, log, signal);
        recordOutcome(report, key, outcome);
      } catch (error) {
        if (isStopped()) return report;
        report.failed.push({ path: key, error: describeError(error) });
      }
    }
  }
  for (const key of store.paths()) {
    if (seen.has(key)) continue;
    store.remove(key);
    report.removed.push(key);
  }
  return report;
}

function recordOutcome(
  report: IndexReport,
  key: string,
  outcome: IndexOutcome,
): void {
  if (outcome === "added") report.added.push(key);
  else if (outcome === "skipped") report.skipped.push(key);
  else report.unchanged += 1;
}

/** README проекта — в индекс (если изменился): цель и решения проекта находятся поиском сразу. */
export async function indexProjectReadme(
  store: KnowledgeStore,
  project: string | null,
): Promise<void> {
  if (project === null) return;
  await indexFile(
    store,
    resolve(config.paths.projects, project, "README.md"),
  ).catch(() => "skipped");
}
