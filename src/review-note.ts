/**
 * Проверка конспекта облачной моделью через `claude -p` — только по просьбе человека
 * (`/review-note`, `wb review-note`).
 *
 * Зачем: локальная 12B ошибается в физике так, что ни код, ни сама модель этого не видят (ходы 3, 5,
 * 11 конспекта draft-1). Нужен проверяющий сильнее, но решение остаётся за человеком.
 *
 * Как: модель возвращает список правок «было → стало»; wb пишет их прямо в конспект, а принять или
 * отбросить каждую можно через git.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";

import type { ReviewerBrief } from "./chat/review.js";
import { config } from "./config.js";
import { indexFile } from "./kb/ingest.js";
import type { KnowledgeStore } from "./kb/store.js";
import { parseNote, renderNote, type Note } from "./notes.js";
import { command, findCommand } from "./platform/command.js";
import { detectOs } from "./platform/system.js";
import {
  bad,
  good,
  muted,
  type Part,
  plural,
  type Report,
  warn,
} from "./ui/text.js";

/** Что правится: ответ модели в ходе n или выжимка s<id> — в ней ошибка остаётся надолго. */
export type EditTarget =
  | { readonly kind: "turn"; readonly n: number }
  | { readonly kind: "summary"; readonly id: number };

export interface NoteEdit {
  readonly target: EditTarget;
  readonly old: string;
  readonly new: string;
  readonly reason: string;
  readonly severity: "danger" | "error" | "minor";
}

export interface ReviewResult {
  readonly summary: string;
  readonly edits: readonly NoteEdit[];
}

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    edits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          turn: { type: "integer" },
          summary: { type: "integer" },
          old: { type: "string" },
          new: { type: "string" },
          reason: { type: "string" },
          severity: { type: "string", enum: ["danger", "error", "minor"] },
        },
        required: ["turn", "old", "new", "reason", "severity"],
      },
    },
  },
  required: ["summary", "edits"],
};

/** Промпт проверки конспекта: общие правила ядра и правила темы (опасные советы, частые ошибки) от предмета. */
const buildNoteReviewSystem = (brief: ReviewerBrief): string =>
  [
    `Ты проверяешь учебный конспект${brief.topic === "" ? "" : ` по ${brief.topic}`}: диалог человека («Я») с локальной моделью («Модель»). Пиши по-русски.`,
    "Найди в ответах модели фактические ошибки: неверные числа и расчёты, неверные факты и рассуждения, опасные советы,",
    "согласие с неверным утверждением человека, цитаты «по книге», которых нет в блоке «Расчёты и источники». Результаты калькуляторов в этом блоке точны.",
    "Выжимки ([s1] Выжимка ходов …) проверяй так же: в них ошибка остаётся надолго. Правка выжимки: summary — её номер (s1 → 1), turn — 0.",
    "Для каждой ошибки дай правку: turn — номер хода; old — точный кусок текста ответа модели из этого хода, скопированный символ в символ (целое предложение или абзац, чтобы он встречался один раз);",
    "new — исправленный текст в том же стиле и объёме; reason — коротко, почему; severity: danger — опасно, error — неверно, minor — неточно.",
    "Исправляй только ответы модели. Не трогай строки <!-- wb: -->, заголовки ### и блоки <details>. Не правь стиль и верные упрощения. Если ошибок нет — пустой список edits.",
    "В summary — 2–4 предложения: общая оценка и главное, что исправлено.",
    ...brief.rules,
  ].join("\n");

interface RejectedEdit {
  readonly edit: NoteEdit;
  readonly why: string;
}

type Block = Note["blocks"][number];

/** `[3]` или `[s1]` — как блок подписан в конспекте. */
export const targetLabel = (target: EditTarget): string =>
  target.kind === "turn" ? `[${target.n}]` : `[s${target.id}]`;

const isTarget = (block: Block, target: EditTarget): boolean =>
  target.kind === "turn"
    ? block.kind === "turn" &&
      block.n === target.n &&
      block.role === "assistant"
    : block.kind === "summary" && block.id === target.id;

/** Правка блока: новый список блоков или почему её не применить. */
function applyEdit(
  blocks: readonly Block[],
  edit: NoteEdit,
): { kind: "applied"; blocks: Block[] } | { kind: "rejected"; why: string } {
  if (/<!--\s*wb:|^###\s|<details>|<\/details>/m.test(edit.old + edit.new))
    return {
      kind: "rejected",
      why: "правка задевает служебную разметку конспекта",
    };
  const label = targetLabel(edit.target);
  const index = blocks.findIndex((b) => isTarget(b, edit.target));
  if (index < 0)
    return {
      kind: "rejected",
      why:
        edit.target.kind === "turn"
          ? `нет ответа модели в ходе ${label}`
          : `нет выжимки ${label}`,
    };
  const block = blocks[index]!;
  const count = edit.old === "" ? 0 : block.text.split(edit.old).length - 1;
  if (count === 0)
    return { kind: "rejected", why: `текст не найден в ${label}` };
  if (count > 1)
    return {
      kind: "rejected",
      why: `текст встречается в ${label} ${count} раз`,
    };
  const edited = {
    ...block,
    text: block.text.replace(edit.old, () => edit.new),
  };
  return {
    kind: "applied",
    blocks: blocks.map((b, i) => (i === index ? edited : b)),
  };
}

/** Правка ищется только в ответе модели своего хода и должна встретиться там ровно один раз. */
export function applyEdits(
  note: Note,
  edits: readonly NoteEdit[],
): { note: Note; applied: NoteEdit[]; rejected: RejectedEdit[] } {
  const applied: NoteEdit[] = [];
  const rejected: RejectedEdit[] = [];
  let blocks: readonly Block[] = note.blocks;
  for (const edit of edits) {
    const outcome = applyEdit(blocks, edit);
    if (outcome.kind === "rejected") {
      rejected.push({ edit, why: outcome.why });
      continue;
    }
    blocks = outcome.blocks;
    applied.push(edit);
  }
  return { note: { ...note, blocks: [...blocks] }, applied, rejected };
}

/** Известные опечатки книг (library/errata.md); нет файла — пусто. */
const readErrata = (): Promise<string> =>
  readFile(resolve(config.paths.library, "errata.md"), "utf8").catch(() => "");

/** Текст запроса: весь конспект (с блоками «Расчёты и источники») и известные опечатки книг. */
export function buildReviewPrompt(noteText: string, errata: string): string {
  const errataPart =
    errata === ""
      ? ""
      : `ИЗВЕСТНЫЕ ОПЕЧАТКИ В КНИГАХ БИБЛИОТЕКИ:\n${errata}\n\n`;
  return `${errataPart}КОНСПЕКТ:\n\n${noteText}`;
}

interface ProcessOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Собирает вывод процесса до конца; не запустился — ошибка из `describeSpawnError`. */
function collectOutput(
  child: ChildProcess,
  describeSpawnError: (error: Error) => Error,
): Promise<ProcessOutput> {
  return new Promise((done, fail) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (error) => fail(describeSpawnError(error)));
    child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
  });
}

/** Остановить процесс, если он не закончил за `ms`: промис отклоняется с `error`. */
function limitTime(
  child: ChildProcess,
  ms: number,
  error: Error,
): { expired: Promise<never>; clear: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      child.kill("SIGTERM");
      fail(error);
    }, ms);
  });
  return { expired, clear: () => clearTimeout(timer) };
}

function spawnClaude(
  args: readonly string[],
  prompt: string,
): Promise<ProcessOutput> {
  // В Windows `claude` бывает npm-файлом .cmd: findCommand запускает его JS нашим node.
  const planned =
    findCommand(config.review.bin, args, detectOs()) ??
    command(config.review.bin, args);
  const child = spawn(planned.program, [...planned.args], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsVerbatimArguments: planned.verbatim,
  });
  const output = collectOutput(
    child,
    (error) =>
      new Error(
        `не запускается ${config.review.bin}: ${error.message}. Установлен ли Claude Code? (WB_CLAUDE_BIN — путь к claude)`,
      ),
  );
  const limit = limitTime(
    child,
    config.review.timeoutMin * 60_000,
    new Error(
      `claude -p не ответил за ${config.review.timeoutMin} мин — остановлен. Запрос слишком большой или сеть медленная; предел — WB_REVIEW_TIMEOUT (минуты)`,
    ),
  );
  child.stdin.end(prompt);
  return Promise.race([output, limit.expired]).finally(limit.clear);
}

interface ClaudeOutput {
  is_error?: boolean;
  result?: unknown;
  structured_output?: unknown;
}

/** JSON из stdout claude -p или null — тогда ниже понятная ошибка. */
function parseClaudeOutput(stdout: string): ClaudeOutput | null {
  try {
    return JSON.parse(stdout) as ClaudeOutput;
  } catch {
    return null;
  }
}

/** Вызывает `claude -p`: без инструментов, без MCP, без сохранённой сессии; ответ — JSON по схеме. */
export async function runClaude(
  prompt: string,
  system: string,
  schema: object,
): Promise<unknown> {
  const args = [
    "-p",
    "--model",
    config.review.model,
    "--tools",
    "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(schema),
    "--system-prompt",
    system,
  ];
  const { code, stdout, stderr } = await spawnClaude(args, prompt);
  const parsed = parseClaudeOutput(stdout);
  const failed = parsed === null || parsed.is_error === true || code !== 0;
  const message =
    typeof parsed?.result === "string"
      ? parsed.result
      : `${stdout}\n${stderr}`.trim();
  const loggedOut =
    /401|expired|log ?in|authenticat|not logged/i.test(message) &&
    (parsed?.is_error === true || code !== 0);
  if (loggedOut)
    throw new Error(
      "claude не залогинен: запустите в терминале claude и выполните /login, потом повторите",
    );
  if (failed)
    throw new Error(`claude -p не справился: ${message.slice(0, 300)}`);
  return (
    parsed.structured_output ??
    JSON.parse(String(parsed.result).replace(/^```(?:json)?\s*|\s*```$/g, ""))
  );
}

const SEVERITIES: readonly NoteEdit["severity"][] = [
  "danger",
  "error",
  "minor",
];

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

/** `summary: 1` — выжимка s1, иначе `turn` — ход; ни того ни другого — null. */
function parseTarget(turn: unknown, summary: unknown): EditTarget | null {
  if (isPositiveInteger(summary)) return { kind: "summary", id: summary };
  if (isPositiveInteger(turn)) return { kind: "turn", n: turn };
  return null;
}

/** Правка без текста «было/стало» или без хода и выжимки отбрасывается (null). */
function parseNoteEdit(raw: unknown): NoteEdit | null {
  if (!isObject(raw)) return null;
  const { old, new: replacement, reason } = raw;
  const target = parseTarget(raw.turn, raw.summary);
  if (
    typeof old !== "string" ||
    typeof replacement !== "string" ||
    target === null
  )
    return null;
  const severity =
    SEVERITIES.find((level) => level === raw.severity) ?? "minor";
  return {
    target,
    old,
    new: replacement,
    reason: typeof reason === "string" ? reason : "",
    severity,
  };
}

/** Ответ claude по SCHEMA → сводка и правки; не по схеме — ошибка. */
function parseReviewResult(raw: unknown): ReviewResult {
  if (
    !isObject(raw) ||
    typeof raw.summary !== "string" ||
    !Array.isArray(raw.edits)
  )
    throw new Error("claude -p ответил не по схеме");
  const edits = raw.edits.map(parseNoteEdit).filter((e) => e !== null);
  return { summary: raw.summary, edits };
}

export async function askClaude(
  prompt: string,
  brief: ReviewerBrief,
): Promise<ReviewResult> {
  const raw = await runClaude(prompt, buildNoteReviewSystem(brief), SCHEMA);
  return parseReviewResult(raw);
}

export const git = (
  cwd: string,
  args: readonly string[],
): Promise<ProcessOutput> =>
  collectOutput(
    spawn("git", args, { cwd }),
    (error) => new Error(`git не запускается: ${error.message}`),
  );

export interface ReviewIO extends Report {
  /** Цветной ли git diff: решает тот, кто печатает. */
  readonly color: boolean;
  readonly store: KnowledgeStore;
  /** Тема и её правила: что опасно и где ошибаются (Subject.reviewer). */
  readonly reviewer: ReviewerBrief;
}

/** Строка о правке: опасность красным, ошибка жёлтым, мелкая неточность без цвета. */
function describeEdit(edit: NoteEdit): Part {
  const text = `${targetLabel(edit.target)} ${edit.reason}`;
  if (edit.severity === "danger") return bad(`  ⚠ ${text}`);
  if (edit.severity === "error") return warn(`  ✗ ${text}`);
  return `  • ${text}`;
}

/** Что делать дальше с правками в git. */
function describeNextSteps(applied: readonly NoteEdit[], file: string): Part[] {
  const labels = [...new Set(applied.map((e) => targetLabel(e.target)))];
  return [
    good(
      `✓ ${plural(applied.length, ["правка записана", "правки записаны", "правок записано"])} в конспект: ${labels.join(", ")}.`,
    ),
    " Прежняя версия — в индексе git:",
    "\n",
    muted(`  git diff ${file}          — посмотреть правки`),
    "\n",
    muted(`  git restore -p ${file}    — убрать ненужные правки по одной`),
    "\n",
    muted(`  git restore ${file}       — убрать все`),
    "\n",
    muted(`  git add -p ${file}        — принять нужные`),
  ];
}

/** git diff по словам, без заголовков diff/index/---/+++. */
async function readWordDiff(
  dir: string,
  name: string,
  color: boolean,
): Promise<string> {
  const words = color
    ? ["--color=always", "--color-words"]
    : ["--color=never", "--word-diff=plain"];
  const diff = await git(dir, ["diff", ...words, "--", name]);
  return diff.stdout.replace(
    /^(?:\x1b\[[0-9;]*m)?(diff --git|index |--- |\+\+\+ ).*\n/gm,
    "",
  );
}

/**
 * Вся команда: спросить claude и записать правки прямо в конспект. Лишнего не создаётся — выбирает
 * git: текущая версия конспекта уходит в индекс (git add, без коммита), `git diff` показывает ровно
 * правки; `git restore -p` отбрасывает ненужные, `git add -p` принимает.
 */
export async function reviewNote(path: string, io: ReviewIO): Promise<number> {
  const dir = dirname(path);
  const name = basename(path);
  const root = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (root.code !== 0)
    throw new Error(
      `${path} не в git-репозитории — правки негде показать и нечем откатить (git init в папке мастерской)`,
    );

  const before = await readFile(path, "utf8");
  io.say(
    muted(
      `отправляю конспект ${name} в ${config.review.model} (claude -p) — обычно это 1–3 минуты, большой конспект — дольше…`,
    ),
  );
  const errata = await readErrata();
  const review = await askClaude(
    buildReviewPrompt(before, errata),
    io.reviewer,
  );
  const { note, applied, rejected } = applyEdits(
    parseNote(before),
    review.edits,
  );
  io.say(review.summary);
  for (const r of rejected)
    io.say(
      bad(`  ✗ не применена правка ${targetLabel(r.edit.target)}: ${r.why}`),
    );
  if (applied.length === 0) {
    io.say(good("исправлений нет — конспект не изменён"));
    return 0;
  }

  // Исходная версия уходит в индекс: git сравнивает исправленный файл с ней.
  const staged = await git(dir, ["add", "--", name]);
  if (staged.code !== 0)
    throw new Error(`git add не удался: ${staged.stderr.trim()}`);
  await writeFile(path, renderNote(note), "utf8");
  await indexFile(io.store, path).catch(() => "skipped");

  // Вывод git не наш и уже раскрашен (--color-words): печатаем как есть.
  const diff = await readWordDiff(dir, name, io.color);
  io.raw(diff);
  for (const edit of applied) io.say(describeEdit(edit));
  const file = relative(process.cwd(), path) || path;
  io.say(...describeNextSteps(applied, file));
  return applied.length;
}
