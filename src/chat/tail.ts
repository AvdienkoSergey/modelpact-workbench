/**
 * Хвост «Хочешь…?»: предложение помочь ещё в конце ответа («Хочешь, посчитаю для своих номиналов?»).
 *
 * Зачем: маленькая модель дописывает его почти к каждому ответу, особенно с длинным контекстом
 * (замер 2026-12-15: 6 ответов из 24). Он не несёт знаний, а в истории учит модель писать его
 * снова. Правило в инструкции модель забывает; код срезает его надёжно.
 *
 * Как: смотрим на последнее предложение ответа. Если это вопрос со словами предложения помощи —
 * это хвост. Проверочный вопрос «Понимаешь, почему R2 умножается на два?» (правило «учёба») не хвост:
 * в нём нет этих слов.
 */

/** Слова предложения помощи. */
const OFFER_WORDS =
  /(^|[^\p{L}])(хочешь|хотите|могу|давай|давайте|помочь|подсказать)([^\p{L}]|$)/iu;

/** Начало последнего предложения: после последнего «.», «!», «?» или пустой строки перед ним. */
function findLastSentenceStart(text: string): number {
  const body = text.slice(0, -1);
  const ends = [".", "!", "?", "\n"].map((mark) => body.lastIndexOf(mark));
  return Math.max(...ends) + 1;
}

/** Хвост ответа — текст последнего предложения, если это предложение помощи; null — хвоста нет. */
export function findOfferTail(answer: string): string | null {
  const text = answer.trimEnd();
  if (!text.endsWith("?")) return null;
  const tail = text.slice(findLastSentenceStart(text)).trim();
  return OFFER_WORDS.test(tail) ? tail : null;
}

export const hasOfferTail = (answer: string): boolean =>
  findOfferTail(answer) !== null;

/** Ответ без хвоста и сам хвост; без хвоста — ответ как был и null. */
export function cutOfferTail(answer: string): {
  readonly answer: string;
  readonly tail: string | null;
} {
  const tail = findOfferTail(answer);
  if (tail === null) return { answer, tail: null };
  const text = answer.trimEnd();
  const kept = text.slice(0, text.length - tail.length).trimEnd();
  return { answer: kept, tail };
}
