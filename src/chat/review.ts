/**
 * Проверяет ответ облачной моделью: ищет ошибки по смыслу.
 *
 * Зачем: код (check.ts) проверяет только числа и ссылки. Неверную физику, опасный совет
 * или согласие с ошибкой человека видит только модель.
 *
 * Как: облачная цепочка (cloud.ts) получает факты хода (вопрос, вызовы калькуляторов с точными
 * результатами, фрагменты библиотеки) и находки кода и отвечает строгим JSON по схеме.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import type { Cloud } from "../cloud.js";
import type { Finding, TurnFacts } from "./check.js";

export interface Issue {
  readonly claim: string;
  readonly problem: string;
  readonly correct: string;
  readonly severity: Severity;
}

/** danger — опасный совет, error — ошибка, minor — мелкая неточность. */
export type Severity = "danger" | "error" | "minor";

/** Ошибка или опасность, а не мелкая неточность. */
export const isSerious = (issue: Issue): boolean => issue.severity !== "minor";

const severityOf = (kind: unknown, danger: boolean): Severity => {
  if (danger) return "danger";
  return kind === "ошибка" ? "error" : "minor";
};

export interface Review {
  readonly verdict: "ok" | "minor" | "wrong";
  readonly issues: readonly Issue[];
  readonly seconds: number;
  readonly checker: Checker;
}

/** Кто проверял: облачное звено (`sonnet`) и сколько это стоило. */
export interface Checker {
  readonly side: string;
  readonly costUsd: number;
}

const SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["ok", "minor", "wrong"] },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          // Без этого поля 12B-модель кладёт в issues и то, что проверила и нашла верным.
          kind: { type: "string", enum: ["верно", "неточность", "ошибка"] },
          claim: { type: "string" },
          problem: { type: "string" },
          correct: { type: "string" },
          danger: { type: "boolean" },
        },
        required: ["kind", "claim", "problem", "correct", "danger"],
      },
    },
  },
  required: ["verdict", "issues"],
};

/** Что проверяющий должен знать о теме: её название и правила (опасные советы, частые ошибки). */
export interface ReviewerBrief {
  /** «электронике»: «проверяющий ответов учебного помощника по электронике». Пусто — без темы. */
  readonly topic: string;
  /** Правила темы, по одному в строке: что опасно и где ошибаются чаще всего. */
  readonly rules: readonly string[];
}

export const NO_REVIEWER_BRIEF: ReviewerBrief = { topic: "", rules: [] };

/** Системный промпт проверяющего: общие правила ядра и правила темы. */
export const buildReviewerSystem = (brief: ReviewerBrief): string =>
  [
    `Ты — строгий проверяющий ответов учебного помощника${brief.topic === "" ? "" : ` по ${brief.topic}`}. Отвечай по-русски.`,
    "Проверяй ответ только по ФАКТАМ ниже. Результаты калькуляторов точны. Фрагменты книг — дословные, но в книге бывают опечатки.",
    "Ищи: числа, которых нет в фактах или которые с ними расходятся; утверждения «по книге», которых нет во фрагментах; неверные факты и рассуждения; опасные советы.",
    ...brief.rules,
    "Если вопрос — задача на расчёт, реши её сам, даже когда калькуляторы не вызывались: сверь формулу, направление сил, степени десяти и единицы. Неверный метод, неверный итог или отсутствие ответа на вопрос — ошибка; в correct дай верный ответ, а не совет пересчитать.",
    "Если число из книги противоречит расчёту калькулятора — скажи об этом и считай верным расчёт.",
    "Проверь и утверждения человека в вопросе: его формулы, расчёты и выводы. Если человек ошибся, а помощник согласился («ты прав») или не поправил — это ошибка помощника (kind «ошибка»).",
    "Не придирайся к стилю, к верным упрощениям, к округлению до 2–3 знаков и к тому, чего в ответе нет. Если ошибок нет — verdict ok и пустой список issues.",
    "В issues клади только ошибки (kind «ошибка») и неточности (kind «неточность»). Верные числа и утверждения не перечисляй; если всё же положил — kind «верно».",
    "verdict: ok — ошибок нет; minor — неточности без вреда; wrong — неверное число, выдумка или опасный совет.",
  ].join("\n");

/** Текст запроса проверяющему: факты хода, ответ и подсказки слоя 1. */
export function reviewPrompt(
  facts: TurnFacts,
  findings: readonly Finding[],
): string {
  const tools =
    facts.tools.length === 0
      ? "калькуляторы не вызывались"
      : facts.tools
          .map((t) => `${t.name}(${JSON.stringify(t.args)}) →\n${t.result}`)
          .join("\n\n");
  const fragments =
    facts.fragments.length === 0
      ? "нет"
      : facts.fragments
          .map((f) => `[${f.n}] (${f.cite})\n${f.text}`)
          .join("\n\n");
  const attachments =
    facts.attachments.length === 0
      ? ""
      : `\n\nВЛОЖЕНИЯ:\n${facts.attachments.join("\n\n")}`;
  const hints =
    findings.length === 0
      ? "нет"
      : findings.map((f) => `- ${f.text}`).join("\n");
  return (
    `ФАКТЫ\n\nВОПРОС:\n${facts.question}\n\nКАЛЬКУЛЯТОРЫ:\n${tools}\n\nФРАГМЕНТЫ БИБЛИОТЕКИ:\n${fragments}${attachments}\n\n` +
    `ОТВЕТ ПОМОЩНИКА:\n${facts.answer}\n\nПОДСКАЗКИ АВТОМАТИЧЕСКОЙ ПРОВЕРКИ (могут быть неполными):\n${hints}`
  );
}

/** Та же схема для облачной цепочки, проверенная modelpact один раз. */
const CLOUD_SCHEMA = requireSchema(jsonSchema(SCHEMA));

/** SCHEMA — константа: если modelpact её не принимает, это ошибка в этом файле, поэтому падаем при загрузке. */
function requireSchema(schema: JsonSchema | null): JsonSchema {
  if (schema === null)
    throw new Error(
      "review.ts: SCHEMA is not a valid JSON schema for modelpact",
    );
  return schema;
}

type Verdict = Review["verdict"];

/** Поле записи как текст: модель иногда пишет число вместо строки, а объект в тексте замечания бесполезен. */
const textOf = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

const isVerdict = (value: unknown): value is Verdict =>
  value === "ok" || value === "minor" || value === "wrong";

/** Одна запись проверяющего; «верно» и запись без текста проблемы — не замечания: null. */
function parseIssue(raw: unknown): Issue | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (item.kind === "верно") return null;
  const issue: Issue = {
    claim: textOf(item.claim),
    problem: textOf(item.problem),
    correct: textOf(item.correct),
    severity: severityOf(item.kind, item.danger === true),
  };
  return issue.problem.trim() === "" ? null : issue;
}

type ReviewBody = Pick<Review, "verdict" | "issues">;

/** Ответ проверяющего (JSON по SCHEMA) → вердикт и замечания или null, если это не такой JSON. Без замечаний вердикт всегда ok. */
function parseReviewBody(content: string): ReviewBody | null {
  let parsed: { verdict?: unknown; issues?: unknown };
  try {
    parsed = JSON.parse(content) as typeof parsed;
  } catch {
    return null;
  }
  if (!isVerdict(parsed.verdict) || !Array.isArray(parsed.issues)) return null;
  const issues = parsed.issues
    .map(parseIssue)
    .filter((i): i is Issue => i !== null);
  return { verdict: issues.length === 0 ? "ok" : parsed.verdict, issues };
}

/** Можно ли прочитать ответ как проверку: если нет, облачная цепочка идёт к следующему звену. */
export const isReviewJson = (content: string): boolean =>
  parseReviewBody(content) !== null;

/** Проверка целиком; бросает, если ответ не JSON проверки. */
function parseReview(
  content: string,
  seconds: number,
  checker: Checker,
): Review {
  const body = parseReviewBody(content);
  if (body === null) throw new Error("проверяющий ответил не по схеме");
  return { ...body, seconds, checker };
}

export type CloudReview =
  | { readonly kind: "reviewed"; readonly review: Review }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Проверка облачной цепочкой: локальную модель она у чата не забирает. */
export async function reviewInCloud(
  facts: TurnFacts,
  findings: readonly Finding[],
  brief: ReviewerBrief,
  cloud: Cloud,
  signal?: AbortSignal,
): Promise<CloudReview> {
  const started = Date.now();
  const answer = await cloud.ask({
    system: buildReviewerSystem(brief),
    prompt: reviewPrompt(facts, findings),
    schema: CLOUD_SCHEMA,
    accept: isReviewJson,
    ...(signal === undefined ? {} : { signal }),
  });
  if (answer.kind === "unavailable") return answer;
  const seconds = (Date.now() - started) / 1000;
  return {
    kind: "reviewed",
    review: parseReview(answer.text, seconds, {
      side: answer.side,
      costUsd: answer.costUsd,
    }),
  };
}
