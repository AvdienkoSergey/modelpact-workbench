/**
 * Что модели говорят о схемах: правила для хода с «Нужна схема» и просьба починить синтаксис.
 *
 * Зачем: 12B-модель не следует мягкому правилу в длинной инструкции. Поэтому правила схем идут
 * только в ход, где просят схему, а сломанная схема возвращается модели с точной ошибкой Mermaid.
 */
import {
  parseMermaidSource,
  findMermaidBlocks,
  type MermaidSource,
  type Result,
  type MermaidSourceError,
} from "./source.js";
import type { SyntaxProblem } from "./render.js";

/** Схему рисуем только после слов «Нужна схема». */
export const isDiagramRequested = (text: string): boolean =>
  /нужна\s+схема/i.test(text);

/** Служебный блок с правилами схем: добавляется к ходу с «Нужна схема», в конспект не попадает. */
export const DIAGRAM_RULES_TAG = /\n*<схема>[\s\S]*?<\/схема>/g;

/**
 * Правила схем — только в ходе, где попросили схему, а не в каждой инструкции.
 * `subjectRules` — как рисовать схемы темы (для электроники — компоненты с выводами и провода).
 */
export const buildDiagramRules = (subjectRules = ""): string =>
  "<схема>\nВ этом ответе нарисуй схему блоком ```mermaid. " +
  (subjectRules === "" ? "" : `${subjectRules} `) +
  'Устройство из блоков, процесс или обмен — flowchart, sequenceDiagram или stateDiagram-v2. Подписи узлов по-русски и всегда в кавычках: A["Блок питания"]. ' +
  "До 15 узлов, больше — разбей на несколько схем. Синтаксис: стрелка всегда между двумя узлами (A --> B), к тексту " +
  'в кавычках стрелку вести нельзя; id узлов латиницей без пробелов; подграф — subgraph P["Питание"] … end.\n</схема>';

export const buildRepairPrompt = (
  raw: string,
  problem: SyntaxProblem,
): string =>
  "Эта схема Mermaid не рисуется. Исправь только синтаксис, смысл и подписи сохрани.\n" +
  'Правила Mermaid: стрелка всегда между двумя узлами (A --> B, A --- B); подпись провода — A -->|"текст"| B; ' +
  'стрелку к тексту в кавычках делать нельзя; подписи узлов в кавычках: A["Текст (скобки можно)"]; ' +
  'подграф — subgraph P["Питание"] … end; id узлов — латиницей без пробелов; первая строка — тип схемы (flowchart LR).\n' +
  "Ответь только исправленной схемой в блоке ```mermaid, без пояснений.\n\n" +
  `Ошибка:\n${problem.detail}\n\nСхема:\n\`\`\`mermaid\n${raw}\n\`\`\``;

/** Ответ модели на просьбу о починке → схема. Подходит и блок в ограде, и простой текст. */
export function parseRepairedSource(
  answer: string,
): Result<MermaidSource, MermaidSourceError> {
  const firstBlock = findMermaidBlocks(answer)[0];
  const text = firstBlock?.raw ?? stripCodeFence(answer);
  return parseMermaidSource(text);
}

/** Простой ответ в ``` без слова mermaid: убираем ограду. */
const stripCodeFence = (text: string): string =>
  text.replace(/^\s*(`{3,}|~{3,})\w*\n?|\n?(`{3,}|~{3,})\s*$/g, "");
