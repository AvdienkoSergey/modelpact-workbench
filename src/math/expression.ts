/**
 * Считает числовые выражения: `9*10^9*(10^-8)^2/0,1^2`, `deg(arctg(0.092))`, `√(16+9)`.
 *
 * Зачем: модель верно составляет формулу и ошибается в счёте — 2026-12-23 она получила
 * 9·10^-7 / 0,01 = 0,09 вместо 9·10^-5 и решила, что задача не имеет ответа. Поэтому формулу
 * пишет модель, а считает её этот код: в инструменте calculate, в сверке равенств ответа
 * (chat/arithmetic.ts) и в решениях слоёв (chat/solution.ts).
 *
 * Как: `readTokens` режет текст на числа, знаки и имена и ничего не выбрасывает — чужое слово
 * остаётся токеном `unknown`. `evaluateTokens` — рекурсивный спуск по этим токенам. Буква считается,
 * только если вызывающий дал её значение (`Scope`); иначе выражение возвращает причину. Пропущенный
 * знак умножения не угадывается: в `1/2π` непонятно, где кончается знаменатель.
 *
 * Запись, у которой два чтения, не угадывается тоже: `6*10^3 / 2*10^2` — это 30, если `2*10^2` одно
 * число, и 300000, если считать по порядку. Исход `ambiguous` отдаёт оба чтения, а что с ними делать,
 * решает вызывающий: инструмент просит скобки, сверка готового текста принимает любое.
 *
 * Вместе с числом считается степень угла: arctg(x) — радианы, arctg(x)·180/π — уже нет. По ней
 * math/formula.ts переводит результат в градусы, и радианы не выходят с подписью «°».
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

/** Сколько раз в величину входит радиан: у угла 1, у 180/π −1; null — угол сложен с простым числом. */
export type AnglePower = number | null;

export interface Operand {
  readonly value: number;
  readonly angle: AnglePower;
}

/** Значения букв выражения; углы — в радианах. */
export type Scope = ReadonlyMap<string, Operand>;

const EMPTY_SCOPE: Scope = new Map();

export type Evaluation =
  | ({ readonly kind: "value" } & Operand)
  /** Без скобок непонятно, где кончается знаменатель. */
  | {
      readonly kind: "ambiguous";
      readonly readings: readonly [Operand, Operand];
    }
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

/** Эти функции возвращают угол в радианах. */
const ANGLE_FUNCTIONS: ReadonlySet<string> = new Set([
  "asin",
  "arcsin",
  "acos",
  "arccos",
  "atan",
  "arctan",
  "arctg",
  "rad",
]);

const isNearly = (value: number, target: number, margin: number): boolean =>
  Math.abs(value - target) < margin;

/** π и 180/π пишут и числом: 3,14 и 57,3 — та же часть перевода радиан в градусы. */
function readLiteralAngle(value: number): AnglePower {
  if (isNearly(value, Math.PI, 0.002)) return 1;
  if (isNearly(value, 1 / DEGREE, 0.05)) return -1;
  return 0;
}

const addAngles = (a: AnglePower, b: AnglePower): AnglePower =>
  a === null || b === null ? null : a + b;

const subtractAngles = (a: AnglePower, b: AnglePower): AnglePower =>
  a === null || b === null ? null : a - b;

const readCallAngle = (name: string, argument: Operand): AnglePower => {
  if (name === "abs") return argument.angle;
  return ANGLE_FUNCTIONS.has(name) ? 1 : 0;
};

/** Имена функций для описания инструмента и промпта слоя. */
export const FUNCTION_HELP =
  "sqrt, sin, cos, tg, arcsin, arccos, arctg, ln, lg, exp, abs, pi; угол в градусах — 30°, перевод радиан в градусы — deg(…); знаменатель из нескольких множителей — в скобках: a/(b*10^3)";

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

/** Как читать знаменатель `/ 2*10^2`: по порядку действий или как одно число 200. */
type DivisorReading = "by-order" | "whole-number";

/** `число * 10 ^ целое` начиная с `at`: стандартный вид числа. */
function readScientific(
  tokens: readonly Token[],
  at: number,
): { readonly value: number; readonly end: number } | null {
  const [mantissa, times, ten, power, ...rest] = tokens.slice(at, at + 6);
  const isScientific =
    mantissa?.kind === "number" &&
    times?.kind === "operator" &&
    times.operator === "*" &&
    ten?.kind === "number" &&
    ten.value === 10 &&
    power?.kind === "operator" &&
    power.operator === "^";
  if (!isScientific) return null;

  const [first, second] = rest;
  const isNegative = first?.kind === "operator" && first.operator === "-";
  const exponent = isNegative ? second : first;
  if (exponent?.kind !== "number") return null;
  const value = mantissa.value * 10 ** (exponent.value * (isNegative ? -1 : 1));
  return { value, end: at + (isNegative ? 6 : 5) };
}

/** Рекурсивный спуск; место чтения живёт только внутри одного вычисления. */
class TokenReader {
  readonly #tokens: readonly Token[];
  readonly #scope: Scope;
  readonly #divisorReading: DivisorReading;
  #at = 0;

  constructor(
    tokens: readonly Token[],
    scope: Scope,
    divisorReading: DivisorReading,
  ) {
    this.#tokens = tokens;
    this.#scope = scope;
    this.#divisorReading = divisorReading;
  }

  readAll(): Operand {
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

  #readSum(): Operand {
    let sum = this.#readProduct();
    for (;;) {
      const operator = this.#takeOperator("+", "-");
      if (operator === null) return sum;
      const next = this.#readProduct();
      const value =
        operator === "+" ? sum.value + next.value : sum.value - next.value;
      sum = { value, angle: sum.angle === next.angle ? sum.angle : null };
    }
  }

  #readProduct(): Operand {
    let product = this.#readSigned();
    for (;;) {
      const operator = this.#takeOperator("*", "/");
      if (operator === null) return product;
      const next = operator === "/" ? this.#readDivisor() : this.#readSigned();
      product =
        operator === "*"
          ? {
              value: product.value * next.value,
              angle: addAngles(product.angle, next.angle),
            }
          : {
              value: product.value / next.value,
              angle: subtractAngles(product.angle, next.angle),
            };
    }
  }

  #readDivisor(): Operand {
    const number =
      this.#divisorReading === "whole-number"
        ? readScientific(this.#tokens, this.#at)
        : null;
    if (number === null) return this.#readSigned();
    this.#at = number.end;
    return { value: number.value, angle: 0 };
  }

  /** Знак слабее степени: −2^2 = −4. */
  #readSigned(): Operand {
    const sign = this.#takeOperator("+", "-");
    if (sign === null) return this.#readPower();
    const operand = this.#readSigned();
    return sign === "-" ? { ...operand, value: -operand.value } : operand;
  }

  #readPower(): Operand {
    const base = this.#readOperand();
    const isPower = this.#takeOperator("^") !== null;
    if (!isPower) return base;
    // Показатель читается со знаком и сам может быть степенью: 10^-8, 2^3^2.
    const exponent = this.#readSigned().value;
    const angle = base.angle === null ? null : base.angle * exponent;
    return { value: base.value ** exponent, angle };
  }

  #readOperand(): Operand {
    const operand = this.#readAtom();
    if (this.#tokens[this.#at]?.kind !== "degree") return operand;
    this.#at += 1;
    return { value: operand.value * DEGREE, angle: 1 };
  }

  #readAtom(): Operand {
    const token = this.#tokens[this.#at];
    if (token === undefined)
      throw new ExpressionError(this.#describeUnexpected());
    if (token.kind === "open") return this.#readGroup();
    if (token.kind === "function") {
      this.#at += 1;
      return this.#readCall(token.name);
    }
    const operand = this.#findOperand(token);
    if (operand === undefined)
      throw new ExpressionError(this.#describeUnexpected());
    this.#at += 1;
    return operand;
  }

  /** Число, π или буква с известным значением. */
  #findOperand(token: Token): Operand | undefined {
    if (token.kind === "number")
      return { value: token.value, angle: readLiteralAngle(token.value) };
    if (token.kind === "constant") return { value: token.value, angle: 1 };
    return token.kind === "unknown" ? this.#scope.get(token.text) : undefined;
  }

  #readGroup(): Operand {
    this.#at += 1;
    const operand = this.#readSum();
    if (this.#tokens[this.#at]?.kind !== "close")
      throw new ExpressionError("скобка не закрыта");
    this.#at += 1;
    return operand;
  }

  /** Аргумент — только в скобках: в `sin 30 · 2` непонятно, где он кончается. */
  #readCall(name: string): Operand {
    if (this.#tokens[this.#at]?.kind !== "open")
      throw new ExpressionError(`аргумент ${name} нужен в скобках`);
    const argument = this.#readGroup();
    const value = FUNCTIONS[name]!(argument.value);
    return { value, angle: readCallAngle(name, argument) };
  }
}

type Counted = Exclude<Evaluation, { readonly kind: "ambiguous" }>;

function evaluateAs(
  divisorReading: DivisorReading,
  tokens: readonly Token[],
  scope: Scope,
): Counted {
  try {
    const operand = new TokenReader(tokens, scope, divisorReading).readAll();
    return Number.isFinite(operand.value)
      ? { kind: "value", ...operand }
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

const hasScientificDivisor = (tokens: readonly Token[]): boolean =>
  tokens.some(
    (t, i) =>
      t.kind === "operator" &&
      t.operator === "/" &&
      readScientific(tokens, i + 1) !== null,
  );

export function evaluateTokens(
  tokens: readonly Token[],
  scope: Scope = EMPTY_SCOPE,
): Evaluation {
  const byOrder = evaluateAs("by-order", tokens, scope);
  if (!hasScientificDivisor(tokens)) return byOrder;
  const whole = evaluateAs("whole-number", tokens, scope);
  // Не считается одно из чтений — значит, имелось в виду другое.
  if (byOrder.kind === "invalid") return whole;
  if (whole.kind === "invalid") return byOrder;
  return { kind: "ambiguous", readings: [byOrder, whole] };
}

/** Токены отдельного выражения: степени в нём пишут и мелкими цифрами. */
export const readExpression = (text: string): Token[] =>
  readTokens(expandSuperscripts(text));

export const evaluateExpression = (
  text: string,
  scope: Scope = EMPTY_SCOPE,
): Evaluation => evaluateTokens(readExpression(text), scope);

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
