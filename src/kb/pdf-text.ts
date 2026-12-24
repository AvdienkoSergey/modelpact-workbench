/**
 * Чистит текст страницы PDF перед нарезкой на фрагменты.
 *
 * Зачем: в тексте OCR-сканов каждое слово бывает на своей строке, слова разорваны переносом,
 * а русские буквы подменены латинскими двойниками («P, и P,»). Такой фрагмент bge-m3 понимает хуже.
 * npm run eval:search 2026-12-09, вместе с нарезкой по предложениям и новым фильтром мусора:
 * R@3 по всей библиотеке 78% → 82%, среди Ландсберга и Парселла 88% → 89%, у Парселла 77% → 83%.
 *
 * Как: склеиваем переносы, все переводы строк — в пробел, короткие латинские «слова» между
 * русскими — в кириллицу.
 */

/** Слово, разорванное переносом на конце строки: «кри-\nсталлической». */
const HYPHEN_BREAK = /(\p{L})[-‑]\s*\n\s*(\p{L})/gu;

/** Латинские буквы, которые OCR путает с русскими, и их кириллические пары. */
const CYRILLIC_TWIN: Readonly<Record<string, string>> = {
  a: "а",
  e: "е",
  o: "о",
  p: "р",
  c: "с",
  x: "х",
  y: "у",
  A: "А",
  B: "В",
  E: "Е",
  K: "К",
  M: "М",
  H: "Н",
  O: "О",
  P: "Р",
  C: "С",
  T: "Т",
  X: "Х",
};

/** Токен из одних латинских двойников, до 4 букв: «P», «Bo», «ec». Знаки по краям — отдельно. */
const TWIN_TOKEN = /^(\P{L}*)([aeopcxyABEKMHOPCTX]{1,4})(\P{L}*)$/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;

/**
 * Знак, для которого в шрифте PDF нет буквы, приходит нулевым символом: у Ревича это тире. SQLite
 * обрывает на нём строку, а программа с ним в аргументе не запускается.
 */
export const replaceNulls = (text: string): string =>
  text.replaceAll("\0", "—");

/** Текст страницы PDF одной строкой: без переносов слов, без переводов строк, без латинских двойников. */
export function cleanPdfText(text: string): string {
  const joined = text.replace(HYPHEN_BREAK, "$1$2");
  const flat = joined.replace(/\s+/g, " ").trim();
  return restoreCyrillicTwins(flat);
}

/** Короткие токены из латинских двойников между русскими словами — в кириллицу: «точки P, и P,» → «точки Р, и Р,». */
function restoreCyrillicTwins(text: string): string {
  const tokens = text.split(" ");
  const restored = tokens.map((token, i) => {
    const between =
      CYRILLIC.test(tokens[i - 1] ?? "") && CYRILLIC.test(tokens[i + 1] ?? "");
    return between ? toCyrillic(token) : token;
  });
  return restored.join(" ");
}

function toCyrillic(token: string): string {
  const match = TWIN_TOKEN.exec(token);
  if (match === null) return token;
  const [, before, letters, after] = match;
  const cyrillic = [...letters!]
    .map((letter) => CYRILLIC_TWIN[letter]!)
    .join("");
  return `${before}${cyrillic}${after}`;
}
