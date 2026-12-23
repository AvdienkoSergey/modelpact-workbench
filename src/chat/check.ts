/**
 * Проверяет ответ модели кодом, без модели (слой 1).
 *
 * Зачем: локальная модель часто ошибается, когда считает в уме, а иногда выдумывает числа. Поэтому
 * вся математика идёт через калькуляторы, и у каждого числа с единицей в ответе должен быть
 * источник из этого хода: вопрос, результат калькулятора, фрагмент библиотеки, вложение или прошлое
 * сообщение человека. Число без источника посчитано в уме или выдумано — тогда wb просит модель
 * пересчитать его инструментом. Ещё модуль сверяет ссылки «[N, стр. M]» с фрагментами библиотеки.
 *
 * Как: предметных правил здесь нет. Ошибки по смыслу ищет проверка моделью (слой 2, review.ts).
 * Счёт в равенствах ответа сверяется в любой теме (arithmetic.ts).
 * Единицы, параметры калькуляторов, величины-определения и числа, которые все знают, даёт
 * предмет (QuantityRules; для электроники — packages/electronics/units.ts). Без них источник
 * у чисел не ищется.
 */

import { describeArithmeticError, findArithmeticErrors } from "./arithmetic.js";

/** Род величины: «V», «Ω», «%»… Набор задаёт предмет. */
export type Dim = string;

export interface Quantity {
  readonly value: number;
  readonly dim: Dim;
  readonly raw: string;
  readonly index: number;
}

export interface ToolRun {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly result: string;
}

export interface Fragment {
  /** Номер, под которым модель видит фрагмент: [1], [2]… */
  readonly n: number;
  readonly cite: string;
  /** Файл библиотеки, откуда фрагмент. */
  readonly path: string;
  readonly page: number | null;
  readonly text: string;
}

export interface TurnFacts {
  readonly question: string;
  readonly tools: readonly ToolRun[];
  readonly fragments: readonly Fragment[];
  /** Тексты вложений и фрагментов, отправленных через /use. */
  readonly attachments: readonly string[];
  /** Прошлые сообщения чата: число оттуда не выдумано («резистор от 9-вольтовой схемы, 330 Ом»). */
  readonly context: readonly string[];
  /** Правила хода, которые модель получила с вопросом: их числа (12 мА на вывод ESP32) — источник. */
  readonly rules: readonly string[];
  readonly answer: string;
}

/**
 * Одно замечание слоя 1. `unsourced` и `misquoted` несут число так, как оно написано в ответе (`raw`):
 * /review просит модель пересчитать именно эти числа.
 */
export type Finding =
  | {
      readonly kind: "link";
      readonly level: "danger" | "error";
      readonly text: string;
    }
  | {
      readonly kind: "unsourced" | "misquoted";
      readonly level: "danger" | "error";
      readonly text: string;
      readonly raw: string;
    }
  /** Равенство чисел в ответе не сходится (chat/arithmetic.ts). */
  | {
      readonly kind: "arithmetic";
      readonly level: "error";
      readonly text: string;
    };

/** Замечание о числе без источника: посчитано в уме, выдумано или его нет в цитируемой книге. */
export type NumberFinding = Extract<Finding, { readonly raw: string }>;

export const isNumberFinding = (f: Finding): f is NumberFinding =>
  f.kind === "unsourced" || f.kind === "misquoted";

/** Написание единицы в тексте → род и множитель до СИ: ["кОм", "Ω", 1e3]. */
export type UnitSpelling = readonly [
  spelling: string,
  dim: Dim,
  factor: number,
];

/** Как предмет пишет числа с единицами и какие из них не требуют источника. */
export interface QuantityRules {
  /** Написания единиц: длинные раньше коротких, иначе «Вт» прочитается как «В». */
  readonly units: readonly UnitSpelling[];
  /** Единица параметра калькулятора по его имени (supply_V, current_mA) и остальным аргументам. */
  readonly argUnit: (
    key: string,
    args: Readonly<Record<string, unknown>>,
  ) => readonly [Dim, number] | undefined;
  /** Величины-определения из чисел хода (τ = R × C): это определение, а не расчёт, где модель ошибается. */
  readonly definitions: (own: readonly Measure[]) => readonly Measure[];
  /** Числа, которые все знают: им не нужен источник. */
  readonly known: readonly KnownQuantity[];
  /** Роды, которые не складывают в простой математике (проценты). */
  readonly unsummable: readonly Dim[];
}

/** Величина без места в тексте: из калькулятора, из списка известных, из определения. */
export type Measure = Pick<Quantity, "value" | "dim">;

/** Предмет без единиц: числа в ответе не проверяются, ссылки на страницы — проверяются. */
export const NO_QUANTITIES: QuantityRules = {
  units: [],
  argUnit: () => undefined,
  definitions: () => [],
  known: [],
  unsummable: [],
};

interface CompiledUnits {
  readonly pattern: RegExp | null;
  readonly bySpelling: ReadonlyMap<string, readonly [Dim, number]>;
}

const compiled = new WeakMap<readonly UnitSpelling[], CompiledUnits>();

/** Группы цифр через пробел («10 700 Ом») — одно число; иначе прочитали бы «700 Ом». */
const DIGITS = String.raw`\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
/** «9·10^-5», «10^-8»; на месте `\cdot` после hideCodeAndLatex остаются пробелы. */
const POWER_OF_TEN = String.raw`(?:(${DIGITS}) {0,8}[·⋅×*]? {0,8})?10 {0,2}\^ {0,2}([-−–+]?\d+)`;

/** Регулярка чисел с единицами предмета; собирается один раз на набор единиц. */
function compileUnits(units: readonly UnitSpelling[]): CompiledUnits {
  const cached = compiled.get(units);
  if (cached !== undefined) return cached;
  const bySpelling = new Map(
    units.map(([spelling, dim, factor]) => [spelling, [dim, factor] as const]),
  );
  const alternatives = units
    .map(([u]) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  // Степень десяти — часть числа: из «9·10^-5 А» иначе вышло бы «5 А».
  const pattern =
    units.length === 0
      ? null
      : new RegExp(
          `(?<![\\p{L}\\d.,]|\\^ {0,2}[-−–+]?)(?:${POWER_OF_TEN}|(${DIGITS}))[ \\u00a0]{0,4}(${alternatives})(?![\\p{L}\\d])`,
          "gu",
        );
  const result = { pattern, bySpelling };
  compiled.set(units, result);
  return result;
}

const blank = (text: string): string => " ".repeat(text.length);

/** Код не проверяем. Команды LaTeX (\\mathbf50 мА, \\frac) прячут число за буквой — заменяем их пробелами той же длины, чтобы позиции не сдвинулись. */
const hideCodeAndLatex = (text: string): string =>
  text.replace(/```[\s\S]*?```/g, blank).replace(/\\[a-zA-Z]+|[{}$]/g, blank);

const toNumber = (digits: string): number =>
  Number(digits.replace(/[ \u00a0\u202f]/g, "").replace(",", "."));

function toQuantity(
  match: RegExpMatchArray & { index: number },
  units: CompiledUnits,
): Quantity {
  const [, mantissa, exponent, digits, unitText] = match;
  const [dim, factor] = units.bySpelling.get(unitText!)!;
  const base = toNumber(mantissa ?? digits ?? "1");
  const power = Number((exponent ?? "0").replace(/[−–]/, "-"));
  const raw =
    exponent === undefined
      ? match[0].replace(/[ \u00a0]+(?=\D*$)/, " ")
      : `${mantissa === undefined ? "" : `${mantissa}·`}10^${power} ${unitText!}`;
  return { value: base * 10 ** power * factor, dim, raw, index: match.index };
}

/** Все числа с единицами предмета в тексте, в единицах СИ. Блоки кода пропускаются. */
export function quantities(text: string, rules: QuantityRules): Quantity[] {
  const units = compileUnits(rules.units);
  if (units.pattern === null) return [];
  const plain = hideCodeAndLatex(text);
  return [...plain.matchAll(units.pattern)].map((match) =>
    toQuantity(match, units),
  );
}

/** Параметры калькулятора с единицей (по правилам предмета) и числа в строковых параметрах. */
function argQuantities(
  args: Record<string, unknown>,
  rules: QuantityRules,
): Quantity[] {
  const out: Quantity[] = [];
  for (const [key, raw] of Object.entries(args)) {
    const unit = rules.argUnit(key, args);
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (typeof value === "number" && unit !== undefined)
        out.push({
          value: value * unit[1],
          dim: unit[0],
          raw: `${key}=${value}`,
          index: 0,
        });
      else if (typeof value === "string") out.push(...quantities(value, rules));
    }
  }
  return out;
}

const isClose = (a: number, b: number, tolerance = 0.02): boolean =>
  a === b || (b !== 0 && Math.abs(a - b) <= Math.abs(b) * tolerance);

/** Есть ли то же число того же рода в `values` (в пределах 2%). */
const matchesAny = (q: Quantity, values: readonly Measure[]): boolean =>
  values.some((v) => v.dim === q.dim && isClose(q.value, v.value));

/** Число без источника, которое предмет всё же разрешает (для электроники — 3.3 В логики и т. п.). */
export interface KnownQuantity {
  readonly value: number;
  readonly dim: Dim;
}

interface Source {
  readonly label: string;
  readonly text: string;
  readonly values: readonly Quantity[];
}

type FragmentSource = Source & { readonly fragment: Fragment };

interface Sources {
  readonly question: Source;
  readonly tools: readonly Source[];
  readonly fragments: readonly FragmentSource[];
  readonly extra: readonly Source[];
}

function collectSources(facts: TurnFacts, rules: QuantityRules): Sources {
  const read = (text: string): Quantity[] => quantities(text, rules);
  return {
    question: {
      label: "вопрос",
      text: facts.question,
      values: read(facts.question),
    },
    tools: facts.tools.map((t) => ({
      label: `калькулятор ${t.name}`,
      text: t.result,
      values: [...argQuantities(t.args, rules), ...read(t.result)],
    })),
    fragments: facts.fragments.map((f) => ({
      label: `[${f.n}] ${f.cite}`,
      text: f.text,
      values: read(f.text),
      fragment: f,
    })),
    extra: [
      ...facts.attachments.map((text, i) => ({
        label: `вложение ${i + 1}`,
        text,
        values: read(text),
      })),
      ...facts.rules.map((text) => ({
        label: "правило хода",
        text,
        values: read(text),
      })),
      ...facts.context.map((text, i, all) => ({
        label: `разговор, ${all.length - i} сообщ. назад`,
        text,
        values: read(text),
      })),
    ],
  };
}

/** Порядок важен: подсказка «похожее» берётся из первого подходящего источника. */
const listAllSources = (sources: Sources): Source[] => [
  ...sources.tools,
  ...sources.fragments,
  sources.question,
  ...sources.extra,
];

/** Числа хода: вопрос и расчёты. */
const listComputed = (sources: Sources): Quantity[] => [
  ...sources.tools.flatMap((t) => t.values),
  ...sources.question.values,
];

/**
 * Простая математика без калькулятора: сумма или разность двух чисел одного рода из вопроса и
 * расчёта (9 − 3.3 = 5.7 В). Всё остальное — только калькулятором: именно в счёте в уме
 * локальная модель и ошибается. Определения (τ = R × C) даёт предмет: QuantityRules.definitions.
 */
function addTrivialSums(
  own: readonly Quantity[],
  unsummable: readonly Dim[],
): Quantity[] {
  const out: Quantity[] = [];
  for (const a of own)
    for (const b of own)
      if (a !== b && a.dim === b.dim && !unsummable.includes(a.dim)) {
        if (a.value > b.value) out.push(derived(a.value - b.value, a.dim));
        out.push(derived(a.value + b.value, a.dim));
      }
  return out;
}

/** Число, вычисленное из собственных чисел хода: у него нет текста и места в ответе. */
const derived = (value: number, dim: Dim): Quantity => ({
  value,
  dim,
  raw: "",
  index: 0,
});

/** Сделано `derived`: текста нет, поэтому его нельзя показать как «похожее». */
const isDerived = (q: Quantity): boolean => q.index === 0 && q.raw === "";

/** Отличается в 10ⁿ раз (n ≠ 0): потерян или лишний ноль. */
function isTenfold(a: number, b: number): boolean {
  const ratio = Math.log10(a / b);
  const power = Math.round(ratio);
  return Math.abs(ratio - power) < 0.01 && power !== 0;
}

const isLookalike = (q: Quantity, s: Quantity): boolean =>
  s.dim === q.dim &&
  s.value !== 0 &&
  q.value !== 0 &&
  !isDerived(s) &&
  (isTenfold(q.value, s.value) || isClose(q.value, s.value, 0.15));

/** Похожее число в источниках: того же рода, отличается в 10ⁿ раз (потерянный ноль) или на 15%. */
function findLookalike(q: Quantity, sources: readonly Source[]): string | null {
  for (const source of sources) {
    const similar = source.values.find((s) => isLookalike(q, s));
    if (similar === undefined) continue;
    const at = source.text.indexOf(similar.raw);
    const snippet =
      at < 0
        ? similar.raw
        : source.text
            .slice(Math.max(0, at - 40), at + similar.raw.length + 10)
            .replace(/\s+/g, " ")
            .trim();
    return `похожее — ${source.label}: «…${snippet}…»`;
  }
  return null;
}

const withHint = (text: string, hint: string | null): string =>
  hint === null ? text : `${text}; ${hint}`;

interface Sentence {
  readonly text: string;
  readonly start: number;
}

/** Предложения ответа с их позициями (точка в 1.43 и в «стр.», «рис.» предложение не заканчивает). */
function splitSentences(text: string): Sentence[] {
  const re = /[^\n]*?(?:(?<!стр|рис|табл|см)\.(?!\d)|[!?]|\n|$)/gu;
  return [...text.matchAll(re)]
    .filter((m) => m[0].trim() !== "")
    .map((m) => ({ text: m[0], start: m.index }));
}

/** Предложение ссылается на книгу: ссылка [N], «стр.», «книг…», «автор», «в тексте». */
const BOOKISH = /\[\d+(?:,\s*стр\.?\s*\d+)?\]|стр\.\s*\d+|книг|автор|в тексте/i;

interface Citation {
  /** Фрагменты, на которые ссылается предложение. */
  readonly cited: readonly FragmentSource[];
  /** Ссылки на фрагмент или страницу, которых модель не получала. */
  readonly findings: readonly Finding[];
}

/** Что цитирует предложение: фрагмент из [N, стр. M], иначе фрагменты со «стр. M», иначе все. */
function findCitation(
  text: string,
  fragments: readonly FragmentSource[],
): Citation {
  const refs = [...text.matchAll(/\[(\d+)(?:,\s*стр\.?\s*(\d+))?\]/g)];
  const pages = [...text.matchAll(/стр\.\s*(\d+)/g)].map((m) => Number(m[1]));
  const findings: Finding[] = [];
  let cited = fragments;

  for (const ref of refs) {
    const n = Number(ref[1]);
    const page = ref[2];
    const fragment = fragments.find((f) => f.fragment.n === n);
    if (fragment === undefined) {
      // [5] без фрагмента №5 — скорее число из книги, а не ссылка; со «стр.» — точно ссылка.
      if (page !== undefined)
        findings.push({
          kind: "link",
          level: "error",
          text: `ссылка [${n}, стр. ${page}]: фрагмента [${n}] к этому вопросу не было`,
        });
      continue;
    }
    cited = [fragment];
    const wrongPage =
      page !== undefined &&
      fragment.fragment.page !== null &&
      fragment.fragment.page !== Number(page);
    if (wrongPage)
      findings.push({
        kind: "link",
        level: "error",
        text: `ссылка [${n}, стр. ${page}]: фрагмент [${n}] — со стр. ${fragment.fragment.page}`,
      });
  }

  if (refs.length === 0 && pages.length > 0) {
    const onPage = fragments.filter(
      (f) => f.fragment.page !== null && pages.includes(f.fragment.page),
    );
    if (onPage.length > 0) cited = onPage;
    else if (fragments.length > 0)
      findings.push({
        kind: "link",
        level: "error",
        text: `стр. ${pages.join(", ")}: такой страницы среди фрагментов библиотеки к этому вопросу нет`,
      });
  }
  return { cited, findings };
}

/** Ссылки на книгу: страница должна быть среди фрагментов, которые получила модель, а числа — во фрагменте. */
function checkCitations(
  answerText: string,
  answer: readonly Quantity[],
  sources: Sources,
): { findings: Finding[]; reported: Set<number> } {
  const computed = listComputed(sources);
  const allSources = listAllSources(sources);
  const findings: Finding[] = [];
  const reported = new Set<number>();
  const bookish = splitSentences(answerText).filter((s) =>
    BOOKISH.test(s.text),
  );

  for (const sentence of bookish) {
    const { cited, findings: refFindings } = findCitation(
      sentence.text,
      sources.fragments,
    );
    const end = sentence.start + sentence.text.length;
    const inSentence = answer.filter(
      (q) => q.index >= sentence.start && q.index < end,
    );
    // Число из расчёта рядом со ссылкой — не цитата («по расчёту 350 Ом, а в книге советуют…»).
    const misquoted = inSentence.filter(
      (q) =>
        !cited.some((f) => matchesAny(q, f.values)) && !matchesAny(q, computed),
    );
    const where =
      cited.length === 1
        ? `во фрагменте ${cited[0]!.label}`
        : "во фрагментах библиотеки";
    const misquoteFindings = misquoted.map((q): Finding => ({
      kind: "misquoted",
      level: "error",
      raw: q.raw,
      text: withHint(
        `${q.raw} приписано книге, но ${where} такого числа нет`,
        findLookalike(q, allSources),
      ),
    }));
    findings.push(...refFindings, ...misquoteFindings);
    for (const q of misquoted) reported.add(q.index);
  }
  return { findings, reported };
}

/**
 * Числа ответа, которые подтвердил фрагмент книги: число есть во фрагменте, на который ссылается
 * предложение, и его нет среди расчётов. Код видит только совпадение числа, а не то, что фрагмент
 * говорит о том же (0,22–1,0 мкФ у стабилизатора — не номинал развязывающего конденсатора).
 * Эти утверждения потом сверяет модель (chat/book-claims.ts).
 */
export interface BookBackedClaim {
  /** Предложение ответа без ссылок [N]: что именно утверждается. */
  readonly sentence: string;
  /**
   * Вопрос человека: предмет утверждения. Предложение одно его часто не несёт («номинал для таких
   * целей — 0,22–1,0 мкФ»), и без вопроса число про стабилизатор сходится с текстом о стабилизаторе.
   */
  readonly question: string;
  /** Числа предложения, найденные во фрагменте, как написаны в ответе. */
  readonly raws: readonly string[];
  readonly fragment: Fragment;
}

/** Предложение без ссылок [N] и [N, стр. M]: модель проверяет утверждение, а не ссылку. */
const dropFragmentRefs = (text: string): string =>
  text
    .replace(/\s*\[\d+(?:,\s*стр\.?\s*\d+)?\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Утверждения одного предложения: по одному на фрагмент, где нашлись его числа. */
function findSentenceClaims(
  sentence: Sentence,
  question: string,
  answer: readonly Quantity[],
  sources: Sources,
): BookBackedClaim[] {
  const { cited } = findCitation(sentence.text, sources.fragments);
  const computed = listComputed(sources);
  const end = sentence.start + sentence.text.length;
  const inSentence = answer.filter(
    (q) => q.index >= sentence.start && q.index < end,
  );
  const fromBook = inSentence.filter((q) => !matchesAny(q, computed));
  const claims = cited.map((source) => ({
    sentence: dropFragmentRefs(sentence.text),
    question,
    raws: fromBook
      .filter((q) => matchesAny(q, source.values))
      .map((q) => q.raw),
    fragment: source.fragment,
  }));
  return claims.filter((claim) => claim.raws.length > 0);
}

export function findBookBackedClaims(
  facts: TurnFacts,
  rules: QuantityRules = NO_QUANTITIES,
): BookBackedClaim[] {
  const sources = collectSources(facts, rules);
  const answer = quantities(facts.answer, rules);
  const bookish = splitSentences(facts.answer).filter((s) =>
    BOOKISH.test(s.text),
  );
  return bookish.flatMap((sentence) =>
    findSentenceClaims(sentence, facts.question, answer, sources),
  );
}

/** Числа во встречных вопросах ответа («а если заменить на 100 кОм?») — предложения, а не утверждения. */
function insideQuestions(answerText: string): (q: Quantity) => boolean {
  const questions = splitSentences(answerText).filter((s) =>
    s.text.trim().endsWith("?"),
  );
  return (q) =>
    questions.some(
      (s) => q.index >= s.start && q.index < s.start + s.text.length,
    );
}

/** Числа ниоткуда: их нет в источниках хода и среди известных чисел предмета. */
function checkUnsourced(
  answer: readonly Quantity[],
  reported: ReadonlySet<number>,
  sources: Sources,
  rules: QuantityRules,
): Finding[] {
  const own = [
    ...sources.question.values,
    ...sources.tools.flatMap((t) => t.values),
    ...sources.extra.flatMap((e) => e.values),
  ];
  const book = sources.fragments.flatMap((f) => f.values);
  const allowed: Measure[] = [
    ...own,
    ...addTrivialSums(own, rules.unsummable),
    ...rules.definitions(own),
    ...book,
    ...rules.known,
  ];
  const allSources = listAllSources(sources);
  const unsourced = answer.filter(
    (q) => !reported.has(q.index) && !matchesAny(q, allowed),
  );
  return unsourced.map((q): Finding => ({
    kind: "unsourced",
    level: "error",
    raw: q.raw,
    text: withHint(
      `${q.raw} — нет ни в расчёте, ни в вопросе, ни в библиотеке`,
      findLookalike(q, allSources),
    ),
  }));
}

/** Равенства ответа, которые не сходятся: им не нужны ни единицы предмета, ни источник. */
const checkArithmetic = (facts: TurnFacts): Finding[] =>
  findArithmeticErrors(facts.answer, facts.question).map((error) => ({
    kind: "arithmetic",
    level: "error",
    text: `ошибка в счёте: ${describeArithmeticError(error)}`,
  }));

/** Одно и то же число дважды в ответе даёт одно замечание. */
const dropRepeated = (findings: readonly Finding[]): Finding[] =>
  findings.filter((f, i) => findings.findIndex((g) => g.text === f.text) === i);

/** Слой 1: числа против источников, ссылки на страницы, счёт в равенствах. */
export function checkAnswer(
  facts: TurnFacts,
  rules: QuantityRules = NO_QUANTITIES,
): Finding[] {
  const sources = collectSources(facts, rules);
  const answer = quantities(facts.answer, rules);
  const citations = checkCitations(facts.answer, answer, sources);
  const isOffer = insideQuestions(facts.answer);
  const unsourced = checkUnsourced(
    answer.filter((q) => !isOffer(q)),
    citations.reported,
    sources,
    rules,
  );
  const arithmetic = checkArithmetic(facts);
  return dropRepeated([...citations.findings, ...unsourced, ...arithmetic]);
}

/**
 * Пометка под ответом: какие числа модель написала из общих знаний — их нет ни в расчёте, ни в
 * книге, ни в правилах хода. Ничего не исправляет, но в конспекте видно, чему верить без проверки.
 * null — таких чисел нет.
 */
export function buildUnsourcedNote(
  findings: readonly Finding[],
): string | null {
  const unsourced = findings.flatMap((f) =>
    f.kind === "unsourced" ? [f.raw] : [],
  );
  const unique = [...new Set(unsourced)];
  if (unique.length === 0) return null;
  return `Без источника, из общих знаний модели: ${unique.join(", ")}`;
}

/** Лучше ли пересчитанный ответ, чем первый: оставить его или причина вернуть первый. */
export type RecomputeVerdict =
  | { readonly kind: "keep" }
  | { readonly kind: "no-calculator" }
  | {
      readonly kind: "not-better";
      readonly before: number;
      readonly after: number;
    }
  /** В исправленном решении нет ответа, который получили слои (chat/solution.ts). */
  | { readonly kind: "answer-missing"; readonly expected: string }
  /** Итог в исправленном решении верный, а формула — всё ещё нет. */
  | { readonly kind: "formula-wrong"; readonly problem: string };

/**
 * Лучше ли ответ после просьбы исправить опровергнутые числа: опровергнутых в нём стало меньше.
 * Калькулятор не обязателен — опровергнутое число бывает фактом, а не расчётом.
 */
export function judgeRefutedFix(
  refuted: readonly string[],
  answer: string,
): RecomputeVerdict {
  const left = refuted.filter((raw) => answer.includes(raw)).length;
  if (left >= refuted.length)
    return { kind: "not-better", before: refuted.length, after: left };
  return { kind: "keep" };
}

/** `before` и `after` — сколько чисел без источника; `calculated` — калькулятор вернул число. */
export function judgeRecompute(
  before: number,
  after: number,
  calculated: boolean,
): RecomputeVerdict {
  if (!calculated) return { kind: "no-calculator" };
  if (after >= before) return { kind: "not-better", before, after };
  return { kind: "keep" };
}
