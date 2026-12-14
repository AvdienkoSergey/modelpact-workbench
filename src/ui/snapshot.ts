/**
 * Снимок мастерской: договор между чатом и всем, что его показывает, — строкой состояния под
 * ответом, боковой панелью (`wb side`), файлом data/side.json.
 *
 * Зачем: боковая панель — отдельный процесс. Она читает состояние чата из data/side.json, поэтому
 * у состояния одна ясная форма, в которой нельзя записать неверное.
 *
 * Неверные состояния невыразимы:
 * - чат либо открыт (тогда отвечает или ждёт), либо закрыт — «закрыт и отвечает» не записать;
 * - текущий конспект — номер в списке конспектов (парсер проверяет, что номер есть) или отдельный
 *   файл вне списка; у записей нет флага `current`, так что «два текущих» не бывает;
 * - папка конспектов не хранится, она выводится из проекта: «проект relay, папка journal/» не записать;
 * - окно контекста — ContextFill, где total > 0.
 */
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { ContextUsage } from "modelpact";

import type { ThinkMode } from "../chat/workbench.js";
import { config } from "../config.js";
import {
  array,
  boolean,
  literal,
  nullable,
  object,
  refined,
  tagged,
  where,
  type Decoder,
} from "./decode.js";
import { contextFill, parsePositive, type ContextFill } from "./context.js";
import {
  type Count,
  type Instant,
  type Label,
  type Ordinal,
  type Pid,
  type Result,
  clampCount,
  labelOr,
  now,
  parseCount,
  parseInstant,
  parseLabel,
  parseOrdinal,
  parsePid,
} from "./refine.js";
import { describeError } from "../errors.js";

export const SNAPSHOT_FILE = resolve(config.paths.data, "side.json");
export const SNAPSHOT_VERSION = 5;

export type { ThinkMode };

export type Session =
  | { readonly kind: "open"; readonly answering: boolean }
  | { readonly kind: "closed" };
/** `slug` — папка (`servoprivod`), `name` — как проект назвал человек (`сервопривод`, из README). */
export type Project =
  | { readonly kind: "none" }
  | {
      readonly kind: "chosen";
      readonly slug: Label;
      readonly name: Label;
      readonly goal: Label | null;
    };
export interface NoteItem {
  readonly title: Label;
  readonly turns: Count;
  readonly changed: Instant;
}
export type CurrentNote =
  | { readonly kind: "none" }
  | {
      readonly kind: "listed";
      readonly ordinal: Ordinal;
      readonly unsaved: Count;
    }
  /** Привязан, но не в списке (например, файл только что создан или переименован). */
  | {
      readonly kind: "unlisted";
      readonly title: Label;
      readonly unsaved: Count;
    };
export interface Notes {
  readonly items: readonly NoteItem[];
  readonly current: CurrentNote;
}
export interface Skill {
  readonly name: Label;
  /** Когда нужен навык: `description:` из шапки файла навыка. */
  readonly description: Label;
  readonly active: boolean;
}
export interface Library {
  readonly autoSearch: boolean;
}

export interface Snapshot {
  readonly version: typeof SNAPSHOT_VERSION;
  readonly pid: Pid;
  readonly at: Instant;
  readonly session: Session;
  readonly model: Label;
  readonly project: Project;
  readonly notes: Notes;
  readonly skills: readonly Skill[];
  readonly context: ContextFill;
  readonly attachments: Count;
  readonly library: Library;
  readonly think: ThinkMode;
}

/** Папка конспектов выводится из проекта и рядом не хранится. */
export const notesDir = (project: Project): string =>
  project.kind === "none" ? "journal/" : `projects/${project.slug}/notes/`;

/** Текущий конспект для показа: название и несохранённые ходы; номер — если он в списке. */
export interface NoteView {
  readonly title: Label;
  readonly unsaved: Count;
  readonly ordinal: Ordinal | null;
}

export function currentNote(notes: Notes): NoteView | null {
  switch (notes.current.kind) {
    case "none":
      return null;
    case "unlisted":
      return {
        title: notes.current.title,
        unsaved: notes.current.unsaved,
        ordinal: null,
      };
    case "listed": {
      // Парсер и buildSnapshot следят, чтобы номер был в списке.
      const item = notes.items[notes.current.ordinal - 1]!;
      return {
        title: item.title,
        unsaved: notes.current.unsaved,
        ordinal: notes.current.ordinal,
      };
    }
  }
}

// ── Сборка из живого состояния чата ────────────────────────────────────────

/** Сырые данные чата: всё, что известно в момент снимка, как есть. */
export interface ChatFacts {
  readonly session: Session;
  readonly model: string;
  readonly project: string | null;
  /** README проекта; из него берётся цель. */
  readonly readme: string;
  readonly notes: readonly {
    readonly path: string;
    readonly title: string;
    readonly turns: number;
    readonly mtime: number;
  }[];
  readonly linkedNote: string | null;
  readonly unsaved: number;
  readonly skills: readonly {
    readonly name: string;
    readonly description: string;
  }[];
  readonly activeSkills: ReadonlySet<string>;
  readonly usage: ContextUsage;
  readonly attachments: number;
  readonly autoSearch: boolean;
  readonly think: ThinkMode;
}

/** Имя проекта — заголовок `# …` README; нет заголовка — папка. */
function chosenProject(slug: string, readme: string): Project {
  const folder = labelOr(slug, "проект");
  const heading = /^#\s+(.+)$/m.exec(readme)?.[1]?.trim() ?? "";
  return {
    kind: "chosen",
    slug: folder,
    name: labelOr(heading, folder),
    goal: projectGoal(readme),
  };
}

/** Цель проекта — первая непустая строка раздела «## Цель» в README; заглушка `_(…)_` — не цель. */
export function projectGoal(readme: string): Label | null {
  const section =
    /^##\s+Цель\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(readme)?.[1] ?? "";
  const line = section
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  if (line === undefined) return null;
  const isPlaceholder = /^_\(.*\)_$/.test(line);
  if (isPlaceholder) return null;
  const goal = parseLabel(line);
  return goal.ok ? goal.value : null;
}

const toNoteItem = (note: ChatFacts["notes"][number]): NoteItem => ({
  title: labelOr(note.title, basename(note.path, ".md")),
  turns: clampCount(note.turns),
  changed: new Date(note.mtime).toISOString() as Instant,
});

/** Привязанный конспект: его номер в списке, если он там есть, иначе отдельно по имени файла. */
function findCurrentNote(facts: ChatFacts): CurrentNote {
  if (facts.linkedNote === null) return { kind: "none" };
  const unsaved = clampCount(facts.unsaved);
  const index = facts.notes.findIndex((n) => n.path === facts.linkedNote);
  if (index >= 0)
    return { kind: "listed", ordinal: (index + 1) as Ordinal, unsaved };
  return {
    kind: "unlisted",
    title: labelOr(basename(facts.linkedNote, ".md"), "конспект"),
    unsaved,
  };
}

export function buildSnapshot(
  facts: ChatFacts,
  pid: number = process.pid,
  at: Instant = now(),
): Snapshot {
  return {
    version: SNAPSHOT_VERSION,
    pid: (pid > 0 ? pid : 1) as Pid,
    at,
    session: facts.session,
    model: labelOr(facts.model, "модель"),
    project:
      facts.project === null
        ? { kind: "none" }
        : chosenProject(facts.project, facts.readme),
    notes: {
      items: facts.notes.map(toNoteItem),
      current: findCurrentNote(facts),
    },
    skills: facts.skills.map((sk) => ({
      name: labelOr(sk.name, "навык"),
      description: labelOr(sk.description, sk.name),
      active: facts.activeSkills.has(sk.name),
    })),
    context: contextFill(facts.usage),
    attachments: clampCount(facts.attachments),
    library: { autoSearch: facts.autoSearch },
    think: facts.think,
  };
}

// ── Разбор с диска ─────────────────────────────────────────────────────────

const label = refined(parseLabel);
const count = refined(parseCount);

const contextDecoder: Decoder<ContextFill> = tagged({
  unknown: object({ kind: literal("unknown") }),
  unbounded: object({ kind: literal("unbounded"), used: count }),
  bounded: object({
    kind: literal("bounded"),
    used: count,
    total: refined(parsePositive),
  }),
});

const notesDecoder: Decoder<Notes> = where(
  object({
    items: array(
      object({ title: label, turns: count, changed: refined(parseInstant) }),
    ),
    current: tagged({
      none: object({ kind: literal("none") }),
      listed: object({
        kind: literal("listed"),
        ordinal: refined(parseOrdinal),
        unsaved: count,
      }),
      unlisted: object({
        kind: literal("unlisted"),
        title: label,
        unsaved: count,
      }),
    }),
  }),
  (notes) =>
    notes.current.kind === "listed" &&
    notes.current.ordinal > notes.items.length
      ? `current.ordinal ${notes.current.ordinal} больше числа конспектов (${notes.items.length})`
      : null,
);

const snapshotDecoder: Decoder<Snapshot> = object({
  version: literal(SNAPSHOT_VERSION),
  pid: refined(parsePid),
  at: refined(parseInstant),
  session: tagged({
    open: object({ kind: literal("open"), answering: boolean }),
    closed: object({ kind: literal("closed") }),
  }),
  model: label,
  project: tagged({
    none: object({ kind: literal("none") }),
    chosen: object({
      kind: literal("chosen"),
      slug: label,
      name: label,
      goal: nullable(label),
    }),
  }),
  notes: notesDecoder,
  skills: array(object({ name: label, description: label, active: boolean })),
  context: contextDecoder,
  attachments: count,
  library: object({ autoSearch: boolean }),
  think: literal("auto", "on", "off"),
});

export const parseSnapshot = (input: unknown): Result<Snapshot> =>
  snapshotDecoder(input, "");

/** Что на диске: файла нет, файл не разобрать (и почему) или снимок. Причину ошибки храним. */
export type Stored =
  | { readonly kind: "missing" }
  | { readonly kind: "broken"; readonly reason: string }
  | { readonly kind: "ok"; readonly snapshot: Snapshot };

/** Разобрать текст файла: сначала JSON, потом снимок; причина ошибки сохраняется. */
function parseStored(text: string): Stored {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { kind: "broken", reason: `не JSON: ${describeError(error)}` };
  }
  const parsed = parseSnapshot(json);
  return parsed.ok
    ? { kind: "ok", snapshot: parsed.value }
    : { kind: "broken", reason: parsed.error };
}

export function readSnapshot(file = SNAPSHOT_FILE): Stored {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { kind: "missing" };
  }
  return parseStored(text);
}

export async function writeSnapshot(
  snapshot: Snapshot,
  file = SNAPSHOT_FILE,
): Promise<void> {
  await mkdir(resolve(file, ".."), { recursive: true });
  // Через временный файл: панель никогда не видит наполовину записанный JSON.
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`);
  await rename(tmp, file);
}

/** Жив ли процесс чата. */
export function isAlive(pid: Pid): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
