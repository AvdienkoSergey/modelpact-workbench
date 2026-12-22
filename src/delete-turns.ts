/**
 * /del: удалить из конспекта ходы и выжимки по их номерам.
 *
 * Зачем: ошибочный или лишний ход остаётся в истории, и модель продолжает на него опираться;
 * править файл руками мало — открытый чат его не перечитывает.
 *
 * Как: сначала план — что будет удалено и чего удалить нельзя, — потом новый конспект по плану.
 * Сжатый ход вырезается из выжимки, только если у него свой раздел `### [7] Тема`: в старых
 * выжимках и после пересказа ходы смешаны, и отделить один от других нечем. «Открытые вопросы»
 * по ходам не подписаны, поэтому остаются. Всё здесь — чистые функции.
 */
import {
  buildHeaderWithUsedNumbers,
  isSelected,
  isWholeNoteWord,
  parseSelection,
  type Block,
  type Note,
  type Selection,
  type SummaryBlock,
} from "./notes.js";
import { cutTurnSection, findTurnSection } from "./squeeze-parts.js";

/** Что будет удалено: ход целиком, выжимка целиком или раздел хода внутри выжимки. */
export type DeletionTarget =
  | { readonly kind: "turn"; readonly n: number; readonly text: string }
  | { readonly kind: "summary"; readonly block: SummaryBlock }
  | {
      readonly kind: "section";
      readonly n: number;
      readonly summaryId: number;
      readonly title: string;
    };

/** Ход, пересказанный в выжимке вместе с другими: отдельно его не удалить. */
export interface MergedTurn {
  readonly n: number;
  readonly summaryId: number;
}

export interface DeletionPlan {
  readonly targets: readonly DeletionTarget[];
  readonly merged: readonly MergedTurn[];
}

/** `[7]` и `[3]-[5]` → `7` и `3-5`: номер можно писать так, как он стоит в конспекте. */
const stripBrackets = (arg: string): string =>
  arg.replace(/\]\s*\[/g, " ").replace(/[[\]]/g, "");

/** Слово называет ход или выжимку, а не «всё» и не «кроме этого». */
const isNamingWord = (word: string): boolean =>
  !word.startsWith("-") && !isWholeNoteWord(word);

/**
 * `7`, `[7]`, `3-5 9`, `s1` → выбор; null — ни один ход не назван. Для /squeeze пусто, `all` и
 * `-7` значат «всё» и «всё, кроме», а здесь так можно случайно стереть конспект.
 */
export function parseDeletion(arg: string, note: Note): Selection | null {
  const selectionArg = stripBrackets(arg);
  const words = selectionArg.split(/[\s,]+/).filter(Boolean);
  const hasNamedBlock = words.some(isNamingWord);
  if (!hasNamedBlock) return null;
  return parseSelection(selectionArg, note);
}

// ── План ────────────────────────────────────────────────────────────────────

/** Выбранные ходы, которые лежат в конспекте своими блоками: по одному на вопрос с ответом. */
function planTurns(note: Note, selection: Selection): DeletionTarget[] {
  const turns = note.blocks.filter((block) => block.kind === "turn");
  const chosen = turns.filter((block) => isSelected(block, selection));
  const firstBlocks = chosen.filter(
    (block, i) => chosen.findIndex((other) => other.n === block.n) === i,
  );
  return firstBlocks.map(({ n, text }) => ({ kind: "turn", n, text }));
}

/** Выбранные ходы внутри одной выжимки: со своим разделом — удалить, без него — нельзя. */
function planSummaryTurns(
  block: SummaryBlock,
  selection: Selection,
): DeletionPlan {
  const summaryId = block.id;
  const chosen = block.turns
    .filter((n) => selection.turns.has(n))
    .map((n) => ({ n, section: findTurnSection(block.text, n) }));
  const targets = chosen.flatMap(({ n, section }): DeletionTarget[] =>
    section === null
      ? []
      : [{ kind: "section", n, summaryId, title: section.title }],
  );
  const merged = chosen.flatMap(({ n, section }): MergedTurn[] =>
    section === null ? [{ n, summaryId }] : [],
  );
  return { targets, merged };
}

/** Одна выжимка: выбрана сама — целиком, иначе выбранные ходы внутри неё. */
const planSummary = (
  block: SummaryBlock,
  selection: Selection,
): DeletionPlan =>
  isSelected(block, selection)
    ? { targets: [{ kind: "summary", block }], merged: [] }
    : planSummaryTurns(block, selection);

/** Что из выбранного можно удалить и что нельзя; номеров, которых в конспекте нет, в плане нет. */
export function planDeletion(note: Note, selection: Selection): DeletionPlan {
  const plans = note.blocks.flatMap((block) =>
    block.kind === "summary" ? [planSummary(block, selection)] : [],
  );
  const summaryTargets = plans.flatMap((plan) => plan.targets);
  const turnTargets = planTurns(note, selection);
  return {
    targets: [...summaryTargets, ...turnTargets],
    merged: plans.flatMap((plan) => plan.merged),
  };
}

// ── Удаление ────────────────────────────────────────────────────────────────

/** Выжимка без разделов ходов `removed`; null — других ходов в ней не осталось. */
function cutTurns(
  block: SummaryBlock,
  removed: readonly number[],
): SummaryBlock | null {
  const turns = block.turns.filter((n) => !removed.includes(n));
  if (turns.length === 0) return null;
  const text = removed.reduce(cutTurnSection, block.text);
  return { ...block, turns, text };
}

/** Блок после удаления; null — блока больше нет. */
function applyToBlock(
  block: Block,
  targets: readonly DeletionTarget[],
): Block | null {
  if (block.kind === "turn") {
    const deleted = targets.some((t) => t.kind === "turn" && t.n === block.n);
    return deleted ? null : block;
  }
  const deleted = targets.some(
    (t) => t.kind === "summary" && t.block.id === block.id,
  );
  if (deleted) return null;
  const removed = targets.flatMap((t) =>
    t.kind === "section" && t.summaryId === block.id ? [t.n] : [],
  );
  return removed.length === 0 ? block : cutTurns(block, removed);
}

/** Конспект без удалённого. Остальные номера не сдвигаются, а удалённые новым ходам не достаются. */
export function applyDeletion(note: Note, plan: DeletionPlan): Note {
  const blocks = note.blocks.flatMap((block) => {
    const left = applyToBlock(block, plan.targets);
    return left === null ? [] : [left];
  });
  return { header: buildHeaderWithUsedNumbers(note), blocks };
}
