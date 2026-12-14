/**
 * Подсказки на экране чата: какую команду человек, вероятно, имел в виду и какую строку результата
 * калькулятора показать.
 *
 * Зачем: отдельно от цикла чата — чистые функции, их проверяют тесты без запуска wb.
 */

/** Строка результата калькулятора для экрана: первая с «=» не из рисунка схемы (── ┬ ┴), иначе первая. */
export function resultLine(text: string): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const isDrawing = (l: string): boolean => /[─│┬┴├┤┼┌┐└┘]/.test(l);
  return lines.find((l) => l.includes("=") && !isDrawing(l)) ?? lines[0] ?? "";
}

/** Похожая команда для опечатки: начало слова (/proj → project) или одна лишняя/пропущенная буква. */
export function guessCommand(
  typed: string,
  names: readonly string[],
): string | null {
  if (typed === "") return null;
  const byPrefix = names.filter((n) => n.startsWith(typed));
  if (byPrefix.length === 1) return byPrefix[0]!;
  return names.find((n) => editDistance(n, typed) === 1) ?? null;
}

/** Расстояние Левенштейна для коротких слов. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          row[j]! + 1,
          next[j - 1]! + 1,
          row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[b.length]!;
}
