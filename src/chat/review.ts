/**
 * Проверяет ответ моделью (слой 2): ищет ошибки по смыслу.
 *
 * Зачем: код (слой 1, check.ts) проверяет только числа и ссылки. Неверную физику, опасный совет
 * или согласие с ошибкой человека видит только модель.
 *
 * Как: облачная цепочка (src/core/cloud.ts), если она задана; если не ответило ни одно звено —
 * та же gemma во втором слоте Ollama, и проверка говорит, почему облако не проверило. Проверяющий
 * получает факты хода (вопрос, вызовы калькуляторов с точными результатами, фрагменты библиотеки)
 * и находки слоя 1 и отвечает строгим JSON по схеме (`format` в Ollama) — без схемы 12B-модель
 * пишет прозу вместо вердикта.
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import type { Cloud } from "../cloud.js";
import { config } from "../config.js";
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
  /** Кто проверял: облачное звено (`sonnet`) или локальная модель. */
  readonly checker: Checker;
}

export type Checker =
  | { readonly kind: "cloud"; readonly side: string; readonly costUsd: number }
  /** Облако не спрашивали (WB_CLOUD=off или скрипт оценки). */
  | { readonly kind: "local"; readonly model: string }
  /** Облако спросили, оно не проверило; `reason` — почему, вместо него проверила локальная модель. */
  | {
      readonly kind: "fallback";
      readonly model: string;
      readonly reason: string;
    };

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

function buildRequest(
  model: string,
  facts: TurnFacts,
  findings: readonly Finding[],
  brief: ReviewerBrief,
): object {
  return {
    model,
    stream: false,
    think: false,
    format: SCHEMA,
    // То же окно, что у чата: другой num_ctx заставил бы Ollama перезагрузить модель.
    options: {
      num_ctx: config.contextWindow,
      num_predict: 1_500,
      temperature: 0.2,
    },
    messages: [
      { role: "system", content: buildReviewerSystem(brief) },
      { role: "user", content: reviewPrompt(facts, findings) },
    ],
  };
}

/** Разбор ответа моделью `model` в Ollama; бросает, если Ollama не ответила или ответ не по схеме. `wb doctor --models` проверяет так проверяющего. */
export async function reviewWithModel(
  model: string,
  facts: TurnFacts,
  findings: readonly Finding[],
  brief: ReviewerBrief,
  signal?: AbortSignal,
): Promise<ReviewBody & { readonly seconds: number }> {
  const started = Date.now();
  const response = await fetch(`${config.host}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildRequest(model, facts, findings, brief)),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Ollama ${response.status}: ${text.slice(0, 200)}`);
  }
  const body = (await response.json()) as { message?: { content?: string } };
  const parsed = parseReviewBody(body.message?.content ?? "");
  if (parsed === null) throw new Error("проверяющий ответил не по схеме");
  return { ...parsed, seconds: (Date.now() - started) / 1000 };
}

/** Слой 2 локальной моделью. Бросает, если Ollama не ответила или ответ не по схеме. */
async function reviewLocally(
  facts: TurnFacts,
  findings: readonly Finding[],
  brief: ReviewerBrief,
  cloudFailure: string | null,
  signal?: AbortSignal,
): Promise<Review> {
  const model = config.models.check;
  const { seconds, ...body } = await reviewWithModel(
    model,
    facts,
    findings,
    brief,
    signal,
  );
  const checker: Checker =
    cloudFailure === null
      ? { kind: "local", model }
      : { kind: "fallback", model, reason: cloudFailure };
  return { ...body, seconds, checker };
}

export type CloudReview =
  | { readonly kind: "reviewed"; readonly review: Review }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Слой 2 только облачной цепочкой: автопроверка не должна забирать локальную модель у чата. */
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
      kind: "cloud",
      side: answer.side,
      costUsd: answer.costUsd,
    }),
  };
}

/**
 * Слой 2: облачная цепочка, если она есть, иначе (или если она не ответила) локальная модель.
 * Бросает, только если не ответила и локальная.
 */
export async function reviewAnswer(
  facts: TurnFacts,
  findings: readonly Finding[],
  brief: ReviewerBrief,
  cloud: Cloud | null,
  signal?: AbortSignal,
): Promise<Review> {
  if (cloud === null)
    return reviewLocally(facts, findings, brief, null, signal);
  const checked = await reviewInCloud(facts, findings, brief, cloud, signal);
  return checked.kind === "reviewed"
    ? checked.review
    : reviewLocally(facts, findings, brief, checked.reason, signal);
}
