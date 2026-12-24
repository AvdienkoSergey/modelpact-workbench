/**
 * Сердце мастерской: одна сессия modelpact с основной моделью плюс инструменты, база знаний
 * и вложения.
 *
 * Зачем: держит в одном месте всё, что модель получает в чате: системный промпт, инструменты
 * предмета, поиск по библиотеке, вложения и факты каждого хода, которые потом нужны проверкам
 * ответа и конспекту.
 *
 * Как — слои снизу вверх:
 *   Ollama  ←  modelpact-providers (makeOllamaProvider)  ←  modelpact (AiSession)
 *   + инструменты (Tool из modelpact, нативные вызовы)  + bge-m3 и SQLite для поиска
 */
import { extname } from "node:path";

import {
  contextUsage,
  tokens,
  type AiFailure,
  type AiMessage,
  type AiProvider,
  type AiSession,
  type ContextUsage,
  type ImageInput,
  type JsonSchema,
  type ModelAccess,
} from "modelpact";
import { makeOllamaProvider } from "modelpact-providers";

import { config, type ThinkMode } from "../config.js";
import { cite, expandToPages, searchKnowledge } from "../kb/search.js";
import {
  buildGradePrompt,
  GRADE_SCHEMA,
  type Grade,
  type GradedSearch,
  parseGrade,
  searchGraded,
} from "./grade.js";
import type { Hit, KnowledgeStore } from "../kb/store.js";
import { CALCULATE_TOOL } from "../tools/calculate.js";
import {
  LOAD_SKILL_TOOL,
  makeToolGroups,
  makeTools,
  type ToolContext,
} from "../tools/index.js";
import {
  estimateTokens,
  listSkills,
  readAgentRules,
  type Skill,
} from "../skills.js";
import { saveCurrentProject } from "../tools/workspace.js";
import {
  inlineDocuments,
  type Attachment,
  type ImageAttachment,
} from "./attachments.js";
import {
  buildDiagramRules,
  DIAGRAM_RULES_TAG,
  isDiagramRequested,
} from "../diagrams/index.js";
import type { Fragment, TurnFacts } from "./check.js";
import { CORRECTION_TAG } from "./auto-review.js";
import {
  isFileWriteRequest,
  WRITE_HINT_PROMPT,
  WRITE_HINT_TAG,
} from "./claims.js";
import { stripLeaks } from "./leaks.js";
import {
  appendRemarksToTurn,
  FACTS_SUMMARY,
  renderRemarks,
  type Remark,
} from "../notes.js";
import { Conversation } from "./conversation.js";
import type {
  Subject,
  SubjectMessage,
  SubjectReply,
  SubjectTurn,
} from "../subject.js";
import { describeError } from "../errors.js";
import { embed, withTemperature, type ChatPrefix } from "../ollama.js";
import { trackOllama, withDefaultLayer, withLayer } from "../requests.js";
import { cutOfferTail } from "./tail.js";
import {
  buildSignalsPrompt,
  needsWholePages,
  parseSignals,
  SIGNALS_SCHEMA,
  type QuestionSignal,
} from "./signals.js";
import {
  describeToolForSearch,
  isSameToolSet,
  pickToolNames,
  scoreTools,
  type ToolVector,
} from "./tool-pick.js";
import {
  buildExamplesBlock,
  buildTurnRulesBlock,
  DEFAULT_RULES,
  EXAMPLES_TAG,
  listInstructionTexts,
  mergeRules,
  parseRules,
  hasSignalRules,
  pickExamples,
  pickTurnRules,
  TURN_RULES_TAG,
  type Rule,
} from "../rules.js";

export const describeFailure = (failure: AiFailure): string => {
  if ("detail" in failure) return failure.detail;
  if ("reason" in failure && typeof failure.reason === "string")
    return failure.reason;
  if (failure.kind === "unsupported")
    return "Ollama не отвечает. Запущена ли она? (ollama serve или приложение Ollama)";
  if (failure.kind === "context-overflow")
    return "контекст переполнен — сделайте /compact или /new";
  return failure.kind;
};

export interface WorkbenchIO {
  readonly confirm: ToolContext["confirm"];
  readonly onCall: ToolContext["onCall"];
  readonly onResult: ToolContext["onResult"];
  readonly warn: (text: string) => void;
  /** Картинка от инструмента; без неё (тесты) картинки молча пропускаются. */
  readonly showImage?: ToolContext["showImage"];
  /** Разговор закончился (/open, /new, /project, /compact): его фоновые задачи решают, куда им теперь. */
  readonly endConversation?: (ended: Conversation) => void;
}

interface TurnBase {
  /** Думала ли (рассуждала ли) модель в этом ходе. */
  readonly thought: boolean;
  readonly sources: readonly Hit[];
}

export type TurnResult =
  | (TurnBase & {
      readonly ok: true;
      /** Ответ упёрся в потолок длины (config.maxTokens) и обрезан. */
      readonly truncated: boolean;
      /** Срезанный хвост «Хочешь…?» (chat/tail.ts): на экране он был, в истории и конспекте его нет. */
      readonly cutTail: string | null;
    })
  | (TurnBase & { readonly ok: false; readonly error: string });

/** Запас окна на сам вопрос и фрагменты библиотеки (autoTopK × ~1000 знаков) в токенах. */
const QUESTION_RESERVE = 3_000;

/** Доля окна, которую /open отдаёт истории конспекта вместе с инструкцией. */
const HISTORY_SHARE = 0.7;

const SOURCES_TAG = /\n*<библиотека>[\s\S]*?<\/библиотека>/g;
const ATTACH_TAG = /\n*<вложение файл="([^"]*)">[\s\S]*?<\/вложение>/g;

/** «Подумай» в вопросе включает рассуждения модели на этот ход. */
export const wantsThinking = (text: string): boolean =>
  /(^|[^\p{L}])подумай/iu.test(text);

/**
 * Слова, которые сами включают рассуждения (режим auto): поиск неисправности, выбор и проектирование.
 * Расчётов здесь нет — их делают калькуляторы, а рассуждения их только тормозят.
 */
export const THINK_TRIGGERS = [
  "не работает",
  "не светится",
  "греется",
  "перегрев",
  "сгорел",
  "глючит",
  "сбрасывается",
  "как собрать",
  "как сделать",
  "что выбрать",
  "что лучше",
  "сравни",
  "спроектируй",
];
/** Вопрос длиннее этого — скорее всего задача с условиями: тоже думаем. */
export const THINK_LONG_CHARS = 300;

export type { ThinkMode };

/** Почему модель будет думать в этом ходе, или null, если ответит быстро. */
export function thinkingReason(
  question: string,
  mode: ThinkMode,
): string | null {
  if (mode === "on") return "/think on";
  if (wantsThinking(question)) return "«Подумай»";
  if (mode === "off") return null;
  const text = question.toLowerCase().replace(/ё/g, "е");
  const word = THINK_TRIGGERS.find((w) => text.includes(w));
  if (word !== undefined) return `ключевое слово «${word}»`;
  if (question.trim().length > THINK_LONG_CHARS) return "длинный вопрос";
  return null;
}

/** Результат калькулятора в одну строку: непустые строки через « · ». */
const joinResultLines = (result: string): string =>
  result
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" · ");

/**
 * Короткий след хода для конспекта: какие калькуляторы с какими параметрами работали и что
 * вернули, какие фрагменты библиотеки получила модель. По нему потом сверяют цитаты и числа.
 */
function factsBlock(facts: TurnFacts | undefined): string {
  if (
    facts === undefined ||
    (facts.tools.length === 0 && facts.fragments.length === 0)
  )
    return "";
  const lines = [
    ...facts.tools.map(
      (t) =>
        `- ⚙ \`${t.name}(${JSON.stringify(t.args)})\` → ${joinResultLines(t.result)}`,
    ),
    ...facts.fragments.map((f) => `- 📚 [${f.n}] ${f.cite}`),
  ];
  return `\n\n<details><summary>${FACTS_SUMMARY}</summary>\n\n${lines.join("\n")}\n</details>`;
}

/** Сообщение без служебных вставок — для конспекта и журнала. */
export const plainText = (content: string): string =>
  stripLeaks(content)
    .replace(SOURCES_TAG, "")
    .replace(DIAGRAM_RULES_TAG, "")
    .replace(WRITE_HINT_TAG, "")
    .replace(CORRECTION_TAG, "")
    .replace(TURN_RULES_TAG, "")
    .replace(EXAMPLES_TAG, "")
    .replace(ATTACH_TAG, (_, name: string) => `\n[вложение: ${name}]`)
    .trim();

/**
 * Параметры хода через контракт modelpact: думать ли (`think` в Ollama) и потолок длины ответа
 * (`num_predict`, config.maxTokens; 0 — без потолка). `reasoning` задаём всегда: без поля gemma4
 * думает в каждом ходе, а это в 3–5 раз медленнее.
 */
const turnOptions = (
  reasoning: boolean,
): { reasoning: boolean; maxTokens?: number } =>
  config.maxTokens > 0
    ? { reasoning, maxTokens: config.maxTokens }
    : { reasoning };

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Картинка-вложение как `ImageInput`; Ollama тип не читает, а другой провайдер может. */
const toImageInput = (attachment: ImageAttachment): ImageInput => ({
  mimeType: IMAGE_TYPES[extname(attachment.path).toLowerCase()] ?? "image/png",
  base64: attachment.base64,
});

/** Пустой вопрос с вложением значит «посмотри на него». */
function fillEmptyQuestion(text: string, hasImages: boolean): string {
  if (text.trim() !== "") return text;
  return hasImages
    ? "Посмотри на изображение и опиши, что на нём."
    : "Посмотри вложение.";
}

/** Инструменты сессии: все или подобранные под вопрос по именам. */
type ToolSet =
  | { readonly kind: "all" }
  | { readonly kind: "picked"; readonly names: readonly string[] };

/** Векторы описаний инструментов по группам: подбор берёт лучшие из каждой. */
interface ToolVectors {
  readonly subject: readonly ToolVector[];
  readonly core: readonly ToolVector[];
}

/** Просьба записать файл: эти инструменты нужны, даже если описание не похоже на вопрос. */
const FILE_TOOLS = ["read_project_file", "write_project_file"];

/** Автопоиск хода: выключен (просьба о файле, служебный ход) или сделан, с находками или без. */
type LibrarySearch =
  | { readonly kind: "off" }
  | { readonly kind: "searched"; readonly hits: readonly Hit[] };

const NOTHING_FOUND_BLOCK =
  "\n\n<библиотека>\nПоиск по библиотеке по этому вопросу ничего не нашёл. " +
  "Если отвечаешь из общих знаний, пометь это и не ставь ссылок на книги.\n</библиотека>";

function buildSourcesBlock(search: LibrarySearch): string {
  if (search.kind === "off") return "";
  if (search.hits.length === 0) return NOTHING_FOUND_BLOCK;
  const fragments = search.hits
    .map((hit, i) => `[${i + 1}] (${cite(hit)})\n${hit.text}`)
    .join("\n\n");
  return (
    "\n\n<библиотека>\nФрагменты из библиотеки, найденные по этому вопросу. Опирайся на них, если они по делу, и ссылайся на источник.\n" +
    fragments +
    "\n</библиотека>"
  );
}

/** Что сработало на вопрос из rules.md: правила хода и образцы ответа. */
interface FiredRules {
  readonly turnRules: readonly Rule[];
  readonly examples: readonly Rule[];
}

/** Сообщение модели: вопрос, тексты вложений, фрагменты библиотеки, правила схемы, подсказка о файле, правила хода, образцы и поправка проверки. */
function buildInput(
  question: string,
  attachments: readonly Attachment[],
  search: LibrarySearch,
  correction: string | null,
  subjectDiagramRules: string,
  fired: FiredRules,
): string {
  const diagramRules = isDiagramRequested(question)
    ? `\n\n${buildDiagramRules(subjectDiagramRules)}`
    : "";
  const writeHint = isFileWriteRequest(question)
    ? `\n\n${WRITE_HINT_PROMPT}`
    : "";
  const corrected = correction === null ? "" : `\n\n${correction}`;
  return (
    question +
    inlineDocuments(attachments) +
    buildSourcesBlock(search) +
    diagramRules +
    writeHint +
    buildTurnRulesBlock(fired.turnRules) +
    buildExamplesBlock(fired.examples) +
    corrected
  );
}

const textsOf = (attachments: readonly Attachment[]): string[] =>
  attachments.filter((a) => a.kind === "text").map((a) => a.text);

/** Сообщение для предмета: слова человека и модели без дописанного ядром. */
const toSubjectMessage = (message: AiMessage): SubjectMessage => ({
  role: message.role === "assistant" ? "assistant" : "user",
  text: plainText(message.content),
});

/** У ошибки modelpact есть `failure` — её описание понятнее, чем message. */
function describeThrown(error: unknown): string {
  if (typeof error === "object" && error !== null && "failure" in error)
    return describeFailure((error as { failure: AiFailure }).failure);
  return describeError(error);
}

/** Сначала пробуем с картинками; модель без зрения (по /api/show) их не возьмёт — тогда только текст. */
async function requestAccess(
  provider: AiProvider,
  tools: ReturnType<typeof makeTools>,
): Promise<{ access: ModelAccess; seesImages: boolean }> {
  const withTools = tools.length > 0 ? { tools } : {};
  const withImages = await provider.access({
    ...withTools,
    inputs: [{ type: "image" }],
  });
  const seesImages = withImages.kind !== "unavailable";
  const reason = withImages.kind === "unavailable" ? withImages.reason : null;
  const refusedImages =
    reason?.kind === "unsupported-config" &&
    reason.modalities?.includes("image") === true;
  if (!refusedImages) return { access: withImages, seesImages };
  const textOnly = await provider.access(withTools);
  return { access: textOnly, seesImages };
}

/** Отдельная сессия без истории и инструментов — для служебных запросов. */
async function openSideSession(
  model: string,
  contextWindow: number,
  fetch: typeof globalThis.fetch,
): Promise<
  { kind: "opened"; session: AiSession } | { kind: "failed"; problem: string }
> {
  const provider = makeOllamaProvider({
    model,
    host: config.host,
    contextWindow,
    fetch,
  });
  const access = await provider.access();
  if (access.kind === "unavailable")
    return { kind: "failed", problem: describeFailure(access.reason) };
  if (access.kind === "needs-download")
    return { kind: "failed", problem: "модель не скачана" };
  const opened = await access.open();
  if (!opened.ok)
    return { kind: "failed", problem: describeFailure(opened.error) };
  return { kind: "opened", session: opened.value };
}

function buildSummaryPrompt(
  rules: string,
  focus: string,
  wish: string,
  text: string,
): string {
  const rulesPart = rules === "" ? "" : `Мои правила:\n${rules}\n\n`;
  const wishPart =
    wish === ""
      ? ""
      : `Пожелание к этой выжимке (важнее общих правил): ${wish}\n\n`;
  return (
    rulesPart +
    focus +
    " " +
    "Markdown, по пунктам, без вступления и без обращения ко мне. Блоки ```mermaid не переписывай и не пересказывай — схемы перенесут в выжимку отдельно. Мои вопросы и список источников отдельными разделами не пиши — программа добавит их сама; ссылки [файл, стр.] внутри пунктов оставляй.\n\n" +
    wishPart +
    text
  );
}

const describeCatalogEntry = (skill: Skill): string =>
  `- ${skill.name}: ${skill.description}`;

/** Правила ядра и предмета вместе и что не так в файле предмета. */
function readSubjectRules(subject: Subject): {
  readonly rules: Rule[];
  readonly problems: readonly string[];
} {
  const parsed = parseRules(subject.rules ?? "");
  return {
    rules: mergeRules(DEFAULT_RULES, parsed.rules),
    problems: parsed.problems,
  };
}

/** Факты ответа и его адрес: разговор и номер в его истории (chat/conversation.ts). */
export type AnsweredTurn = TurnFacts & {
  readonly index: number;
  readonly conversation: Conversation;
  /** Признаки вопроса: по «нужен_расчёт» решение проверяют слои (chat/solution.ts). */
  readonly signals: readonly QuestionSignal[];
};

/** Куда легли замечания проверки к ответу. */
export type RemarkPlace =
  /** В память разговора: уйдут в конспект при сохранении. */
  | { readonly kind: "memory" }
  /** Ответ уже в конспекте: дописаны прямо в файл под ход. */
  | { readonly kind: "note"; readonly path: string }
  /** Ответ не сохранён и разговор сменился, конспект удалён или ход из него убран. */
  | { readonly kind: "lost"; readonly reason: string };

/** Всё, что ход знает до вызова модели. */
interface PreparedTurn {
  readonly question: string;
  readonly input: string;
  readonly images: readonly ImageAttachment[];
  readonly attachments: readonly Attachment[];
  readonly sources: Hit[];
  /** Тексты правил хода, которые ушли с вопросом. */
  readonly rules: readonly string[];
  readonly thought: boolean;
  readonly askedAt: string;
}

export class Workbench {
  readonly store: KnowledgeStore;
  readonly #io: WorkbenchIO;
  readonly #subject: Subject;
  /** Модель приняла картинки при открытии сессии (modelpact: inputs image); без зрения сессия только текстовая. */
  #seesImages = false;
  #session: AiSession | null = null;
  /** Инструкция и инструменты, с которыми открыта сессия; прогрев читает те же. */
  #opened: {
    readonly system: string;
    readonly tools: ChatPrefix["tools"];
  } | null = null;
  #toolsEnabled = true;
  /** Какие инструменты в сессии: все или подобранные под вопрос (до первого вопроса — ни одного). */
  #toolSet: ToolSet = config.toolPick.enabled
    ? { kind: "picked", names: [] }
    : { kind: "all" };
  /** Векторы описаний инструментов: считаются один раз, при первом подборе. */
  #toolVectors: ToolVectors | null = null;
  #project: string | null = null;
  /** Время каждого сообщения истории (ISO) — для дат в конспекте. */
  #times: string[] = [];
  /** Конспект, к которому привязан чат; null — не привязан. */
  #notePath: string | null = null;
  /**
   * Сколько первых сообщений истории уже где-то лежат: в конспекте, из которого чат открыт, или
   * в пересказе /compact. Остальные — несохранённые ходы, даже если конспекта ещё нет.
   */
  #saved = 0;
  /** agent.md и навыки, прочитанные при открытии сессии. */
  #agentRules = "";
  #skills: Skill[] = [];
  #activeSkills = new Set<string>();
  /** Модель включила навык посреди хода; после ответа сессия переоткрывается с ним. */
  #skillsChanged = false;
  sourcesOn = true;
  /**
   * Когда модели думать: /think auto|on|off, по умолчанию из WB_THINK, иначе off.
   * off по умолчанию: на этой gemma рассуждения в 2–5 раз медленнее без явной пользы и чаще
   * ломаются (пустой ответ, вызов калькулятора текстом) — замер 2026-12-07.
   */
  thinkMode: ThinkMode = config.think;
  /** Вложения к следующему вопросу: уходят с ним и забываются. */
  #pending: readonly Attachment[] = [];
  /** Замечания автопроверки прошлого ответа: уходят со следующим вопросом один раз. */
  #correction: string | null = null;
  /** Номера ответов истории, обрезанных по длине: конспект их помечает. */
  #truncated = new Set<number>();
  /** Замечания проверок к ответам (номер в истории → замечания): идут в конспект под ответом. */
  #remarks = new Map<number, Remark[]>();
  /** Вызовы инструментов текущего хода — для проверки ответа; результат дописывается, когда придёт. */
  #turnTools: {
    name: string;
    args: Record<string, unknown>;
    result: string;
  }[] = [];
  /** Факты хода по номеру ответа в истории — для конспекта («Расчёты и источники»). */
  #facts = new Map<number, TurnFacts>();
  #last: AnsweredTurn | null = null;
  /** Отбор находок последнего поиска; null — поиска или отбора не было. */
  #lastGrading: GradedSearch | null = null;
  /** Текущий разговор; заменяется в start(). */
  #conversation = new Conversation();
  /** Чем ходить в Ollama: обычный fetch или счётчик `wb bench` (bench/meter.ts). */
  readonly #fetch: typeof globalThis.fetch;
  /** Правила ядра и предмета (rules.ts) и ошибки в файле предмета. */
  readonly #rules: readonly Rule[];
  readonly #rulesProblems: readonly string[];
  /** Имена правил хода, сработавших на последний вопрос, — для /rules. */
  #firedRules: readonly string[] = [];
  /** Признаки последнего вопроса (chat/signals.ts): по ним включаются правила хода и образцы. */
  #signals: readonly QuestionSignal[] = [];

  constructor(
    store: KnowledgeStore,
    io: WorkbenchIO,
    subject: Subject,
    options: { readonly fetch?: typeof globalThis.fetch } = {},
  ) {
    this.store = store;
    this.#io = io;
    this.#subject = subject;
    // Каждый запрос к Ollama попадает в очередь боковой панели (requests.ts).
    this.#fetch = trackOllama(options.fetch ?? globalThis.fetch);
    const { rules, problems } = readSubjectRules(subject);
    this.#rules = rules;
    this.#rulesProblems = problems;
  }

  /** Чему учит мастерская: персона, шаблон проекта, инструменты предмета. */
  get subject(): Subject {
    return this.#subject;
  }

  get project(): string | null {
    return this.#project;
  }

  get toolsEnabled(): boolean {
    return this.#toolsEnabled;
  }

  #availableSkills(): Skill[] {
    return this.#skills.filter((s) => !this.#activeSkills.has(s.name));
  }

  #enabledSkills(): Skill[] {
    return this.#skills.filter((s) => this.#activeSkills.has(s.name));
  }

  #system(): string {
    const project =
      this.#project === null
        ? "Текущий проект не выбран."
        : `Текущий проект: ${this.#project} (папка projects/${this.#project}).`;
    // Персона идёт первой: её первая строка — главное правило (gemma4 лучше всего слушается первой строки).
    return [
      this.#subject.persona,
      ...listInstructionTexts(this.#rules),
      project,
      ...this.#systemExtras(),
    ].join("\n");
  }

  /** agent.md, каталог навыков и тексты включённых навыков. */
  #systemExtras(): string[] {
    const parts: string[] = [];
    if (this.#agentRules !== "")
      parts.push(
        "",
        "Постоянные правила человека (agent.md) — соблюдай всегда:",
        this.#agentRules,
      );
    const available = this.#availableSkills();
    if (available.length > 0 && this.#toolsEnabled)
      parts.push(
        "",
        "Навыки, которые можно подключить инструментом load_skill, если вопрос по их теме:",
        ...available.map(describeCatalogEntry),
      );
    for (const skill of this.#enabledSkills())
      parts.push(
        "",
        `Навык «${skill.name}» (подключён) — соблюдай:`,
        skill.body,
      );
    return parts;
  }

  /** Новый чат: пометки, замечания, факты и поправка прошлых ходов к истории больше не относятся. */
  #forgetTurns(): void {
    this.#io.endConversation?.(this.#conversation);
    this.#conversation = new Conversation();
    this.#correction = null;
    this.#truncated.clear();
    this.#remarks.clear();
    this.#facts.clear();
    this.#last = null;
  }

  /** Перечитать agent.md и навыки; включённые навыки, которых больше нет, выключаются. */
  async #readRules(): Promise<void> {
    this.#agentRules = await readAgentRules();
    this.#skills = await listSkills();
    for (const name of this.#activeSkills)
      if (!this.#skills.some((s) => s.name === name))
        this.#activeSkills.delete(name);
    this.#skillsChanged = false;
  }

  /** Включить навык по просьбе модели; null — такого навыка нет. */
  #loadSkill(name: string): string | null {
    const skill = this.#skills.find(
      (s) => s.name === name.normalize("NFC").trim(),
    );
    if (skill === undefined) return null;
    if (!this.#activeSkills.has(skill.name)) {
      this.#activeSkills.add(skill.name);
      this.#skillsChanged = true;
    }
    return skill.body;
  }

  /** Инструменты сессии; их вызовы сохраняются в #turnTools для проверки ответа. */
  /** Что инструменты знают о чате: библиотека, проект, подтверждение и показ вызовов. */
  #toolContext(): ToolContext {
    return {
      store: this.store,
      confirm: this.#io.confirm,
      onCall: (name, args) => {
        this.#turnTools.push({ name, args, result: "" });
        this.#io.onCall(name, args);
      },
      onResult: (name, ok, text) => {
        const run = this.#turnTools.findLast(
          (t) => t.name === name && t.result === "",
        );
        if (run !== undefined) run.result = text;
        this.#io.onResult(name, ok, text);
      },
      showImage: this.#io.showImage ?? (async () => {}),
      currentProject: () => this.#project,
      loadSkill: (name) => this.#loadSkill(name),
      setProject: (slug) => {
        this.#project = slug;
        void saveCurrentProject(slug).catch(() => {});
      },
    };
  }

  #makeTools(): ReturnType<typeof makeTools> {
    return makeTools(this.#toolContext(), this.#subject);
  }

  /**
   * Новый разговор с этой историей (пустой, из конспекта, после сжатия): пометки, замечания и поправка
   * прошлого разговора к ней не относятся, даже если номера ходов совпадут.
   */
  async start(
    history: readonly AiMessage[] = [],
    times: readonly string[] = [],
  ): Promise<string | null> {
    this.#forgetTurns();
    this.#saved = history.length;
    return this.#openWith(history, times);
  }

  /** Переоткрыть тот же разговор: сменились навыки, правила или модель без инструментов. */
  async reopen(): Promise<string | null> {
    return this.#openWith(this.history(), this.times());
  }

  async #openWith(
    history: readonly AiMessage[],
    times: readonly string[],
  ): Promise<string | null> {
    this.#times = [...times];
    await this.#readRules();
    this.close();

    const provider = makeOllamaProvider({
      model: config.models.main,
      host: config.host,
      contextWindow: config.contextWindow,
      maxToolRounds: 6,
      fetch: withTemperature(config.temperature, this.#fetch),
    });
    const tools = this.#toolsEnabled
      ? this.#selectTools(this.#makeTools())
      : [];
    const { access, seesImages } = await requestAccess(provider, tools);
    this.#seesImages = seesImages;
    if (access.kind === "unavailable") return describeFailure(access.reason);
    if (access.kind === "needs-download")
      return `модель ${config.models.main} не скачана: выполните ollama pull ${config.models.main}`;

    const system = this.#system();
    const opened = await access.open({ system, history });
    if (!opened.ok) return describeFailure(opened.error);
    this.#session = opened.value;
    this.#opened = { system, tools };
    return null;
  }

  /**
   * Признаки вопроса узким запросом со схемой JSON: по ним включаются правила хода и глубина поиска;
   * модель недоступна или ответила не по схеме — признаков нет, ход идёт без правил хода.
   */
  async #readSignals(question: string): Promise<QuestionSignal[]> {
    // Признаки нужны правилам хода и глубине поиска; нет ни того, ни другого — запрос лишний.
    const needed = hasSignalRules(this.#rules) || this.sourcesOn;
    if (!needed) return [];
    const previous = this.#last?.question ?? null;
    const prompt = buildSignalsPrompt(question, previous);
    const answer = await withLayer("признаки вопроса", () =>
      this.askOnce(prompt, SIGNALS_SCHEMA),
    );
    const signals = answer === null ? null : parseSignals(answer);
    if (signals === null)
      this.#io.warn("признаки вопроса не прочитаны — правила хода пропущены");
    return signals ?? [];
  }

  /** Инструменты сессии из всех: подобранные под вопрос или все. */
  #selectTools(
    all: ReturnType<typeof makeTools>,
  ): ReturnType<typeof makeTools> {
    const set = this.#toolSet;
    if (set.kind === "all") return all;
    return all.filter((tool) => set.names.includes(tool.name));
  }

  /** Векторы описаний инструментов предмета и ядра (один запрос к bge-m3 на сессию чата). */
  async #readToolVectors(): Promise<ToolVectors> {
    if (this.#toolVectors !== null) return this.#toolVectors;
    const groups = makeToolGroups(this.#toolContext(), this.#subject);
    const all = [...groups.subject, ...groups.core];
    const vectors = await embed(all.map(describeToolForSearch));
    const withVectors = all.map((tool, i) => ({
      name: tool.name,
      vector: vectors[i] ?? new Float32Array(),
    }));
    const subjectCount = groups.subject.length;
    this.#toolVectors = {
      subject: withVectors.slice(0, subjectCount),
      core: withVectors.slice(subjectCount),
    };
    return this.#toolVectors;
  }

  /**
   * Подобрать инструменты под вопрос и, если набор другой, переоткрыть сессию с ним (Ollama
   * перечитает инструкцию и историю — точность важнее этих секунд). Поиск не сработал — все инструменты.
   */
  async #pickToolsFor(question: string): Promise<void> {
    if (this.#toolSet.kind === "all" || !this.#toolsEnabled) return;
    const previous = this.#last?.question;
    const texts = previous === undefined ? [question] : [question, previous];
    let names: string[];
    try {
      const tools = await this.#readToolVectors();
      const queries = await embed(texts);
      const groups = [
        {
          scores: scoreTools(queries, tools.subject),
          count: config.toolPick.subject,
        },
        {
          scores: scoreTools(queries, tools.core),
          count: config.toolPick.core,
        },
      ];
      names = pickToolNames({
        groups,
        recent: this.#last?.tools.map((run) => run.name) ?? [],
        // calculate нужен в каждом ходе: без него модель считает в уме.
        required: [
          CALCULATE_TOOL,
          ...(isFileWriteRequest(question) ? FILE_TOOLS : []),
          // О доступных навыках говорит инструкция: без инструмента их нечем подключить.
          ...(this.#availableSkills().length > 0 ? [LOAD_SKILL_TOOL] : []),
        ],
        order: this.#makeTools().map((tool) => tool.name),
      });
    } catch (error) {
      this.#io.warn(
        `подбор инструментов не сработал: ${describeError(error)} — даю модели все`,
      );
      this.#toolSet = { kind: "all" };
      if (this.#session !== null) await this.reopen();
      return;
    }
    if (isSameToolSet(names, this.#toolSet.names)) return;
    this.#toolSet = { kind: "picked", names };
    if (this.#session === null) return;
    const problem = await this.reopen();
    if (problem !== null) this.#io.warn(problem);
  }

  /** Инструменты, которые модель видит сейчас (/tools и замер). */
  toolNames(): readonly string[] {
    return this.#opened?.tools.map((tool) => tool.name) ?? [];
  }

  /** Начало запроса чата до первого вопроса — для прогрева; null — сессия не открыта. */
  chatPrefix(): ChatPrefix | null {
    if (this.#opened === null) return null;
    return {
      model: config.models.main,
      contextWindow: config.contextWindow,
      reasoning: this.thinkMode === "on",
      system: this.#opened.system,
      tools: this.#opened.tools,
    };
  }

  history(): readonly AiMessage[] {
    return this.#session?.history() ?? [];
  }

  /**
   * Заполненность окна. Пока модель не ответила ни разу (сразу после /open), Ollama ещё ничего не
   * посчитала и modelpact говорит 0 — тогда оцениваем по тексту, иначе строка состояния показывала
   * «свободно 100%» у конспекта, который не влезает в окно.
   */
  usage(): ContextUsage {
    const measured: ContextUsage = this.#session?.usage() ?? {
      kind: "unknown",
    };
    const notMeasuredYet =
      measured.kind === "bounded" &&
      Number(measured.used) === 0 &&
      this.history().length > 0;
    if (!notMeasuredYet) return measured;
    const historyCost = this.history().reduce(
      (sum, m) => sum + estimateTokens(m.content),
      0,
    );
    const estimated = tokens(this.#promptCost() + historyCost);
    return estimated === null
      ? measured
      : contextUsage(estimated, Number(measured.total));
  }

  /** Инструкция и описания инструментов в токенах (оценка): они уходят с каждым вопросом. */
  #promptCost(): number {
    if (this.#opened === null) return estimateTokens(this.#system());
    return (
      estimateTokens(this.#opened.system) +
      estimateTokens(JSON.stringify(this.#opened.tools))
    );
  }

  /**
   * Сколько токенов истории можно взять в окно: окно минус инструкция с инструментами, место под
   * ответ (WB_MAX_TOKENS) и запас на вопрос с фрагментами библиотеки — но не больше 70% окна, чтобы
   * после /open оставалось место на несколько ходов, а не сразу «контекст почти закончился».
   */
  historyBudget(): number {
    const answerReserve =
      config.maxTokens === 0 ? 8_192 : Math.min(config.maxTokens, 8_192);
    const fits = config.contextWindow - answerReserve - QUESTION_RESERVE;
    const roomy = Math.floor(config.contextWindow * HISTORY_SHARE);
    return Math.max(2_000, Math.min(fits, roomy) - this.#promptCost());
  }

  /** Сменить проект (null — без проекта): у другого проекта свой разговор, он начинается заново. */
  async setProject(slug: string | null): Promise<string | null> {
    this.#project = slug;
    await saveCurrentProject(slug).catch(() => {});
    return this.start();
  }

  /** Поиск по библиотеке для вопроса; если не вышло — предупреждение и пустой список. */
  /** Автопоиск по вопросу; поиск не сработал — как выключенный: о пустой библиотеке модели не говорим. */
  async #searchSources(
    question: string,
    signals: readonly QuestionSignal[],
  ): Promise<LibrarySearch> {
    try {
      const hits = await this.#searchFitting(question);
      if (!needsWholePages(signals)) return { kind: "searched", hits };
      const pages = expandToPages(hits, (path, page) =>
        this.store.pageText(path, page),
      );
      return { kind: "searched", hits: pages };
    } catch (error) {
      this.#io.warn(`поиск по библиотеке не сработал: ${describeError(error)}`);
      return { kind: "off" };
    }
  }

  /** Находки поиска по вопросу; при config.rag.grade — только те, что модель сочла годными. */
  async #searchFitting(question: string): Promise<readonly Hit[]> {
    const search = (topK: number): Promise<Hit[]> =>
      searchKnowledge(this.store, question, topK, config.rag.minScore);
    if (!config.rag.grade) {
      this.#lastGrading = null;
      return search(config.rag.autoTopK);
    }
    const deps = {
      search,
      grade: (hit: Hit) => this.#gradeHit(question, hit),
    };
    const graded = await searchGraded(config.rag.autoTopK, deps);
    this.#lastGrading = graded;
    return graded.kept;
  }

  /** Оценка одной находки узким запросом; null — модель не ответила по схеме. */
  async #gradeHit(question: string, hit: Hit): Promise<Grade | null> {
    const prompt = buildGradePrompt(question, hit);
    const answer = await withLayer("CRAG", () =>
      this.askOnce(prompt, GRADE_SCHEMA),
    );
    return answer === null ? null : parseGrade(answer);
  }

  /** Запомнить ход, на который модель только что ответила: время, обрезку и факты для проверки. */
  #recordTurn(turn: PreparedTurn, truncated: boolean): void {
    const history = this.history();
    const length = history.length;
    const index = length - 1;
    this.#times = this.times().slice(0, Math.max(0, length - 2));
    this.#times.push(turn.askedAt, new Date().toISOString());
    if (truncated) this.#truncated.add(index);
    this.#last = {
      question: turn.question,
      tools: this.#turnTools.map((t) => ({ ...t })),
      fragments: turn.sources.map((hit, i) => ({
        n: i + 1,
        cite: cite(hit),
        path: hit.path,
        page: hit.page,
        text: hit.text,
      })),
      attachments: textsOf(turn.attachments),
      // Только слова человека: число из прошлого ответа модели — не источник, а то, что мы проверяем.
      context: history
        .slice(Math.max(0, length - 10), length - 2)
        .filter((m) => m.role === "user")
        .map((m) => plainText(m.content)),
      rules: turn.rules,
      answer: plainText(history[index]?.content ?? ""),
      index,
      conversation: this.#conversation,
      signals: this.#signals,
    };
    this.#facts.set(index, this.#last);
  }

  /** Одна попытка хода: открыть сессию, если нужно, отправить, дождаться ответа. */
  async #attempt(
    turn: PreparedTurn,
    onDelta: (delta: string) => void,
    signal: AbortSignal,
  ): Promise<TurnResult> {
    const { sources, thought, images } = turn;
    const fail = (error: string): TurnResult => ({
      ok: false,
      error,
      sources,
      thought,
    });
    if (this.#session === null) {
      const problem = await this.reopen();
      if (problem !== null) return fail(problem);
    }
    if (images.length > 0 && !this.#seesImages)
      return fail(
        `модель ${config.models.main} не видит картинки. Укажите другую через WB_MAIN_MODEL.`,
      );
    const prompt =
      images.length === 0
        ? turn.input
        : { content: turn.input, images: images.map(toImageInput) };
    try {
      // Запросы идут и при чтении потока (раунды инструментов), поэтому метка — на всё чтение.
      const streamed = await withDefaultLayer("ответ", async () => {
        const opened = await this.#session!.promptStream(prompt, {
          signal,
          ...turnOptions(thought),
        });
        if (opened.ok) for await (const delta of opened.value) onDelta(delta);
        return opened;
      });
      if (!streamed.ok) return fail(describeFailure(streamed.error));
      const answer = this.history().at(-1);
      const truncated =
        answer?.role === "assistant" && answer.truncated === true;
      const cutTail = await this.#cutTail();
      this.#recordTurn(turn, truncated);
      return { ok: true, sources, thought, truncated, cutTail };
    } catch (error) {
      return fail(describeThrown(error));
    }
  }

  /**
   * Срезать хвост «Хочешь…?» у последнего ответа в истории. Меняется только конец истории, поэтому
   * кэш Ollama на всём, что до него, сохраняется.
   */
  async #cutTail(): Promise<string | null> {
    const content = this.readLastAnswer();
    if (content === null) return null;
    const cut = cutOfferTail(content);
    if (cut.tail === null) return null;
    await this.rewriteLastAnswer(cut.answer);
    return cut.tail;
  }

  /** Вложение к следующему вопросу. */
  attach(attachment: Attachment): void {
    this.#pending = [...this.#pending, attachment];
  }

  /** Следующий вопрос понесёт эти замечания модели (auto-review.ts, formatCorrection). */
  carryCorrection(text: string): void {
    this.#correction = text;
  }

  #takeCorrection(): string | null {
    const text = this.#correction;
    this.#correction = null;
    return text;
  }

  clearPending(): void {
    this.#pending = [];
  }

  pendingCount(): number {
    return this.#pending.length;
  }

  async ask(
    text: string,
    onDelta: (delta: string) => void,
    signal: AbortSignal,
    options: { sources?: boolean } = {},
  ): Promise<TurnResult> {
    const attachments = this.#pending;
    this.#pending = [];
    const images = attachments.filter((a) => a.kind === "image");
    const question = fillEmptyQuestion(text, images.length > 0);
    // `sources: false` выключает автопоиск (например, для просьбы пересчитать числа). К просьбе о файле
    // фрагменты не подкладываются: с ними gemma печатает таблицу и не вызывает инструмент.
    const searchOn =
      this.sourcesOn &&
      options.sources !== false &&
      !isFileWriteRequest(question);
    // Служебный ход (пересчёт, запись файла по просьбе проверки) правил хода не получает.
    const serviceTurn = options.sources === false;
    this.#signals = serviceTurn ? [] : await this.#readSignals(question);
    this.#lastGrading = null;
    const search: LibrarySearch = searchOn
      ? await this.#searchSources(question, this.#signals)
      : { kind: "off" };
    const sources = search.kind === "searched" ? [...search.hits] : [];
    await this.#pickToolsFor(question);
    const turnRules = pickTurnRules(this.#rules, this.#signals);
    const examples = pickExamples(this.#rules, this.#signals);
    this.#firedRules = [...turnRules, ...examples].map((rule) => rule.name);
    const turn: PreparedTurn = {
      question,
      input: buildInput(
        question,
        attachments,
        search,
        this.#takeCorrection(),
        this.#subject.diagramRules ?? "",
        { turnRules, examples },
      ),
      images,
      attachments,
      sources,
      // Только правила хода: числа образца — пример формы, а не источник для проверки чисел.
      rules: turnRules.map((rule) => rule.text),
      thought: thinkingReason(question, this.thinkMode) !== null,
      askedAt: new Date().toISOString(),
    };
    this.#turnTools = [];

    let result = await this.#attempt(turn, onDelta, signal);
    // Если сборка модели в Ollama не умеет вызывать инструменты, работаем без них,
    // но с автопоиском по библиотеке.
    if (!result.ok && /does not support tools/i.test(result.error)) {
      this.#io.warn(
        "эта модель в Ollama не поддерживает инструменты — продолжаю без них (калькуляторы недоступны, поиск по библиотеке работает)",
      );
      this.#toolsEnabled = false;
      const problem = await this.reopen();
      if (problem !== null)
        return { ok: false, error: problem, sources, thought: turn.thought };
      result = await this.#attempt(turn, onDelta, signal);
    }
    if (result.ok && this.#skillsChanged) {
      const problem = await this.reopen();
      if (problem !== null) this.#io.warn(problem);
    }
    if (
      !result.ok &&
      images.length > 0 &&
      /image|vision|multimodal/i.test(result.error)
    )
      return {
        ...result,
        error: `${result.error}\nПохоже, модель не принимает картинки. Укажите другую через WB_MAIN_MODEL.`,
      };
    return result;
  }

  /**
   * Предлагает реплику предмету. Его ответ становится обычным ходом разговора; null — предмет не
   * отвечает, и реплика вместе с вложениями остаётся для ask. Картинки предмету не передаются.
   */
  async askSubject(
    question: string,
    showWaiting: SubjectTurn["showWaiting"],
    signal: AbortSignal,
  ): Promise<SubjectReply | null> {
    const { respond } = this.#subject;
    const attachments = this.#pending;
    const hasImages = attachments.some((a) => a.kind === "image");
    if (respond === undefined || hasImages) return null;

    const askedAt = new Date().toISOString();
    const reply = await respond({
      question,
      history: this.history().map(toSubjectMessage),
      attachments: textsOf(attachments),
      showWaiting,
      signal,
    });
    if (reply === null || signal.aborted) return null;

    this.#pending = [];
    await this.#adoptTurn(
      {
        question,
        input: question + inlineDocuments(attachments),
        images: [],
        attachments,
        sources: [],
        rules: [],
        thought: false,
        askedAt,
      },
      reply.text,
    );
    return reply;
  }

  /** Дописать в разговор ход, на который ответила не модель чата. */
  async #adoptTurn(turn: PreparedTurn, answer: string): Promise<void> {
    const history: readonly AiMessage[] = [
      ...this.history(),
      { role: "user", content: turn.input },
      { role: "assistant", content: answer },
    ];
    this.#signals = [];
    this.#turnTools = [];
    this.#firedRules = [];
    this.#lastGrading = null;
    const problem = await this.#openWith(history, this.times());
    if (problem !== null) {
      this.#io.warn(`ответ не вошёл в память разговора: ${problem}`);
      return;
    }
    this.#recordTurn(turn, false);
  }

  /** Сжимает разговор в пересказ и открывает с ним новую сессию. */
  async compact(): Promise<string | null> {
    if (this.#session === null || this.history().length === 0)
      return "разговор пуст";
    const summary = await this.#session.prompt(
      "Сожми весь наш разговор в конспект для продолжения работы: цель, что уже выяснили (с числами и номиналами), решения, открытые вопросы, текущий шаг. До 250 слов, Markdown. Инструменты не вызывай.",
      turnOptions(this.thinkMode === "on"),
    );
    if (!summary.ok) return describeFailure(summary.error);
    const now = new Date().toISOString();
    const problem = await this.start(
      [
        {
          role: "user",
          content: `Конспект предыдущей части разговора:\n\n${summary.value}`,
        },
        { role: "assistant", content: "Понял, продолжаем с этого места." },
      ],
      [now, now],
    );
    // Сжатие в памяти не трогает конспект на диске: дальше дописываем только новые сообщения (start это помнит).
    return problem;
  }

  skills(): {
    all: readonly Skill[];
    active: ReadonlySet<string>;
    agentRules: string;
  } {
    return {
      all: this.#skills,
      active: this.#activeSkills,
      agentRules: this.#agentRules,
    };
  }

  /** Правила модели, ошибки в rules.md предмета и какие правила хода сработали на последний вопрос. */
  rules(): {
    readonly all: readonly Rule[];
    readonly problems: readonly string[];
    readonly fired: readonly string[];
    readonly signals: readonly QuestionSignal[];
  } {
    return {
      all: this.#rules,
      problems: this.#rulesProblems,
      fired: this.#firedRules,
      signals: this.#signals,
    };
  }

  /** Включить или выключить навык; сессия переоткрывается с той же историей. */
  async toggleSkill(name: string, on: boolean): Promise<string | null> {
    if (on) this.#activeSkills.add(name);
    else this.#activeSkills.delete(name);
    return this.reopen();
  }

  /** Примерно сколько токенов занимают agent.md, каталог и включённые навыки. */
  rulesCost(): { agent: number; catalog: number; active: number } {
    const catalog = this.#availableSkills()
      .map(describeCatalogEntry)
      .join("\n");
    const active = this.#enabledSkills()
      .map((s) => s.body)
      .join("\n");
    return {
      agent: estimateTokens(this.#agentRules),
      catalog: estimateTokens(catalog),
      active: estimateTokens(active),
    };
  }

  /** Время сообщений вровень с историей: если время неизвестно, берём «сейчас». */
  times(): string[] {
    const length = this.history().length;
    const now = new Date().toISOString();
    return Array.from({ length }, (_, i) => this.#times[i] ?? now);
  }

  get note(): { path: string; saved: number } | null {
    return this.#notePath === null
      ? null
      : { path: this.#notePath, saved: this.#saved };
  }

  /** Привязать чат к конспекту; `saved` — сколько сообщений истории в нём уже есть. */
  linkNote(path: string | null, saved = this.#saved): void {
    this.#notePath = path;
    this.#saved = saved;
  }

  /** Сколько вопросов человека ещё нигде не сохранено — с конспектом и без. */
  unsavedTurns(): number {
    return this.history()
      .slice(this.#saved)
      .filter((m) => m.role === "user").length;
  }

  /** Факты последнего ответа для проверки или null, если ответа ещё не было. */
  /** Что отбор сделал с находками последнего хода; null — поиска или отбора не было. */
  lastGrading(): GradedSearch | null {
    return this.#lastGrading;
  }

  lastFacts(): AnsweredTurn | null {
    return this.#last;
  }

  /**
   * Забрать последний вопрос и ответ (служебный ход, который не помог) и снова сделать `previous`
   * последним ответом. Сессия переоткрывается с укороченной историей.
   */
  async undoLastTurn(previous: AnsweredTurn): Promise<string | null> {
    const history = this.history();
    const removed = history.length - 1;
    for (const map of [this.#facts, this.#remarks]) map.delete(removed);
    this.#truncated.delete(removed);
    const problem = await this.#openWith(
      history.slice(0, -2),
      this.times().slice(0, -2),
    );
    this.#saved = Math.min(this.#saved, history.length - 2);
    this.#last = previous;
    return problem;
  }

  get conversation(): Conversation {
    return this.#conversation;
  }

  /**
   * Сохранить замечания проверки к ответу. Пока ответ не сохранён — в память, они попадут в конспект
   * под ним. Ответ уже в конспекте (сохранён этим или прошлым разговором) — дописываются в файл.
   */
  async remark(
    facts: AnsweredTurn,
    remarks: readonly Remark[],
  ): Promise<RemarkPlace> {
    if (this.#isUnsavedAnswer(facts)) {
      this.#remarks.set(facts.index, [
        ...(this.#remarks.get(facts.index) ?? []),
        ...remarks,
      ]);
      return { kind: "memory" };
    }
    const place = facts.conversation.findPlace(facts.index);
    if (place === null)
      return { kind: "lost", reason: "ответ не сохранён в конспект" };
    const outcome = await appendRemarksToTurn(place.path, place.n, remarks);
    if (outcome.kind === "note-missing")
      return { kind: "lost", reason: "конспекта больше нет" };
    if (outcome.kind === "turn-missing")
      return {
        kind: "lost",
        reason: `хода [${place.n}] в конспекте больше нет`,
      };
    return { kind: "note", path: place.path };
  }

  /** Ответ этого разговора, ещё не сохранённый и не заменённый другим текстом. */
  #isUnsavedAnswer(facts: AnsweredTurn): boolean {
    if (facts.conversation !== this.#conversation) return false;
    if (facts.index < this.#saved) return false;
    const message = this.history()[facts.index];
    return message !== undefined && plainText(message.content) === facts.answer;
  }

  /** Текст сообщения для конспекта: без служебных вставок, с пометкой обрезки, замечаниями и фактами хода. */
  #buildNoteText(message: AiMessage, index: number): string {
    const truncated = this.#truncated.has(index)
      ? `\n\n_[ответ обрезан по длине: потолок ${config.maxTokens} токенов, WB_MAX_TOKENS]_`
      : "";
    const remarks = renderRemarks(this.#remarks.get(index) ?? []);
    const remarksBlock = remarks === "" ? "" : `\n\n${remarks}`;
    return (
      plainText(message.content) +
      truncated +
      remarksBlock +
      factsBlock(this.#facts.get(index))
    );
  }

  /** Сообщения, которых ещё нет в конспекте (без служебных вставок), и их время. */
  unsaved(): { messages: AiMessage[]; times: string[] } {
    const from = this.#saved;
    return {
      messages: this.history()
        .slice(from)
        .map((m, i) => ({
          role: m.role,
          content: this.#buildNoteText(m, from + i),
        })),
      times: this.times().slice(from),
    };
  }

  /** Несохранённые сообщения легли в конспект `path` ходами `turns` (по одному на сообщение). */
  markSaved(path: string, turns: readonly number[]): void {
    this.#conversation.placeSaved(this.#saved, path, turns);
    this.#saved = this.history().length;
  }

  /** Отдельный чат без инструментов и истории — для выжимок. */
  /** Выжимка текста конспекта; `wish` — пожелание человека к этой выжимке (что сохранить, что убрать). */
  async summarize(text: string, wish = ""): Promise<string> {
    const side = await openSideSession(
      config.models.main,
      config.contextWindow,
      this.#fetch,
    );
    if (side.kind === "failed") throw new Error(side.problem);
    const notesSkill = this.#skills.find((s) => s.name === "конспекты");
    const rules = [this.#agentRules, notesSkill?.body ?? ""]
      .filter(Boolean)
      .join("\n\n");
    try {
      // Служебный запрос — без рассуждений (кроме WB_THINK=on): так во много раз быстрее.
      const answer = await side.session.prompt(
        buildSummaryPrompt(rules, this.#subject.summaryFocus, wish, text),
        turnOptions(config.think === "on"),
      );
      if (!answer.ok) throw new Error(describeFailure(answer.error));
      return answer.value.trim();
    } finally {
      side.session.close();
    }
  }

  /**
   * Отдельный запрос к модели без истории и инструментов (служебный: починить схему, проверить
   * ссылку); `schema` ограничивает ответ JSON-схемой (`format` в Ollama). null — модель недоступна.
   */
  async askOnce(prompt: string, schema?: JsonSchema): Promise<string | null> {
    // То же окно, что у чата: другой num_ctx заставляет Ollama перезагрузить модель — сейчас и на следующем вопросе.
    const side = await openSideSession(
      config.models.main,
      config.contextWindow,
      this.#fetch,
    );
    if (side.kind === "failed") return null;
    try {
      // Служебный запрос — без рассуждений (кроме WB_THINK=on): так во много раз быстрее.
      const options = turnOptions(config.think === "on");
      const constrained =
        schema === undefined ? options : { ...options, schema };
      const answer = await side.session.prompt(prompt, constrained);
      return answer.ok ? answer.value : null;
    } finally {
      side.session.close();
    }
  }

  /**
   * Служебный ход дал верный ответ на вопрос хода `original`: ответ и вызовы инструментов переходят
   * в этот ход, а служебный убирается. В конспекте остаётся одно решение, а не неверное и верное подряд.
   */
  async mergeFixedTurn(
    original: AnsweredTurn,
    fixed: Pick<TurnFacts, "answer" | "tools">,
  ): Promise<AnsweredTurn | null> {
    const problem = await this.undoLastTurn(original);
    if (problem !== null) this.#io.warn(problem);
    const replaced = await this.replaceLastAnswer(fixed.answer);
    if (replaced === null) return null;
    const merged = { ...replaced, tools: fixed.tools };
    this.#last = merged;
    this.#facts.set(merged.index, merged);
    return merged;
  }

  /**
   * Заменить последний ответ исправленным (например, ссылки после проверки): в памяти чата,
   * в фактах хода и в будущем конспекте. `addedFragments` — страницы, на которые ссылается
   * исправленный ответ (сверка чисел со ссылкой нашла их взамен). Возвращает факты с новым ответом;
   * null — ответа нет.
   */
  async replaceLastAnswer(
    answer: string,
    addedFragments: readonly Fragment[] = [],
  ): Promise<AnsweredTurn | null> {
    const last = this.#last;
    if (last === null) return null;
    await this.rewriteLastAnswer(answer);
    const replaced = {
      ...last,
      answer: plainText(answer),
      fragments: [...last.fragments, ...addedFragments],
    };
    this.#last = replaced;
    this.#facts.set(replaced.index, replaced);
    return replaced;
  }

  /** Последний ответ модели в истории или null. */
  readLastAnswer(): string | null {
    return (
      this.history().findLast((m) => m.role === "assistant")?.content ?? null
    );
  }

  /** Заменить текст последнего ответа модели: в памяти чата и в будущем конспекте. */
  async rewriteLastAnswer(content: string): Promise<void> {
    const history = [...this.history()];
    const i = history.findLastIndex((m) => m.role === "assistant");
    if (i < 0 || history[i]!.content === content) return;
    history[i] = { ...history[i]!, content };
    const problem = await this.#openWith(history, this.times());
    if (problem !== null) this.#io.warn(problem);
  }

  close(): void {
    this.#session?.close();
    this.#session = null;
    this.#opened = null;
  }
}
