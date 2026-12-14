/**
 * Текст схемы Mermaid: где он в ответе и что из него можно нарисовать.
 *
 * Зачем: модель иногда пишет сломанную схему. Если бы сырой текст ходил повсюду, каждый модуль
 * проверял бы его заново.
 *
 * Как: разбирать, а не проверять. Сырой текст из ответа модели один раз, здесь, становится
 * `MermaidSource`. Дальше по коду ходит только разобранная схема — рисовальщик и браузер сырую
 * строку не принимают.
 */
import { createHash } from "node:crypto";

export type Brand<T, B extends string> = T & { readonly __brand: B };
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const fail = <E>(error: E): Result<never, E> => ({ ok: false, error });

/** Типы схем, которые понимает Mermaid 11, — по первому слову. */
export const DIAGRAM_KINDS = [
  "flowchart",
  "graph",
  "sequenceDiagram",
  "stateDiagram-v2",
  "stateDiagram",
  "classDiagram",
  "erDiagram",
  "gantt",
  "pie",
  "mindmap",
  "timeline",
  "journey",
  "gitGraph",
  "quadrantChart",
  "block-beta",
  "xychart-beta",
  "sankey-beta",
  "requirementDiagram",
  "C4Context",
  "packet-beta",
  "architecture-beta",
  "kanban",
] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

/** Короткий хеш текста: имя файла в кэше. Получить его можно только из разобранной схемы. */
export type CacheKey = Brand<string, "CacheKey">;

/** Разобранная схема: не пустая, без ограды, начинается с известного типа. */
export type MermaidSource = Brand<
  { readonly text: string; readonly kind: DiagramKind; readonly key: CacheKey },
  "MermaidSource"
>;

export type MermaidSourceError =
  | { readonly kind: "empty" }
  /** Первая настоящая строка — не тип схемы (модель забыла `flowchart LR` или опечаталась). */
  | { readonly kind: "unknown-type"; readonly firstLine: string };

const cacheKeyFor = (text: string): CacheKey =>
  createHash("sha1")
    .update(text.replace(/\s+/g, " ").trim())
    .digest("hex")
    .slice(0, 12) as CacheKey;

/** Сырой текст → схема. Комментарии `%%` и шапка `---…---` тип не прячут. */
export function parseMermaidSource(
  raw: string,
): Result<MermaidSource, MermaidSourceError> {
  const text = normalizeText(raw);
  if (text === "") return fail({ kind: "empty" });
  const lines = text.split("\n");
  const bodyLines = skipFrontMatter(lines);
  const firstLine = findFirstMeaningfulLine(bodyLines);
  if (firstLine === undefined) return fail({ kind: "empty" });
  const firstWord = readFirstWord(firstLine);
  const kind = DIAGRAM_KINDS.find((k) => k === firstWord);
  if (kind === undefined)
    return fail({ kind: "unknown-type", firstLine: firstLine.slice(0, 80) });
  const key = cacheKeyFor(text);
  return ok({ text, kind, key } as MermaidSource);
}

/** Переносы строк как `\n`, без пробелов по краям. */
const normalizeText = (raw: string): string =>
  raw.replace(/\r\n/g, "\n").trim();

/** Строки после шапки `---…---`, если она есть. */
function skipFrontMatter(lines: readonly string[]): readonly string[] {
  if (lines[0]?.trim() !== "---") return lines;
  const closeIndex = lines.findIndex(
    (line, k) => k > 0 && line.trim() === "---",
  );
  if (closeIndex < 0) return [];
  return lines.slice(closeIndex + 1);
}

/** Первая непустая строка, которая не комментарий `%%`. */
function findFirstMeaningfulLine(lines: readonly string[]): string | undefined {
  const trimmed = lines.map((line) => line.trim());
  return trimmed.find((line) => line !== "" && !line.startsWith("%%"));
}

const readFirstWord = (line: string): string => /^[\w-]+/.exec(line)?.[0] ?? "";

export const describeSourceError = (error: MermaidSourceError): string =>
  error.kind === "empty"
    ? "схема пустая"
    : `первая строка «${error.firstLine}» — не тип схемы (нужно flowchart LR, sequenceDiagram, stateDiagram-v2…)`;

// ── Блоки в тексте ──────────────────────────────────────────────────────────

/** ```mermaid … ``` — принимаем и ~~~, и пробелы после слова mermaid. */
const FENCE =
  /^([ \t]*)(`{3,}|~{3,})[ \t]*mermaid[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*$/gm;
const IMAGE_LINE = /^[ \t]*!\[([^\]]*)\]\(([^)]*)\)[ \t]*$/;

/** Начинает ли строка блок mermaid — для вывода в терминал, который идёт по строкам. */
export const isMermaidFenceStart = (line: string): boolean =>
  /^\s*(`{3,}|~{3,})\s*mermaid\b/i.test(line);

/** Ссылка на картинку под блоком: `![Схема 7.1](assets/…png)`. */
export interface ImageLink {
  readonly alt: string;
  readonly path: string;
}

/**
 * Блок mermaid ровно как он записан в тексте. Текст схемы сырой (`raw`): в ответе модели может
 * быть сломанная схема, и её тоже надо найти.
 */
export interface MermaidBlock {
  readonly raw: string;
  /** Где блок в тексте: [start, end), с оградой. */
  readonly start: number;
  readonly end: number;
  /** Ссылка на картинку сразу под блоком, если она уже есть. */
  readonly image: ImageLink | null;
  /** Блок целиком (с картинкой, если есть) — так он переносится в выжимку. */
  readonly whole: string;
}

/** Строка сразу под блоком (через одну пустую): там может быть ссылка на картинку. */
const LINE_AFTER_BLOCK = /^\n(?:[ \t]*\n)?([^\n]*)/;

export function findMermaidBlocks(text: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = [];
  for (const match of text.matchAll(FENCE)) {
    const start = match.index;
    const end = start + match[0].length;
    const raw = match[3]!.trim();
    const below = findImageBelow(text.slice(end));
    const wholeEnd = below === null ? end : end + below.length;
    const whole = text.slice(start, wholeEnd).trim();
    blocks.push({ raw, start, end, image: below?.image ?? null, whole });
  }
  return blocks;
}

/** Ссылка на картинку сразу под блоком и сколько знаков она занимает вместе с промежутком. */
function findImageBelow(
  textAfter: string,
): { readonly image: ImageLink; readonly length: number } | null {
  const lineAfter = LINE_AFTER_BLOCK.exec(textAfter);
  if (lineAfter === null) return null;
  const image = parseImageLink(lineAfter[1]!);
  if (image === null) return null;
  return { image, length: lineAfter[0].length };
}

function parseImageLink(line: string): ImageLink | null {
  const match = IMAGE_LINE.exec(line);
  if (match === null) return null;
  return { alt: match[1]!, path: match[2]! };
}

/** Разобранные схемы из текста; сломанные пропускаются. */
export const parseMermaidSourcesIn = (text: string): MermaidSource[] =>
  findMermaidBlocks(text).flatMap((b) => {
    const parsed = parseMermaidSource(b.raw);
    return parsed.ok ? [parsed.value] : [];
  });

/** Поставить новый текст схемы на место блока с текстом `raw`; ограда и всё вокруг остаются. */
export function replaceMermaidBlock(
  text: string,
  raw: string,
  next: MermaidSource,
): string {
  const block = findMermaidBlocks(text).find((b) => b.raw === raw);
  if (block === undefined) return text;
  const before = text.slice(0, block.start);
  const fenced = text.slice(block.start, block.end);
  const after = text.slice(block.end);
  const updated = fenced.replace(raw, () => next.text);
  return before + updated + after;
}
