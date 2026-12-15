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
 *     ## esp32-факты
 *     вид: ход
 *     когда: GPIO, ESP32, реле
 *     Вывод GPIO ESP32 даёт не больше 12 мА и только 3,3 В.
 *
 * `вид: инструкция` — правило в системном промпте всегда. `вид: ход` — правило в сообщении хода,
 * если в вопросе есть одно из слов `когда` (без учёта регистра, «ё» как «е»). `вид: образец` —
 * короткий пример хорошего ответа, подкладывается так же, как правило хода, но отдельным блоком:
 * маленькая модель повторяет образец охотнее, чем держит запрет. Текст до первого
 * `##` — описание файла для человека, модель его не видит.
 */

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
  | (RuleBase & { readonly kind: "turn"; readonly when: readonly string[] })
  /** Образец хорошего ответа: подкладывается в ход, как правило хода, но отдельным блоком. */
  | (RuleBase & {
      readonly kind: "example";
      readonly when: readonly string[];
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

/** Общие правила ядра; предмет может заменить любое своим правилом с тем же именем. */
export const DEFAULT_RULES: readonly Rule[] = [
  instruction(
    "источники",
    "Факты из книг и документов ищи в библиотеке (search_library) и указывай источник в квадратных скобках: [файл, стр.]. Если в библиотеке нет ответа — так и скажи, а потом отвечай из общих знаний, пометив это.",
  ),
  instruction(
    "схемы",
    "Схемы (блоки ```mermaid) не рисуй, пока человек не напишет «Нужна схема». Стрелки в тексте пиши символом →, без LaTeX.",
  ),
  instruction(
    "запись-файлов",
    "Файлы меняй только инструментом write_project_file. Не пиши «записал», «обновил» или «добавил в файл», пока инструмент не ответил, что записал; если человек отказался — так и скажи.",
  ),
  instruction(
    "учёба",
    "Когда человек хочет учиться — задавай короткий проверочный вопрос в конце. Когда урок закончен или найден важный вывод — предложи сохранить конспект (save_lesson_note).",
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
    const field = /^(вид|когда|включено):\s*(.*)$/.exec(lines[at]!.trim());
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
  const when = splitWords(fields.get("когда") ?? "");
  if (when.length === 0)
    return {
      ok: false,
      problem: `«${name}»: нет «когда» — правило бы не сработало ни разу`,
    };
  return { ok: true, rule: { ...base, kind, when } };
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

const foldText = (text: string): string =>
  text.toLowerCase().replace(/ё/g, "е");

/** Включённые правила вида `kind`, чьё слово `когда` есть в вопросе. */
function pickFiredRules(
  rules: readonly Rule[],
  question: string,
  kind: "turn" | "example",
): Rule[] {
  const folded = foldText(question);
  return rules.filter(
    (rule) =>
      rule.enabled &&
      rule.kind === kind &&
      rule.when.some((word) => folded.includes(foldText(word))),
  );
}

/** Правила хода, которые сработали на этот вопрос. */
export const pickTurnRules = (
  rules: readonly Rule[],
  question: string,
): Rule[] => pickFiredRules(rules, question, "turn");

/** Образцы, которые сработали на этот вопрос. */
export const pickExamples = (
  rules: readonly Rule[],
  question: string,
): Rule[] => pickFiredRules(rules, question, "example");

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
