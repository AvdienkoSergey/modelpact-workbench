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
import {
  BRACKET_CITE,
  findBookPath,
  findBookCites,
  parsePages,
} from "./book-ref.js";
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

const pagesInBrackets = (text: string): number[] =>
  findBookCites(text).flatMap((cite) => cite.pages);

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

/**
 * Страницы, на которые ссылается текст выжимки, по файлам. Ссылка, книгу которой не узнать
 * (ни по имени среди `libraryPaths`, ни по странице среди `known`), в список не попадает.
 */
export function findCitedFiles(
  text: string,
  libraryPaths: readonly string[],
  known: readonly CitedFile[],
): CitedFile[] {
  const files = findBookCites(text).flatMap((cite) =>
    cite.pages.flatMap((page): CitedFile[] => {
      const path = findBookPath(cite.book, page, libraryPaths, known);
      return path === null ? [] : [{ path, pages: [page] }];
    }),
  );
  return mergeCitedFiles(files);
}

/** Все файлы, которые сжатые ходы нашли или процитировали: по ним узнаётся книга ссылки. */
export function findKnownFiles(blocks: readonly Block[]): CitedFile[] {
  const files = blocks.flatMap((block): CitedFile[] => {
    if (block.kind === "summary")
      return parseSourceLines(findSection(block.text, SOURCES_HEADING));
    if (block.role !== "assistant") return [];
    return foundPages(block.text);
  });
  return mergeCitedFiles(files);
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
export function mergeCitedFiles(files: readonly CitedFile[]): CitedFile[] {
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
  return mergeCitedFiles(files);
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

/** Процитирована ли страница: в своей книге, а если книгу не узнать — в любой. */
function isCitedPage(
  book: string,
  page: number,
  sources: readonly CitedFile[],
  known: readonly CitedFile[],
): boolean {
  const knownPaths = known.map((file) => file.path);
  const path = findBookPath(book, page, knownPaths, sources);
  const candidates =
    path === null ? sources : sources.filter((file) => file.path === path);
  return candidates.some((file) => file.pages.includes(page));
}

/**
 * Ссылка выжимки на страницу, которой нет среди процитированных в этой книге, получает пометку:
 * модель могла взять её из найденного поиском или перепутать книгу (Purcell 10 вместо Borisov 10).
 * `known` — все файлы, которые ходы нашли или процитировали: по ним имя книги узнаётся как файл.
 */
export function markUncitedPages(
  summary: string,
  sources: readonly CitedFile[],
  known: readonly CitedFile[] = sources,
): string {
  return summary.replace(
    BRACKET_CITE,
    (cite, book: string, pagesText: string) => {
      const pages = parsePages(pagesText);
      const unknown = pages.filter(
        (page) => !isCitedPage(book.trim(), page, sources, known),
      );
      if (unknown.length === 0) return cite;
      return `${cite} ⚠ не цитировалось: стр. ${unknown.join(", ")}`;
    },
  );
}

const describeQuestions = (questions: readonly Question[]): string =>
  questions.map((q) => `- [${q.n}] ${q.text}`).join("\n");

const describeSources = (sources: readonly CitedFile[]): string =>
  sources.map((f) => `- ${f.path}: стр. ${f.pages.join(", ")}`).join("\n");

/** Страницы `cited` без тех, на которые ссылается `rest`. */
function subtractPages(
  cited: readonly CitedFile[],
  rest: readonly CitedFile[],
): CitedFile[] {
  const pagesOf = (path: string): readonly number[] =>
    rest.find((file) => file.path === path)?.pages ?? [];
  return cited
    .map(({ path, pages }) => ({
      path,
      pages: pages.filter((page) => !pagesOf(path).includes(page)),
    }))
    .filter((file) => file.pages.length > 0);
}

/**
 * Разделы кода после удаления хода `n`, чей раздел `removed` уже вырезан из `text`: без его вопроса
 * и без страниц, на которые ссылался только он. Страницы, которых нет ни в одной ссылке, остаются:
 * чьи они, не узнать.
 */
export function dropTurnFacts(
  text: string,
  n: number,
  removed: string,
): string {
  const questions = parseQuestionLines(findSection(text, QUESTIONS_HEADING));
  const keptQuestions = questions.filter((question) => question.n !== n);

  const sources = parseSourceLines(findSection(text, SOURCES_HEADING));
  const paths = sources.map((file) => file.path);
  const citedByRemoved = findCitedFiles(removed, paths, sources);
  const citedByRest = findCitedFiles(text, paths, sources);
  const orphaned = subtractPages(citedByRemoved, citedByRest);
  const keptSources = subtractPages(sources, orphaned);

  const withQuestions = replaceSection(
    text,
    QUESTIONS_HEADING,
    describeQuestions(keptQuestions),
  );
  const withSources = replaceSection(
    withQuestions,
    SOURCES_HEADING,
    describeSources(keptSources),
  );
  return collapseBlankLines(withSources);
}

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

/** Раздел `#### Заголовок` с новым телом; пустое тело — раздела больше нет. */
export function replaceSection(
  text: string,
  heading: string,
  body: string,
): string {
  const current = findSection(text, heading);
  if (current === "") return text;
  const section = body === "" ? "" : `${heading}\n\n${body}\n\n`;
  return text.replace(`${heading}\n${current}`, () => section);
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

/** Команды LaTeX, которые модель пишет вместо символов: в конспекте Markdown их не рисует. */
const LATEX_SYMBOLS: Readonly<Record<string, string>> = {
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  times: "×",
  cdot: "·",
  approx: "≈",
  sim: "~",
  neq: "≠",
  ne: "≠",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  pm: "±",
  infty: "∞",
  degree: "°",
  Omega: "Ω",
  mu: "μ",
  Delta: "Δ",
  varphi: "φ",
  phi: "φ",
  pi: "π",
};

const LATEX_COMMAND = /\\([A-Za-z]+)(?![A-Za-z])/g;

/**
 * `$…$` в одной строке без команд LaTeX и без пробела у знаков доллара (как пишут формулы):
 * знаки доллара лишние. Пробел у доллара — скорее цены: `$5 и $6` не трогаем.
 */
const PLAIN_MATH = /\$([^$\\\s](?:[^$\\\n]{0,78}[^$\\\s])?)\$/g;

/**
 * Символы вместо команд LaTeX: `$\rightarrow$` → `→`, `$U = I \cdot R$` → `U = I · R`.
 * Незнакомые команды и формулы с ними остаются как есть.
 */
export function replaceLatexSymbols(text: string): string {
  const withSymbols = text.replace(
    LATEX_COMMAND,
    (command, name: string) => LATEX_SYMBOLS[name] ?? command,
  );
  return withSymbols.replace(PLAIN_MATH, (_, inner: string) => inner.trim());
}

/** Заголовок блока конспекта, который модель повторила строкой в выжимке. */
const ECHOED_LABEL = /^\[s\d+\] Выжимка ходов .*$/;

/** Ответ модели без её списка найденного, без повторённых заголовков блоков и без команд LaTeX. */
export function cleanModelSummary(summary: string): string {
  const withoutSources = dropSection(summary, MODEL_SOURCES_HEADING);
  const lines = withoutSources.split("\n");
  const withoutEchoes = lines.filter((line) => !ECHOED_LABEL.test(line.trim()));
  const withSymbols = replaceLatexSymbols(withoutEchoes.join("\n"));
  return collapseBlankLines(withSymbols);
}

/**
 * Выжимка с разделами, которые собирает код: пометки на непроцитированных страницах,
 * «Мои вопросы» дословно и «Источники» — по умолчанию процитированное в ответах; когда ссылки
 * выжимки проверены, вызывающий передаёт `sources` — страницы, на которые она ссылается.
 */
export function addSummaryFacts(
  summary: string,
  blocks: readonly Block[],
  sources: readonly CitedFile[] = findCitedSources(blocks),
): string {
  const questions = findQuestions(blocks);
  const known = findKnownFiles(blocks);
  const marked = markUncitedPages(cleanModelSummary(summary), sources, known);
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
