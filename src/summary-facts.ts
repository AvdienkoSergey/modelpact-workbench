/**
 * Что выжимка /squeeze берёт из сжатых ходов кодом, а не со слов модели: мои вопросы дословно
 * и страницы книг, которые ответы действительно цитировали.
 *
 * Зачем: модель выжимки забывала вопросы и придумывала, что написано на страницах, которые
 * в разговоре только нашлись поиском, но не цитировались (прогон 2026-12-14: «Purcell, стр. 84,
 * 178 — перераспределение зарядов»). Правило в промпте она может нарушить, код — нет.
 *
 * Как: всё здесь — чистые функции «текст ходов → текст разделов». Страница считается
 * процитированной, если ответ сослался на неё в квадратных скобках (`[Ландсберг, стр. 25]`)
 * или поправка проверки назвала её после «→», и та же страница есть среди найденных
 * в библиотеке для этого хода (строки `📚 [1] library/…, стр. 25`).
 */
import { blockLabel, type Block } from "./notes.js";

const QUESTIONS_HEADING = "#### Мои вопросы";
const SOURCES_HEADING = "#### Источники";
/** Раздел, который модель пишет сама из найденного поиском: там непроцитированные страницы. */
const MODEL_SOURCES_HEADING = "### Расчёты и источники";

/** Вопрос человека: номер хода и текст одной строкой. */
export interface Question {
  readonly n: number;
  readonly text: string;
}

/** Процитированные страницы одного файла библиотеки. */
export interface CitedFile {
  readonly path: string;
  readonly pages: readonly number[];
}

// ── Вопросы ─────────────────────────────────────────────────────────────────

/** Текст вопроса одной строкой: без пометок вложений и переносов. */
const flattenQuestion = (text: string): string =>
  text
    .replace(/\[вложение:[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Строки `- [3] вопрос` раздела «Мои вопросы» из прежней выжимки. */
function parseQuestionLines(section: string): Question[] {
  const lines = [...section.matchAll(/^- \[(\d+)\] (.+)$/gm)];
  return lines.map((m) => ({ n: Number(m[1]), text: m[2]!.trim() }));
}

/** Мои вопросы из сжатых блоков: из ходов — дословно, из прежних выжимок — их раздел. */
export function findQuestions(blocks: readonly Block[]): Question[] {
  const questions = blocks.flatMap((block): Question[] => {
    if (block.kind === "summary")
      return parseQuestionLines(findSection(block.text, QUESTIONS_HEADING));
    if (block.role !== "user") return [];
    const text = flattenQuestion(block.text);
    return text === "" ? [] : [{ n: block.n, text }];
  });
  return questions.toSorted((a, b) => a.n - b.n);
}

// ── Источники ───────────────────────────────────────────────────────────────

/** Диапазон длиннее — скорее опечатка или год, чем страницы: берём только первое число. */
const MAX_PAGE_RANGE = 50;

/** Страницы из записи `стр. 25`, `стр. 25, 26`, `стр. 25–27`. */
function parsePages(text: string): number[] {
  const ranges = [...text.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?/g)];
  return ranges.flatMap((m) => {
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (to < from || to - from > MAX_PAGE_RANGE) return [from];
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
}

/** Ссылки в квадратных скобках `[кто угодно, стр. 25, 26]` → номера страниц. */
const BRACKET_CITE = /\[[^[\]]*?,\s*стр\.\s*([\d\s,–-]+)\]/g;

const pagesInBrackets = (text: string): number[] =>
  [...text.matchAll(BRACKET_CITE)].flatMap((m) => parsePages(m[1]!));

/** Текст ответа без блока «Расчёты и источники». */
const answerBody = (text: string): string => text.split("<details>")[0]!;

/** Строки ответа вне цитаты поправки (`> …`): там ответ модели. */
const ownLines = (body: string): string =>
  body
    .split("\n")
    .filter((line) => !line.startsWith(">"))
    .join("\n");

/** Что поправка проверки советует после «→»: там исправленная ссылка, до «→» — ошибочная. */
const correctedParts = (body: string): string =>
  body
    .split("\n")
    .filter((line) => line.startsWith(">"))
    .flatMap((line) => line.split("→").slice(1))
    .join("\n");

/** Страницы, на которые ссылается ответ: свои ссылки в скобках и исправленные проверкой. */
function citedPages(text: string): Set<number> {
  const body = answerBody(text);
  const own = pagesInBrackets(ownLines(body));
  const corrected = [...correctedParts(body).matchAll(/стр\.\s*(\d+)/g)].map(
    (m) => Number(m[1]),
  );
  return new Set([...own, ...corrected]);
}

/** Найденное в библиотеке под ответом: `📚 [1] library/книга.pdf, стр. 25`. */
function foundPages(text: string): CitedFile[] {
  const lines = [...text.matchAll(/📚 \[\d+\] (.+?), стр\. (\d+)/g)];
  return lines.map((m) => ({ path: m[1]!.trim(), pages: [Number(m[2])] }));
}

/** Процитированные страницы одного ответа: найденные в библиотеке, на которые ответ сослался. */
function citedInAnswer(text: string): CitedFile[] {
  const cited = citedPages(text);
  const found = foundPages(text);
  return found.filter((file) => file.pages.some((page) => cited.has(page)));
}

/** Строки `- library/книга.pdf: стр. 19, 25` раздела «Источники» из прежней выжимки. */
function parseSourceLines(section: string): CitedFile[] {
  const lines = [...section.matchAll(/^- (.+?): стр\. ([\d, ]+)$/gm)];
  return lines.map((m) => ({ path: m[1]!.trim(), pages: parsePages(m[2]!) }));
}

/** Склеить страницы по файлам, без повторов, по возрастанию. */
function mergeByFile(files: readonly CitedFile[]): CitedFile[] {
  const byPath = new Map<string, Set<number>>();
  for (const file of files) {
    const pages = byPath.get(file.path) ?? new Set<number>();
    for (const page of file.pages) pages.add(page);
    byPath.set(file.path, pages);
  }
  const merged = [...byPath].map(([path, pages]) => ({
    path,
    pages: [...pages].sort((a, b) => a - b),
  }));
  return merged.sort((a, b) => a.path.localeCompare(b.path));
}

/** Процитированные страницы сжатых блоков: из ответов и из разделов прежних выжимок. */
export function findCitedSources(blocks: readonly Block[]): CitedFile[] {
  const files = blocks.flatMap((block): CitedFile[] => {
    if (block.kind === "summary")
      return parseSourceLines(findSection(block.text, SOURCES_HEADING));
    if (block.role !== "assistant") return [];
    return citedInAnswer(block.text);
  });
  return mergeByFile(files);
}

// ── Выжимка ─────────────────────────────────────────────────────────────────

/** Текст раздела `#### Заголовок` до следующего `####` или до конца; пусто — раздела нет. */
export function findSection(text: string, heading: string): string {
  const start = text.indexOf(`${heading}\n`);
  if (start < 0) return "";
  const body = text.slice(start + heading.length + 1);
  const next = body.search(/^#### /m);
  return next < 0 ? body : body.slice(0, next);
}

/**
 * Ссылка выжимки на страницу, которой нет среди процитированных, получает пометку: модель
 * могла взять её из найденного поиском, а не из ответа.
 */
export function markUncitedPages(
  summary: string,
  sources: readonly CitedFile[],
): string {
  const cited = new Set(sources.flatMap((file) => file.pages));
  return summary.replace(BRACKET_CITE, (cite, pagesText: string) => {
    const pages = parsePages(pagesText);
    const unknown = pages.filter((page) => !cited.has(page));
    if (unknown.length === 0) return cite;
    return `${cite} ⚠ не цитировалось: стр. ${unknown.join(", ")}`;
  });
}

const describeQuestions = (questions: readonly Question[]): string =>
  questions.map((q) => `- [${q.n}] ${q.text}`).join("\n");

const describeSources = (sources: readonly CitedFile[]): string =>
  sources.map((f) => `- ${f.path}: стр. ${f.pages.join(", ")}`).join("\n");

// ── Текст для модели и её ответ ─────────────────────────────────────────────

export const isHeading = (line: string): boolean => /^#{1,4} /.test(line);

/** Текст без раздела `heading`: от заголовка до следующего заголовка. */
export function dropSection(text: string, heading: string): string {
  const kept: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (isHeading(line)) inside = line.trim() === heading;
    if (!inside) kept.push(line);
  }
  return kept.join("\n");
}

export const collapseBlankLines = (text: string): string =>
  text.replace(/\n{3,}/g, "\n\n").trim();

/** Прежняя выжимка для модели: без разделов, которые код соберёт заново, и без её списка найденного. */
export function buildPreviousSummaryText(text: string): string {
  const withoutQuestions = dropSection(text, QUESTIONS_HEADING);
  const withoutSources = dropSection(withoutQuestions, SOURCES_HEADING);
  return collapseBlankLines(dropSection(withoutSources, MODEL_SOURCES_HEADING));
}

/** Ход для модели без строк `📚` найденного поиском: их модель выдаёт за источники. */
const buildTurnText = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !line.startsWith("- 📚 "))
    .join("\n");

/**
 * Сжимаемые блоки текстом для модели. Прежняя выжимка идёт без своего заголовка
 * `[s1] Выжимка ходов…`: модель переписывала его в новую выжимку с другими номерами.
 */
export function buildSummaryPromptText(blocks: readonly Block[]): string {
  const describe = (block: Block): string =>
    block.kind === "summary"
      ? `Прежняя выжимка:\n${buildPreviousSummaryText(block.text)}`
      : `${blockLabel(block)}\n${buildTurnText(block.text)}`;
  return blocks.map(describe).join("\n\n");
}

/** Заголовок блока конспекта, который модель повторила строкой в выжимке. */
const ECHOED_LABEL = /^\[s\d+\] Выжимка ходов .*$/;

/** Ответ модели без её списка найденного и без повторённых заголовков блоков. */
export function cleanModelSummary(summary: string): string {
  const withoutSources = dropSection(summary, MODEL_SOURCES_HEADING);
  const lines = withoutSources.split("\n");
  const withoutEchoes = lines.filter((line) => !ECHOED_LABEL.test(line.trim()));
  return collapseBlankLines(withoutEchoes.join("\n"));
}

/**
 * Выжимка с разделами, которые собирает код: пометки на непроцитированных страницах,
 * «Мои вопросы» дословно и «Источники» — только процитированное.
 */
export function addSummaryFacts(
  summary: string,
  blocks: readonly Block[],
): string {
  const questions = findQuestions(blocks);
  const sources = findCitedSources(blocks);
  const marked = markUncitedPages(cleanModelSummary(summary), sources);
  const questionsPart =
    questions.length === 0
      ? ""
      : `\n\n${QUESTIONS_HEADING}\n\n${describeQuestions(questions)}`;
  const sourcesPart =
    sources.length === 0
      ? ""
      : `\n\n${SOURCES_HEADING}\n\n${describeSources(sources)}`;
  return `${marked}${questionsPart}${sourcesPart}`;
}
