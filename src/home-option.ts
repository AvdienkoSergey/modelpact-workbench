/**
 * `--home <папка>` в командной строке: то же, что WB_HOME, на один запуск.
 *
 * Зачем: сплит или новое окно, открытое tmux, WezTerm или Windows Terminal, не всегда получает
 * наши переменные окружения. Аргумент проходит всегда.
 */

export interface HomeOption {
  /** Папка из `--home` или null, если её не было. */
  readonly home: string | null;
  /** Остальные аргументы в том же порядке. */
  readonly rest: readonly string[];
}

/** Вынимает `--home <папка>` или `--home=<папка>` из аргументов. */
export function splitHomeOption(argv: readonly string[]): HomeOption {
  const index = argv.findIndex(
    (arg) => arg === "--home" || arg.startsWith("--home="),
  );
  if (index === -1) return { home: null, rest: [...argv] };
  const arg = argv[index]!;
  const joined = arg.startsWith("--home=");
  const home = joined ? arg.slice("--home=".length) : (argv[index + 1] ?? "");
  const taken = joined ? 1 : 2;
  const rest = [...argv.slice(0, index), ...argv.slice(index + taken)];
  return { home: home === "" ? null : home, rest };
}
