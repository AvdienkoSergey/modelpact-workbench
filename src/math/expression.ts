/**
 * Считает числовые выражения: `9*10^9*(10^-8)^2/0,1^2`, `deg(arctg(0.092))`, `√(16+9)`.
 *
 * Зачем: модель верно составляет формулу и ошибается в счёте — 2026-12-23 она получила
 * 9·10^-7 / 0,01 = 0,09 вместо 9·10^-5 и решила, что задача не имеет ответа. Поэтому формулу
 * пишет модель, а считает её этот код: в инструменте calculate, в сверке равенств ответа
 * (chat/arithmetic.ts) и в решениях слоёв (chat/solution.ts).
 *
 * Как: `readTokens` режет текст на числа, знаки и имена и ничего не выбрасывает — чужое слово
 * остаётся токеном `unknown`. `evaluateTokens` — рекурсивный спуск по этим токенам. Букв-переменных
 * нет: выражение либо считается целиком, либо возвращает причину. Пропущенный знак умножения не
 * угадывается: в `1/2π` непонятно, где кончается знаменатель.
 */

type Operator = "+" | "-" | "*" | "/" | "^";

export type Token = { readonly start: number; readonly end: number } & (
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "operator"; readonly operator: Operator }
  | { readonly kind: "open" | "close" | "degree" }
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "constant"; readonly value: number }
  | { readonly kind: "unknown"; readonly text: string }
);

export type Evaluation =
  | { readonly kind: "value"; readonly value: number }
  | { readonly kind: "invalid"; readonly reason: string };

const DEGREE = Math.PI / 180;

/** Обратные функции дают радианы, как в математике; градусы — `deg(arctg(x))`. */
const FUNCTIONS: Readonly<Record<string, (x: number) => number>> = {
  sqrt: Math.sqrt,
  "√": Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  tg: Math.tan,
  asin: Math.asin,
  arcsin: Math.asin,
  acos: Math.acos,
  arccos: Math.acos,
  atan: Math.atan,
  arctan: Math.atan,
  arctg: Math.atan,
  ln: Math.log,
  lg: Math.log10,
  log10: Math.log10,
  exp: Math.exp,
  abs: Math.abs,
  deg: (x) => x / DEGREE,
  rad: (x) => x * DEGREE,
};

const CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  π: Math.PI,
};

/** Имена функций для описания инструмента и промпта слоя. */
export const FUNCTION_HELP =
  "sqrt, sin, cos, tg, arcsin, arccos, arctg, ln, lg, exp, abs, pi; угол в градусах — 30°, перевод радиан в градусы — deg(…)";

const OPERATORS: Readonly<Record<string, Operator>> = {
  "+": "+",
  "-": "-",
  "−": "-",
  "–": "-",
  "*": "*",
  "·": "*",
  "⋅": "*",
  "×": "*",
  "/": "/",
  "÷": "/",
  "^": "^",
};

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const SUPERSCRIPT_RE = /⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g;

/** `10⁻⁸` → `10^-8`: мелкие цифры — та же степень. */
export const expandSuperscripts = (text: string): string =>
  text.replace(SUPERSCRIPT_RE, (power) => {
    const digits = [...power].map((c) =>
      c === "⁻" ? "-" : String(SUPERSCRIPTS.indexOf(c)),
    );
    return `^${digits.join("")}`;
  });

// Группы цифр через пробел («10 700») — одно число; запятая — десятичная.
const NUMBER_RE =
  /(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d+)(?:[.,]\d+)?(?:[eE][-+]?\d+)?/y;
const NAME_RE = /√|[\p{L}_][\p{L}\p{N}_]*/uy;

const toNumber = (digits: string): number =>
  Number(digits.replace(/[ \u00a0\u202f]/g, "").replace(",", "."));

function matchAt(re: RegExp, text: string, at: number): string | null {
  re.lastIndex = at;
  return re.exec(text)?.[0] ?? null;
}

function readName(name: string, start: number): Token {
  const at = { start, end: start + name.length };
  const key = name.toLowerCase();
  if (Object.hasOwn(FUNCTIONS, key))
    return { ...at, kind: "function", name: key };
  const constant = Object.hasOwn(CONSTANTS, key) ? CONSTANTS[key] : undefined;
  if (constant !== undefined)
    return { ...at, kind: "constant", value: constant };
  return { ...at, kind: "unknown", text: name };
}

function readSign(sign: string, start: number): Token {
  const at = { start, end: start + sign.length };
  const operator = OPERATORS[sign];
  if (operator !== undefined) return { ...at, kind: "operator", operator };
  if (sign === "(") return { ...at, kind: "open" };
  if (sign === ")") return { ...at, kind: "close" };
  if (sign === "°") return { ...at, kind: "degree" };
  return { ...at, kind: "unknown", text: sign };
}

/** Все токены текста по порядку; то, что не математика, — `unknown`. */
export function readTokens(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at += 1;
      continue;
    }
    const token = readToken(text, at);
    tokens.push(token);
    at = token.end;
  }
  return tokens;
}

function readToken(text: string, at: number): Token {
  const digits = matchAt(NUMBER_RE, text, at);
  if (digits !== null)
    return {
      kind: "number",
      value: toNumber(digits),
      start: at,
      end: at + digits.length,
    };
  const name = matchAt(NAME_RE, text, at);
  if (name !== null) return readName(name, at);
  return readSign(String.fromCodePoint(text.codePointAt(at)!), at);
}

/** Выражение не считается; наружу уходит как `invalid`, а не исключением. */
class ExpressionError extends Error {}

/** Рекурсивный спуск; место чтения живёт только внутри одного вычисления. */
class TokenReader {
  readonly #tokens: readonly Token[];
  #at = 0;

  constructor(tokens: readonly Token[]) {
    this.#tokens = tokens;
  }

  readAll(): number {
    const value = this.#readSum();
    if (this.#at < this.#tokens.length)
      throw new ExpressionError(this.#describeUnexpected());
    return value;
  }

  #describeUnexpected(): string {
    const token = this.#tokens[this.#at];
    if (token === undefined) return "выражение оборвано";
    if (token.kind === "unknown")
      return `«${token.text}» — не число и не функция; подставь числа`;
    return "пропущен знак действия или лишняя скобка";
  }

  #takeOperator(...wanted: readonly Operator[]): Operator | null {
    const token = this.#tokens[this.#at];
    if (token?.kind !== "operator" || !wanted.includes(token.operator))
      return null;
    this.#at += 1;
    return token.operator;
  }

  #readSum(): number {
    let value = this.#readProduct();
    for (;;) {
      const operator = this.#takeOperator("+", "-");
      if (operator === null) return value;
      const next = this.#readProduct();
      value = operator === "+" ? value + next : value - next;
    }
  }

  #readProduct(): number {
    let value = this.#readSigned();
    for (;;) {
      const operator = this.#takeOperator("*", "/");
      if (operator === null) return value;
      const next = this.#readSigned();
      value = operator === "*" ? value * next : value / next;
    }
  }

  /** Знак слабее степени: −2^2 = −4. */
  #readSigned(): number {
    const sign = this.#takeOperator("+", "-");
    if (sign === null) return this.#readPower();
    const value = this.#readSigned();
    return sign === "-" ? -value : value;
  }

  #readPower(): number {
    const base = this.#readOperand();
    const isPower = this.#takeOperator("^") !== null;
    // Показатель читается со знаком и сам может быть степенью: 10^-8, 2^3^2.
    return isPower ? base ** this.#readSigned() : base;
  }

  #readOperand(): number {
    const value = this.#readAtom();
    if (this.#tokens[this.#at]?.kind !== "degree") return value;
    this.#at += 1;
    return value * DEGREE;
  }

  #readAtom(): number {
    const token = this.#tokens[this.#at];
    if (token === undefined)
      throw new ExpressionError(this.#describeUnexpected());
    if (token.kind === "number" || token.kind === "constant") {
      this.#at += 1;
      return token.value;
    }
    if (token.kind === "open") return this.#readGroup();
    if (token.kind === "function") {
      this.#at += 1;
      return this.#readCall(token.name);
    }
    throw new ExpressionError(this.#describeUnexpected());
  }

  #readGroup(): number {
    this.#at += 1;
    const value = this.#readSum();
    if (this.#tokens[this.#at]?.kind !== "close")
      throw new ExpressionError("скобка не закрыта");
    this.#at += 1;
    return value;
  }

  /** Аргумент — только в скобках: в `sin 30 · 2` непонятно, где он кончается. */
  #readCall(name: string): number {
    if (this.#tokens[this.#at]?.kind !== "open")
      throw new ExpressionError(`аргумент ${name} нужен в скобках`);
    return FUNCTIONS[name]!(this.#readGroup());
  }
}

export function evaluateTokens(tokens: readonly Token[]): Evaluation {
  try {
    const value = new TokenReader(tokens).readAll();
    return Number.isFinite(value)
      ? { kind: "value", value }
      : {
          kind: "invalid",
          reason:
            "результат не число: деление на ноль, корень из отрицательного или арксинус числа больше 1",
        };
  } catch (error) {
    if (error instanceof ExpressionError)
      return { kind: "invalid", reason: error.message };
    throw error;
  }
}

export const evaluateExpression = (text: string): Evaluation =>
  evaluateTokens(readTokens(expandSuperscripts(text)));

const SIGNIFICANT_DIGITS = 4;

/** Число для человека и модели: 0.0981, 47, а очень малое и большое — 9·10^-5. */
export function formatNumber(value: number): string {
  const size = Math.abs(value);
  const isPlain = value === 0 || (size >= 1e-3 && size < 1e6);
  if (isPlain) {
    // У целых и больших чисел четыре знака съели бы цифры: 12345.6 → 12345.6, а не 12350.
    const digits = Math.max(
      SIGNIFICANT_DIGITS,
      Math.ceil(Math.log10(size)) + 1,
    );
    return String(Number(value.toPrecision(value === 0 ? 1 : digits)));
  }
  const [mantissa, exponent] = value
    .toExponential(SIGNIFICANT_DIGITS - 1)
    .split("e");
  return `${Number(mantissa)}·10^${Number(exponent)}`;
}
