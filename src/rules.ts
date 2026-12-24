/**
 * Правила модели в одном файле: что идёт в инструкцию всегда, а что — в ход по условию.
 *
 * Зачем: небольшая модель плохо держит десяток правил сразу, особенно условных («если человек
 * высказал утверждение…», «если речь про ESP32…»). Условное правило лучше подложить только в тот
 * ход, где условие выполнено, а проверку условия отдать коду. Человек при этом видит и правит все
 * правила в одном месте, а не ищет их по коду.
 *
 * Как: ядро даёт правила по умолчанию (DEFAULT_RULES), предмет — свой файл rules.md. Правило
 * предмета с тем же именем заменяет правило ядра, `включено: нет` выключает его. Формат файла:
 *
 *     ## оценка-утверждения
 *     вид: ход
 *     признак: человек_утверждает
 *     Первым предложением оцени утверждение человека: «верно», «частично» или «неверно».
 *
 * `вид: инструкция` — правило в системном промпте всегда. `вид: ход` — правило в сообщении хода,
 * если у вопроса есть один из признаков `признак` (chat/signals.ts: нужен_расчёт, расчётная_задача,
 * нужен_факт_из_книги, человек_утверждает, опасность). Признаки общие для любой темы: правило не
 * подгоняется под слова знакомых вопросов, а включается по смыслу. `вид: образец` —
 * короткий пример хорошего ответа, подкладывается так же, как правило хода, но отдельным блоком:
 * маленькая модель повторяет образец охотнее, чем держит запрет. Текст до первого
 * `##` — описание файла для человека, модель его не видит.
 */

import {
  isQuestionSignal,
  SIGNAL_NAMES,
  type QuestionSignal,
} from "./chat/signals.js";

export type RuleKind = "instruction" | "turn" | "example";

/** Откуда правило: из ядра или из файла предмета. */
export type RuleOrigin = "core" | "subject";

interface RuleBase {
  readonly name: string;
  readonly enabled: boolean;
  readonly text: string;
  readonly origin: RuleOrigin;
}

export type Rule =
  | (RuleBase & { readonly kind: "instruction" })
  | (RuleBase & {
      readonly kind: "turn";
      readonly signals: readonly QuestionSignal[];
    })
  /** Образец хорошего ответа: подкладывается в ход, как правило хода, но отдельным блоком. */
  | (RuleBase & {
      readonly kind: "example";
      readonly signals: readonly QuestionSignal[];
    });

export interface ParsedRules {
  readonly rules: readonly Rule[];
  /** Что в файле не так: правило с ошибкой пропускается, остальные работают. */
  readonly problems: readonly string[];
}

const KIND_WORDS: Readonly<Record<string, RuleKind>> = {
  инструкция: "instruction",
  ход: "turn",
  образец: "example",
};

const instruction = (name: string, text: string): Rule => ({
  kind: "instruction",
  name,
  text,
  enabled: true,
  origin: "core",
});

const turnRule = (
  name: string,
  signals: readonly QuestionSignal[],
  text: string,
): Rule => ({
  kind: "turn",
  name,
  signals,
  text,
  enabled: true,
  origin: "core",
});

/** Общие правила ядра; предмет может заменить любое своим правилом с тем же именем. */
export const DEFAULT_RULES: readonly Rule[] = [
  instruction(
    "источники",
    "Факты из книг и документов ищи в библиотеке (search_library) и указывай источник в квадратных скобках: [файл, стр.]. Числа из библиотеки переписывай дословно, с той же единицей и страницей, что во фрагменте. Если в библиотеке нет ответа — так и скажи, а потом отвечай из общих знаний, пометив это.",
  ),
  instruction(
    "схемы",
    "Схемы (блоки ```mermaid) не рисуй, пока человек не напишет «Нужна схема». Стрелки в тексте пиши символом →, без LaTeX.",
  ),
  instruction(
    "запись-файлов",
    "Файлы меняй только инструментом write_project_file. Не пиши «записал», «обновил» или «добавил в файл», пока инструмент не ответил, что записал; если человек отказался — так и скажи.",
  ),
  // Просьба к модели названа готовым вопросом человеку: слова «предложи сохранить конспект
  // (save_lesson_note)» gemma4:12b дословно переписала в конец ответа (2026-12-22).
  instruction(
    "учёба",
    "Когда человек хочет учиться — задавай короткий проверочный вопрос в конце. Когда урок закончен или найден важный вывод — закончи ответ вопросом «Сохранить это в конспект?». Если человек согласен — вызови save_lesson_note.",
  ),
  turnRule(
    "оценка-утверждения",
    ["человек_утверждает"],
    "Человек высказал своё утверждение, расчёт или возражение. Первым предложением оцени его: «верно», «верно частично» или «неверно», и почему. Его числа пересчитай калькулятором. Не соглашайся из вежливости, но и не называй ошибкой то, что верно. Если он возражает тебе — пересчитай и проверь себя заново, а не повторяй прежний вывод.",
  ),
  // Без общего калькулятора gemma4:12b на задаче о зарядах вызвала делитель напряжения
  // с единицами-заглушками, посчитала в уме и объявила задачу невозможной (2026-12-23).
  turnRule(
    "расчёт",
    ["нужен_расчёт"],
    "Выведи формулу из законов, подставь числа в СИ и посчитай инструментом; в уме не считай. Калькулятор темы бери, только если он ровно про эту величину, иначе — calculate; числа-заглушки в чужой калькулятор не подставляй. " +
      "Доведи решение до того, что спросили, и назови ответ с единицей. Если вышло невозможное (синус больше 1, отрицательная масса) — ищи ошибку в своём расчёте, а не в условии.",
  ),
  // Неверная формула видна не всегда: на данных задачи она может дать почти верное число (2026-12-23).
  turnRule(
    "задача",
    ["расчётная_задача"],
    "Для каждой величины сначала запиши формулу буквами и скажи, из какого закона она следует, и только потом подставляй числа. " +
      "Проверь формулу: сходятся ли единицы и что она даст, если каждую из данных величин сделать очень большой или очень малой. Приближённую формулу бери, только назвав её приближённой и сказав, почему она здесь годится. " +
      "Вывод словами (что больше, во сколько раз изменится) пиши, только если посчитал его инструментом.",
  ),
];

/** Одно правило файла: заголовок и строки под ним до следующего заголовка. */
interface RuleSection {
  readonly name: string;
  readonly lines: readonly string[];
}

function splitSections(source: string): RuleSection[] {
  const sections: { name: string; lines: string[] }[] = [];
  for (const line of source.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) sections.push({ name: heading[1]!, lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections;
}

/** Поля в начале правила: `вид: ход`. Первая строка не вида «ключ: значение» начинает текст. */
function splitFields(lines: readonly string[]): {
  readonly fields: ReadonlyMap<string, string>;
  readonly text: string;
} {
  const fields = new Map<string, string>();
  let at = 0;
  for (; at < lines.length; at++) {
    const field = /^(вид|когда|признак|включено):\s*(.*)$/.exec(
      lines[at]!.trim(),
    );
    if (field === null) break;
    fields.set(field[1]!, field[2]!.trim());
  }
  const text = lines.slice(at).join("\n").trim();
  return { fields, text };
}

const splitWords = (list: string): string[] =>
  list
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);

function parseEnabled(value: string | undefined): boolean | null {
  if (value === undefined || value === "да") return true;
  if (value === "нет") return false;
  return null;
}

type ParsedRule =
  | { readonly ok: true; readonly rule: Rule }
  | { readonly ok: false; readonly problem: string };

function parseSection(section: RuleSection): ParsedRule {
  const { name } = section;
  const { fields, text } = splitFields(section.lines);
  const kindWord = fields.get("вид") ?? "";
  const kind = KIND_WORDS[kindWord];
  if (kind === undefined)
    return {
      ok: false,
      problem: `«${name}»: вид «${kindWord}» — бывает «инструкция», «ход» или «образец»`,
    };
  const enabled = parseEnabled(fields.get("включено"));
  if (enabled === null)
    return { ok: false, problem: `«${name}»: включено — «да» или «нет»` };
  if (text === "") return { ok: false, problem: `«${name}»: нет текста` };
  const base = { name, enabled, text, origin: "subject" as const };
  if (kind === "instruction")
    return { ok: true, rule: { ...base, kind: "instruction" } };
  if (fields.has("когда"))
    return {
      ok: false,
      problem: `«${name}»: «когда» по словам больше нет — укажи «признак: ${SIGNAL_NAMES.join(" | ")}»`,
    };
  const named = splitWords(fields.get("признак") ?? "");
  const unknown = named.filter((signal) => !isQuestionSignal(signal));
  if (unknown.length > 0)
    return {
      ok: false,
      problem: `«${name}»: признака «${unknown.join(", ")}» нет — бывают ${SIGNAL_NAMES.join(", ")}`,
    };
  const signals = named.filter(isQuestionSignal);
  if (signals.length === 0)
    return {
      ok: false,
      problem: `«${name}»: нет «признак» — правило бы не сработало ни разу`,
    };
  return { ok: true, rule: { ...base, kind, signals } };
}

export function parseRules(source: string): ParsedRules {
  const parsed = splitSections(source).map(parseSection);
  const rules = parsed.flatMap((p) => (p.ok ? [p.rule] : []));
  const problems = parsed.flatMap((p) => (p.ok ? [] : [p.problem]));
  const names = rules.map((rule) => rule.name);
  const repeated = names.filter((name, i) => names.indexOf(name) !== i);
  const repeatProblems = [...new Set(repeated)].map(
    (name) =>
      `«${name}»: правило с этим именем встречается дважды, беру последнее`,
  );
  return { rules, problems: [...problems, ...repeatProblems] };
}

/** Правила ядра и предмета: правило предмета заменяет правило ядра с тем же именем, новые идут после. */
export function mergeRules(
  base: readonly Rule[],
  overrides: readonly Rule[],
): Rule[] {
  const byName = new Map<string, Rule>();
  for (const rule of [...base, ...overrides]) byName.set(rule.name, rule);
  return [...byName.values()];
}

/** Тексты включённых правил инструкции, по одному на строку. */
export const listInstructionTexts = (rules: readonly Rule[]): string[] =>
  rules
    .filter((rule) => rule.enabled && rule.kind === "instruction")
    .map((rule) => rule.text);

/** Включённые правила вида `kind`, у которых есть хоть один признак этого вопроса. */
function pickFiredRules(
  rules: readonly Rule[],
  signals: readonly QuestionSignal[],
  kind: "turn" | "example",
): Rule[] {
  return rules.filter(
    (rule) =>
      rule.enabled &&
      rule.kind === kind &&
      rule.signals.some((signal) => signals.includes(signal)),
  );
}

/** Правила хода, которые сработали на признаки этого вопроса. */
export const pickTurnRules = (
  rules: readonly Rule[],
  signals: readonly QuestionSignal[],
): Rule[] => pickFiredRules(rules, signals, "turn");

/** Образцы, которые сработали на признаки этого вопроса. */
export const pickExamples = (
  rules: readonly Rule[],
  signals: readonly QuestionSignal[],
): Rule[] => pickFiredRules(rules, signals, "example");

/** Нужны ли вообще признаки: есть включённые правила хода или образцы. */
export const hasSignalRules = (rules: readonly Rule[]): boolean =>
  rules.some((rule) => rule.enabled && rule.kind !== "instruction");

export const TURN_RULES_TAG = /\n*<правила хода>[\s\S]*?<\/правила хода>/g;

/** Блок правил для сообщения хода; без правил — пустая строка. */
export function buildTurnRulesBlock(rules: readonly Rule[]): string {
  if (rules.length === 0) return "";
  const lines = rules.map((rule) => `- ${rule.text}`).join("\n");
  return `\n\n<правила хода>\nВ этом ответе соблюдай:\n${lines}\n</правила хода>`;
}

export const EXAMPLES_TAG = /\n*<образец>[\s\S]*?<\/образец>/g;

/**
 * Блок образцов для сообщения хода; без образцов — пустая строка. Числа образца — не источник:
 * модель должна повторить форму ответа, а числа брать из калькулятора и библиотеки этого хода.
 */
export function buildExamplesBlock(examples: readonly Rule[]): string {
  if (examples.length === 0) return "";
  const texts = examples.map((rule) => rule.text).join("\n\n");
  return (
    "\n\n<образец>\nТак выглядит хороший ответ на похожий вопрос. Повтори его форму, " +
    "а числа бери только из калькулятора и фрагментов этого хода, не из образца.\n" +
    `${texts}\n</образец>`
  );
}
