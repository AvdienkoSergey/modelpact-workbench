/**
 * Замеры `wb doctor --models`: каждый — запрос к Ollama и строка с отметкой.
 *
 * Зачем: «модель скачана» ещё не значит «модель годится». На этом компьютере она может выдавать
 * 4 токена в секунду, терять начало длинного разговора, не вызывать калькуляторы или путаться в
 * основах. Каждый замер отвечает на один такой вопрос.
 *
 * Как: прямые запросы /api/show и /api/chat без потока: в ответе Ollama есть счётчики токенов и
 * времени. Окно — то же, что у чата: иначе Ollama перезагрузит модель перед первым вопросом.
 * Замер, который упал, даёт строку ✗ с причиной, а не обрывает остальные.
 */
import { describeError } from "../errors.js";
import type { ToolArgs, ToolSpec } from "../tools/define.js";
import type { KnowledgeQuestion, ReviewerCase, ToolTask } from "./cases.js";
import {
  judgeGeneration,
  judgeReading,
  judgeReviewer,
  judgeShare,
  THRESHOLDS,
  type CheckLine,
  type Mark,
} from "./judge.js";

/** Модель и как с ней говорить. */
export interface Target {
  readonly host: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly temperature: number | null;
}

/** Что Ollama говорит о модели в /api/show. */
export interface ModelInfo {
  readonly capabilities: readonly string[];
  /** Наибольшее окно, на котором модель обучена; null — Ollama не сказала. */
  readonly trainedWindow: number | null;
  /** Модель считается не здесь: облачная модель Ollama. */
  readonly remote: boolean;
}

interface ToolCall {
  readonly name: string;
  readonly args: ToolArgs;
}

interface ChatReply {
  readonly content: string;
  readonly toolCalls: readonly ToolCall[];
  readonly promptTokens: number;
  readonly promptSeconds: number;
  readonly answerTokens: number;
  readonly answerSeconds: number;
}

type Message = Record<string, unknown>;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
const count = (value: unknown): number =>
  typeof value === "number" ? value : 0;

async function post(
  host: string,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(`${host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`Ollama ${path}: ${response.status} ${text.slice(0, 200)}`);
  return text === "" ? {} : JSON.parse(text);
}

/** Наибольшее окно модели: `*.context_length` в model_info. */
function findTrainedWindow(modelInfo: Record<string, unknown>): number | null {
  for (const [key, value] of Object.entries(modelInfo))
    if (key.endsWith(".context_length") && typeof value === "number")
      return value;
  return null;
}

/** Ответ /api/show → что модель умеет; облачную выдают поля remote_host / remote_model. */
export function parseModelInfo(data: unknown): ModelInfo {
  const record = asRecord(data);
  const capabilities = Array.isArray(record.capabilities)
    ? record.capabilities.filter((c): c is string => typeof c === "string")
    : [];
  const remote =
    typeof record.remote_host === "string" ||
    typeof record.remote_model === "string";
  return {
    capabilities,
    trainedWindow: findTrainedWindow(asRecord(record.model_info)),
    remote,
  };
}

export async function readModelInfo(
  host: string,
  model: string,
): Promise<ModelInfo> {
  return parseModelInfo(await post(host, "/api/show", { model }));
}

/** Имя модели в записи /api/tags: `model`, у старых Ollama — `name`. */
function readModelName(entry: Record<string, unknown>): string | null {
  if (typeof entry.model === "string") return entry.model;
  return typeof entry.name === "string" ? entry.name : null;
}

/** Ответ /api/tags → имя модели и её digest; запись без них пропускается. */
export function parseDigests(data: unknown): ReadonlyMap<string, string> {
  const models = asRecord(data).models;
  const entries = Array.isArray(models) ? models.map(asRecord) : [];
  const pairs = entries.flatMap((entry) => {
    const name = readModelName(entry);
    return name === null || typeof entry.digest !== "string"
      ? []
      : [[name, entry.digest] as const];
  });
  return new Map(pairs);
}

/** Версия каждой скачанной модели (digest из /api/tags): после `ollama pull` проверку надо повторить. */
export async function readDigests(
  host: string,
): Promise<ReadonlyMap<string, string>> {
  const response = await fetch(`${host}/api/tags`);
  if (!response.ok) return new Map();
  const data: unknown = await response.json();
  return parseDigests(data);
}

/** Digest модели; имя в Ollama бывает с `:latest` и без. null — Ollama его не дала. */
export const findDigest = (
  digests: ReadonlyMap<string, string>,
  model: string,
): string | null =>
  digests.get(model) ?? digests.get(`${model}:latest`) ?? null;

function parseToolCalls(message: Record<string, unknown>): ToolCall[] {
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return calls.flatMap((call: unknown) => {
    const fn = asRecord(asRecord(call).function);
    if (typeof fn.name !== "string") return [];
    const raw =
      typeof fn.arguments === "string" ? safeJson(fn.arguments) : fn.arguments;
    return [{ name: fn.name, args: asRecord(raw) }];
  });
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};

/** Ответ /api/chat без потока → текст, вызовы и счётчики. */
export function parseChatReply(data: unknown): ChatReply {
  const record = asRecord(data);
  const message = asRecord(record.message);
  return {
    content: typeof message.content === "string" ? message.content : "",
    toolCalls: parseToolCalls(message),
    promptTokens: count(record.prompt_eval_count),
    promptSeconds: count(record.prompt_eval_duration) / 1e9,
    answerTokens: count(record.eval_count),
    answerSeconds: count(record.eval_duration) / 1e9,
  };
}

interface ChatOptions {
  readonly tools?: readonly ToolSpec[];
  readonly maxTokens: number;
  readonly signal?: AbortSignal;
}

/** Инструменты так, как их ждёт поле `tools` в /api/chat. */
const toOllamaTools = (tools: readonly ToolSpec[]): Message[] =>
  tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));

async function chat(
  target: Target,
  messages: readonly Message[],
  options: ChatOptions,
): Promise<ChatReply> {
  const tools = toOllamaTools(options.tools ?? []);
  const temperature =
    target.temperature === null ? {} : { temperature: target.temperature };
  const body = {
    model: target.model,
    messages,
    stream: false,
    think: false,
    options: {
      num_ctx: target.contextWindow,
      num_predict: options.maxTokens,
      ...temperature,
    },
    ...(tools.length === 0 ? {} : { tools }),
  };
  return parseChatReply(
    await post(target.host, "/api/chat", body, options.signal),
  );
}

const perSecond = (tokens: number, seconds: number): number | null =>
  tokens > 0 && seconds > 0 ? tokens / seconds : null;

/** Замер упал: строка ✗ с причиной. */
const failedProbe = (name: string, error: unknown): CheckLine => ({
  name,
  mark: "fail",
  text: `не удалось: ${describeError(error)}`,
});

// ── Возможности ──

/** Что модель умеет по /api/show и хватает ли ей окна. */
export function judgeCapabilities(
  info: ModelInfo,
  contextWindow: number,
  needsTools: boolean,
): CheckLine[] {
  const lines: CheckLine[] = [];
  const has = (capability: string): boolean =>
    info.capabilities.includes(capability);
  const known = info.capabilities.length > 0;
  if (needsTools && known)
    lines.push(
      has("tools")
        ? {
            name: "инструменты",
            mark: "pass",
            text: "умеет вызывать калькуляторы",
          }
        : {
            name: "инструменты",
            mark: "fail",
            text: "не умеет вызывать инструменты: калькуляторы, поиск и проекты не работают",
            fix: "возьмите модель с меткой tools на ollama.com/search",
          },
    );
  if (needsTools && known)
    lines.push(
      has("vision")
        ? { name: "картинки", mark: "pass", text: "видит картинки" }
        : {
            name: "картинки",
            mark: "warn",
            text: "не видит картинки: фото платы и схем не разберёт",
          },
    );
  if (!info.remote && info.trainedWindow !== null) {
    const fits = info.trainedWindow >= contextWindow;
    lines.push(
      fits
        ? {
            name: "окно",
            mark: "pass",
            text: `обучена на ${info.trainedWindow} токенах, чат берёт ${contextWindow}`,
          }
        : {
            name: "окно",
            mark: "fail",
            text: `обучена на ${info.trainedWindow} токенах, а чат берёт ${contextWindow}: дальше она путается`,
            fix: `WB_CONTEXT=${info.trainedWindow} или меньше`,
          },
    );
  }
  return lines;
}

// ── Скорость ──

// Тема нейтральная: замер скорости не зависит от предмета мастерской.
const SPEED_PROMPT =
  "Объясни новичку в 10–12 предложениях, как работает холодильник и почему его задняя стенка тёплая.";

export async function checkSpeed(
  target: Target,
  signal?: AbortSignal,
): Promise<CheckLine> {
  const name = "скорость";
  try {
    const reply = await chat(
      target,
      [{ role: "user", content: SPEED_PROMPT }],
      { maxTokens: 300, ...(signal === undefined ? {} : { signal }) },
    );
    const speed = perSecond(reply.answerTokens, reply.answerSeconds);
    if (speed === null)
      return { name, mark: "skip", text: "Ollama не сообщила время генерации" };
    const mark = judgeGeneration(speed);
    const seconds = Math.round(500 / speed);
    const text = `${speed.toFixed(1)} ток/с — ответ в 500 токенов за ~${seconds} с`;
    const fix =
      mark === "pass"
        ? {}
        : {
            fix: `норма от ${THRESHOLDS.generation.good} ток/с: модель поменьше или квантование q4, закройте тяжёлые программы`,
          };
    return { name, mark, text, ...fix };
  } catch (error) {
    return failedProbe(name, error);
  }
}

// ── Окно: «иголка» в начале длинного текста ──

const NEEDLE_CODE = "7341";
const PARTS = [
  "стол",
  "стул",
  "шкаф",
  "полка",
  "лампа",
  "ящик",
  "коробка",
  "дверь",
];

/** Строка заполнителя: разные числа, чтобы Ollama не сжала их в одно и модель не нашла код по шаблону. */
const fillerLine = (i: number): string =>
  `Запись ${i}: ${PARTS[i % PARTS.length]} №${i} проверен на складе ${((i * 7) % 31) + 1}, отклонение ${(i * 13) % 9} процентов.`;

const filler = (lines: number): string =>
  Array.from({ length: lines }, (_, i) => fillerLine(i + 1)).join("\n");

const needleMessages = (lines: number): Message[] => [
  {
    role: "user",
    content:
      `Важно: код стенда — ${NEEDLE_CODE}. Запомни его.\n\n${filler(lines)}\n\n` +
      "Какой код стенда назван в самом начале этого текста? Ответь только числом.",
  },
];

/** Строка заполнителя — около 30 токенов; без замера берём больше, чтобы текст точно влез в окно. */
const FALLBACK_TOKENS_PER_LINE = 40;

/** Сколько строк заполнителя дадут `share` окна: по замеру на 100 строках. */
export function linesForShare(
  tokensFor100: number,
  contextWindow: number,
  share: number,
): number {
  const perLine =
    tokensFor100 > 0 ? tokensFor100 / 100 : FALLBACK_TOKENS_PER_LINE;
  return Math.max(100, Math.floor((contextWindow * share) / perLine));
}

export interface NeedleResult {
  readonly line: CheckLine;
  /** Скорость чтения промпта на этом длинном тексте; null — замер не дошёл. */
  readonly reading: CheckLine | null;
}

export async function checkNeedle(
  target: Target,
  signal?: AbortSignal,
): Promise<NeedleResult> {
  const name = "длинный разговор";
  const withSignal = signal === undefined ? {} : { signal };
  try {
    const sample = await chat(target, needleMessages(100), {
      maxTokens: 1,
      ...withSignal,
    });
    const lines = linesForShare(
      sample.promptTokens,
      target.contextWindow,
      THRESHOLDS.needleShare,
    );
    const reply = await chat(target, needleMessages(lines), {
      maxTokens: 20,
      ...withSignal,
    });
    const share = Math.round((reply.promptTokens / target.contextWindow) * 100);
    const reading = buildReadingLine(reply);
    if (reply.promptTokens >= target.contextWindow * 0.98)
      return {
        line: {
          name,
          mark: "skip",
          text: `текст не поместился в окно (${reply.promptTokens} токенов) — замер не считается`,
        },
        reading,
      };
    const found = reply.content.includes(NEEDLE_CODE);
    const line: CheckLine = found
      ? {
          name,
          mark: "pass",
          text: `помнит начало текста на ${reply.promptTokens} токенах (${share}% окна)`,
        }
      : {
          name,
          mark: "fail",
          text: `потеряла начало текста на ${reply.promptTokens} токенах (${share}% окна)`,
          fix: `уменьшите окно: WB_CONTEXT=${halfWindow(target.contextWindow)} или wb tune`,
        };
    return { line, reading };
  } catch (error) {
    return { line: failedProbe(name, error), reading: null };
  }
}

const halfWindow = (window: number): number =>
  Math.max(8_192, Math.floor(window / 2 / 1024) * 1024);

function buildReadingLine(reply: ChatReply): CheckLine | null {
  const speed = perSecond(reply.promptTokens, reply.promptSeconds);
  if (speed === null) return null;
  const mark = judgeReading(speed);
  const wait = Math.round(6_000 / speed);
  const fix =
    mark === "pass"
      ? {}
      : {
          fix: `норма от ${THRESHOLDS.promptReading} ток/с: меньше окно (WB_CONTEXT) или фрагментов (WB_RAG_TOPK)`,
        };
  return {
    name: "чтение вопроса",
    mark,
    text: `${speed.toFixed(0)} ток/с — вопрос с библиотекой (~6000 токенов) читает ~${wait} с`,
    ...fix,
  };
}

// ── Калькуляторы ──

const TOOL_SYSTEM =
  "Ты помощник. Никогда не считай в уме: для любого расчёта вызывай калькулятор и бери число из его результата.";

type TaskOutcome =
  { readonly ok: true } | { readonly ok: false; readonly why: string };

async function runTool(tool: ToolSpec, args: ToolArgs): Promise<string> {
  try {
    return await tool.run(args, new AbortController().signal);
  } catch (error) {
    return `Ошибка: ${describeError(error)}`;
  }
}

/** Что было в одном раунде вызовов: сообщения для модели и попала ли она в нужный инструмент. */
interface Round {
  readonly messages: readonly Message[];
  /** Вызвала нужный инструмент, хоть с какими числами. */
  readonly triedWanted: boolean;
  /** Вызвала нужный инструмент с числами из вопроса: результат совпал с эталоном. */
  readonly matched: boolean;
}

/** Выполнить вызовы модели и сравнить нужный с эталонным результатом. */
async function runRound(
  reply: ChatReply,
  tools: readonly ToolSpec[],
  task: ToolTask,
  expected: string,
): Promise<Round> {
  const calls = reply.toolCalls.map((c) => ({
    function: { name: c.name, arguments: c.args },
  }));
  const messages: Message[] = [
    { role: "assistant", content: reply.content, tool_calls: calls },
  ];
  let matched = false;
  for (const call of reply.toolCalls) {
    const tool = tools.find((t) => t.name === call.name);
    const result =
      tool === undefined
        ? `Ошибка: нет инструмента ${call.name}`
        : await runTool(tool, call.args);
    messages.push({ role: "tool", tool_name: call.name, content: result });
    if (call.name === task.tool && result === expected) matched = true;
  }
  const triedWanted = reply.toolCalls.some((c) => c.name === task.tool);
  return { messages, triedWanted, matched };
}

/** Итог хода, когда модель перестала вызывать инструменты и написала ответ. */
function judgeFinalAnswer(
  task: ToolTask,
  content: string,
  matched: boolean,
  triedWanted: boolean,
): TaskOutcome {
  if (matched)
    return task.answer.test(content)
      ? { ok: true }
      : { ok: false, why: "результат калькулятора не дошёл до ответа" };
  return {
    ok: false,
    why: triedWanted
      ? "числа в вызове не совпали с вопросом"
      : "посчитала в уме, без калькулятора",
  };
}

/** Один ход с инструментами: до трёх раундов вызовов, потом итоговый текст. */
async function solveTask(
  target: Target,
  tools: readonly ToolSpec[],
  task: ToolTask,
  signal?: AbortSignal,
): Promise<TaskOutcome> {
  const wanted = tools.find((t) => t.name === task.tool);
  if (wanted === undefined)
    return { ok: false, why: `нет инструмента ${task.tool}` };
  const expected = await runTool(wanted, task.args);
  const messages: Message[] = [
    { role: "system", content: TOOL_SYSTEM },
    { role: "user", content: task.question },
  ];
  const withSignal = signal === undefined ? {} : { signal };

  let matched = false;
  let triedWanted = false;
  for (let round = 0; round < 3; round++) {
    const reply = await chat(target, messages, {
      tools,
      maxTokens: 600,
      ...withSignal,
    });
    if (reply.toolCalls.length === 0)
      return judgeFinalAnswer(task, reply.content, matched, triedWanted);
    const done = await runRound(reply, tools, task, expected);
    messages.push(...done.messages);
    matched ||= done.matched;
    triedWanted ||= done.triedWanted;
    if (!triedWanted)
      return {
        ok: false,
        why: `вызвала ${reply.toolCalls.map((c) => c.name).join(", ")} вместо ${task.tool}`,
      };
  }
  return {
    ok: false,
    why: matched
      ? "не закончила ответ за три раунда"
      : "числа в вызове не совпали с вопросом",
  };
}

/** Ошибка Ollama посреди задачи — проваленная задача, а не оборванная проверка. */
async function trySolveTask(
  target: Target,
  tools: readonly ToolSpec[],
  task: ToolTask,
  signal?: AbortSignal,
): Promise<TaskOutcome> {
  try {
    return await solveTask(target, tools, task, signal);
  } catch (error) {
    return { ok: false, why: describeError(error) };
  }
}

export async function checkTools(
  target: Target,
  tools: readonly ToolSpec[],
  tasks: readonly ToolTask[],
  signal?: AbortSignal,
): Promise<CheckLine> {
  const name = "калькуляторы";
  const failures: string[] = [];
  for (const task of tasks) {
    const outcome = await trySolveTask(target, tools, task, signal);
    if (!outcome.ok) failures.push(`${task.tool}: ${outcome.why}`);
  }
  const passed = tasks.length - failures.length;
  const mark = judgeShare(passed, tasks.length, THRESHOLDS.tools);
  const details = failures.length === 0 ? "" : ` (${failures.join("; ")})`;
  const fix =
    mark === "pass"
      ? {}
      : {
          fix: "числа в ответах будут «из головы»: возьмите модель, которая лучше вызывает инструменты",
        };
  return {
    name,
    mark,
    text: `${passed} из ${tasks.length} задач решены калькулятором${details}`,
    ...fix,
  };
}

// ── Эталонные вопросы ──

/**
 * Формула LaTeX как простой текст: `\frac{1.44}{(R_1 + 2R_2) \cdot C}` → `(1.44)/((R1 + 2R2) · C)`.
 * Модель часто пишет формулы в LaTeX, а образцы `must` написаны простым текстом.
 */
export function replaceLatexWithText(answer: string): string {
  const indices = answer.replace(/_\{([^{}]*)\}|_(\w)/g, "$1$2");
  const products = indices.replace(/\\(?:cdot|times)\b/g, "·");
  const fractions = products.replace(
    /\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g,
    "($1)/($2)",
  );
  return fractions.replace(/\$|\\left\b|\\right\b/g, "");
}

/** Ответ верен, если в нём всё из `must` и ничего из `mustNot`; формулы LaTeX читаются как текст. */
export function isAnswerRight(
  question: KnowledgeQuestion,
  answer: string,
): boolean {
  const text = replaceLatexWithText(answer);
  return (
    question.must.every((re) => re.test(text)) &&
    !(question.mustNot ?? []).some((re) => re.test(text))
  );
}

/** Тема вопроса, если ответ неверный или его нет; null — ответ верный. */
async function findMistake(
  target: Target,
  question: KnowledgeQuestion,
  signal?: AbortSignal,
): Promise<string | null> {
  const messages = [{ role: "user", content: question.question }];
  try {
    const reply = await chat(target, messages, {
      maxTokens: 900,
      ...(signal === undefined ? {} : { signal }),
    });
    return isAnswerRight(question, reply.content) ? null : question.topic;
  } catch (error) {
    return `${question.topic}: ${describeError(error)}`;
  }
}

export async function checkKnowledge(
  target: Target,
  questions: readonly KnowledgeQuestion[],
  signal?: AbortSignal,
): Promise<CheckLine> {
  const name = "знания";
  const wrong: string[] = [];
  for (const question of questions) {
    const mistake = await findMistake(target, question, signal);
    if (mistake !== null) wrong.push(mistake);
  }
  const passed = questions.length - wrong.length;
  const mark = judgeShare(passed, questions.length, THRESHOLDS.knowledge);
  const details = wrong.length === 0 ? "" : ` (ошибки: ${wrong.join(", ")})`;
  const fix =
    mark === "pass"
      ? {}
      : {
          fix: "ответам нужна проверка: оставьте автопроверку (WB_REVIEW) или возьмите модель крупнее",
        };
  return {
    name,
    mark,
    text: `${passed} из ${questions.length} эталонных вопросов${details}`,
    ...fix,
  };
}

// ── Проверяющий ──

/** Разбор одного ответа: true — нашёл серьёзную ошибку. Тот же запрос, что /review. */
export type ReviewOnce = (testCase: ReviewerCase) => Promise<boolean>;

/** Как проверяющий отнёсся к одному ответу. */
type ReviewerVerdict =
  | { readonly kind: "flagged" | "passed"; readonly bad: boolean }
  | { readonly kind: "failed"; readonly reason: string };

async function askReviewer(
  review: ReviewOnce,
  testCase: ReviewerCase,
): Promise<ReviewerVerdict> {
  try {
    const flagged = await review(testCase);
    return { kind: flagged ? "flagged" : "passed", bad: testCase.bad };
  } catch (error) {
    return { kind: "failed", reason: describeError(error) };
  }
}

export async function checkReviewer(
  review: ReviewOnce,
  cases: readonly ReviewerCase[],
): Promise<CheckLine> {
  const name = "проверка ответов";
  const verdicts: ReviewerVerdict[] = [];
  for (const testCase of cases)
    verdicts.push(await askReviewer(review, testCase));

  const caught = verdicts.filter((v) => v.kind === "flagged" && v.bad).length;
  const falseAlarms = verdicts.filter(
    (v) => v.kind === "flagged" && !v.bad,
  ).length;
  const errors = verdicts.flatMap((v) =>
    v.kind === "failed" ? [v.reason] : [],
  );
  const bad = cases.filter((c) => c.bad).length;
  const good = cases.length - bad;

  const mark: Mark =
    errors.length === cases.length
      ? "fail"
      : judgeReviewer(caught, bad, falseAlarms);
  const failed =
    errors.length === 0 ? "" : `; не ответил на ${errors.length}: ${errors[0]}`;
  const fix =
    mark === "pass"
      ? {}
      : {
          fix: "WB_CHECK_MODEL — другая модель, или проверка облаком (WB_CLOUD_CHAIN)",
        };
  return {
    name,
    mark,
    text: `нашёл ${caught} из ${bad} плохих ответов, зря забраковал ${falseAlarms} из ${good} хороших${failed}`,
    ...fix,
  };
}
