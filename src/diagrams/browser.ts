/**
 * Показывает схему в браузере: Mermaid рисует её там сам, векторно (увеличение — ⌘+).
 *
 * Зачем: картинка в терминале мелкая и не показывает сломанную схему. В браузере её можно
 * увеличить, а mermaid.js показывает ошибку поверх текста.
 *
 * Как: нужен интернет, чтобы загрузить mermaid.js.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { command, runCommand, type Command } from "../platform/command.js";
import { detectOs, type Os } from "../platform/system.js";
import type { Brand } from "./source.js";

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Принимает сырой текст: сломанную схему тоже показываем в браузере — mermaid.js сам
 * помечает ошибку, а текст виден под ней.
 */
export function renderDiagramPage(text: string, title: string): string {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{margin:0;padding:24px;font-family:-apple-system,system-ui,sans-serif;background:#fff}
pre.mermaid{display:flex;justify-content:center}details{margin-top:24px;color:#555}</style></head>
<body><pre class="mermaid">${escapeHtml(text)}</pre>
<details><summary>Текст схемы</summary><pre>${escapeHtml(text)}</pre></details>
<script type="module">import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
mermaid.initialize({ startOnLoad: true, securityLevel: "strict" });</script></body></html>
`;
}

export type HtmlPath = Brand<string, "HtmlPath">;

/** Порт «открыть в браузере»: тесты подставляют подделку. */
export type BrowserOpener = (
  text: string,
  title: string,
  name: string,
) => Promise<HtmlPath>;

export const makeBrowserOpener =
  (dir: string): BrowserOpener =>
  async (text, title, name) => {
    await mkdir(dir, { recursive: true });
    const file = resolve(dir, `${name}.html`) as HtmlPath;
    const page = renderDiagramPage(text, title);
    await writeFile(file, page, "utf8");
    const opener = planOpenFile(detectOs(), file);
    await runCommand(opener);
    return file;
  };

/**
 * Как открыть файл в программе по умолчанию: `open` в macOS, `xdg-open` в Linux. В Windows —
 * `rundll32 url.dll,FileProtocolHandler`: в отличие от `start` не нужен cmd.exe и экранирование,
 * а в отличие от `explorer` при успехе возвращается 0.
 */
export function planOpenFile(os: Os, file: string): Command {
  switch (os) {
    case "macos":
      return command("open", [file]);
    case "windows":
      return command("rundll32", ["url.dll,FileProtocolHandler", file]);
    case "linux":
      return command("xdg-open", [file]);
  }
}
