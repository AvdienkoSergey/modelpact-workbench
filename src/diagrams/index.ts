/**
 * Схемы Mermaid: модель пишет блок ```mermaid, wb рисует его картинкой.
 *
 * Зачем: схему или процесс проще понять по картинке, чем по тексту. Текст схемы остаётся в ответе
 * и конспекте; картинка показывается в Ghostty и ссылкой — в конспекте.
 *
 * Как:
 *   текст ответа ─findMermaidBlocks→ MermaidBlock ─parseMermaidSource→ MermaidSource
 *        ─Renderer (mermaid-cli)→ RenderOutcome ─→ показ в Ghostty / ссылка в конспекте
 *
 * Модули:
 *   source   — где схемы в тексте и разбор текста схемы (MermaidSource)
 *   render   — рисование mermaid-cli, исходы рисования
 *   terminal — показ картинки в терминале (протокол Kitty)
 *   browser  — показ в браузере
 *   notes    — картинки в конспекте и перенос схем в выжимку
 *   prompt   — правила схем для модели и починка синтаксиса
 *   command  — разбор команды /diagram
 *   session  — схемы одного чата: нарисовать, починить, показать
 *
 * Другие модули пользуются им через этот файл (ui/markdown.ts берёт одну функцию из source.ts).
 */
export {
  makeBrowserOpener,
  planOpenFile,
  type BrowserOpener,
} from "./browser.js";
export {
  parseDiagramCommand,
  type DiagramCommand,
  type DiagramNumber,
} from "./command.js";
export {
  addImageLinks,
  appendMissingDiagrams,
  describeNoteProblem,
  formatNoteBlockId,
  formatNoteBlockOrigin,
  type NoteBlockRef,
  type NoteProblem,
} from "./notes.js";
export {
  buildDiagramRules,
  DIAGRAM_RULES_TAG,
  isDiagramRequested,
} from "./prompt.js";
export {
  describeRenderFailure,
  describeSetupProblem,
  makeMermaidCliRenderer,
  type MermaidCliRenderer,
  type PngPath,
  type RenderOutcome,
  type Renderer,
} from "./render.js";
export {
  drawDiagramsInLastAnswer,
  createDiagramSession,
  runDiagramCommand,
  type DiagramCommandDeps,
  type Diagram,
  type DiagramDeps,
  type DiagramSession,
  type DiagramState,
  type Screen,
} from "./session.js";
export {
  isMermaidFenceStart,
  parseMermaidSource,
  findMermaidBlocks,
  type MermaidSource,
} from "./source.js";
export {
  describeImageSupport,
  detectImageSupport,
  readImageForTerminal,
  type ImageSupport,
} from "./terminal.js";
