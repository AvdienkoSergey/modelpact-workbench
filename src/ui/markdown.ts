/**
 * Показывает Markdown в терминале красиво, пока модель ещё отвечает.
 *
 * Зачем: модель пишет Markdown: `### заголовки`, `**жирный**`, таблицы с `|`, иногда LaTeX вроде
 * `$\rightarrow$`. Терминал печатает это как есть, и читать трудно.
 *
 * Как: ответ печатается по мере прихода, но уже размеченным:
 *   - заголовки и **жирный** получают настоящее выделение, `код` — цвет;
 *   - списки — точки «•», `---` становится линией;
 *   - таблицы собираются целиком и рисуются в рамке с выровненными колонками;
 *   - LaTeX становится обычными символами: → Ω × ≈ ≤ …;
 *   - блок ```mermaid сворачивается в одну строку (картинка придёт под ответом).
 * Меняется только вывод на экран: история и конспект хранят исходный Markdown. Цвета и
 * начертания идут только через тему (theme.ts); здесь задаётся только смысл (тон + метки).
 */

import { isMermaidFenceStart } from "../diagrams/source.js";
import { blockToAnsi, paintText, switchStyle, type Paint } from "./theme.js";
import {
  type Line,
  type Marks,
  muted,
  plain,
  strong,
  type Tone,
} from "./text.js";

export interface MarkdownOptions {
  /** Цвет и выделение (ANSI). Без них разметка просто убирается. */
  readonly color: boolean;
  /** Ширина терминала — для таблиц и линий. */
  readonly width: number;
  /** Не печатать текст схем mermaid (их покажет картинка). */
  readonly hideMermaid: boolean;
}

// ── LaTeX → символы ─────────────────────────────────────────────────────────

const LATEX: Record<string, string> = {
  rightarrow: "→",
  to: "→",
  longrightarrow: "⟶",
  leftarrow: "←",
  gets: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  implies: "⇒",
  uparrow: "↑",
  downarrow: "↓",
  Omega: "Ω",
  omega: "ω",
  mu: "µ",
  pi: "π",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  Delta: "Δ",
  tau: "τ",
  phi: "φ",
  varphi: "φ",
  theta: "θ",
  lambda: "λ",
  sigma: "σ",
  Sigma: "Σ",
  rho: "ρ",
  epsilon: "ε",
  varepsilon: "ε",
  times: "×",
  cdot: "·",
  div: "÷",
  pm: "±",
  mp: "∓",
  approx: "≈",
  sim: "~",
  simeq: "≃",
  equiv: "≡",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  ll: "≪",
  gg: "≫",
  propto: "∝",
  infty: "∞",
  degree: "°",
  circ: "°",
  sqrt: "√",
  partial: "∂",
  sum: "Σ",
  int: "∫",
  parallel: "∥",
  ldots: "…",
  cdots: "⋯",
  dots: "…",
  quad: " ",
  qquad: "  ",
};
const SUBSCRIPT: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};

/** Содержимое скобок команды; внутри бывают свои скобки, до двух уровней: `10^{18}`, `\frac{1}{x^{2}}`. */
const BRACED = String.raw`\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}`;
const FRACTION_RE = new RegExp(
  String.raw`\\[dt]?frac\s*${BRACED}\s*${BRACED}`,
  "g",
);
const ROOT_RE = new RegExp(String.raw`\\sqrt\s*${BRACED}`, "g");

/** Вложенные `\frac` раскрываются снаружи внутрь; трёх проходов хватает. */
function replaceFractions(math: string): string {
  const operand = (text: string): string =>
    text.length > 1 ? `(${text})` : text;
  let text = math;
  for (let pass = 0; pass < 3; pass++)
    text = text.replace(
      FRACTION_RE,
      (_, a: string, b: string) => `${operand(a)}/${operand(b)}`,
    );
  return text;
}

/** Показатель, у которого виден конец и без скобок: один знак, число или имя, можно со знаком. */
const SIMPLE_EXPONENT = /^(?:.|[-+−]?[\p{L}\d.,]+)$/u;

/**
 * `^{18}` → `^18`: обычными цифрами, а не мелкими `¹⁸`. Показатель из нескольких частей берётся
 * в скобки, иначе не видно, где он кончается: `e^{-t/RC}` → `e^(-t/RC)`.
 */
const toPower = (exponent: string): string =>
  SIMPLE_EXPONENT.test(exponent) ? `^${exponent}` : `^(${exponent})`;

/** `_{12}` → `₁₂`, если индекс из цифр; иначе уходят только скобки (`_{CC}` → `_CC`). */
function toSubscript(index: string): string {
  const chars = [...index];
  const isNumeric = chars.every((c) => SUBSCRIPT[c] !== undefined);
  return isNumeric ? chars.map((c) => SUBSCRIPT[c]).join("") : `_${index}`;
}

/** `\frac{U}{R} \cdot 10^{3}\,\Omega` → `U/R · 10^3 Ω`. */
export function latexToText(math: string): string {
  const text = replaceFractions(math)
    .replace(
      /\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|mbox)\s*\{([^{}]*)\}/g,
      "$1",
    )
    .replace(ROOT_RE, "√($1)")
    .replace(/\\(left|right|big|Big)\b\s*/g, "")
    .replace(/\\[,;:!]/g, " ")
    .replace(/\\%/g, "%")
    .replace(/\^\s*(?:\\circ|\{\s*\\circ\s*\})/g, "°")
    .replace(/\\([A-Za-z]+)/g, (whole, name: string) => LATEX[name] ?? whole)
    .replace(
      /\^\{([^{}]*)\}|\^(\S)/g,
      (_, group: string | undefined, one: string | undefined) =>
        toPower(group ?? one ?? ""),
    )
    .replace(
      /_\{([^{}]*)\}|_([0-9])/g,
      (_, group: string | undefined, one: string | undefined) =>
        toSubscript(group ?? one ?? ""),
    )
    .replace(/[{}]/g, "")
    .replace(/ {2,}/g, " ");
  return text.trim();
}

/** Похож ли текст в `$…$` на формулу, а не на «$5 и $10». */
/**
 * Похоже ли содержимое `$…$` на формулу: команды и индексы, короткое имя (R, R1, Vout), число с единицей
 * ($943$, $0.5 В$). Пробел у края — это цены «$5 и $10», не формула.
 */
const looksLikeMath = (inner: string): boolean =>
  inner.trim() !== "" &&
  !/^\s|\s$/.test(inner) &&
  /[\\^_{}=]|^[A-Za-zΑ-ω]{1,4}\d{0,2}$|^[-−]?\d+(?:[.,]\d+)?(?:\s?[A-Za-zА-Яа-яΩµμ°%]{1,4})?$/.test(
    inner,
  );

// ── Ширина и перенос ────────────────────────────────────────────────────────

/** Видимая ширина простого текста: одна колонка на знак (кириллица тоже одна). */
export const visibleWidth = (text: string): number => [...text].length;

function wrapPlain(text: string, width: number): string[] {
  if (width <= 0) return [text];
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/(\s+)/)) {
    if (word === "") continue;
    if (visibleWidth(current + word) <= width) {
      current += word;
      continue;
    }
    if (current.trim() !== "") lines.push(current.trimEnd());
    current = word.trimStart();
    while (visibleWidth(current) > width) {
      lines.push([...current].slice(0, width).join(""));
      current = [...current].slice(width).join("");
    }
  }
  if (current.trim() !== "" || lines.length === 0)
    lines.push(current.trimEnd());
  return lines;
}

// ── Разбор начала строки ────────────────────────────────────────────────────

const FENCE_START = /^(`{3}|~{3})/;
const FENCE_END = /^\s*(`{3,}|~{3,})\s*$/;
const RULE = /^(-{3,}|\*{3,}|_{3,})\s*$/;
/** Начало, которое ещё может стать линией (`---`): ждём остаток строки. */
const RULE_PREFIX = /^(-{1,3}|\*{1,3})$/;

/** Разметка в начале строки; `length` — сколько знаков она занимает после отступа. */
type LineMarker =
  | {
      readonly kind: "heading";
      readonly length: number;
      readonly underline: boolean;
    }
  | { readonly kind: "bullet"; readonly length: number }
  | { readonly kind: "quote"; readonly length: number };

function parseLineMarker(trimmed: string): LineMarker | null {
  const heading = /^(#{1,6})\s+/.exec(trimmed);
  if (heading !== null)
    return {
      kind: "heading",
      length: heading[0].length,
      underline: heading[1]!.length <= 2,
    };
  const bullet = /^[*+-]\s+/.exec(trimmed);
  if (bullet !== null) return { kind: "bullet", length: bullet[0].length };
  const quote = /^>\s?/.exec(trimmed);
  if (quote !== null) return { kind: "quote", length: quote[0].length };
  return null;
}

// ── Разбор текста строки ────────────────────────────────────────────────────

type Emphasis = "bold" | "italic" | "code";

/** Следующий кусок строки: ждать данных, конец строки, переключить выделение или напечатать текст. */
type Token =
  | { readonly kind: "wait" }
  | { readonly kind: "newline" }
  | {
      readonly kind: "toggle";
      readonly emphasis: Emphasis;
      readonly size: number;
    }
  | { readonly kind: "text"; readonly text: string; readonly size: number };

/** Что нужно знать о строке, чтобы понять следующий знак. */
interface InlineState {
  readonly final: boolean;
  readonly italic: boolean;
  readonly code: boolean;
  /** Знак перед текущим — может прийти из предыдущего куска ответа. */
  readonly before: string;
}

const WAIT: Token = { kind: "wait" };
const char = (text: string): Token => ({ kind: "text", text, size: 1 });

/** `**жирный**`, `__жирный__`, `*курсив*`; одиночная `*` между словами (2 * 3) — просто знак. */
function readEmphasis(b: string, i: number, state: InlineState): Token {
  const ch = b[i]!;
  const next = b[i + 1];
  if (next === undefined && !state.final) return WAIT;
  if (next === ch) return { kind: "toggle", emphasis: "bold", size: 2 };
  if (ch !== "*") return char(ch);
  const opens =
    !state.italic &&
    next !== undefined &&
    !/\s/.test(next) &&
    /[\s(«"]/.test(state.before);
  const closes = state.italic && !/\s/.test(state.before);
  return opens || closes
    ? { kind: "toggle", emphasis: "italic", size: 1 }
    : char(ch);
}

/**
 * Сколько знаков после `$` ждать закрывающего: дальше это цена, а не формула. В ответах gemma расчёт
 * с подстановкой чисел занимал до 114 знаков; при пределе 80 он печатался сырым LaTeX.
 */
const MAX_MATH_LENGTH = 200;

/** `$…$` или `$$…$$` внутри одной строки → символы; «$5 и $10» остаётся как есть. */
function readMath(b: string, i: number, state: InlineState): Token {
  const doubled = b[i + 1] === "$";
  const open = doubled ? 2 : 1;
  const rest = b.slice(i + open);
  const close = rest.indexOf(doubled ? "$$" : "$");
  const nl = rest.indexOf("\n");
  const closedOnLine = close >= 0 && (nl < 0 || close < nl);
  if (closedOnLine) {
    const inner = rest.slice(0, close);
    return looksLikeMath(inner)
      ? { kind: "text", text: latexToText(inner), size: open + close + open }
      : char("$");
  }
  const mayClose = !state.final && nl < 0 && rest.length < MAX_MATH_LENGTH;
  return mayClose ? WAIT : char("$");
}

/** Голый LaTeX без долларов: \rightarrow, \Omega. */
function readCommand(b: string, i: number, state: InlineState): Token {
  const word = /^\\([A-Za-z]+)/.exec(b.slice(i));
  if (word === null) return char("\\");
  if (i + word[0].length === b.length && !state.final) return WAIT;
  const symbol = LATEX[word[1]!];
  return symbol === undefined
    ? char("\\")
    : { kind: "text", text: symbol, size: word[0].length };
}

function readToken(b: string, i: number, state: InlineState): Token {
  const ch = b[i]!;
  if (ch === "\n") return { kind: "newline" };
  if (ch === "*" || ch === "_") return readEmphasis(b, i, state);
  if (ch === "`") return { kind: "toggle", emphasis: "code", size: 1 };
  if (ch === "$" && !state.code) return readMath(b, i, state);
  if (ch === "\\" && !state.code) return readCommand(b, i, state);
  return char(ch);
}

// ── Вывод потоком ───────────────────────────────────────────────────────────

/** Где мы в ответе: в начале строки, в тексте строки, в блоке кода или в скрытой схеме mermaid. */
type Mode =
  | { readonly kind: "start" }
  | { readonly kind: "text" }
  | { readonly kind: "code" }
  | { readonly kind: "mermaid"; readonly lines: number };

/** Стиль всей строки: заголовки 1–2 уровня подчёркнуты, остальные просто жирные. */
type LineStyle =
  | { readonly kind: "body" }
  | { readonly kind: "heading"; readonly underline: boolean };

export class MarkdownStream {
  readonly #write: (text: string) => void;
  readonly #o: MarkdownOptions;
  readonly #paint: Paint;
  #buffer = "";
  #mode: Mode = { kind: "start" };
  #table: string[] = [];
  #bold = false;
  #italic = false;
  #code = false;
  /** Стиль всей строки (заголовок); сбрасывается в конце строки. */
  #lineStyle: LineStyle = { kind: "body" };
  /** Последний разобранный знак строки; помнит границу между кусками ответа. */
  #prev = " ";

  constructor(write: (text: string) => void, options: MarkdownOptions) {
    this.#write = write;
    this.#o = options;
    this.#paint = { color: options.color };
  }

  push(delta: string): void {
    this.#buffer += delta;
    this.#process(false);
  }

  /** Конец ответа: напечатать всё придержанное. */
  end(): void {
    this.#process(true);
    if (this.#buffer !== "") {
      this.#buffer += "\n";
      this.#process(true);
    }
    this.#flushTable();
    if (this.#mode.kind === "mermaid")
      this.#writeMermaidSummary(this.#mode.lines);
    this.#resetInline();
    this.#mode = { kind: "start" };
  }

  /** Разбирать буфер, пока хватает данных. */
  #process(final: boolean): void {
    for (;;) {
      const progressed = this.#step(final);
      if (!progressed) return;
    }
  }

  /** Один шаг разбора; false — данных пока не хватает. */
  #step(final: boolean): boolean {
    switch (this.#mode.kind) {
      case "code":
      case "mermaid":
        return this.#fencedLine();
      case "start":
        return this.#startLine(final);
      case "text":
        return this.#inline(final);
    }
  }

  /** Целая строка внутри ```: код печатается, схема mermaid только считается. */
  #fencedLine(): boolean {
    const nl = this.#buffer.indexOf("\n");
    if (nl < 0) return false;
    const line = this.#buffer.slice(0, nl);
    this.#buffer = this.#buffer.slice(nl + 1);
    if (FENCE_END.test(line)) {
      if (this.#mode.kind === "mermaid")
        this.#writeMermaidSummary(this.#mode.lines);
      this.#mode = { kind: "start" };
    } else if (this.#mode.kind === "mermaid") {
      this.#mode = { kind: "mermaid", lines: this.#mode.lines + 1 };
    } else {
      this.#write(`${this.#styled("muted", `  ${line}`)}\n`);
    }
    return true;
  }

  /** Решить, какая строка начинается. false — данных пока не хватает. */
  #startLine(final: boolean): boolean {
    const nl = this.#buffer.indexOf("\n");
    const complete = nl >= 0;
    const head = complete ? this.#buffer.slice(0, nl) : this.#buffer;
    const trimmed = head.trimStart();
    if (!complete && !final && trimmed.length < 4) return false;
    if (this.#buffer === "") return false;

    // Ограда кода: ждём всю строку, чтобы узнать язык.
    if (FENCE_START.test(trimmed)) {
      if (!complete) return false;
      this.#flushTable();
      this.#buffer = this.#buffer.slice(nl + 1);
      this.#openFence(trimmed);
      return true;
    }

    // Таблица: собираем строки и рисуем, когда таблица кончится.
    if (trimmed.startsWith("|")) {
      if (!complete) return false;
      this.#table.push(head);
      this.#buffer = this.#buffer.slice(nl + 1);
      return true;
    }
    this.#flushTable();

    const isRule = RULE.test(trimmed);
    const mayBecomeRule = !complete && !final && RULE_PREFIX.test(trimmed);
    if (mayBecomeRule || (isRule && !complete)) return false;
    if (isRule) {
      this.#buffer = this.#buffer.slice(nl + 1);
      const ruleWidth = Math.min(60, Math.max(10, this.#o.width - 2));
      this.#write(`${this.#styled("muted", "─".repeat(ruleWidth))}\n`);
      return true;
    }

    const indent = head.length - trimmed.length;
    const marker = parseLineMarker(trimmed);
    if (marker !== null) {
      this.#buffer = this.#buffer.slice(indent + marker.length);
      this.#openMarker(marker, head.slice(0, indent));
    }
    this.#mode = { kind: "text" };
    return true;
  }

  #openFence(fence: string): void {
    const mermaid = isMermaidFenceStart(fence);
    if (mermaid && this.#o.hideMermaid) {
      this.#mode = { kind: "mermaid", lines: 0 };
      return;
    }
    this.#mode = { kind: "code" };
    const lang = fence.replace(/^[`~]+/, "").trim();
    if (lang !== "") this.#write(`${this.#styled("muted", `  ┄ ${lang}`)}\n`);
  }

  /** Заголовок включает стиль строки (без отступа перед ним); пункт списка и цитата получают метку с отступом. */
  #openMarker(marker: LineMarker, pad: string): void {
    switch (marker.kind) {
      case "heading":
        this.#lineStyle = { kind: "heading", underline: marker.underline };
        this.#write(this.#apply());
        return;
      case "bullet":
        this.#write(`${pad}${this.#styled("accent", "•")} `);
        return;
      case "quote":
        this.#write(`${pad}${this.#styled("muted", "│")} `);
        return;
    }
  }

  /** Печатать текст строки по мере прихода, с выделением. false — строка ещё не кончилась. */
  #inline(final: boolean): boolean {
    const b = this.#buffer;
    let out = "";
    let i = 0;
    let lineEnded = false;
    while (i < b.length) {
      const before = i > 0 ? b[i - 1]! : this.#prev;
      const token = readToken(b, i, {
        final,
        italic: this.#italic,
        code: this.#code,
        before,
      });
      if (token.kind === "wait") break;
      if (token.kind === "newline") {
        out += this.#closeLine();
        i += 1;
        lineEnded = true;
        break;
      }
      if (token.kind === "toggle") {
        this.#toggle(token.emphasis);
        out += this.#apply();
      } else {
        out += token.text;
      }
      i += token.size;
    }
    this.#prev = i > 0 ? b[i - 1]! : this.#prev;
    if (lineEnded) {
      this.#prev = " ";
      this.#mode = { kind: "start" };
    }
    this.#buffer = b.slice(i);
    if (out !== "") this.#write(out);
    return lineEnded;
  }

  #toggle(emphasis: Emphasis): void {
    switch (emphasis) {
      case "bold":
        this.#bold = !this.#bold;
        return;
      case "italic":
        this.#italic = !this.#italic;
        return;
      case "code":
        this.#code = !this.#code;
        return;
    }
  }

  /** Кусок в своём стиле, затем возврат к обычному тексту. */
  #styled(tone: Tone, text: string, marks?: Marks): string {
    return paintText(this.#paint, tone, text, marks);
  }

  /** Переключиться на стиль по флагам: код, заголовок, жирный, курсив. */
  #apply(): string {
    if (this.#code) return switchStyle(this.#paint, "warn");
    const heading = this.#lineStyle.kind === "heading";
    const underline =
      this.#lineStyle.kind === "heading" && this.#lineStyle.underline;
    const marks: Marks = {
      ...(this.#bold || heading ? { bold: true } : {}),
      ...(this.#italic ? { italic: true } : {}),
      ...(underline ? { underline: true } : {}),
    };
    return switchStyle(this.#paint, heading ? "accent" : "plain", marks);
  }

  /** Есть ли сейчас выделение, которое надо сбросить в конце строки. */
  #styledNow(): boolean {
    return (
      this.#bold ||
      this.#italic ||
      this.#code ||
      this.#lineStyle.kind === "heading"
    );
  }

  /** Сбросить выделение строки: вернуться к обычному тексту, если что-то было включено. */
  #reset(): string {
    const reset = this.#styledNow() ? switchStyle(this.#paint, "plain") : "";
    this.#bold = false;
    this.#italic = false;
    this.#code = false;
    this.#lineStyle = { kind: "body" };
    return reset;
  }

  #closeLine(): string {
    return `${this.#reset()}\n`;
  }

  #resetInline(): void {
    const reset = this.#reset();
    if (reset !== "") this.#write(reset);
  }

  #writeMermaidSummary(lines: number): void {
    this.#write(
      `${this.#styled("muted", `▣ схема mermaid (${lines} стр.) — картинка под ответом, текст сохранится в конспекте`)}\n`,
    );
  }

  #flushTable(): void {
    if (this.#table.length === 0) return;
    const lines = this.#table;
    this.#table = [];
    this.#write(renderTable(lines, this.#o));
  }
}

// ── Таблицы ─────────────────────────────────────────────────────────────────

type Align = "left" | "right" | "center";

/** Текст ячейки: без разметки Markdown, LaTeX — символами. */
const cellText = (cell: string): string =>
  cell
    .replace(/\$\$?([^$]+)\$\$?/g, (whole, inner: string) =>
      looksLikeMath(inner) ? latexToText(inner) : whole,
    )
    .replace(/\\([A-Za-z]+)/g, (whole, name: string) => LATEX[name] ?? whole)
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .trim();

const splitRow = (line: string): string[] => {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|"));
};

const isSeparatorRow = (cells: readonly string[]): boolean =>
  cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));

const alignOf = (separator: string): Align =>
  /^\s*:-+:\s*$/.test(separator)
    ? "center"
    : /-:\s*$/.test(separator)
      ? "right"
      : "left";

/** Строки таблицы без разделителя `|---|`; всё выше разделителя — заголовок. */
interface TableData {
  readonly rows: readonly (readonly string[])[];
  readonly headerRows: number;
  readonly aligns: readonly (Align | undefined)[];
}

function parseTable(lines: readonly string[]): TableData {
  const rows: string[][] = [];
  const aligns: (Align | undefined)[] = [];
  let headerRows = 0;
  for (const line of lines) {
    const cells = splitRow(line);
    if (isSeparatorRow(cells)) {
      headerRows = rows.length;
      cells.forEach((c, k) => (aligns[k] = alignOf(c)));
      continue;
    }
    rows.push(cells.map(cellText));
  }
  return { rows, headerRows, aligns };
}

/** Ширины колонок по содержимому; чтобы влезть в терминал, сужаем самую широкую колонку, пока не влезет. */
function columnWidths(
  rows: readonly (readonly string[])[],
  columns: number,
  terminalWidth: number,
): number[] {
  const widths = Array.from({ length: columns }, (_, k) =>
    Math.max(1, ...rows.map((r) => visibleWidth(r[k]!))),
  );
  const budget = Math.max(columns * 4, terminalWidth - 1 - (columns * 3 + 1));
  while (widths.reduce((a, b) => a + b, 0) > budget) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 4) break;
    widths[widest]! -= 1;
  }
  return widths;
}

function alignText(text: string, width: number, align: Align): string {
  const gap = width - visibleWidth(text);
  if (align === "right") return " ".repeat(gap) + text;
  if (align === "center")
    return (
      " ".repeat(Math.floor(gap / 2)) + text + " ".repeat(Math.ceil(gap / 2))
    );
  return text + " ".repeat(gap);
}

/** Таблица Markdown → рамка из линий, колонки выровнены, длинные ячейки перенесены. */
export function renderTable(
  lines: readonly string[],
  options: Pick<MarkdownOptions, "color" | "width">,
): string {
  const block = tableBlock(lines, options.width);
  return block.length === 0
    ? ""
    : `${blockToAnsi({ color: options.color }, block)}\n`;
}

/** Таблица как Block: рамка приглушённым тоном, заголовок жирным. */
export function tableBlock(
  lines: readonly string[],
  terminalWidth: number,
): Line[] {
  const table = parseTable(lines);
  if (table.rows.length === 0) return [];
  const columns = Math.max(...table.rows.map((r) => r.length));
  const rows = table.rows.map((r) => [
    ...r,
    ...Array<string>(columns - r.length).fill(""),
  ]);
  const widths = columnWidths(rows, columns, terminalWidth);

  const border = (left: string, mid: string, right: string): Line => [
    muted(`${left}${widths.map((w) => "─".repeat(w + 2)).join(mid)}${right}`),
  ];
  const pipe = muted("│");
  const out: Line[] = [border("┌", "┬", "┐")];
  rows.forEach((row, r) => {
    const header = r < table.headerRows;
    const wrapped = row.map((cell, k) => wrapPlain(cell, widths[k]!));
    const height = Math.max(...wrapped.map((w) => w.length));
    for (let line = 0; line < height; line++) {
      const cells = wrapped.map((w, k) => {
        const text = alignText(
          w[line] ?? "",
          widths[k]!,
          table.aligns[k] ?? "left",
        );
        return header ? strong(text) : plain(text);
      });
      out.push([
        pipe,
        plain(" "),
        ...cells.flatMap((cell, k) =>
          k === 0 ? [cell] : [plain(" "), pipe, plain(" "), cell],
        ),
        plain(" "),
        pipe,
      ]);
    }
    if (header && r === table.headerRows - 1) out.push(border("├", "┼", "┤"));
  });
  out.push(border("└", "┴", "┘"));
  return out;
}
