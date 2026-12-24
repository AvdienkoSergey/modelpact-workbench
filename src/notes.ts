/**
 * Конспекты: весь чат в Markdown; часть ходов можно сжать в выжимки.
 *
 * Зачем: человек читает и правит конспект руками, а чат потом продолжается с него.
 *
 * Как: файл выглядит так:
 *
 *   # Реле на ESP32
 *
 *   _создан 6 декабря 2026, 18:40 · проект relay_
 *
 *   <!-- wb:turn 1 user 2026-12-06T15:40:00.000Z -->
 *   ### [1] Я · 6 декабря 2026, 18:40
 *   …вопрос…
 *   <!-- wb:turn 1 assistant 2026-12-06T15:40:30.000Z -->
 *   ### [1] Модель · 6 декабря 2026, 18:40
 *   …ответ…
 *   <!-- wb:summary s1 2-5,8 2026-12-06T15:41:00.000Z 2026-12-06T15:55:00.000Z 2026-12-06T16:00:00.000Z -->
 *   ### [s1] Выжимка ходов 2–5, 8 · 6 декабря 2026, 18:41 – 18:55 · сжато 19:00
 *   …
 *
 * Номер хода — постоянный адрес: после сжатия ходы не перенумеровываются, `[7]` — всегда один и
 * тот же ход. У выжимок свои адреса: s1, s2… После /del в шапке остаётся метка
 * `<!-- wb:last 8 s1 -->`: удалённые номера новым ходам не достаются. Скрытые комментарии `wb:` —
 * разметка для программы, остальное — обычный Markdown.
 */
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { AiMessage } from "modelpact";

import { config } from "./config.js";
import { resolveWithin, slugify } from "./tools/workspace.js";

type Role = "user" | "assistant";

interface TurnBlock {
  readonly kind: "turn";
  readonly n: number;
  readonly role: Role;
  readonly at: string;
  readonly text: string;
}

export interface SummaryBlock {
  readonly kind: "summary";
  readonly id: number;
  /** Номера ходов, сжатых в эту выжимку. */
  readonly turns: readonly number[];
  /** Время первого и последнего сжатого хода. */
  readonly from: string;
  readonly to: string;
  /** Когда сжато. */
  readonly at: string;
  readonly text: string;
}

export type Block = TurnBlock | SummaryBlock;

export interface Note {
  readonly header: string;
  readonly blocks: readonly Block[];
}

/** Адреса выбранных блоков: номера ходов и id выжимок. */
export interface Selection {
  readonly turns: Set<number>;
  readonly summaries: Set<number>;
}

// ── Номера ходов ────────────────────────────────────────────────────────────

const sortUnique = (numbers: readonly number[]): number[] =>
  [...new Set(numbers)].sort((a, b) => a - b);

/** Отсортированные номера → отрезки подряд: `[2,3,4,5,8]` → `[[2,5],[8,8]]`. */
function groupRuns(sorted: readonly number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const n of sorted) {
    const last = runs.at(-1);
    if (last !== undefined && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs;
}

/** `[2,3,4,5,8]` → `2–5, 8`. */
export function formatTurns(turns: readonly number[]): string {
  const sorted = sortUnique(turns);
  const runs = groupRuns(sorted);
  return runs
    .map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`))
    .join(", ");
}

/** `2-5,8` → `[2,3,4,5,8]`. */
const parseTurnList = (text: string): number[] =>
  text.split(",").flatMap((part) => {
    const [a, b] = part.split("-").map(Number);
    if (a === undefined || !Number.isInteger(a)) return [];
    if (b === undefined) return [a];
    return Array.from({ length: b - a + 1 }, (_, k) => a + k);
  });

// ── Чтение файла ────────────────────────────────────────────────────────────

const MARK =
  /^<!-- wb:(?:turn (\d+) (user|assistant) (\S+)|summary s(\d+) ([\d,-]+) (\S+) (\S+) (\S+)) -->$/;

type BlockStart = Omit<TurnBlock, "text"> | Omit<SummaryBlock, "text">;

/** Строка разметки `<!-- wb:… -->` → начало блока; обычная строка → null. */
function parseMark(line: string): BlockStart | null {
  const mark = MARK.exec(line.trim());
  if (mark === null) return null;
  if (mark[1] !== undefined) {
    const role: Role = mark[2] === "user" ? "user" : "assistant";
    return { kind: "turn", n: Number(mark[1]), role, at: mark[3]! };
  }
  return {
    kind: "summary",
    id: Number(mark[4]),
    turns: parseTurnList(mark[5]!),
    from: mark[6]!,
    to: mark[7]!,
    at: mark[8]!,
  };
}

/** Первая строка тела — видимый заголовок `### […]`: его мы делаем сами. */
const dropVisibleHeading = (body: readonly string[]): readonly string[] =>
  body[0]?.startsWith("### [") ? body.slice(1) : body;

export function parseNote(source: string): Note {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const headerLines: string[] = [];
  const sections: { readonly start: BlockStart; readonly body: string[] }[] =
    [];
  for (const line of lines) {
    const start = parseMark(line);
    const current = sections.at(-1);
    if (start !== null) sections.push({ start, body: [] });
    else if (current === undefined) headerLines.push(line);
    else current.body.push(line);
  }
  const blocks = sections.map(({ start, body }): Block => {
    const text = dropVisibleHeading(body).join("\n").trim();
    return { ...start, text };
  });
  return { header: headerLines.join("\n").trim(), blocks };
}

// ── Подписи и запись ────────────────────────────────────────────────────────

const formatDay = (date: Date): string =>
  date
    .toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
      year: "numeric",
    })
    .replace(/\s*г\.$/, "");
const formatClock = (date: Date): string =>
  date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

/** `2026-12-06T15:40:00Z` → `6 декабря 2026, 18:40` по часам этого компьютера. */
export const formatWhen = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : `${formatDay(date)}, ${formatClock(date)}`;
};

/** Промежуток: в один день — `6 декабря 2026, 18:41 – 18:55`, иначе обе даты целиком. */
export const formatSpan = (fromIso: string, toIso: string): string => {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()))
    return `${fromIso} – ${toIso}`;
  if (formatWhen(fromIso) === formatWhen(toIso)) return formatWhen(fromIso);
  return formatDay(from) === formatDay(to)
    ? `${formatWhen(fromIso)} – ${formatClock(to)}`
    : `${formatWhen(fromIso)} – ${formatWhen(toIso)}`;
};

// ── Замечания проверки под ответом ──────────────────────────────────────────

/** Что проверка оставила под ответом: ошибка, уточнение или «проверено, ошибок нет» и кем. */
export type Remark =
  | { readonly kind: "fix" | "note"; readonly text: string }
  | { readonly kind: "checked"; readonly by: string };

const FIX_HEAD = "> **⚠ Поправка проверки:**";
const NOTE_HEAD = "> **ℹ Уточнения проверки:**";
const CHECKED_HEAD = "> ✓ Проверено";

const quoteLines = (head: string, lines: readonly string[]): string =>
  [head, ...lines.map((line) => `> ${line}`)].join("\n");

/** Блок замечаний под ответом в конспекте; пусто, если проверки не было. */
export function renderRemarks(remarks: readonly Remark[]): string {
  const textsOf = (kind: "fix" | "note"): string[] =>
    remarks.flatMap((r) => (r.kind === kind ? [r.text] : []));
  const fixes = textsOf("fix");
  const notes = textsOf("note");
  const checkers = remarks.flatMap((r) => (r.kind === "checked" ? [r.by] : []));
  const parts: string[] = [];
  if (fixes.length > 0) parts.push(quoteLines(FIX_HEAD, fixes));
  if (notes.length > 0) parts.push(quoteLines(NOTE_HEAD, notes));
  if (parts.length === 0 && checkers.length > 0)
    parts.push(`${CHECKED_HEAD} (${checkers.join(", ")}): ошибок нет`);
  return parts.join("\n\n");
}

/** Метка проверки для заголовка ответа: видно в конспекте и в списке ходов /del, чему верить. */
export function verdictMark(text: string): string {
  if (text.includes(FIX_HEAD)) return "⚠ поправка";
  if (text.includes(NOTE_HEAD)) return "ℹ уточнения";
  if (text.includes(CHECKED_HEAD)) return "✓ проверено";
  return "";
}

export function blockLabel(block: Block): string {
  if (block.kind === "turn") {
    const author = block.role === "user" ? "Я" : "Модель";
    const mark = block.role === "assistant" ? verdictMark(block.text) : "";
    return `[${block.n}] ${author} · ${formatWhen(block.at)}${mark === "" ? "" : ` · ${mark}`}`;
  }
  return `[s${block.id}] Выжимка ходов ${formatTurns(block.turns)} · ${formatSpan(block.from, block.to)} · сжато ${formatWhen(block.at)}`;
}

function renderMark(block: Block): string {
  if (block.kind === "turn")
    return `<!-- wb:turn ${block.n} ${block.role} ${block.at} -->`;
  const turns = [...block.turns].sort((a, b) => a - b).join(",");
  return `<!-- wb:summary s${block.id} ${turns} ${block.from} ${block.to} ${block.at} -->`;
}

export const renderBlock = (block: Block): string =>
  `${renderMark(block)}\n### ${blockLabel(block)}\n\n${block.text.trim()}\n`;

export const renderNote = (note: Note): string =>
  `${note.header.trim()}\n\n${note.blocks.map(renderBlock).join("\n")}`;

// ── Ходы и история ──────────────────────────────────────────────────────────

const lastTurnOf = (block: Block): number =>
  block.kind === "turn" ? block.n : Math.max(0, ...block.turns);

/** Последние занятые номера: хода и выжимки. */
interface UsedNumbers {
  readonly turn: number;
  readonly summary: number;
}

const USED_NUMBERS_MARK = /<!-- wb:last (\d+) s(\d+) -->/;

/** Номера, занятые до удаления (`/del`), — из метки в шапке; ничего не удаляли — нули. */
function parseUsedNumbers(header: string): UsedNumbers {
  const mark = USED_NUMBERS_MARK.exec(header);
  if (mark === null) return { turn: 0, summary: 0 };
  return { turn: Number(mark[1]), summary: Number(mark[2]) };
}

/**
 * Шапка с меткой занятых номеров: после удаления последнего хода его номер не достаётся новому.
 * Иначе `[7]` значил бы два разных хода, а запоздавшая проверка старого легла бы под новый.
 */
export function buildHeaderWithUsedNumbers(note: Note): string {
  const usedTurn = lastTurn(note);
  const usedSummary = nextSummaryId(note) - 1;
  const mark = `<!-- wb:last ${usedTurn} s${usedSummary} -->`;
  const header = note.header.replace(USED_NUMBERS_MARK, "").trim();
  return `${header}\n\n${mark}`;
}

const LESSON_MARK = /<!-- wb:lesson (\S+) -->/;

/** id урока, на котором записан конспект; null — обычный разговор. */
export const findNoteLesson = ({ header }: Note): string | null =>
  LESSON_MARK.exec(header)?.[1] ?? null;

/** Конспект помнит последний урок: по нему /open узнаёт, возвращать ли в урок. */
function buildHeaderWithLesson(header: string, lesson: string): string {
  const rest = header.replace(LESSON_MARK, "").trim();
  return `${rest}\n\n<!-- wb:lesson ${lesson} -->`;
}

/** Последний номер хода в конспекте (с выжимками и удалёнными ходами). */
export const lastTurn = (note: Note): number =>
  note.blocks.reduce(
    (max, block) => Math.max(max, lastTurnOf(block)),
    parseUsedNumbers(note.header).turn,
  );

/** Сообщения → нумерованные ходы с `first`. Ход = вопрос + ответ под одним номером. */
export function toBlocks(
  messages: readonly AiMessage[],
  first: number,
  times: readonly string[] = [],
  now = new Date().toISOString(),
): TurnBlock[] {
  const blocks: TurnBlock[] = [];
  let n = first - 1;
  for (const [i, message] of messages.entries()) {
    if (message.role === "user" || n < first) n += 1;
    blocks.push({
      kind: "turn",
      n,
      role: message.role,
      at: times[i] ?? now,
      text: message.content,
    });
  }
  return blocks;
}

/** Свёрнутый блок «Расчёты и источники» под ответом в конспекте (его пишет Workbench). */
export const FACTS_SUMMARY = "Расчёты и источники";
const FACTS_BLOCK = new RegExp(
  `\\n*<details><summary>${FACTS_SUMMARY}</summary>[\\s\\S]*?</details>`,
  "g",
);

/** Текст хода без блока «Расчёты и источники»: модели он не нужен — это след для людей. */
export const withoutFacts = (text: string): string =>
  text.replace(FACTS_BLOCK, "").trim();

interface HistoryEntry {
  readonly message: AiMessage;
  readonly at: string;
}

/** Выжимка в истории — пара: «вопрос с выжимкой — короткий ответ». */
function toHistoryEntries(block: Block): HistoryEntry[] {
  if (block.kind === "turn")
    return [
      {
        message: { role: block.role, content: withoutFacts(block.text) },
        at: block.at,
      },
    ];
  const content = `Выжимка ходов ${formatTurns(block.turns)} нашего разговора (${formatSpan(block.from, block.to)}):\n\n${block.text}`;
  return [
    { message: { role: "user", content }, at: block.to },
    {
      message: { role: "assistant", content: "Помню, продолжаем." },
      at: block.to,
    },
  ];
}

/** Конспект → история чата, чтобы продолжить с того же места. */
export function toHistory(note: Note): {
  messages: AiMessage[];
  times: string[];
} {
  const entries = note.blocks.flatMap(toHistoryEntries);
  const messages = entries.map((entry) => entry.message);
  const times = entries.map((entry) => entry.at);
  return { messages, times };
}

// ── Что из конспекта влезает в окно ─────────────────────────────────────────

/**
 * Конспект для окна: целиком или урезанный до последних ходов и выжимок, которые помещаются.
 * `dropped` — сколько ходов и выжимок осталось только в файле, `firstKept` — первый взятый блок (`[540]`, `[s2]`).
 */
export type FittedNote =
  | { readonly kind: "whole"; readonly note: Note }
  | {
      readonly kind: "cut";
      readonly note: Note;
      readonly dropped: number;
      readonly firstKept: string;
    };

/** Ход — вопрос и ответ под одним номером; выжимка — сама по себе. */
function groupUnits(blocks: readonly Block[]): Block[][] {
  const units: Block[][] = [];
  for (const block of blocks) {
    const last = units.at(-1);
    const sameTurn =
      last !== undefined &&
      block.kind === "turn" &&
      last[0]!.kind === "turn" &&
      last[0]!.n === block.n;
    if (sameTurn) last.push(block);
    else units.push([block]);
  }
  return units;
}

const unitLabel = (unit: readonly Block[]): string => {
  const first = unit[0]!;
  return first.kind === "turn" ? `[${first.n}]` : `[s${first.id}]`;
};

/**
 * Последние ходы и выжимки, которые вместе не больше `budget` токенов (`cost` — оценка). Последний
 * ход берётся всегда. Без этого /open длинного конспекта отдавал модели всю историю, а Ollama молча
 * отрезала её начало — на каждом вопросе по-разному.
 */
export function fitNote(
  note: Note,
  budget: number,
  cost: (text: string) => number,
): FittedNote {
  const units = groupUnits(note.blocks);
  const kept: Block[][] = [];
  let used = 0;
  for (const unit of [...units].reverse()) {
    const messages = toHistory({ header: "", blocks: unit }).messages;
    const price = messages.reduce((sum, m) => sum + cost(m.content), 0);
    if (kept.length > 0 && used + price > budget) break;
    kept.unshift(unit);
    used += price;
  }
  const dropped = units.length - kept.length;
  const fitted = { header: note.header, blocks: kept.flat() };
  return dropped === 0
    ? { kind: "whole", note: fitted }
    : { kind: "cut", note: fitted, dropped, firstKept: unitLabel(kept[0]!) };
}

// ── Выбор блоков и сжатие ───────────────────────────────────────────────────

type SelectionWord =
  | { readonly kind: "summary"; readonly id: number }
  | {
      readonly kind: "include" | "exclude";
      readonly from: number;
      readonly to: number;
    };

/** Слова выбора: одна грамматика для разбора (`parseSelectionWord`) и для поиска пожелания (`parseSqueezeRequest`). */
const SUMMARY_WORD = /^s(\d+)$/i;
const TURNS_WORD = /^(-)?(\d+)(?:[-–](\d+))?$/;
const WHOLE_NOTE_WORD = /^(all|все|всё)$/i;

/** `all`, `все`, `всё`: выбран весь конспект. */
export const isWholeNoteWord = (word: string): boolean =>
  WHOLE_NOTE_WORD.test(word);

/** `s1` · `3` · `3-10` · `-7` → слово выбора; иначе ошибка с подсказкой. */
function parseSelectionWord(word: string): SelectionWord {
  const summary = SUMMARY_WORD.exec(word);
  if (summary) return { kind: "summary", id: Number(summary[1]) };
  const match = TURNS_WORD.exec(word);
  if (!match)
    throw new Error(
      `не понимаю «${word}»: пишите номера ходов (3, 3-10), выжимки (s1) и исключения (-7)`,
    );
  const from = Number(match[2]);
  const to = match[3] === undefined ? from : Number(match[3]);
  if (to < from) throw new Error(`диапазон ${word} задом наперёд`);
  return { kind: match[1] === "-" ? "exclude" : "include", from, to };
}

const listRange = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, k) => from + k);

const turnsIn = (
  words: readonly SelectionWord[],
  kind: "include" | "exclude",
): number[] =>
  words.flatMap((word) =>
    word.kind === kind ? listRange(word.from, word.to) : [],
  );

const isWholeNoteRequest = (words: readonly string[]): boolean =>
  words.length === 0 || (words.length === 1 && isWholeNoteWord(words[0]!));

const turnNumbersOf = (note: Note): number[] =>
  note.blocks.flatMap((block) => (block.kind === "turn" ? [block.n] : []));

const summaryIdsOf = (note: Note): number[] =>
  note.blocks.flatMap((block) => (block.kind === "summary" ? [block.id] : []));

/** /squeeze: какие блоки сжать и пожелание к выжимке своими словами. */
export interface SqueezeRequest {
  /** Слова выбора для `parseSelection`: `3-10 -7 s1`; пусто — весь конспект. */
  readonly selection: string;
  /** Что сохранить или убрать в выжимке; пусто — без пожеланий. */
  readonly wish: string;
}

const isSelectionWord = (word: string): boolean =>
  SUMMARY_WORD.test(word) || TURNS_WORD.test(word) || isWholeNoteWord(word);

/** `3`, `3-10`, `-7`, `s1`, `all` и они же через запятую: слово выбора, а не начало пожелания. */
const isSelectionToken = (token: string): boolean =>
  token.split(",").filter(Boolean).every(isSelectionWord);

/**
 * `/squeeze 1-6 оставь мои вопросы` → выбор «1-6» и пожелание «оставь мои вопросы».
 * Выбор — слова в начале, пожелание — всё с первого другого слова.
 */
export function parseSqueezeRequest(arg: string): SqueezeRequest {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  const wishStart = tokens.findIndex((token) => !isSelectionToken(token));
  const selectionEnd = wishStart < 0 ? tokens.length : wishStart;
  const selection = tokens.slice(0, selectionEnd).join(" ");
  const wish = tokens.slice(selectionEnd).join(" ");
  return { selection, wish };
}

/**
 * Что сжать: `3-10 -7 s1 12` — ходы 3–10 кроме 7, выжимка s1 и ход 12.
 * Пусто или `all` — всё; только исключения — все ходы, кроме них.
 */
export function parseSelection(arg: string, note: Note): Selection {
  const words = arg
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (isWholeNoteRequest(words))
    return {
      turns: new Set(turnNumbersOf(note)),
      summaries: new Set(summaryIdsOf(note)),
    };

  const parsed = words.map(parseSelectionWord);
  const summaries = new Set(
    parsed.flatMap((word) => (word.kind === "summary" ? [word.id] : [])),
  );
  const included = turnsIn(parsed, "include");
  const excluded = new Set(turnsIn(parsed, "exclude"));

  const onlyExclusions =
    included.length === 0 && summaries.size === 0 && excluded.size > 0;
  const candidates = onlyExclusions ? turnNumbersOf(note) : included;
  const turns = new Set(candidates.filter((n) => !excluded.has(n)));
  return { turns, summaries };
}

export const isSelected = (block: Block, selection: Selection): boolean =>
  block.kind === "turn"
    ? selection.turns.has(block.n)
    : selection.summaries.has(block.id);

/** Номер следующей выжимки конспекта: s1, s2, … */
export const nextSummaryId = (note: Note): number =>
  note.blocks.reduce(
    (max, block) => (block.kind === "summary" ? Math.max(max, block.id) : max),
    parseUsedNumbers(note.header).summary,
  ) + 1;

function buildSummary(
  note: Note,
  selected: readonly Block[],
  text: string,
  at: string,
): SummaryBlock {
  const turnNumbers = selected.flatMap((block) =>
    block.kind === "turn" ? [block.n] : block.turns,
  );
  const times = selected
    .flatMap((block) =>
      block.kind === "turn" ? [block.at] : [block.from, block.to],
    )
    .sort();
  const id = nextSummaryId(note);
  return {
    kind: "summary",
    id,
    turns: sortUnique(turnNumbers),
    from: times[0]!,
    to: times.at(-1)!,
    at,
    text,
  };
}

/** Выбранные блоки заменяются одной выжимкой на месте первого; остальное не трогается. */
export function replaceWithSummary(
  note: Note,
  selected: readonly Block[],
  text: string,
  at = new Date().toISOString(),
): Note {
  if (selected.length === 0)
    throw new Error("нечего сжимать: таких ходов в конспекте нет");
  const chosen = new Set(selected);
  const firstIndex = note.blocks.findIndex((block) => chosen.has(block));
  const summary = buildSummary(note, selected, text, at);
  const blocks: Block[] = [];
  for (const [i, block] of note.blocks.entries()) {
    if (i === firstIndex) blocks.push(summary);
    if (!chosen.has(block)) blocks.push(block);
  }
  return { header: note.header, blocks };
}

/**
 * Текст блока для экрана: блок «Расчёты и источники» записан в файл HTML-тегами
 * `<details><summary>`, на экране вместо тегов — его заголовок строкой.
 */
export const toScreenText = (text: string): string =>
  text
    .replace(/<details><summary>(.*?)<\/summary>/g, "_$1:_")
    .replace(/<\/details>/g, "");

// ── Файлы ───────────────────────────────────────────────────────────────────

/** Папка конспектов: с проектом — projects/<проект>/notes, без него — journal/. */
export const notesDir = (project: string | null): string =>
  project === null
    ? config.paths.journal
    : resolve(resolveWithin(config.paths.projects, project), "notes");

export interface NoteInfo {
  readonly path: string;
  readonly title: string;
  readonly turns: number;
  readonly mtime: number;
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

const isNoteFile = (name: string): boolean =>
  name.endsWith(".md") && !name.startsWith(".");

/** Имена конспектов в папке; нет папки — пусто. */
async function listNoteNames(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names.filter(isNoteFile);
  } catch {
    return [];
  }
}

const readNoteTitle = (header: string): string | undefined =>
  /^#\s+(.+)$/m.exec(header)?.[1];

/** Последний номер хода по одним меткам `wb:`, без разбора всего конспекта. */
export function lastTurnInSource(source: string): number {
  let last = 0;
  for (const mark of source.matchAll(
    /<!-- wb:(?:turn (\d+) |summary s\d+ ([\d,-]+) )/g,
  )) {
    const turns =
      mark[1] !== undefined ? [Number(mark[1])] : parseTurnList(mark[2]!);
    for (const n of turns) last = Math.max(last, n);
  }
  return last;
}

/** Заголовок — до первой метки `wb:`. */
const headerOf = (source: string): string => {
  const at = source.indexOf("<!-- wb:");
  return at < 0 ? source : source.slice(0, at);
};

/**
 * Сведения о конспекте запоминаются до его изменения: список конспектов строится на каждый снимок
 * строки состояния (несколько раз за вопрос), а перечитывать и разбирать мегабайты незачем.
 */
const noteInfoCache = new Map<
  string,
  { readonly mtime: number; readonly size: number; readonly info: NoteInfo }
>();

async function readNoteInfo(path: string): Promise<NoteInfo> {
  const stats = await stat(path);
  const cached = noteInfoCache.get(path);
  if (cached?.mtime === stats.mtimeMs && cached.size === stats.size)
    return cached.info;
  const source = await readFile(path, "utf8");
  const title = readNoteTitle(headerOf(source)) ?? basename(path, ".md");
  const info: NoteInfo = {
    path,
    title,
    turns: lastTurnInSource(source),
    mtime: stats.mtimeMs,
  };
  noteInfoCache.set(path, { mtime: stats.mtimeMs, size: stats.size, info });
  return info;
}

/** Конспекты проекта (или журнала), новые первыми. */
export async function listNotes(project: string | null): Promise<NoteInfo[]> {
  const dir = notesDir(project);
  const names = await listNoteNames(dir);
  const notes: NoteInfo[] = [];
  for (const name of names) {
    const info = await readNoteInfo(resolve(dir, name));
    notes.push(info);
  }
  return notes.sort((a, b) => b.mtime - a.mtime);
}

export async function readNote(path: string): Promise<Note> {
  const source = await readFile(path, "utf8");
  return parseNote(source);
}

export async function writeNote(path: string, note: Note): Promise<void> {
  await writeFile(path, renderNote(note), "utf8");
}

/** `<stem>.md`, а если занято — `<stem>-2.md`, `<stem>-3.md`… */
async function findFreeNotePath(dir: string, stem: string): Promise<string> {
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : `-${i}`;
    const path = resolve(dir, `${stem}${suffix}.md`);
    const taken = await exists(path);
    if (!taken) return path;
  }
}

const renderNoteHeader = (
  title: string,
  project: string | null,
  createdAt: string,
): string => {
  const where = project === null ? "" : ` · проект ${project}`;
  return `# ${title}\n\n_создан ${formatWhen(createdAt)}${where}_\n`;
};

/** Новый конспект `<дата>-<имя>.md` с заголовком; возвращает путь. */
export async function createNote(
  project: string | null,
  title: string,
): Promise<string> {
  const dir = notesDir(project);
  await mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const path = await findFreeNotePath(dir, `${today}-${slugify(title)}`);
  await writeFile(path, renderNoteHeader(title, project, now), "utf8");
  return path;
}

type DecorateTurn = (text: string, n: number, role: Role) => Promise<string>;

async function decorateTurns(
  blocks: readonly TurnBlock[],
  decorate: DecorateTurn,
): Promise<TurnBlock[]> {
  const decorated: TurnBlock[] = [];
  for (const block of blocks) {
    const text = await decorate(block.text, block.n, block.role);
    decorated.push({ ...block, text });
  }
  return decorated;
}

/** Что дописано в конспект: номера ходов и номер хода каждого сообщения по порядку. */
export interface AppendedTurns {
  readonly from: number;
  readonly to: number;
  readonly turns: readonly number[];
}

/** Дописать сообщения в конец конспекта. Возвращает номера добавленных ходов. */
export async function appendToNote(
  path: string,
  messages: readonly AiMessage[],
  times: readonly string[] = [],
  /** Поменять текст хода перед записью — например, положить картинки под схемы. */
  decorate?: DecorateTurn,
  /** id урока, на котором шёл разговор; null — прежняя отметка остаётся. */
  lesson: string | null = null,
): Promise<AppendedTurns | null> {
  if (messages.length === 0) return null;
  const note = await readNote(path);
  const first = lastTurn(note) + 1;
  const turns = toBlocks(messages, first, times);
  const blocks =
    decorate === undefined ? turns : await decorateTurns(turns, decorate);
  const header =
    lesson === null ? note.header : buildHeaderWithLesson(note.header, lesson);
  await writeNote(path, {
    header,
    blocks: [...note.blocks, ...blocks],
  });
  return {
    from: first,
    to: lastTurn({ header: "", blocks }),
    turns: blocks.map((block) => block.n),
  };
}

/** Текст ответа с замечаниями: они встают под ответом, перед «Расчётами и источниками». */
export function insertRemarks(
  text: string,
  remarks: readonly Remark[],
): string {
  const rendered = renderRemarks(remarks);
  if (rendered === "") return text;
  const facts = (text.match(FACTS_BLOCK) ?? []).map((block) => block.trim());
  return [withoutFacts(text), rendered, ...facts].join("\n\n");
}

/** Куда легли замечания, которые пришли после сохранения хода. */
export type RemarksOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "note-missing" }
  | { readonly kind: "turn-missing" };

/**
 * Дописать замечания под ответ хода `n` прямо в файле конспекта. Файла нет (удалён) или хода нет
 * (сжат /squeeze, вычищен руками) — ничего не пишем и говорим почему.
 */
export async function appendRemarksToTurn(
  path: string,
  n: number,
  remarks: readonly Remark[],
): Promise<RemarksOutcome> {
  const found = await exists(path);
  if (!found) return { kind: "note-missing" };
  const note = await readNote(path);
  const isAnswer = (block: Block): boolean =>
    block.kind === "turn" && block.role === "assistant" && block.n === n;
  const answer = note.blocks.find(isAnswer);
  if (answer === undefined) return { kind: "turn-missing" };
  const blocks = note.blocks.map((block) =>
    block === answer
      ? { ...block, text: insertRemarks(block.text, remarks) }
      : block,
  );
  await writeNote(path, { header: note.header, blocks });
  return { kind: "written" };
}

/** Копия перед правкой: notes/.history/<имя>-<время>.md. Хранятся `keep` последних копий конспекта, старые удаляются. */
export async function backupNote(
  path: string,
  keep = config.noteBackups,
): Promise<string> {
  const dir = resolve(dirname(path), ".history");
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stem = basename(path, ".md");
  const copy = resolve(dir, `${stem}-${stamp}.md`);
  await copyFile(path, copy);
  await dropOldBackups(dir, stem, keep);
  return copy;
}

/** Откат правки: конспект снова как в копии, сама копия удаляется. */
export async function restoreBackup(
  path: string,
  backup: string,
): Promise<void> {
  await copyFile(backup, path);
  await rm(backup, { force: true });
}

/** Правку оставили: копия до неё больше не нужна. */
export async function dropBackup(backup: string): Promise<void> {
  await rm(backup, { force: true });
}

/** Копии одного конспекта: `<имя>-<ISO-время>.md`; время в имени сортируется как строка. */
const isBackupOf =
  (stem: string) =>
  (name: string): boolean =>
    name.startsWith(`${stem}-`) &&
    /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.md$/.test(name.slice(stem.length + 1));

async function dropOldBackups(
  dir: string,
  stem: string,
  keep: number,
): Promise<void> {
  const names = await readdir(dir);
  const backups = names.filter(isBackupOf(stem)).sort();
  const old = backups.slice(0, Math.max(0, backups.length - keep));
  for (const name of old) await rm(resolve(dir, name), { force: true });
}

/** Слова согласия и вежливости: реплика только из них не говорит, о чём разговор. */
const FILLER_WORDS = new Set(
  (
    "да нет ок окей ага угу хорошо ладно понял поняла понятно ясно спасибо привет " +
    "дальше давай готово верно согласен согласна начнём начнем продолжим всё все нравится подходит " +
    "yes no ok okay thanks hi next"
  ).split(" "),
);

const saysTopic = (text: string): boolean => {
  const words = text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  return words.some((word) => word.length > 1 && !FILLER_WORDS.has(word));
};

/** Имя конспекта, если человек своего не дал: первые шесть слов первой реплики, из которой видна тема. */
export function suggestNoteTitle(
  history: readonly { readonly role: string; readonly content: string }[],
): string {
  const questions = history.filter(({ role }) => role === "user");
  const telling = questions.find(({ content }) => saysTopic(content));
  if (telling === undefined) return "Разговор";
  const words = telling.content.trim().split(/\s+/).slice(0, 6).join(" ");
  return words.replace(/[,.:;!?]+$/u, "");
}

// ── Поиск по конспектам: фрагмент → ход ─────────────────────────────────────

const normalize = (text: string): string =>
  text
    .replace(/[#*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("ru");

/** Куски по `size` слов подряд: по ним фрагмент ищется в тексте хода, минуя заголовки ###. */
function wordWindows(text: string, size: number): string[] {
  const words = normalize(text).split(" ");
  const windows: string[] = [];
  for (let start = 0; start + size <= words.length; start += size)
    windows.push(words.slice(start, start + size).join(" "));
  return windows;
}

/** Номер хода, в котором лежит фрагмент поиска; null — фрагмент из шапки или выжимки. */
export function findTurnOf(note: Note, fragment: string): number | null {
  const turns = note.blocks
    .filter((b): b is TurnBlock => b.kind === "turn")
    .map((b) => ({ n: b.n, text: normalize(withoutFacts(b.text)) }));
  for (const window of wordWindows(fragment, 6)) {
    const turn = turns.find((t) => t.text.includes(window));
    if (turn !== undefined) return turn.n;
  }
  return null;
}

/** Ход целиком — вопрос и ответ без «Расчётов и источников»: так его показывает wb search notes. */
export function turnText(note: Note, n: number): string {
  const blocks = note.blocks.filter(
    (b): b is TurnBlock => b.kind === "turn" && b.n === n,
  );
  return blocks
    .map(
      (b) => `${b.role === "user" ? "Я" : "Модель"}: ${withoutFacts(b.text)}`,
    )
    .join("\n\n");
}

/** Название конспекта из шапки `# …`; нет шапки — имя файла. */
export const noteTitle = (note: Note, path: string): string =>
  /^#\s+(.+)$/m.exec(note.header)?.[1]?.trim() ?? basename(path, ".md");
