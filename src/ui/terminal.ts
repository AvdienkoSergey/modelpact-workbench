/**
 * Управление терминалом: всё, что пишет управляющие последовательности, кроме цвета (цвет — в theme.ts).
 *
 * Зачем: коды ESC трудно читать. Здесь у каждого есть имя, и другие модули пользуются именем.
 *
 * Как: в файле только строки команд; пишет их вызывающий.
 */
const CSI = "\x1b[";

export const terminal = {
  /** Стереть предыдущую строку (курсор вверх и очистка), например «рисую схему…». */
  eraseLineAbove: `${CSI}1A${CSI}2K`,
  /** Курсор в начало текущей строки и очистить её: чтобы напечатать над приглашением ко вводу. */
  clearCurrentLine: `\r${CSI}2K`,
  /** Спрятать и показать курсор: пока крутится строка прогресса. */
  hideCursor: `${CSI}?25l`,
  showCursor: `${CSI}?25h`,
  /** Альтернативный экран без курсора: полноэкранная панель. */
  enterFullScreen: `${CSI}?1049h${CSI}?25l`,
  leaveFullScreen: `${CSI}?25h${CSI}?1049l`,
  /** Курсор в угол и очистить экран: чтобы перерисовать панель. */
  home: `${CSI}H${CSI}2J`,
  /** Очистить экран чата вместе с прокруткой назад: чтобы на экране осталось только новое. */
  clearScreen: `${CSI}H${CSI}2J${CSI}3J`,
} as const;

/** Клавиши, закрывающие полноэкранную панель: q, Ctrl+C, Ctrl+D. */
export const isQuitKey = (key: string): boolean =>
  key === "q" || key === "\x03" || key === "\x04";

/**
 * Размер и TTY читаются через эти функции, а не с `process.stdout` напрямую: @types/node обещает число и `true`,
 * но у потока, перенаправленного в файл или pipe, их нет.
 */
interface TerminalStream {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
}

export const isTerminal = (stream: TerminalStream): boolean =>
  stream.isTTY === true;
export const columnsOf = (stream: TerminalStream, fallback: number): number =>
  stream.columns ?? fallback;
export const rowsOf = (stream: TerminalStream, fallback: number): number =>
  stream.rows ?? fallback;
