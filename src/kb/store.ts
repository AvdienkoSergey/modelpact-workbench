/**
 * Хранит базу знаний: один файл SQLite (`data/kb.sqlite`).
 *
 * Зачем: индекс должен жить между запусками, а SQLite из стандартной библиотеки Node не требует
 * сторонних зависимостей.
 *
 * Как: векторы лежат рядом с текстом, поиск перебирает их все в памяти. Для личной библиотеки
 * (тысячи фрагментов) это быстро; если библиотека вырастет до сотен тысяч, сюда встанет sqlite-vec.
 */
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

import { config } from "../config.js";
import { joinChunks } from "./chunk.js";

export interface Hit {
  readonly path: string;
  readonly page: number | null;
  readonly text: string;
  readonly score: number;
}

export interface DocInfo {
  readonly path: string;
  readonly chunks: number;
}

/** По этим полям видно, что файл уже проиндексирован в этом виде, этой моделью и этой нарезкой. */
export interface DocMeta {
  readonly mtime: number;
  readonly size: number;
  readonly model: string;
  /** Версия нарезки (INDEX_FORMAT в ingest.ts): у файлов, нарезанных старой, она меньше. */
  readonly format: number;
}

export interface Chunk {
  readonly page: number | null;
  readonly text: string;
  readonly vec: Float32Array;
  /** Служебная страница книги: оглавление, предметный указатель, ответы к задачам. */
  readonly service: boolean;
}

/** Что видно о фрагменте, когда поиск решает, брать ли его и с каким весом. */
export type ChunkView = Pick<StoredChunk, "path" | "text" | "service">;

interface StoredChunk extends Chunk {
  readonly path: string;
}

type SqlRow = Record<string, unknown>;

// Строки SQLite разбираются по полям: схема наша, но файл на диске может быть от старой версии.
function readText(row: SqlRow, field: string): string {
  const value = row[field];
  if (typeof value !== "string")
    throw new Error(
      `kb.sqlite: поле ${field} — ожидалась строка, получено ${typeof value}`,
    );
  return value;
}

function readNumber(row: SqlRow, field: string): number {
  const value = row[field];
  if (typeof value !== "number")
    throw new Error(
      `kb.sqlite: поле ${field} — ожидалось число, получено ${typeof value}`,
    );
  return value;
}

function readOptionalNumber(row: SqlRow, field: string): number | null {
  return row[field] === null ? null : readNumber(row, field);
}

function readBlob(row: SqlRow, field: string): Uint8Array {
  const value = row[field];
  if (!(value instanceof Uint8Array))
    throw new Error(`kb.sqlite: поле ${field} — ожидался BLOB`);
  return value;
}

const parseDocMeta = (row: SqlRow): DocMeta => ({
  mtime: readNumber(row, "mtime"),
  size: readNumber(row, "size"),
  model: readText(row, "model"),
  format: readNumber(row, "format"),
});

const parseStoredChunk = (row: SqlRow): StoredChunk => ({
  path: readText(row, "path"),
  page: readOptionalNumber(row, "page"),
  text: readText(row, "text"),
  vec: fromBlob(readBlob(row, "vec")),
  service: readNumber(row, "service") !== 0,
});

const parseDocInfo = (row: SqlRow): DocInfo => ({
  path: readText(row, "path"),
  chunks: readNumber(row, "chunks"),
});

const toBlob = (vector: Float32Array): Uint8Array =>
  new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);

/** Копия, а не вид: смещение BLOB в памяти может не делиться на 4. */
const fromBlob = (blob: Uint8Array): Float32Array =>
  new Float32Array(blob.slice().buffer);

/** Ключ фрагмента внутри одного файла: одинаковые страница и текст — один и тот же вектор. */
export const chunkKey = (page: number | null, text: string): string =>
  `${page ?? ""}\u0000${text}`;

/** Скалярное произведение; для нормированных векторов это косинусная похожесть. */
function dotProduct(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}

export class KnowledgeStore {
  readonly #db: DatabaseSync;
  #cache: readonly StoredChunk[] | null = null;

  constructor(file = resolve(config.paths.data, "kb.sqlite")) {
    if (file !== ":memory:")
      mkdirSync(resolve(file, ".."), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        path TEXT PRIMARY KEY,
        mtime REAL NOT NULL,
        size INTEGER NOT NULL,
        model TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY,
        path TEXT NOT NULL,
        page INTEGER,
        text TEXT NOT NULL,
        vec BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
    `);
    this.#addColumn("docs", "format", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("chunks", "service", "INTEGER NOT NULL DEFAULT 0");
  }

  /** Миграция базы от старой версии: недостающая колонка добавляется со значением по умолчанию. */
  #addColumn(table: string, column: string, definition: string): void {
    const columns = this.#db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => readText(row, "name"));
    if (!columns.includes(column))
      this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  /** true, если файл уже проиндексирован в этом виде и этой моделью. */
  isFresh(path: string, meta: DocMeta): boolean {
    const row = this.#db
      .prepare("SELECT mtime, size, model, format FROM docs WHERE path = ?")
      .get(path);
    if (row === undefined) return false;
    const stored = parseDocMeta(row);
    return (
      stored.mtime === meta.mtime &&
      stored.size === meta.size &&
      stored.model === meta.model &&
      stored.format === meta.format
    );
  }

  replace(path: string, meta: DocMeta, chunks: readonly Chunk[]): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("DELETE FROM chunks WHERE path = ?").run(path);
      const insert = this.#db.prepare(
        "INSERT INTO chunks (path, page, text, vec, service) VALUES (?, ?, ?, ?, ?)",
      );
      for (const chunk of chunks)
        insert.run(
          path,
          chunk.page,
          chunk.text,
          toBlob(chunk.vec),
          chunk.service ? 1 : 0,
        );
      this.#db
        .prepare(
          "INSERT INTO docs (path, mtime, size, model, format) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, model = excluded.model, format = excluded.format",
        )
        .run(path, meta.mtime, meta.size, meta.model, meta.format);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    // Кэш правится на месте: после /save следующий вопрос не перечитывает весь индекс с диска.
    if (this.#cache !== null)
      this.#cache = [
        ...this.#withoutPath(path),
        ...chunks.map((chunk) => ({ path, ...chunk })),
      ];
  }

  remove(path: string): void {
    this.#db.prepare("DELETE FROM chunks WHERE path = ?").run(path);
    this.#db.prepare("DELETE FROM docs WHERE path = ?").run(path);
    if (this.#cache !== null) this.#cache = this.#withoutPath(path);
  }

  /** Какой моделью эмбеддингов проиндексирован файл; undefined — его нет в индексе. */
  modelOf(path: string): string | undefined {
    const row = this.#db
      .prepare("SELECT model FROM docs WHERE path = ?")
      .get(path);
    return row === undefined ? undefined : readText(row, "model");
  }

  /**
   * Векторы уже посчитанных фрагментов файла по ключу «страница + текст»: при переиндексации
   * конспекта эмбеддинги нужны только новым фрагментам, а не всему файлу.
   */
  vectorsOf(path: string): Map<string, Float32Array> {
    const rows = this.#db
      .prepare("SELECT page, text, vec FROM chunks WHERE path = ?")
      .all(path);
    const vectors = new Map<string, Float32Array>();
    for (const row of rows)
      vectors.set(
        chunkKey(readOptionalNumber(row, "page"), readText(row, "text")),
        fromBlob(readBlob(row, "vec")),
      );
    return vectors;
  }

  paths(): string[] {
    const rows = this.#db.prepare("SELECT path FROM docs ORDER BY path").all();
    return rows.map((row) => readText(row, "path"));
  }

  /** Текст страницы (все её фрагменты по порядку) — чтобы читать книгу по оглавлению, а не по похожести. */
  pageText(path: string, page: number): string {
    const rows = this.#db
      .prepare(
        "SELECT text FROM chunks WHERE path = ? AND page = ? ORDER BY id",
      )
      .all(path, page);
    return joinChunks(rows.map((row) => readText(row, "text")));
  }

  /** Номера страниц книги по порядку, без служебных (оглавление, указатель): для замера проверки ссылок. */
  pages(path: string): number[] {
    const rows = this.#db
      .prepare(
        "SELECT DISTINCT page FROM chunks WHERE path = ? AND page IS NOT NULL AND service = 0 ORDER BY page",
      )
      .all(path);
    return rows.map((row) => readNumber(row, "page"));
  }

  docs(): DocInfo[] {
    const rows = this.#db
      .prepare(
        "SELECT d.path AS path, COUNT(c.id) AS chunks FROM docs d " +
          "LEFT JOIN chunks c ON c.path = d.path GROUP BY d.path ORDER BY d.path",
      )
      .all();
    return rows.map(parseDocInfo);
  }

  stats(): { docs: number; chunks: number } {
    const docs = this.#db.prepare("SELECT COUNT(*) AS n FROM docs").get();
    const chunks = this.#db.prepare("SELECT COUNT(*) AS n FROM chunks").get();
    return {
      docs: readNumber(docs ?? {}, "n"),
      chunks: readNumber(chunks ?? {}, "n"),
    };
  }

  /**
   * Самые похожие фрагменты. Вектор запроса должен быть нормирован, как сохранённые; `keep` отсеивает
   * фрагменты, `weight` умножает похожесть.
   */
  search(
    query: Float32Array,
    topK: number,
    minScore = 0,
    keep: (chunk: ChunkView) => boolean = () => true,
    weight: (chunk: ChunkView) => number = () => 1,
  ): Hit[] {
    const candidates = this.#readChunks().filter(
      (chunk) => chunk.vec.length === query.length && keep(chunk),
    );
    const scored = candidates.map((chunk) => ({
      path: chunk.path,
      page: chunk.page,
      text: chunk.text,
      score: dotProduct(query, chunk.vec) * weight(chunk),
    }));
    const similar = scored.filter((hit) => hit.score >= minScore);
    return similar.sort((a, b) => b.score - a.score).slice(0, topK);
  }

  close(): void {
    this.#db.close();
  }

  #withoutPath(path: string): StoredChunk[] {
    return (this.#cache ?? []).filter((chunk) => chunk.path !== path);
  }

  /** Все фрагменты с векторами; читаются из базы один раз, дальше кэш правится при записи. */
  #readChunks(): readonly StoredChunk[] {
    if (this.#cache === null) {
      const rows = this.#db
        .prepare("SELECT path, page, text, vec, service FROM chunks")
        .all();
      this.#cache = rows.map(parseStoredChunk);
    }
    return this.#cache;
  }
}
