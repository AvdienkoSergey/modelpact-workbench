/**
 * Журнал урока: разговор с наставником, запросы ученика и ответы сервера, этапы и проверка по
 * порядку. К предмету не привязан. Один файл Markdown на урок, новые записи дописываются в конец.
 *
 * Зачем: это память наставника об уроке. Она переживает закрытие чата, и её может прочитать человек.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { nullIfMissing } from "./files.js";

/** Что наставник записал для себя, отвечая; пустая строка — записывать нечего. */
export interface TeacherNotes {
  /** Что ученик понял, что ему объяснили и что осталось открытым. */
  readonly note: string;
  /** В чём ученик ошибся и как на самом деле. */
  readonly mistake: string;
}

export const NO_NOTES: TeacherNotes = { note: "", mistake: "" };

export type JournalEntry =
  | { readonly kind: "stage"; readonly title: string }
  | {
      readonly kind: "talk";
      readonly message: string;
      readonly reply: string;
      readonly by: string;
      readonly notes: TeacherNotes;
    }
  | { readonly kind: "run"; readonly command: string; readonly output: string }
  | { readonly kind: "result"; readonly text: string };

const MAX_OUTPUT_CHARS = 1_500;

const cut = (text: string): string =>
  text.length <= MAX_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_OUTPUT_CHARS)}…`;

const NOTE_LABEL = "Заметка";
const MISTAKE_LABEL = "Ошибка";

/** Одной строкой: так заметку потом находят в журнале. */
const formatNote = (label: string, text: string): string =>
  text.trim() === ""
    ? ""
    : `\n\n**${label}**: ${text.trim().replace(/\s+/g, " ")}`;

const formatNotes = ({ note, mistake }: TeacherNotes): string =>
  formatNote(NOTE_LABEL, note) + formatNote(MISTAKE_LABEL, mistake);

export function formatEntry(entry: JournalEntry, time: string): string {
  switch (entry.kind) {
    case "stage":
      return `## ${entry.title}\n\n_${time}_`;
    case "talk":
      return `**Ученик** (${time}): ${entry.message}\n\n**Наставник** (${entry.by}): ${entry.reply}${formatNotes(entry.notes)}`;
    case "run":
      return `**Ученик выполнил** (${time}):\n\`\`\`\n${entry.command}\n\`\`\`\nРезультат:\n\`\`\`\n${cut(entry.output)}\n\`\`\``;
    case "result":
      return `**Программа** (${time}): ${entry.text}`;
  }
}

/** Все заметки наставника по порядку. */
export const findNotes = (journal: string): readonly string[] =>
  journal.match(
    new RegExp(`^\\*\\*(?:${NOTE_LABEL}|${MISTAKE_LABEL})\\*\\*: .+$`, "gm"),
  ) ?? [];

/** Тот же текст без заметок. */
export const removeNotes = (journal: string): string =>
  findNotes(journal).reduce(
    (text, note) => text.replace(`\n\n${note}`, () => ""),
    journal,
  );

/** Только ошибки ученика, без подписи. */
export const findMistakes = (journal: string): readonly string[] =>
  [
    ...journal.matchAll(
      new RegExp(`^\\*\\*${MISTAKE_LABEL}\\*\\*: (.+)$`, "gm"),
    ),
  ].map(([, text]) => text!);

/** Журнал по этапам, у каждого первая строка — заголовок. Время под ним отличает его от заголовка в чьей-то реплике. */
export const splitStages = (journal: string): readonly string[] =>
  journal.split(/^(?=## .+\n\n_[^_\n]+_$)/m);

/** Записи этапа, который идёт сейчас. */
const findStageEntries = (journal: string): string =>
  splitStages(journal).at(-1)!;

/** Последняя реплика ученика с ответом и всем, что было после. */
export const findLastExchange = (journal: string): string =>
  journal
    .split(/^(?=\*\*Ученик\*\* \()/m)
    .slice(1)
    .at(-1) ?? "";

/** Сказал ли ученик что-нибудь с начала этапа. */
export const hasSpokenOnStage = (journal: string): boolean =>
  /^\*\*Ученик\*\* \(/m.test(findStageEntries(journal));

/** Наставник на этом этапе закончил вопросом, и он ещё висит. */
export function endsWithQuestion(journal: string): boolean {
  const lastReply =
    findStageEntries(journal)
      .split(/^\*\*Наставник\*\* \([^)]*\): /m)
      .slice(1)
      .at(-1) ?? "";
  const [reply = ""] = lastReply.split(
    new RegExp(`^\\*\\*(?:Ученик|${NOTE_LABEL}|${MISTAKE_LABEL})`, "m"),
  );
  return /\?[\s*]*$/.test(reply);
}

const findFile = (journalDir: string, lessonId: string): string =>
  join(journalDir, `${lessonId}.md`);

export async function appendEntry(
  journalDir: string,
  lessonId: string,
  entry: JournalEntry,
  now: Date,
): Promise<void> {
  await mkdir(journalDir, { recursive: true });
  const time = now.toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  });
  await appendFile(
    findFile(journalDir, lessonId),
    `${formatEntry(entry, time)}\n\n`,
    "utf8",
  );
}

/** Весь журнал урока; ещё не начат — пустой. */
export async function readJournal(
  journalDir: string,
  lessonId: string,
): Promise<string> {
  const file = findFile(journalDir, lessonId);
  return (await readFile(file, "utf8").catch(nullIfMissing)) ?? "";
}
