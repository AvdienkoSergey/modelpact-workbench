/**
 * Рисует схему: MermaidSource → PNG через mermaid-cli (mmdc).
 *
 * Зачем: ошибка синтаксиса и сломанная установка требуют разных действий. Синтаксис может
 * исправить модель; установку — только человек. Поэтому код всегда должен знать, что из двух.
 *
 * Как: неверные состояния невыразимы. Исход рисования — один из трёх, у каждого свои данные.
 * Путь к картинке есть только у нарисованной схемы; подсказка по установке — только у сбоя установки.
 */
import { access, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { hostPlace, planCommand, runCommand } from "../platform/command.js";
import { detectOs, findProgram, type Os } from "../platform/system.js";
import type { Brand, MermaidSource } from "./source.js";

/** Путь к PNG, который точно нарисован. */
export type PngPath = Brand<string, "PngPath">;

/** Ошибка в тексте схемы: её может исправить модель. */
export interface SyntaxProblem {
  /** Одна строка для человека. */
  readonly message: string;
  /** Полный текст ошибки mermaid (строка, место, «Expecting …») — для модели. */
  readonly detail: string;
}

/** Рисовать нельзя вообще — дело в установке, а не в тексте схемы. */
export type SetupProblem =
  | { readonly kind: "no-mermaid-cli" }
  /** У mermaid-cli нет своего браузера, и подходящего на этом компьютере не нашлось. */
  | { readonly kind: "no-browser"; readonly chromeVersion: string | null }
  | { readonly kind: "crashed"; readonly message: string };

export type RenderFailure =
  | { readonly kind: "syntax"; readonly problem: SyntaxProblem }
  | { readonly kind: "unavailable"; readonly problem: SetupProblem };

export type RenderOutcome =
  { readonly kind: "drawn"; readonly png: PngPath } | RenderFailure;

/** Порт рисования: тесты подставляют подделку, приложение — makeMermaidCliRenderer. */
export type Renderer = (source: MermaidSource) => Promise<RenderOutcome>;

export function describeSetupProblem(problem: SetupProblem): string {
  switch (problem.kind) {
    case "no-mermaid-cli":
      return "mermaid-cli не найден — схемы остаются текстом. Установите: npm i -g @mermaid-js/mermaid-cli (на Mac можно brew install mermaid-cli)";
    case "no-browser":
      return (
        "mermaid-cli не нашёл браузер, которым рисует схемы. Один раз выполните в терминале:\n" +
        `  npx -y @puppeteer/browsers install chrome-headless-shell${problem.chromeVersion === null ? "" : `@${problem.chromeVersion}`} --path ~/.cache/puppeteer\n` +
        "  (или установите Google Chrome — wb возьмёт его сам)"
      );
    case "crashed":
      return `mermaid-cli упал: ${problem.message}`;
  }
}

export const describeRenderFailure = (failure: RenderFailure): string =>
  failure.kind === "syntax"
    ? `схема не нарисовалась: ${failure.problem.message}`
    : describeSetupProblem(failure.problem);

/** Ошибка, найденная до рисования (при разборе текста): одна строка и для человека, и для модели. */
export const toSyntaxFailure = (message: string): RenderFailure => ({
  kind: "syntax",
  problem: { message, detail: message },
});

// ── mermaid-cli ─────────────────────────────────────────────────────────────

/** Браузеры на Mac, которыми mermaid-cli может рисовать, если у него нет своего chrome-headless-shell. */
export const LOCAL_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Yandex.app/Contents/MacOS/Yandex",
  "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
] as const;

const LINUX_BROWSERS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/usr/bin/microsoft-edge",
  "/usr/bin/brave-browser",
] as const;

/** Браузеры, которыми может рисовать mermaid-cli, по ОС. В Windows они лежат в Program Files или в AppData пользователя. */
export function findLocalBrowserPaths(
  os: Os,
  env: NodeJS.ProcessEnv,
): string[] {
  if (os === "macos") return [...LOCAL_BROWSERS];
  if (os === "linux") return [...LINUX_BROWSERS];
  const roots = definedPaths([
    env.PROGRAMFILES,
    env["PROGRAMFILES(X86)"],
    env.LOCALAPPDATA,
  ]);
  const apps = [
    "Google\\Chrome\\Application\\chrome.exe",
    "Microsoft\\Edge\\Application\\msedge.exe",
    "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ];
  return roots.flatMap((root) => apps.map((app) => `${root}\\${app}`));
}

export interface MermaidCliOptions {
  /** Куда сохранять PNG (кэш по хешу текста схемы). */
  readonly cacheDir: string;
  /** Где ещё искать mmdc: обычно node_modules/.bin проекта. */
  readonly projectBin: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Чем рисуем. Пока не посмотрели — `unknown`; браузер выбирается при первом сбое: сначала
 * собственный mermaid-cli, затем установленный на этом компьютере.
 */
type MermaidCliState =
  | { readonly kind: "unknown" }
  | { readonly kind: "missing" }
  | {
      readonly kind: "ready";
      readonly bin: string;
      readonly browser:
        | { readonly kind: "bundled" }
        | { readonly kind: "local"; readonly config: string };
    };

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const BROWSER_MISSING_ERROR =
  /Could not find (?:Chrome|chrome)|Browser was not found|Failed to launch the browser|chrome-headless-shell/i;
const SYNTAX_ERROR = /parse|lexical|syntax|expecting/i;

/** Текст ошибки процесса: stderr или message, если stderr пуст. */
function stderrOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const stderr =
    "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  return stderr || error.message;
}

/** Первый существующий путь из списка. */
async function findFirstExisting(
  paths: readonly string[],
): Promise<string | null> {
  for (const path of paths) {
    const found = await exists(path);
    if (found) return path;
  }
  return null;
}

/** Сообщение mermaid → проблема синтаксиса: первая строка для человека, четыре строки для модели. */
export function parseSyntaxProblem(text: string): SyntaxProblem | null {
  if (!SYNTAX_ERROR.test(text)) return null;
  const lines = splitNonEmptyLines(text);
  const errorIndex = lines.findIndex((line) =>
    /error|parse|expect/i.test(line),
  );
  const start = Math.max(0, errorIndex);
  const firstLine = lines[start] ?? "";
  const message = firstLine.slice(0, 200);
  const detailLines = lines.slice(start, start + 4);
  return { message, detail: detailLines.join("\n") };
}

function splitNonEmptyLines(text: string): string[] {
  const lines = text.split("\n");
  const trimmed = lines.map((line) => line.trim());
  return trimmed.filter(Boolean);
}

const REQUIRED_CHROME = /chrome-headless-shell \(ver\. ([\d.]+)\)/;

export function findRequiredChromeVersion(text: string): string | null {
  const match = REQUIRED_CHROME.exec(text);
  return match?.[1] ?? null;
}

export interface MermaidCliRenderer {
  readonly render: Renderer;
  /** Путь к mmdc или null — для wb doctor. */
  readonly findExecutable: () => Promise<string | null>;
}

export function makeMermaidCliRenderer(
  options: MermaidCliOptions,
): MermaidCliRenderer {
  const env = options.env ?? process.env;
  const os = detectOs();
  let cliState: MermaidCliState = { kind: "unknown" };

  const findExecutable = (): Promise<string | null> => {
    // Папки Homebrew раньше PATH: сплит или новое окно могут не загрузить профиль оболочки.
    const candidates = definedPaths([
      env.WB_MMDC,
      options.projectBin,
      "/opt/homebrew/bin/mmdc",
      "/usr/local/bin/mmdc",
      "mmdc",
    ]);
    const found = candidates
      .map((candidate) => findProgram(candidate, os, env))
      .find((path) => path !== null);
    return Promise.resolve(found ?? null);
  };

  const findInstalledBrowser = (): Promise<string | null> =>
    findFirstExisting(
      definedPaths([env.WB_CHROME, ...findLocalBrowserPaths(os, env)]),
    );

  const resolveCliState = async (): Promise<MermaidCliState> => {
    if (cliState.kind !== "unknown") return cliState;
    const bin = await findExecutable();
    cliState =
      bin === null
        ? { kind: "missing" }
        : { kind: "ready", bin, browser: { kind: "bundled" } };
    return cliState;
  };

  const render: Renderer = async (source) => {
    const png = resolve(options.cacheDir, `${source.key}.png`) as PngPath;
    const cached = await exists(png);
    if (cached) return { kind: "drawn", png };
    const cli = await resolveCliState();
    if (cli.kind !== "ready")
      return { kind: "unavailable", problem: { kind: "no-mermaid-cli" } };
    await mkdir(options.cacheDir, { recursive: true });
    const input = resolve(options.cacheDir, `${source.key}.mmd`);
    await writeFile(input, `${source.text}\n`, "utf8");

    const runCli = async (state: typeof cli): Promise<string | null> => {
      // -s 2: вдвое крупнее, чтобы было чётко на Retina; белый фон легко читать и в тёмном терминале, и в конспекте.
      const args = ["-i", input, "-o", png, "-b", "white", "-s", "2", "-q"];
      if (state.browser.kind === "local") args.push("-p", state.browser.config);
      try {
        await runCommand(planCommand(state.bin, args, hostPlace(os)), {
          timeout: 60_000,
        });
        return null;
      } catch (error) {
        return stderrOf(error);
      }
    };

    let error = await runCli(cli);
    if (isBundledBrowserMissing(error, cli)) {
      const browser = await findInstalledBrowser();
      if (browser === null) return toNoBrowserFailure(error);
      const config = await writePuppeteerConfig(options.cacheDir, browser);
      cliState = {
        kind: "ready",
        bin: cli.bin,
        browser: { kind: "local", config },
      };
      error = await runCli(cliState);
    }
    if (error === null) return { kind: "drawn", png };
    return classifyCliError(error);
  };

  return { render, findExecutable };
}

type ReadyCli = Extract<MermaidCliState, { kind: "ready" }>;

/** mermaid-cli не нашёл свой браузер, а мы свой ему ещё не дали. */
const isBundledBrowserMissing = (
  error: string | null,
  cli: ReadyCli,
): error is string =>
  error !== null &&
  BROWSER_MISSING_ERROR.test(error) &&
  cli.browser.kind === "bundled";

const definedPaths = (paths: readonly (string | undefined)[]): string[] =>
  paths.filter((path): path is string => path !== undefined && path !== "");

/** Текст ошибки mermaid-cli → почему ничего не нарисовано: нет браузера, синтаксис или падение. */
function classifyCliError(error: string): RenderFailure {
  if (BROWSER_MISSING_ERROR.test(error)) return toNoBrowserFailure(error);
  const syntax = parseSyntaxProblem(error);
  if (syntax !== null) return { kind: "syntax", problem: syntax };
  const firstLine = error.split("\n")[0]!;
  const message = firstLine.slice(0, 200);
  return { kind: "unavailable", problem: { kind: "crashed", message } };
}

function toNoBrowserFailure(error: string): RenderFailure {
  const chromeVersion = findRequiredChromeVersion(error);
  return {
    kind: "unavailable",
    problem: { kind: "no-browser", chromeVersion },
  };
}

/** Настройки puppeteer: рисовать установленным на компьютере браузером. Возвращает путь к файлу. */
async function writePuppeteerConfig(
  cacheDir: string,
  browser: string,
): Promise<string> {
  const config = resolve(cacheDir, "puppeteer.json");
  const runsAsRoot = process.getuid?.() === 0;
  const sandbox = runsAsRoot ? { args: ["--no-sandbox"] } : {};
  const settings = { executablePath: browser, headless: true, ...sandbox };
  await writeFile(config, JSON.stringify(settings), "utf8");
  return config;
}
