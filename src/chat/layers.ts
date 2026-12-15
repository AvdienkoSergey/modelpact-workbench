/**
 * Цикл уточнений: числа ответа без источника сверяют слои моделей по очереди, от дешёвой к сильной.
 *
 * Зачем: маленькая модель пишет числа из общих знаний (4,35 В, 50 кОм), и код (check.ts) видит
 * только, что источника нет. Правило под каждую тему — подгонка. Общий путь: спросить модели
 * узко, по каждому числу «подтверждено / неверно / не знаю» со схемой JSON, и честно сказать
 * человеку, что не подтвердил никто.
 *
 * Как: слои — список моделей в quality.ts (`layers`), сколько моделей, столько слоёв. Первый слой
 * получает все числа; что он не подтвердил и не опроверг с источником, уходит следующему.
 * «Подтверждено» и «неверно» без названного источника считаются «не знаю»: модель, которая не
 * может сказать, откуда число, его не проверила. Здесь чистые функции и обход слоёв; запрос к
 * модели делает вызывающий (`AskLayer`).
 */
import { jsonSchema, type JsonSchema } from "modelpact";

import { describeLink, type Cloud, type CloudLink } from "../cloud.js";
import type { Remark } from "../notes.js";
import type { TurnFacts } from "./check.js";

/** Число ответа без источника и предложение, где оно стоит. */
export interface Claim {
  readonly raw: string;
  readonly sentence: string;
}

/** Ответ одного слоя об одном числе. */
export type ClaimVerdict =
  | { readonly kind: "confirmed"; readonly source: string }
  | {
      readonly kind: "wrong";
      readonly correct: string;
      readonly source: string;
    }
  | { readonly kind: "unknown" };

/** Итог по числу после всех слоёв. */
export type ClaimOutcome =
  | {
      readonly kind: "confirmed";
      readonly claim: Claim;
      readonly layer: string;
      readonly source: string;
    }
  | {
      readonly kind: "wrong";
      readonly claim: Claim;
      readonly layer: string;
      readonly correct: string;
      readonly source: string;
    }
  /** Ни один слой не подтвердил и не опроверг; `tried` — какие слои спрашивали. */
  | {
      readonly kind: "unconfirmed";
      readonly claim: Claim;
      readonly tried: readonly string[];
    };

export interface LayerRequest {
  readonly system: string;
  readonly prompt: string;
  readonly schema: JsonSchema;
}

export type LayerAnswer =
  | { readonly kind: "answered"; readonly text: string }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Спросить один слой; вызывающий выбирает транспорт (Ollama, claude, OpenAI). */
export type AskLayer = (
  layer: CloudLink,
  request: LayerRequest,
) => Promise<LayerAnswer>;

/** Слой, который не ответил: имя и почему — человеку под ответом. */
export interface SkippedLayer {
  readonly layer: string;
  readonly reason: string;
}

export interface Escalation {
  readonly outcomes: readonly ClaimOutcome[];
  readonly skipped: readonly SkippedLayer[];
}

// ── Запрос слою ────────────────────────────────────────────────────────────

const VERDICTS = ["подтверждено", "неверно", "не_знаю"] as const;

const SCHEMA = jsonSchema({
  type: "object",
  properties: {
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          verdict: { type: "string", enum: [...VERDICTS] },
          correct: { type: "string" },
          source: { type: "string" },
        },
        required: ["n", "verdict", "correct", "source"],
      },
    },
  },
  required: ["claims"],
});

/** Схема ответа слоя: по каждому числу вердикт, верное значение и источник. */
export const LAYER_SCHEMA: JsonSchema = (() => {
  if (SCHEMA === null) throw new Error("схема слоя не собралась");
  return SCHEMA;
})();

/**
 * Локальная модель знает столько же, сколько та, что писала ответ: подтверждать ей можно только
 * по фактам хода. Облачная может опираться на свои знания, но должна назвать источник.
 */
const LOCAL_RULE =
  "Подтверждай или опровергай число ТОЛЬКО по фактам ниже (фрагменты книг, расчёты калькуляторов, правила). Своим знаниям не верь: если в фактах числа нет — «не_знаю».";
const CLOUD_RULE =
  "Можно опираться на свои знания, но только если уверен и можешь назвать источник: даташит, стандарт, формулу или фрагмент из фактов. Сомневаешься — «не_знаю».";

/** Системный промпт слоя: узкая задача, «не знаю» — честный ответ, а не провал. */
export function buildLayerSystem(layer: CloudLink): string {
  return [
    "Ты сверяешь числа в ответе учебного помощника. Отвечай по-русски, строго по схеме.",
    "По каждому числу: «подтверждено», «неверно» (тогда в correct — верное значение) или «не_знаю».",
    layer.kind === "ollama" ? LOCAL_RULE : CLOUD_RULE,
    "В source — откуда ты знаешь: книга и страница, расчёт, даташит, формула. Без источника ответ — «не_знаю».",
  ].join("\n");
}

const describeFacts = (facts: TurnFacts): string => {
  const tools = facts.tools.map(
    (t) => `${t.name}(${JSON.stringify(t.args)}) → ${t.result}`,
  );
  const fragments = facts.fragments.map((f) => `(${f.cite})\n${f.text}`);
  const parts = [...tools, ...fragments, ...facts.rules, ...facts.attachments];
  return parts.length === 0 ? "нет" : parts.join("\n\n");
};

/** Запрос слою: вопрос, факты хода и числа с их предложениями. */
export function buildLayerPrompt(
  facts: TurnFacts,
  claims: readonly Claim[],
): string {
  const list = claims
    .map((c, i) => `${i + 1}. ${c.raw} — «${c.sentence}»`)
    .join("\n");
  return (
    `ВОПРОС ЧЕЛОВЕКА:\n${facts.question}\n\nФАКТЫ:\n${describeFacts(facts)}\n\n` +
    `ЧИСЛА БЕЗ ИСТОЧНИКА (номер, число, предложение из ответа):\n${list}`
  );
}

// ── Разбор ответа слоя ─────────────────────────────────────────────────────

const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** Одна запись слоя → вердикт; без источника — «не знаю». */
function parseVerdict(item: Record<string, unknown>): ClaimVerdict {
  const source = textOf(item.source);
  const correct = textOf(item.correct);
  if (source === "") return { kind: "unknown" };
  if (item.verdict === "подтверждено") return { kind: "confirmed", source };
  if (item.verdict === "неверно" && correct !== "")
    return { kind: "wrong", correct, source };
  return { kind: "unknown" };
}

/**
 * Ответ слоя → вердикт по каждому из `count` чисел, по порядку; число, о котором слой промолчал, —
 * «не знаю». null — ответ не JSON по схеме.
 */
export function parseLayerVerdicts(
  answer: string,
  count: number,
): ClaimVerdict[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const items = (parsed as { claims?: unknown }).claims;
  if (!Array.isArray(items)) return null;
  const records = items.filter(
    (item): item is Record<string, unknown> =>
      typeof item === "object" && item !== null,
  );
  const verdictAt = (n: number): ClaimVerdict => {
    const record = records.find((r) => r.n === n);
    return record === undefined ? { kind: "unknown" } : parseVerdict(record);
  };
  return Array.from({ length: count }, (_, i) => verdictAt(i + 1));
}

/** Годится ли ответ как ответ слоя: иначе облачное звено считается ответившим не по форме. */
export const isLayerJson = (answer: string): boolean =>
  parseLayerVerdicts(answer, 0) !== null;

// ── Обход слоёв ────────────────────────────────────────────────────────────

/** Итог числа после ответа слоя; null — слой не знает, число идёт дальше. */
function settle(
  claim: Claim,
  verdict: ClaimVerdict,
  layer: string,
): ClaimOutcome | null {
  if (verdict.kind === "confirmed")
    return { kind: "confirmed", claim, layer, source: verdict.source };
  if (verdict.kind === "wrong")
    return {
      kind: "wrong",
      claim,
      layer,
      correct: verdict.correct,
      source: verdict.source,
    };
  return null;
}

/**
 * Слои по очереди: каждый получает только числа, которые прошлые не решили. Слой, который не
 * ответил или ответил не по схеме, пропускается — числа идут следующему.
 */
export async function escalateClaims(
  claims: readonly Claim[],
  facts: TurnFacts,
  layers: readonly CloudLink[],
  ask: AskLayer,
): Promise<Escalation> {
  const settled: ClaimOutcome[] = [];
  const skipped: SkippedLayer[] = [];
  const tried: string[] = [];
  let open = [...claims];

  for (const layer of layers) {
    if (open.length === 0) break;
    const name = describeLink(layer);
    const request: LayerRequest = {
      system: buildLayerSystem(layer),
      prompt: buildLayerPrompt(facts, open),
      schema: LAYER_SCHEMA,
    };
    const answer = await ask(layer, request);
    const verdicts =
      answer.kind === "answered"
        ? parseLayerVerdicts(answer.text, open.length)
        : null;
    if (verdicts === null) {
      const reason =
        answer.kind === "unavailable" ? answer.reason : "ответ не по схеме";
      skipped.push({ layer: name, reason });
      continue;
    }
    tried.push(name);
    const outcomes = open.map((claim, i) =>
      settle(claim, verdicts[i] ?? { kind: "unknown" }, name),
    );
    settled.push(...outcomes.filter((o) => o !== null));
    open = open.filter((_, i) => outcomes[i] === null);
  }

  const unconfirmed = open.map((claim): ClaimOutcome => ({
    kind: "unconfirmed",
    claim,
    tried,
  }));
  return { outcomes: [...settled, ...unconfirmed], skipped };
}

/** Чем спрашивать слои: модель чата — через её сессию (то же окно), остальные — звеном облака. */
export interface LayerTransport {
  /** Модель чата в Ollama: слой с ней не открывает вторую модель в памяти. */
  readonly chatModel: string;
  readonly askChat: (
    prompt: string,
    schema: JsonSchema,
  ) => Promise<string | null>;
  readonly cloud: Cloud;
  readonly signal?: AbortSignal;
}

export function makeAskLayer(transport: LayerTransport): AskLayer {
  return async (layer, request) => {
    const isChatModel =
      layer.kind === "ollama" && layer.model === transport.chatModel;
    if (isChatModel) {
      const prompt = `${request.system}\n\n${request.prompt}`;
      const text = await transport.askChat(prompt, request.schema);
      return text === null
        ? { kind: "unavailable", reason: "модель не ответила" }
        : { kind: "answered", text };
    }
    return transport.cloud.askLink(layer, {
      ...request,
      accept: isLayerJson,
      ...(transport.signal === undefined ? {} : { signal: transport.signal }),
    });
  };
}

/** Итог слоёв по числам одного ответа: для замера, без источников и поправок. */
export interface LayerTally {
  readonly confirmed: readonly string[];
  readonly wrong: readonly string[];
  readonly unconfirmed: readonly string[];
}

export function tallyEscalation(escalation: Escalation): LayerTally {
  const rawsOf = (kind: ClaimOutcome["kind"]): string[] =>
    escalation.outcomes.flatMap((o) => (o.kind === kind ? [o.claim.raw] : []));
  return {
    confirmed: rawsOf("confirmed"),
    wrong: rawsOf("wrong"),
    unconfirmed: rawsOf("unconfirmed"),
  };
}

// ── Числа ответа и итог для человека ───────────────────────────────────────

const SENTENCE_END = /[.!?\n]/;

/** Предложение ответа, в котором стоит `raw`; не нашлось — само число. */
export function findSentence(answer: string, raw: string): string {
  const at = answer.indexOf(raw);
  if (at < 0) return raw;
  const before = answer.slice(0, at);
  const after = answer.slice(at + raw.length);
  const startCut = Math.max(
    ...[".", "!", "?", "\n"].map((mark) => before.lastIndexOf(mark)),
  );
  const endMatch = SENTENCE_END.exec(after);
  const end = endMatch === null ? after.length : endMatch.index + 1;
  const sentence = before.slice(startCut + 1) + raw + after.slice(0, end);
  return sentence.trim();
}

/** Числа без источника → вопросы слоям; одно число — один вопрос. */
export function buildClaims(
  answer: string,
  raws: readonly string[],
): readonly Claim[] {
  const unique = [...new Set(raws)];
  return unique.map((raw) => ({ raw, sentence: findSentence(answer, raw) }));
}

/**
 * Замечания под ответом: опровергнутое — поправка, подтверждённое и не подтверждённое никем —
 * уточнение. Пусто — чисел не было.
 */
export function describeEscalation(escalation: Escalation): Remark[] {
  const remarks: Remark[] = [];
  for (const outcome of escalation.outcomes) {
    const raw = outcome.claim.raw;
    if (outcome.kind === "wrong")
      remarks.push({
        kind: "fix",
        text: `${raw} — неверно (${outcome.layer}): верно ${outcome.correct}; источник: ${outcome.source}`,
      });
    if (outcome.kind === "confirmed")
      remarks.push({
        kind: "note",
        text: `${raw} — подтвердил ${outcome.layer}; источник: ${outcome.source}`,
      });
  }
  const unconfirmed = escalation.outcomes.flatMap((o) =>
    o.kind === "unconfirmed" ? [o.claim.raw] : [],
  );
  if (unconfirmed.length > 0) {
    const tried = escalation.outcomes.find((o) => o.kind === "unconfirmed");
    const who =
      tried?.kind === "unconfirmed" && tried.tried.length > 0
        ? `ни один слой (${tried.tried.join(" → ")})`
        : "некому: ни один слой не ответил";
    remarks.push({
      kind: "note",
      text: `${unconfirmed.join(", ")} — не подтвердил ${who}. Нужен источник: проверь по даташиту или книге сам.`,
    });
  }
  return remarks;
}
