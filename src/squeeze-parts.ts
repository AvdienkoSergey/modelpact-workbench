/**
 * /squeeze по одному ходу: каждый новый ход модель сжимает отдельно, а прежние выжимки
 * остаются как есть — новые пункты дописываются к ним.
 *
 * Зачем: раньше при повторном сжатии модель пересказывала готовую выжимку s1 вместе с новыми
 * ходами и каждый раз что-то теряла (прогон 2026-12-15: пункт «Геометрия и потенциал» выпал
 * дважды). Текст, который модель не видит, она не может потерять.
 *
 * Как: выбранные блоки делятся на части по порядку конспекта: прежняя выжимка или один ход
 * (вопрос и ответ под одним номером). Модель получает по одному ходу; её ответ становится
 * разделом `### [7] Тема хода`. «Открытые вопросы» из всех частей собираются в один раздел
 * в конце, схемы прежних выжимок — в один раздел «Схемы». Всё здесь — чистые функции.
 */
import type { Block, SummaryBlock } from "./notes.js";
import {
  buildPreviousSummaryText,
  buildSummaryPromptText,
  collapseBlankLines,
  dropOrphanedSources,
  dropSection,
  dropTurnQuestion,
  findSection,
  isHeading,
  replaceSection,
} from "./summary-facts.js";

const DIAGRAMS_HEADING = "#### Схемы";
const OPEN_QUESTIONS_HEADING = "### Открытые вопросы";
/** Начало раздела открытых вопросов: заголовок любого уровня или строка жирным, как пишет модель. */
const OPEN_QUESTIONS_LINE = /^(#{1,4}\s*)?\**Открытые вопросы:?\**:?$/;

/** Часть сжимаемого: прежняя выжимка или один ход. */
export type SqueezePart =
  | { readonly kind: "summary"; readonly block: SummaryBlock }
  | {
      readonly kind: "turn";
      readonly n: number;
      readonly blocks: readonly Block[];
    };

/** Часть после модели: выжимка — как была, ход — ответ модели на него. */
export type SqueezedPart =
  | { readonly kind: "summary"; readonly block: SummaryBlock }
  | { readonly kind: "turn"; readonly n: number; readonly summary: string };

/** Текст выжимки без разделов, которые собирает код: тело и схемы прежних выжимок. */
export interface AppendedSummary {
  readonly body: string;
  /** Записи раздела «Схемы» прежних выжимок, как были (с подписью «Из [3]» и картинкой). */
  readonly diagrams: string;
}

// ── Части ───────────────────────────────────────────────────────────────────

/** Выбранные блоки → части по порядку: выжимки отдельно, вопрос и ответ одного хода — вместе. */
export function splitSqueezeParts(selected: readonly Block[]): SqueezePart[] {
  const parts: SqueezePart[] = [];
  for (const block of selected) {
    if (block.kind === "summary") {
      parts.push({ kind: "summary", block });
      continue;
    }
    const last = parts.at(-1);
    const sameTurn = last?.kind === "turn" && last.n === block.n;
    if (sameTurn)
      parts[parts.length - 1] = { ...last, blocks: [...last.blocks, block] };
    else parts.push({ kind: "turn", n: block.n, blocks: [block] });
  }
  return parts;
}

/** Есть ли среди частей новые ходы: без них дописывать нечего, остаётся пересказ выжимок. */
export const hasTurns = (parts: readonly SqueezePart[]): boolean =>
  parts.some((part) => part.kind === "turn");

/** Как сжать один ход: тема строкой и пункты, без своих заголовков — их ставит код. */
const ONE_TURN_RULES =
  "Ниже один ход разговора: мой вопрос и ответ. Сожми только его, в несколько пунктов. " +
  "Первой строкой напиши тему хода в 3–6 слов, без «#» и без двоеточия. Других заголовков не пиши.";

/** Текст одного хода для модели с правилом «сожми только его». */
export function buildTurnPromptText(blocks: readonly Block[]): string {
  const turnText = buildSummaryPromptText(blocks);
  return `${ONE_TURN_RULES}\n\n${turnText}`;
}

// ── Открытые вопросы ────────────────────────────────────────────────────────

/** Текст без раздела «Открытые вопросы» и пункты этого раздела. */
interface OpenQuestionsSplit {
  readonly text: string;
  readonly questions: readonly string[];
}

const isBullet = (line: string): boolean => /^\s*([-*•]|\d+\.)\s/.test(line);

/** Пункт открытого вопроса одной записью списка: `- …`. */
const toQuestionItem = (line: string): string =>
  line.trim().replace(/^([*•]|\d+\.)\s+/, "- ");

/** Пункт «Открытые вопросы: …» одной строкой — так модель пишет их внутри хода. */
const INLINE_OPEN_QUESTIONS =
  /^\s*(?:[-*•]|\d+\.)\s+\**Открытые вопросы:?\**:?\**\s*(.*)$/;

/** Пустой вопрос: «—», «нет», «-» — модель так пишет, что вопросов нет. */
const isEmptyQuestion = (item: string): boolean =>
  /^(- )?\s*([—–-]+|нет|отсутствуют)?\.?$/i.test(item.trim());

/** Вопросы из пункта «Открытые вопросы: …»; пустой пункт — без вопросов. */
function parseInlineQuestions(line: string): string[] | null {
  const match = INLINE_OPEN_QUESTIONS.exec(line);
  if (match === null) return null;
  const item = `- ${match[1]!.trim()}`;
  return isEmptyQuestion(item) ? [] : [item];
}

/**
 * Вынуть открытые вопросы: раздел «Открытые вопросы» (его пункты до следующего заголовка
 * или строки не пунктом) и пункты «Открытые вопросы: …». Пустые («—», «нет») выбрасываются.
 */
export function splitOpenQuestions(text: string): OpenQuestionsSplit {
  const kept: string[] = [];
  const questions: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (OPEN_QUESTIONS_LINE.test(line.trim())) {
      inside = true;
      continue;
    }
    const inline = parseInlineQuestions(line);
    if (inline !== null) {
      questions.push(...inline);
      continue;
    }
    const isQuestionLine = inside && (isBullet(line) || line.trim() === "");
    if (isQuestionLine) {
      if (line.trim() !== "") questions.push(toQuestionItem(line));
      continue;
    }
    inside = false;
    kept.push(line);
  }
  const filled = questions.filter((item) => !isEmptyQuestion(item));
  return { text: collapseBlankLines(kept.join("\n")), questions: filled };
}

const uniqueLines = (lines: readonly string[]): string[] => [...new Set(lines)];

// ── Ход после модели ────────────────────────────────────────────────────────

/** Тема хода из первой строки ответа модели: без `#`, `**` и двоеточия в конце. */
const cleanTitle = (line: string): string =>
  line
    .replace(/^#+\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/:$/, "")
    .trim();

/** Первая строка — тема, если это заголовок или короткая строка не пунктом. */
const MAX_TITLE_LENGTH = 80;

function isTitleLine(line: string): boolean {
  if (isHeading(line)) return true;
  return !isBullet(line) && line.trim().length <= MAX_TITLE_LENGTH;
}

/** Заголовки внутри части хода → строки жирным: раздел хода у выжимки один. */
const demoteHeadings = (text: string): string =>
  text
    .split("\n")
    .map((line) => (isHeading(line) ? `**${cleanTitle(line)}**` : line))
    .join("\n");

/** Ответ модели на один ход → раздел `### [7] Тема` с её пунктами. */
export function buildTurnSection(n: number, summary: string): string {
  const lines = summary.trim().split("\n");
  const first = lines[0] ?? "";
  const titled = isTitleLine(first) && lines.length > 1;
  const title = titled ? cleanTitle(first) : "";
  const rest = titled ? lines.slice(1).join("\n") : summary;
  const heading = title === "" ? `### [${n}]` : `### [${n}] ${title}`;
  const body = demoteHeadings(rest.trim());
  return `${heading}\n\n${body}`;
}

// ── Выжимка целиком ─────────────────────────────────────────────────────────

/** Прежняя выжимка → её тело без разделов кода и записи её раздела «Схемы». */
function splitPreviousSummary(block: SummaryBlock): AppendedSummary {
  const withoutCodeSections = buildPreviousSummaryText(block.text);
  const body = collapseBlankLines(
    dropSection(withoutCodeSections, DIAGRAMS_HEADING),
  );
  const diagrams = findSection(block.text, DIAGRAMS_HEADING).trim();
  return { body, diagrams };
}

/** Часть после модели → тело и схемы: выжимка — как была, ход — разделом. */
function buildAppendedPart(part: SqueezedPart): AppendedSummary {
  if (part.kind === "summary") return splitPreviousSummary(part.block);
  return { body: buildTurnSection(part.n, part.summary), diagrams: "" };
}

/**
 * Прежние выжимки как есть и новые ходы разделами — по порядку конспекта; открытые вопросы
 * всех частей одним разделом в конце тела.
 */
export function buildAppendedSummary(
  parts: readonly SqueezedPart[],
): AppendedSummary {
  const appended = parts.map(buildAppendedPart);
  const split = appended.map((part) => splitOpenQuestions(part.body));

  const bodies = split.map((part) => part.text).filter((text) => text !== "");
  const questions = uniqueLines(split.flatMap((part) => part.questions));
  const questionsPart =
    questions.length === 0
      ? []
      : [`${OPEN_QUESTIONS_HEADING}\n\n${questions.join("\n")}`];
  const body = [...bodies, ...questionsPart].join("\n\n");

  const diagrams = appended
    .map((part) => part.diagrams)
    .filter((text) => text !== "")
    .join("\n\n");
  return { body, diagrams };
}

/** Схемы прежних выжимок разделом в конце выжимки; новые схемы код допишет после них. */
export const appendPreviousDiagrams = (
  text: string,
  diagrams: string,
): string =>
  diagrams === ""
    ? text
    : `${text.trim()}\n\n${DIAGRAMS_HEADING}\n\n${diagrams}`;

// ── Ход внутри выжимки ──────────────────────────────────────────────────────

/** Раздел `### [7] Тема` в выжимке: тема и текст вместе с заголовком. */
export interface TurnSection {
  readonly title: string;
  readonly text: string;
}

/** Раздел хода `n` до следующего заголовка; null — ход пересказан вместе с другими. */
export function findTurnSection(text: string, n: number): TurnSection | null {
  const lines = text.split("\n");
  const heading = `### [${n}]`;
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start < 0) return null;
  const length = lines.slice(start + 1).findIndex(isHeading);
  const end = length < 0 ? lines.length : start + 1 + length;
  return {
    title: lines[start]!.slice(heading.length).trim(),
    text: lines.slice(start, end).join("\n"),
  };
}

/** Выжимка без схем хода `n`: каждая запись раздела «Схемы» начинается строкой «Из хода [7]:». */
function dropTurnDiagrams(text: string, n: number): string {
  const diagrams = findSection(text, DIAGRAMS_HEADING);
  const entries = diagrams.split(/^(?=Из (?:хода|выжимки) \[s?\d+\]:)/m);
  const kept = entries.filter((entry) => !entry.startsWith(`Из хода [${n}]:`));
  const keptText = kept.join("").trim();
  return replaceSection(text, DIAGRAMS_HEADING, keptText);
}

/** Выжимка без хода `n`: без его раздела, вопроса, схем и страниц, на которые ссылался только он. */
export function cutTurnSection(text: string, n: number): string {
  const section = findTurnSection(text, n);
  if (section === null) return text;
  const withoutSection = text.replace(section.text, () => "");
  const withoutDiagrams = dropTurnDiagrams(withoutSection, n);
  const withoutSources = dropOrphanedSources(withoutDiagrams, section.text);
  const withoutQuestion = dropTurnQuestion(withoutSources, n);
  return collapseBlankLines(withoutQuestion);
}
