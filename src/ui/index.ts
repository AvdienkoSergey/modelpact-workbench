/**
 * Интерфейс мастерской: всё, что чат и боковая панель рисуют в терминале.
 *
 * Зачем: одна точка входа, чтобы большинству модулей не знать, в каком файле что лежит. Список
 * ниже — карта.
 *
 * Как — слои снизу вверх:
 * - refine.ts, decode.ts — уточнённые типы и парсеры (разбирать, а не проверять);
 * - text.ts — модель текста: Span/Line/Block с тоном вместо цвета;
 * - theme.ts — тон → ANSI, единственное место с цветами;
 * - context.ts, snapshot.ts — предметные типы: окно контекста и снимок состояния чата;
 * - requests.ts — очередь запросов к моделям на диске (data/requests.json) для панели;
 * - panel-schema.ts, panel-config.ts — настройки боковой панели (side-panel.ts): что можно написать и разбор;
 * - components.ts, help.ts, markdown.ts — компоненты «данные → Block» (Markdown потоком);
 * - terminal.ts, image.ts — управляющие последовательности терминала и картинки.
 *
 * Печатает только вызывающий: `blockToAnsi(paint, block)`.
 */
export * from "./refine.js";
export * from "./text.js";
export * from "./theme.js";
export * from "./context.js";
export * from "./snapshot.js";
export * from "./requests.js";
export * from "./panel-config.js";
export * from "./panel-schema.js";
export * from "./components.js";
export {
  helpView,
  studyHelpView,
  HELP,
  type HelpRow,
  type HelpSection,
} from "./help.js";
export * from "./terminal.js";
export * from "./image.js";
export {
  latexToText,
  MarkdownStream,
  renderTable,
  tableBlock,
  type MarkdownOptions,
} from "./markdown.js";
