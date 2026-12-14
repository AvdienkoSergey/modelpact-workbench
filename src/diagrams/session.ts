/**
 * Схемы одного чата: что нарисовано, что осталось текстом, что починила модель.
 *
 * Зачем: /diagram должен показывать, открывать и перечислять схемы этого чата, а починенная схема —
 * заменять сломанную в ответе.
 *
 * Как: состояние — простое неизменяемое значение `DiagramSession`. Функции принимают его и
 * зависимости (`DiagramDeps`) и возвращают новое; цикл чата (src/core/chat/repl.ts) только хранит
 * его между ходами. Зависимости — порты: рисовальщик, модель, ответ в истории, экран.
 */
import type { BrowserOpener } from "./browser.js";
import {
  parseDiagramCommand,
  parseDiagramNumber,
  type DiagramNumber,
} from "./command.js";
import { parseRepairedSource, buildRepairPrompt } from "./prompt.js";
import {
  describeRenderFailure,
  describeSetupProblem,
  toSyntaxFailure,
  type RenderFailure,
  type PngPath,
  type Renderer,
} from "./render.js";
import {
  describeSourceError,
  parseMermaidSource,
  replaceMermaidBlock,
  findMermaidBlocks,
  type MermaidSource,
} from "./source.js";
import { readImageForTerminal, type ImageSupport } from "./terminal.js";

/** Картинка есть только у нарисованной схемы — и только вместе с разобранным текстом. */
export type DiagramState =
  | {
      readonly kind: "drawn";
      readonly source: MermaidSource;
      readonly png: PngPath;
    }
  | { readonly kind: "text-only"; readonly failure: RenderFailure };

export interface Diagram {
  readonly number: DiagramNumber;
  /** Текст схемы, как он сейчас в ответе (после починки — исправленный). */
  readonly currentText: string;
  /** Что модель написала сначала, если схему чинили; иначе null. Храним, чтобы показать, что исправлено. */
  readonly originalText: string | null;
  readonly state: DiagramState;
}

export interface DiagramSession {
  readonly diagrams: readonly Diagram[];
  /** Подсказка по установке mermaid-cli показывается один раз за чат. */
  readonly setupHintShown: boolean;
}

export const createDiagramSession = (): DiagramSession => ({
  diagrams: [],
  setupHintShown: false,
});

/** Вывод на экран — вид (цвет) решает вызывающий. */
export interface Screen {
  readonly note: (text: string) => void;
  readonly warn: (text: string) => void;
  readonly success: (text: string) => void;
  /** Сырые управляющие последовательности (картинка). */
  readonly raw: (text: string) => void;
  /** Стереть предыдущую строку (служебную «рисую схему…»). */
  readonly eraseLastLine: () => void;
  readonly columns: () => number;
}

export interface DiagramDeps {
  readonly render: Renderer;
  /** Отдельный запрос к модели без истории; null — модель недоступна. */
  readonly askModelOnce: (prompt: string) => Promise<string | null>;
  /** Последний ответ модели в истории чата. */
  readonly readLastAnswer: () => string | null;
  /** Заменить последний ответ модели (схему починили) — в памяти чата и в будущем конспекте. */
  readonly rewriteLastAnswer: (text: string) => Promise<void>;
  readonly screen: Screen;
  readonly imageSupport: ImageSupport;
  readonly openInBrowser: BrowserOpener;
  /** Сколько раз просить модель починить синтаксис. */
  readonly maxRepairAttempts: number;
}

type DrawAttempt =
  | {
      readonly kind: "drawn";
      readonly source: MermaidSource;
      readonly png: PngPath;
    }
  | RenderFailure;

async function drawMermaidText(
  raw: string,
  render: Renderer,
): Promise<DrawAttempt> {
  const parsed = parseMermaidSource(raw);
  if (!parsed.ok) {
    const message = describeSourceError(parsed.error);
    return toSyntaxFailure(message);
  }
  const outcome = await render(parsed.value);
  if (outcome.kind !== "drawn") return outcome;
  return { kind: "drawn", source: parsed.value, png: outcome.png };
}

/** Ставит исправленный текст схемы в последний ответ вместо старого. */
async function replaceInLastAnswer(
  raw: string,
  fixed: MermaidSource,
  deps: DiagramDeps,
): Promise<void> {
  const lastAnswer = deps.readLastAnswer();
  if (lastAnswer === null) return;
  const updatedAnswer = replaceMermaidBlock(lastAnswer, raw, fixed);
  await deps.rewriteLastAnswer(updatedAnswer);
}

/** Рисует одну схему; при ошибке синтаксиса просит модель её починить и заменяет схему в ответе. */
async function drawAndRepair(
  raw: string,
  number: DiagramNumber,
  deps: DiagramDeps,
): Promise<Diagram> {
  let currentText = raw;
  let originalText: string | null = null;
  let attempt = await drawMermaidText(currentText, deps.render);
  for (
    let k = 1;
    attempt.kind === "syntax" && k <= deps.maxRepairAttempts;
    k++
  ) {
    deps.screen.note(
      `в схеме ${number} ошибка синтаксиса — прошу модель исправить (попытка ${k})…`,
    );
    const prompt = buildRepairPrompt(currentText, attempt.problem);
    const answer = await deps.askModelOnce(prompt);
    if (answer === null) break;
    const fixed = parseRepairedSource(answer);
    if (!fixed.ok) {
      const message = describeSourceError(fixed.error);
      attempt = toSyntaxFailure(message);
      continue;
    }
    if (fixed.value.text === currentText) break;
    const next = await deps.render(fixed.value);
    // Установка сломалась посреди починки — схему не трогаем, её текст может быть верным.
    if (next.kind === "unavailable") {
      attempt = next;
      break;
    }
    await replaceInLastAnswer(currentText, fixed.value, deps);
    originalText ??= currentText;
    currentText = fixed.value.text;
    attempt =
      next.kind === "drawn"
        ? { kind: "drawn", source: fixed.value, png: next.png }
        : next;
  }
  const state: DiagramState =
    attempt.kind === "drawn"
      ? attempt
      : { kind: "text-only", failure: attempt };
  return { number, currentText, originalText, state };
}

/** Схемы из последнего ответа: нарисовать, починить, показать под ним. */
export async function drawDiagramsInLastAnswer(
  session: DiagramSession,
  deps: DiagramDeps,
): Promise<DiagramSession> {
  const answer = deps.readLastAnswer();
  const blocks = answer === null ? [] : findMermaidBlocks(answer);
  let { diagrams, setupHintShown } = session;
  const { screen } = deps;
  const showsImages = deps.imageSupport.kind === "supported";
  for (const block of blocks) {
    const number = parseDiagramNumber(diagrams.length + 1)!;
    if (showsImages) screen.note(`рисую схему ${number}…`);
    const diagram = await drawAndRepair(block.raw, number, deps);
    diagrams = [...diagrams, diagram];
    const { state } = diagram;
    if (state.kind === "text-only") {
      showTextOnlyDiagram(number, state.failure, setupHintShown, screen);
      setupHintShown ||= state.failure.kind === "unavailable";
      continue;
    }
    await showDrawnDiagram(diagram, state.png, showsImages, screen);
  }
  return { diagrams, setupHintShown };
}

/** Схема осталась текстом: подсказка по установке — один раз за чат. */
function showTextOnlyDiagram(
  number: DiagramNumber,
  failure: RenderFailure,
  setupHintShown: boolean,
  screen: Screen,
): void {
  if (failure.kind === "syntax") {
    const reason = describeRenderFailure(failure);
    screen.warn(
      `${reason} — /diagram ${number} покажет текст в браузере, или попросите модель исправить`,
    );
    return;
  }
  if (!setupHintShown) screen.warn(describeSetupProblem(failure.problem));
  screen.note(`▣ схема ${number}: /diagram ${number} откроет её в браузере`);
}

/** Картинка под ответом, если терминал умеет; иначе путь к PNG. */
async function showDrawnDiagram(
  diagram: Diagram,
  png: PngPath,
  showsImages: boolean,
  screen: Screen,
): Promise<void> {
  const { number } = diagram;
  const repaired = diagram.originalText !== null;
  if (repaired) screen.success(`схема ${number} исправлена`);
  if (showsImages) {
    // Строку «рисую схему…» стираем, только если под ней ничего не напечатано.
    if (!repaired) screen.eraseLastLine();
    const image = await readImageForTerminal(png, screen.columns(), "natural");
    screen.raw(image);
  }
  const pathSuffix = showsImages ? "" : ` · ${png}`;
  screen.note(
    `▣ схема ${number} · /diagram ${number} — крупно, /diagram ${number} open — в браузере${pathSuffix}`,
  );
}

const shortenForList = (text: string, max = 70): string => {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function formatListItem(diagram: Diagram): string {
  const preview = shortenForList(diagram.currentText);
  const textOnlyMark = diagram.state.kind === "drawn" ? "" : " (только текст)";
  const repairedMark = diagram.originalText === null ? "" : " (исправлена)";
  return `  ${diagram.number}. ${preview}${textOnlyMark}${repairedMark}`;
}

/** Что нужно /diagram: показ схем и просьба к модели нарисовать схему к последнему ответу. */
export type DiagramCommandDeps = Pick<
  DiagramDeps,
  "screen" | "imageSupport" | "openInBrowser"
> & {
  readonly requestDiagram: () => Promise<void>;
};

/** /diagram: нарисовать к последнему ответу, показать, открыть в браузере или перечислить. */
export async function runDiagramCommand(
  session: DiagramSession,
  arg: string,
  deps: DiagramCommandDeps,
): Promise<void> {
  const { screen } = deps;
  const command = parseDiagramCommand(arg);
  if (!command.ok) {
    screen.warn(
      `не понимаю «${command.error}»: /diagram — нарисовать, /diagram <номер> [open] или /diagram list`,
    );
    return;
  }
  if (command.value.kind === "draw") {
    await deps.requestDiagram();
    return;
  }
  const { diagrams } = session;
  if (diagrams.length === 0) {
    screen.note(
      "схем в этом разговоре ещё не было — /diagram нарисует схему к последнему ответу",
    );
    return;
  }
  if (command.value.kind === "list") {
    for (const diagram of diagrams) screen.note(formatListItem(diagram));
    return;
  }
  const { target, where } = command.value;
  const picked =
    target.kind === "last" ? diagrams.at(-1)! : diagrams[target.n - 1];
  if (picked === undefined) {
    const asked = target.kind === "number" ? target.n : "";
    screen.warn(`нет схемы №${asked} (есть 1–${diagrams.length})`);
    return;
  }
  const state = picked.state;
  const canShowInTerminal = deps.imageSupport.kind === "supported";
  if (where === "browser" || state.kind !== "drawn" || !canShowInTerminal) {
    const name =
      state.kind === "drawn" ? state.source.key : `diagram-${picked.number}`;
    await deps.openInBrowser(
      picked.currentText,
      `Схема ${picked.number}`,
      name,
    );
    screen.note(`схема ${picked.number} открыта в браузере`);
    return;
  }
  const image = await readImageForTerminal(state.png, screen.columns(), "full");
  screen.raw(image);
  screen.note(
    `схема ${picked.number} · /diagram ${picked.number} open — в браузере`,
  );
}
