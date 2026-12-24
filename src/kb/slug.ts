/**
 * Слова заголовка в общем виде: для сравнения заголовков и для имён файлов и уроков.
 */
export const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\d]+/gu, " ")
    .trim();

const TRANSLIT: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};
/** «Магнитное поле тока» → `magnitnoe-pole-toka`: устойчивый id, по нему называются книги и уроки. */
export const slug = (title: string): string =>
  norm(title)
    .split("")
    .map((c) => TRANSLIT[c] ?? c)
    .join("")
    .replace(/\s+/g, "-")
    .slice(0, 60);
