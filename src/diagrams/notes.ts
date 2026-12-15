/**
 * Схемы в конспекте.
 *
 * Зачем: главное — текст схемы, он остаётся в ходе. Картинка рядом делает конспект удобным для
 * чтения потом, а /squeeze не должен терять схемы.
 *
 * Как: картинка копируется в notes/assets/, ссылка на неё ставится под блоком.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";

import {
  describeRenderFailure,
  toSyntaxFailure,
  type RenderFailure,
  type Renderer,
} from "./render.js";
import {
  describeSourceError,
  parseMermaidSource,
  findMermaidBlocks,
} from "./source.js";

/** Блок конспекта, к которому относится схема: ход [7] или выжимка [s1]. */
export type NoteBlockRef =
  | { readonly kind: "turn"; readonly n: number }
  | { readonly kind: "summary"; readonly id: number };

/** «7» или «s1» — так подписывается картинка и называется файл. */
export const formatNoteBlockId = (label: NoteBlockRef): string =>
  label.kind === "turn" ? String(label.n) : `s${label.id}`;
/** «хода [7]» или «выжимки [s1]» — откуда схема перенесена. */
export const formatNoteBlockOrigin = (label: NoteBlockRef): string =>
  label.kind === "turn" ? `хода [${label.n}]` : `выжимки [s${label.id}]`;

/** Схема, которую не удалось сохранить картинкой; её текст в конспекте всё равно остаётся. */
export interface NoteProblem {
  readonly label: NoteBlockRef;
  readonly index: number;
  readonly failure: RenderFailure;
}

export function describeNoteProblem(problem: NoteProblem): string {
  const blockId = formatNoteBlockId(problem.label);
  const reason = describeRenderFailure(problem.failure);
  return `схема ${blockId}.${problem.index}: ${reason}`;
}

/** Нарисовать схему и сохранить PNG в `imagePath`; если не вышло — вернуть причину. */
async function copyDiagramImage(
  raw: string,
  imagePath: string,
  render: Renderer,
): Promise<{ readonly kind: "copied" } | RenderFailure> {
  const parsed = parseMermaidSource(raw);
  if (!parsed.ok) return toSyntaxFailure(describeSourceError(parsed.error));
  const outcome = await render(parsed.value);
  if (outcome.kind !== "drawn") return outcome;
  await mkdir(dirname(imagePath), { recursive: true });
  await copyFile(outcome.png, imagePath);
  return { kind: "copied" };
}

/**
 * Ставит ссылку на PNG в notes/assets/ под каждый блок mermaid без картинки. Если нарисовать
 * не вышло, текст не меняется и возвращается проблема. Существующие ссылки остаются: повторный
 * вызов ничего не меняет.
 */
export async function addImageLinks(
  text: string,
  label: NoteBlockRef,
  notePath: string,
  render: Renderer,
): Promise<{
  readonly text: string;
  readonly problems: readonly NoteProblem[];
}> {
  const blocks = findMermaidBlocks(text);
  if (blocks.length === 0) return { text, problems: [] };
  const noteDir = dirname(notePath);
  const noteName = basename(notePath, ".md");
  const blockId = formatNoteBlockId(label);
  const assets = resolve(noteDir, "assets");
  const problems: NoteProblem[] = [];
  let result = "";
  let cursor = 0;
  for (const [i, block] of blocks.entries()) {
    result += text.slice(cursor, block.end);
    cursor = block.end;
    if (block.image !== null) continue;
    const index = i + 1;
    const imagePath = resolve(assets, `${noteName}-${blockId}-${index}.png`);
    const copied = await copyDiagramImage(block.raw, imagePath, render);
    if (copied.kind !== "copied") {
      problems.push({ label, index, failure: copied });
      continue;
    }
    const relativePath = relative(noteDir, imagePath);
    const link = toPosixPath(relativePath);
    result += `\n\n![Схема ${blockId}.${index}](${link})`;
  }
  return { text: result + text.slice(cursor), problems };
}

/**
 * Схемы из сжатых блоков, которых нет в выжимке, добавляются в её конец целиком, с картинками.
 * Так /squeeze сокращает слова, но не теряет схемы. Сравниваем по тексту схемы; сломанные — как есть.
 */
export function appendMissingDiagrams(
  summary: string,
  sources: readonly { readonly label: NoteBlockRef; readonly text: string }[],
): string {
  const summaryBlocks = findMermaidBlocks(summary);
  const summaryKeys = summaryBlocks.map((block) => sameDiagramKey(block.raw));
  const present = new Set(summaryKeys);
  const kept: string[] = [];
  for (const { label, text } of sources) {
    for (const block of findMermaidBlocks(text)) {
      const key = sameDiagramKey(block.raw);
      if (present.has(key)) continue;
      present.add(key);
      const origin = formatNoteBlockOrigin(label);
      kept.push(`Из ${origin}:\n\n${block.whole}`);
    }
  }
  if (kept.length === 0) return summary;
  const section = kept.join("\n\n");
  // Раздел «Схемы» прежней выжимки уже стоит в конце: новые схемы — под тем же заголовком.
  const hasSection = /^#### Схемы$/m.test(summary);
  const heading = hasSection ? "" : "#### Схемы\n\n";
  return `${summary.trim()}\n\n${heading}${section}`;
}

/** Ключ «та же схема»: ключ кэша для разобранной, текст без лишних пробелов для сломанной. */
function sameDiagramKey(raw: string): string {
  const parsed = parseMermaidSource(raw);
  if (parsed.ok) return parsed.value.key;
  const flat = raw.replace(/\s+/g, " ").trim();
  return `raw:${flat}`;
}

/** Путь со слэшами `/` — так его читает Markdown на любой системе. */
const toPosixPath = (path: string): string => path.split("\\").join("/");
