/**
 * Облачные модели для разовых служебных запросов через modelpact-orchestrator.
 *
 * Зачем: локальная 12B-модель пропускает ошибки по смыслу (реле прямо к выводу GPIO, светодиод
 * без резистора). Облачная проверяет лучше, но она может быть без сети, без бюджета или отказать —
 * тогда локальный путь должен работать.
 *
 * Как: WB_CLOUD_CHAIN перечисляет звенья по порядку (`sonnet,openai:gpt-4o-mini`). Они идут в
 * `orchestrate` с политикой `escalate`: звено, которое упало или ответило не по форме, передаёт ход
 * следующему. Если упали все, `ask` говорит почему, и вызывающий берёт локальную модель. Сессии здесь
 * без инструментов: факты вызывающий передаёт в промпте.
 */
import type { AiProvider, JsonSchema } from "modelpact";
import { makeClaudeCliProvider, orchestrate } from "modelpact-orchestrator";
import { makeOllamaProvider, makeOpenAiProvider } from "modelpact-providers";

import { requests, trackOllama, type RequestHandle } from "./requests.js";

/** Одно звено WB_CLOUD_CHAIN. */
export type CloudLink =
  | { readonly kind: "claude"; readonly model: string }
  | { readonly kind: "openai"; readonly model: string }
  | { readonly kind: "ollama"; readonly model: string };

export interface CloudSettings {
  readonly enabled: boolean;
  readonly chain: string;
  readonly maxUsdPerCall: number;
  readonly budgetUsd: number;
  readonly openaiUrl: string;
  readonly openaiKey: string | undefined;
  /** Программа claude. */
  readonly claudeBin: string;
  readonly ollamaHost: string;
}

/** Запрос со схемой: ответ — JSON, `accept` говорит, годится ли он. */
export interface CloudRequest {
  readonly system: string;
  readonly prompt: string;
  readonly schema: JsonSchema;
  readonly accept: (answer: string) => boolean;
  readonly signal?: AbortSignal;
}

export type CloudAnswer =
  | {
      readonly kind: "answered";
      readonly side: string;
      readonly text: string;
      readonly costUsd: number;
    }
  /** Ничего не отправлено или ничего годного не вернулось; `reason` — для человека. */
  | { readonly kind: "unavailable"; readonly reason: string };

export interface Cloud {
  readonly ask: (request: CloudRequest) => Promise<CloudAnswer>;
  /**
   * Одно звено, без цепочки: слой цикла уточнений (chat/layers.ts). Локальное звено ollama
   * спрашивается и при WB_CLOUD=off и не тратит бюджет; облачное — только когда облако доступно.
   */
  readonly askLink: (
    link: CloudLink,
    request: CloudRequest,
  ) => Promise<CloudAnswer>;
  /** Сколько долларов потрачено в этой сессии. */
  readonly spent: () => number;
}

const CLAUDE_ALIASES = new Set(["haiku", "sonnet", "opus"]);

export type LinkParse =
  | { readonly ok: true; readonly link: CloudLink }
  | { readonly ok: false; readonly problem: string };

const link = (value: CloudLink): LinkParse => ({ ok: true, link: value });
const problem = (text: string): LinkParse => ({ ok: false, problem: text });

/** Одно слово WB_CLOUD_CHAIN или слой quality.ts → звено или причина, почему это не звено. */
export function parseLink(word: string): LinkParse {
  const [prefix, ...rest] = word.split(":");
  const model = rest.join(":");
  if (rest.length === 0)
    return CLAUDE_ALIASES.has(word)
      ? link({ kind: "claude", model: word })
      : problem(
          `«${word}»: ожидалось haiku, sonnet, opus, claude:<id>, openai:<модель> или ollama:<модель>`,
        );
  if (model === "") return problem(`«${word}»: не указана модель`);
  if (prefix === "claude" || prefix === "openai" || prefix === "ollama")
    return link({ kind: prefix, model });
  return problem(`«${word}»: неизвестный вид «${prefix}»`);
}

/** WB_CLOUD_CHAIN → звенья по порядку и что не удалось прочитать. */
export function parseCloudChain(text: string): {
  readonly links: readonly CloudLink[];
  readonly problems: readonly string[];
} {
  const words = text
    .split(",")
    .map((w) => w.trim())
    .filter((w) => w !== "");
  const parsed = words.map(parseLink);
  return {
    links: parsed.flatMap((p) => (p.ok ? [p.link] : [])),
    problems: parsed.flatMap((p) => (p.ok ? [] : [p.problem])),
  };
}

/** Имя, под которым отвечает звено: `sonnet`, `openai:gpt-4o-mini`. */
export const describeLink = (link: CloudLink): string =>
  link.kind === "claude" && CLAUDE_ALIASES.has(link.model)
    ? link.model
    : `${link.kind}:${link.model}`;

/** Что звено сообщило о вызове: токены для очереди боковой панели. */
export interface LinkUsage {
  readonly read: number;
  readonly wrote: number;
  readonly costUsd: number;
}

/** Каждому звену — свой транспорт; claude сообщает цену и токены каждого вызова. */
function makeProvider(
  link: CloudLink,
  settings: CloudSettings,
  onCost: (usd: number) => void,
  onUsage: (usage: LinkUsage) => void = () => undefined,
): AiProvider {
  if (link.kind === "claude")
    return makeClaudeCliProvider({
      model: link.model,
      maxBudgetUsd: settings.maxUsdPerCall,
      command: settings.claudeBin,
      onTurn: (turn) => {
        onCost(turn.costUsd);
        const { usage } = turn;
        onUsage({
          read: usage.input + usage.cacheRead + usage.cacheCreation,
          wrote: usage.output,
          costUsd: turn.costUsd,
        });
      },
    });
  if (link.kind === "openai")
    return makeOpenAiProvider({
      model: link.model,
      baseUrl: settings.openaiUrl,
      ...(settings.openaiKey === undefined
        ? {}
        : { apiKey: settings.openaiKey }),
    });
  // Локальное звено учитывает обёртка fetch, как и чат.
  return makeOllamaProvider({
    model: link.model,
    host: settings.ollamaHost,
    fetch: trackOllama(),
  });
}

/** Отказ звена от провайдера: вид из словаря modelpact и, бывает, подробности. */
interface LinkFailure {
  readonly kind: string;
  readonly detail?: string;
  /** У одних видов — строка, у других — вложенный объект; в текст идёт только строка. */
  readonly reason?: unknown;
}

/**
 * Звено не запустилось (`unsupported` в словаре modelpact): нет программы claude или сервер не
 * отвечает. Говорим, что поставить или как выключить облако, а не «unsupported».
 */
function describeUnreachable(link: CloudLink, settings: CloudSettings): string {
  if (link.kind === "claude")
    return `программа ${settings.claudeBin} не найдена — поставьте Claude Code (https://claude.com/claude-code) или выключите облако: WB_CLOUD=off`;
  if (link.kind === "openai") return `сервер ${settings.openaiUrl} не отвечает`;
  return `Ollama на ${settings.ollamaHost} не отвечает`;
}

/** Отказ звена словами для человека: `sonnet: программа claude не найдена…`. */
export function describeLinkFailure(
  link: CloudLink | undefined,
  failure: LinkFailure,
  settings: CloudSettings,
): string {
  const name = link === undefined ? "" : `${describeLink(link)}: `;
  if (failure.kind === "unsupported" && link !== undefined)
    return name + describeUnreachable(link, settings);
  const reason = typeof failure.reason === "string" ? failure.reason : "";
  const detail = failure.detail ?? reason;
  const words =
    detail === "" ? failure.kind : `${failure.kind}: ${detail.slice(0, 200)}`;
  return name + words;
}

/** Строка оркестратора `sonnet failed: unsupported` → звено и вид отказа, или null — это не отказ. */
function parseRouteFailure(
  reason: string,
): { readonly side: string; readonly kind: string } | null {
  const failed = /^(.+) failed: (.+)$/.exec(reason);
  if (failed === null) return null;
  return { side: failed[1]!, kind: failed[2]! };
}

/** Отклоняется, когда срабатывает сигнал: у вызова оркестратора своего сигнала нет. */
function whenAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (signal === undefined) return;
    if (signal.aborted) reject(new Error("прервано"));
    signal.addEventListener("abort", () => reject(new Error("прервано")), {
      once: true,
    });
  });
}

/**
 * Облако одной сессии wb: цепочка из настроек и уже потраченные деньги.
 * `makeLinkProvider` — для тестов: поддельный транспорт вместо claude или сервера.
 */
export function createCloud(
  settings: CloudSettings,
  makeLinkProvider: typeof makeProvider = makeProvider,
): Cloud {
  const { links, problems } = parseCloudChain(settings.chain);
  const linkByName = new Map(links.map((l) => [describeLink(l), l]));
  /** Оркестратор пишет про упавшее звено `sonnet failed: unsupported` — переводим на слова. */
  const describeRoute = (reason: string): string => {
    const failure = parseRouteFailure(reason);
    if (failure === null) return reason;
    return describeLinkFailure(
      linkByName.get(failure.side),
      { kind: failure.kind },
      settings,
    );
  };
  let spentUsd = 0;
  const addCost = (usd: number): void => {
    spentUsd += usd;
  };

  /** Почему облачное звено нельзя спросить: облако выключено или бюджет сессии кончился. */
  const cloudBlockedReason = (): string | null => {
    if (!settings.enabled) return "облако выключено (WB_CLOUD=off)";
    if (spentUsd >= settings.budgetUsd)
      return `бюджет сессии исчерпан ($${spentUsd.toFixed(2)} из $${settings.budgetUsd})`;
    return null;
  };
  const unavailableReason = (): string | null => {
    if (!settings.enabled) return "облако выключено (WB_CLOUD=off)";
    if (links.length === 0)
      return problems.length > 0
        ? `WB_CLOUD_CHAIN: ${problems.join("; ")}`
        : "WB_CLOUD_CHAIN пуст";
    return cloudBlockedReason();
  };

  /** Звенья по порядку с политикой escalate: упавшее или ответившее не по форме передаёт ход следующему. */
  const askChain = async (
    chainLinks: readonly CloudLink[],
    request: CloudRequest,
  ): Promise<CloudAnswer> => {
    // Облачные звенья — одна строка очереди на вызов цепочки; локальное звено учитывает fetch.
    const firstRemote = chainLinks.find((link) => link.kind !== "ollama");
    const tracked: RequestHandle | null =
      firstRemote === undefined
        ? null
        : requests.begin({ model: describeLink(firstRemote), place: "cloud" });
    const sides = Object.fromEntries(
      chainLinks.map((link) => [
        describeLink(link),
        makeLinkProvider(link, settings, addCost, (usage) =>
          tracked?.add(usage),
        ),
      ]),
    );
    const failures: string[] = [];
    const chat = orchestrate({
      sides,
      system: request.system,
      policy: { kind: "escalate", accept: (answer) => request.accept(answer) },
      onRoute: (side, reason) => {
        if (reason !== "accepted" && reason !== "only side")
          failures.push(describeRoute(reason));
        if (linkByName.get(side)?.kind !== "ollama") tracked?.rename(side);
      },
    });
    const before = spentUsd;
    try {
      const result = await Promise.race([
        chat.ask(request.prompt, { schema: request.schema }),
        whenAborted(request.signal),
      ]);
      if (!result.ok) {
        if (request.signal?.aborted === true) tracked?.abort();
        else tracked?.fail(result.error.kind);
        const lastFailure = describeLinkFailure(
          chainLinks.at(-1),
          result.error,
          settings,
        );
        return {
          kind: "unavailable",
          reason: [...failures, lastFailure].join("; "),
        };
      }
      if (!request.accept(result.value.text)) {
        tracked?.fail("ответ не по схеме");
        return {
          kind: "unavailable",
          reason: [...failures, `${result.value.side}: ответ не по схеме`].join(
            "; ",
          ),
        };
      }
      tracked?.finish();
      return {
        kind: "answered",
        side: result.value.side,
        text: result.value.text,
        costUsd: spentUsd - before,
      };
    } catch (error) {
      if (request.signal?.aborted === true) tracked?.abort();
      else
        tracked?.fail(error instanceof Error ? error.message : String(error));
      return {
        kind: "unavailable",
        reason: error instanceof Error ? error.message : String(error),
      };
    } finally {
      chat.close();
    }
  };

  const ask = async (request: CloudRequest): Promise<CloudAnswer> => {
    const blocked = unavailableReason();
    if (blocked !== null) return { kind: "unavailable", reason: blocked };
    return askChain(links, request);
  };

  const askLink = async (
    link: CloudLink,
    request: CloudRequest,
  ): Promise<CloudAnswer> => {
    const blocked = link.kind === "ollama" ? null : cloudBlockedReason();
    if (blocked !== null) return { kind: "unavailable", reason: blocked };
    return askChain([link], request);
  };

  return { ask, askLink, spent: () => spentUsd };
}
