/**
 * Режет текст на фрагменты для поиска.
 *
 * Зачем: поиск сравнивает короткие куски текста, а не целые книги. Фрагмент должен быть достаточно
 * мал, чтобы совпасть с одной мыслью, а мысль на границе двух фрагментов не должна потеряться.
 *
 * Как: сначала по абзацам, длинный абзац — по предложениям, очень длинное предложение — по знакам.
 * У страниц PDF абзацев нет (cleanPdfText склеил строки) — их режем сразу по предложениям.
 * Соседние фрагменты немного перекрываются.
 */
export function chunkText(
  text: string,
  maxChars: number,
  overlapChars: number,
): string[] {
  const clean = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  if (clean === "") return [];
  const pieces = splitIntoPieces(clean, maxChars);
  return packPieces(pieces, maxChars, overlapChars, "\n\n");
}

/**
 * Начало предложения: после точки, «!», «?» или «…» — заглавная буква, § или открывающая кавычка/скобка. Сокращения
 * «т. е.» и «рис. 37» продолжаются строчной буквой или цифрой — по ним текст не рвётся.
 */
const SENTENCE_BREAK = /(?<=[.!?…])\s+(?=[А-ЯЁA-Z§«(])/u;

/**
 * Режет текст без абзацев (страница PDF после cleanPdfText) по предложениям: фрагмент — сколько
 * целых предложений влезает в maxChars, соседние перекрываются на overlapChars.
 */
export function chunkSentences(
  text: string,
  maxChars: number,
  overlapChars: number,
): string[] {
  const clean = text.trim();
  if (clean === "") return [];
  const sentences = clean.split(SENTENCE_BREAK);
  const pieces = sentences.flatMap((sentence) => cutLong(sentence, maxChars));
  return packPieces(pieces, maxChars, overlapChars, " ");
}

/** Предложение длиннее maxChars — кусками по maxChars знаков. */
function cutLong(sentence: string, maxChars: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < sentence.length; start += maxChars)
    parts.push(sentence.slice(start, start + maxChars));
  return parts;
}

/** Куски не длиннее maxChars: целый абзац или части его предложений. */
function splitIntoPieces(text: string, maxChars: number): string[] {
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    const trimmed = paragraph.trim();
    if (trimmed === "") continue;
    if (trimmed.length <= maxChars) {
      pieces.push(trimmed);
      continue;
    }
    for (const sentence of trimmed.split(/(?<=[.!?…])\s+/))
      pieces.push(...cutLong(sentence, maxChars));
  }
  return pieces;
}

/** Склеивает куски через separator во фрагменты до maxChars; новый фрагмент начинается с конца предыдущего. */
function packPieces(
  pieces: readonly string[],
  maxChars: number,
  overlapChars: number,
  separator: string,
): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const overflows =
      current !== "" &&
      current.length + piece.length + separator.length > maxChars;
    if (overflows) {
      chunks.push(current);
      current = overlapTail(current, overlapChars);
    }
    current = current === "" ? piece : `${current}${separator}${piece}`;
  }
  if (current.trim() !== "") chunks.push(current);
  return chunks;
}

/** Длина конца `left`, с которого начинается `right`; 0 — перекрытия нет. */
function measureOverlap(left: string, right: string): number {
  const longest = Math.min(left.length, right.length);
  for (let length = longest; length > 0; length--)
    if (left.endsWith(right.slice(0, length))) return length;
  return 0;
}

/** Фрагменты страницы обратно в текст: перекрытие соседних остаётся один раз. */
export const joinChunks = (chunks: readonly string[]): string =>
  chunks.reduce((text, chunk, index) => {
    if (index === 0) return chunk;
    const overlap = measureOverlap(chunks[index - 1] ?? "", chunk);
    return overlap === 0
      ? `${text}\n${chunk}`
      : `${text}${chunk.slice(overlap)}`;
  }, "");

/** Последние overlapChars знаков, начиная с целого слова. */
function overlapTail(chunk: string, overlapChars: number): string {
  const tail = overlapChars > 0 ? chunk.slice(-overlapChars) : "";
  const cut = tail.indexOf(" ");
  return cut >= 0 ? tail.slice(cut + 1) : "";
}
