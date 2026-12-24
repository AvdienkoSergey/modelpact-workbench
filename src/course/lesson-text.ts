/**
 * lesson.md → шаги: что прочитать, объяснение с опытами, вопрос, практика и подводные камни.
 * К предмету не привязан.
 *
 * Как: `## Шаг N. …` делят текст на шаги, `### Чтение`, `### Объяснение`, `### Вопрос`, `### Ответ`,
 * `### Безопасность` (не везде), `### Практика`, `### Подводные камни` — шаг на части. Блоки ``` в
 * объяснении — опыты, которые выполняет программа; в предмете без таких опытов их просто нет.
 */
import { parseTaskCheck, type TaskCheck } from "./task-check.js";

export interface Experiment {
  readonly kind: "experiment";
  /** Что стоит после ```: как выполнить опыт, знает предмет (в базах данных sql, plan, sessions). */
  readonly language: string;
  /** Опыт должен закончиться ошибкой с этим кодом: ```sql error=23505. */
  readonly expectedError: string | null;
  readonly code: string;
}

export type StepPart =
  { readonly kind: "text"; readonly text: string } | Experiment;

/** Что ученик читает до объяснения. */
export interface StepReading {
  /** «Моргунов, стр. 52–54». */
  readonly pages: string;
  /** На что смотреть, пока читаешь. */
  readonly focus: string;
}

/** Небольшое задание шага. */
export interface Practice {
  readonly task: string;
  readonly check: TaskCheck;
  /** Решение для теста уроков, ученику не показывается. null — выполнить его может только человек. */
  readonly solution: string | null;
  /** Типичное неверное решение для той же пробы. */
  readonly wrong: string | null;
}

/** Опыт, который доказывает факт: `shows` обязано быть в его результате. */
export interface Proof {
  readonly query: string;
  readonly shows: string;
}

export interface Pitfall {
  readonly belief: string;
  readonly fact: string;
  /** null — программа доказать не может: нужны руки, прибор или рассуждение. */
  readonly proof: Proof | null;
}

export interface LessonStep {
  readonly title: string;
  readonly reading: StepReading;
  readonly parts: readonly StepPart[];
  readonly question: string;
  readonly answer: string;
  /** Что соблюдать, чтобы не навредить себе и технике; null — опасности нет. */
  readonly safety: string | null;
  readonly practice: Practice;
  readonly pitfalls: readonly Pitfall[];
}

export interface LessonText {
  /** Чему ученик научится, одной строкой. */
  readonly goal: string;
  /** Вступление для новичка: какая жизненная задача привела к этой теме и что в ней трудного. */
  readonly context: string;
  readonly steps: readonly LessonStep[];
}

const STEP_HEADING = /^## Шаг \d+\. (.+)$/m;
const SECTION_HEADING = /^### (.+)$/m;
const FENCE = /^```(\w+)(?: error=(\w+))?\n([\s\S]*?)\n```$/gm;
const READING = /^(.+)\nНа что смотреть: (.+)$/;
const PITFALL =
  /^- Кажется: (.+)\n {2}На деле: (.+)(?:\n {2}Опыт: (.+)\n {2}Видно: (.+))?$/;

type Sections = ReadonlyMap<string, string>;

/** Заголовки и тексты под ними; `intro` — то, что стоит до первого заголовка. */
function splitByHeading(
  source: string,
  heading: RegExp,
): {
  readonly intro: string;
  readonly sections: readonly (readonly [string, string])[];
} {
  // split с группой чередует: вступление, название, тело, название, тело…
  const [intro = "", ...rest] = source.split(heading);
  const titles = rest.filter((_, index) => index % 2 === 0);
  const bodies = rest.filter((_, index) => index % 2 === 1);
  return {
    intro: intro.trim(),
    sections: titles.map((title, index) => [
      title.trim(),
      bodies[index]!.trim(),
    ]),
  };
}

function mustFindSection(sections: Sections, name: string): string {
  const body = sections.get(name);
  if (body === undefined || body === "")
    throw new Error(`нет раздела «### ${name}»`);
  return body;
}

const makeTextPart = (text: string): readonly StepPart[] =>
  text.trim() === "" ? [] : [{ kind: "text", text: text.trim() }];

function parseParts(body: string): StepPart[] {
  const parts: StepPart[] = [];
  let end = 0;
  for (const fence of body.matchAll(FENCE)) {
    parts.push(...makeTextPart(body.slice(end, fence.index)));
    parts.push({
      kind: "experiment",
      language: fence[1]!,
      expectedError: fence[2] ?? null,
      code: fence[3]!,
    });
    end = fence.index + fence[0].length;
  }
  const rest = body.slice(end);
  if (rest.includes("```")) throw new Error("блок ``` не закрыт или без языка");
  return [...parts, ...makeTextPart(rest)];
}

function parseStepReading(body: string): StepReading {
  const reading = READING.exec(body);
  if (reading === null)
    throw new Error(
      "«### Чтение»: нужны строка с книгой и страницами и строка «На что смотреть: …»",
    );
  return { pages: reading[1]!, focus: reading[2]! };
}

function findCode(parts: readonly StepPart[], language: string): string | null {
  const block = parts.find(
    (part) => part.kind === "experiment" && part.language === language,
  );
  return block?.kind === "experiment" ? block.code : null;
}

function parsePractice(body: string): Practice {
  const [task, ...rest] = parseParts(body);
  if (task?.kind !== "text")
    throw new Error("«### Практика»: сначала нужен текст задания");
  const lines = task.text.split("\n");
  const code = findCode(rest, "check");
  // Без блока ```check последняя строка задания говорит, как его проверить: «Сверить: …» или «Оценить: …».
  const check =
    code === null
      ? parseTaskCheck(lines.pop()!, "«### Практика»")
      : { kind: "program" as const, code };
  return {
    task: lines.join("\n").trim(),
    check,
    solution: findCode(rest, "solution"),
    wrong: findCode(rest, "wrong"),
  };
}

function parsePitfall(item: string): Pitfall {
  const pitfall = PITFALL.exec(item.trim());
  if (pitfall === null)
    throw new Error(
      `«### Подводные камни»: нужны строки «Кажется», «На деле» и, если есть опыт, «Опыт» и «Видно»: ${item.split("\n")[0]}`,
    );
  const [, belief, fact, query, shows] = pitfall;
  const proof =
    query === undefined || shows === undefined ? null : { query, shows };
  return { belief: belief!, fact: fact!, proof };
}

function parseStep(title: string, source: string): LessonStep {
  const sections: Sections = new Map(
    splitByHeading(source, SECTION_HEADING).sections,
  );
  try {
    return {
      title,
      reading: parseStepReading(mustFindSection(sections, "Чтение")),
      parts: parseParts(mustFindSection(sections, "Объяснение")),
      question: mustFindSection(sections, "Вопрос"),
      answer: mustFindSection(sections, "Ответ"),
      safety: sections.get("Безопасность") ?? null,
      practice: parsePractice(mustFindSection(sections, "Практика")),
      pitfalls: mustFindSection(sections, "Подводные камни")
        .split(/\n(?=- )/)
        .map(parsePitfall),
    };
  } catch (error) {
    throw new Error(`lesson.md, шаг «${title}»: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

export function parseLessonText(source: string): LessonText {
  const { intro, sections } = splitByHeading(
    source.replace(/\r\n/g, "\n"),
    STEP_HEADING,
  );
  if (sections.length === 0)
    throw new Error("lesson.md: нет ни одного заголовка «## Шаг 1. …»");
  const [goal, ...context] = intro.split("\n\n");
  if (!goal!.startsWith("Цель: ") || context.length === 0)
    throw new Error(
      "lesson.md: до первого шага нужны строка «Цель: …» и вступление, зачем нужна тема",
    );
  return {
    goal: goal!,
    context: context.join("\n\n"),
    steps: sections.map(([title, body]) => parseStep(title, body)),
  };
}
