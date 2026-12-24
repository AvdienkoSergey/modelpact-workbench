/**
 * Что наставник помнит из разговора: журнал урока и то, о чём говорили в чате вне этого урока.
 * К предмету не привязан.
 *
 * Текущий шаг он помнит дословно, прошлые — по своим заметкам. Так запрос короче, а начало длинного
 * урока не забывается. Заметки пишет он сам вместе с ответом, поэтому пересказывать никого не просим.
 */
import {
  findLastExchange,
  findMistakes,
  findNotes,
  removeNotes,
  splitStages,
} from "./journal.js";

export interface TalkMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

const MAX_JOURNAL_CHARS = 14_000;
const MAX_EARLIER_CHARS = 5_000;
const MAX_MISTAKES_CHARS = 4_000;

/** Конец текста с начала записи, а не с середины слова. */
export function takeTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(-maxChars);
  const start = tail.indexOf("\n\n");
  return `…${start === -1 ? tail : tail.slice(start)}`;
}

/** Реплики, которых в журнале нет, вместе с ответами на них: разговор до урока или о другом. */
export function findEarlierTalk(
  history: readonly TalkMessage[],
  journal: string,
): TalkMessage[] {
  const isLogged = history.map(
    ({ role, text }) => role === "user" && journal.includes(text),
  );
  return history.filter((_, index) => !isLogged[index] && !isLogged[index - 1]);
}

const formatMessage = ({ role, text }: TalkMessage): string =>
  `**${role === "user" ? "Ученик" : "Наставник"}:** ${text}`;

/** Шаг, к которому относится этап. Проверка и лабораторная — одно целое: в лабораторной разбирают и ошибки проверки. */
const findStep = (stage: string): string =>
  /^## (Шаг \d+)/.exec(stage)?.[1] ?? "конец урока";

/** Прошлый этап по заметкам. Их нет (этап прошли командой или журнал старый) — остаётся как есть. */
function condenseStage(stage: string): string {
  const notes = findNotes(stage);
  if (notes.length === 0) return stage.trim();
  const [heading] = stage.split("\n", 1);
  return [heading, ...notes].join("\n\n");
}

/** Журнал для наставника: прошлые шаги коротко, текущий и последний обмен перед ним дословно. */
export function condenseJournal(journal: string): string {
  const stages = splitStages(journal);
  const currentStep = findStep(stages.at(-1)!);
  const firstCurrent =
    stages.findLastIndex((stage) => findStep(stage) !== currentStep) + 1;
  const past = stages.slice(0, firstCurrent);
  const current = stages.slice(firstCurrent).join("").trim();
  if (past.length === 0) return current;

  const condensed = past.map(condenseStage).filter((stage) => stage !== "");
  const lastExchange = removeNotes(findLastExchange(past.join(""))).trim();
  const isKept = condensed.join("\n\n").includes(lastExchange);
  const bridge = isKept
    ? ""
    : `Последнее, что было сказано перед этим шагом:\n${lastExchange}`;
  return [...condensed, bridge, current]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** Конспект урока для ученика: заметки по этапам, без разговора. Пусто — их ещё нет. */
export function formatSummary(journal: string): string {
  const stages = splitStages(journal).map((stage) => ({
    title: /^## (.+)/.exec(stage)?.[1] ?? "До начала урока",
    notes: findNotes(stage),
  }));
  const noted = stages.filter(({ notes }) => notes.length > 0);
  return noted
    .map(
      ({ title, notes }) =>
        `**${title}**\n${notes.map((note) => `- ${note.replaceAll("**", "")}`).join("\n")}`,
    )
    .join("\n\n");
}

/** Ошибки из журналов других уроков; не поместились все — остаются последние. */
export function recallMistakes(
  journals: readonly { readonly title: string; readonly journal: string }[],
): string {
  const lessons = journals
    .map(({ title, journal }) => ({ title, mistakes: findMistakes(journal) }))
    .filter(({ mistakes }) => mistakes.length > 0);
  const text = lessons
    .map(
      ({ title, mistakes }) =>
        `Урок «${title}»:\n${mistakes.map((mistake) => `- ${mistake}`).join("\n")}`,
    )
    .join("\n\n");
  return takeTail(text, MAX_MISTAKES_CHARS);
}

export function recallConversation(
  history: readonly TalkMessage[],
  journal: string,
): string {
  const earlier = findEarlierTalk(history, journal)
    .map(formatMessage)
    .join("\n\n");
  const parts = [
    takeTail(earlier, MAX_EARLIER_CHARS),
    takeTail(condenseJournal(journal), MAX_JOURNAL_CHARS),
  ];
  return parts.filter((part) => part !== "").join("\n\n");
}
