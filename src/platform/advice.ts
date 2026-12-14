/**
 * Подсказки по установке и запуску под эту ОС: Ollama, mermaid-cli, ocrmypdf.
 *
 * Зачем: «запустите ollama serve» помогает на Mac с Homebrew, но не на Windows. Одна таблица
 * подсказок по ОС — doctor и чат говорят одно и то же.
 */
import type { Os } from "./system.js";

/** Как поставить Ollama. */
export function describeOllamaInstall(os: Os): string {
  switch (os) {
    case "macos":
      return "brew install ollama или приложение с https://ollama.com/download";
    case "windows":
      return "winget install Ollama.Ollama или установщик с https://ollama.com/download";
    case "linux":
      return "curl -fsSL https://ollama.com/install.sh | sh";
  }
}

/** Как запустить Ollama, если она стоит, но не отвечает. */
export function describeOllamaStart(os: Os): string {
  switch (os) {
    case "macos":
      return "откройте приложение Ollama или выполните ollama serve";
    case "windows":
      return "запустите Ollama из меню «Пуск» (значок появится в трее) или выполните ollama serve";
    case "linux":
      return "sudo systemctl start ollama или ollama serve";
  }
}

/** Как поставить mermaid-cli, который рисует схемы. */
export function describeMermaidInstall(os: Os): string {
  if (os === "macos")
    return "brew install mermaid-cli (или npm i -g @mermaid-js/mermaid-cli)";
  return "npm i -g @mermaid-js/mermaid-cli";
}

/** Как поставить ocrmypdf с русским языком Tesseract — для `wb add` скана без текста. */
export function describeOcrInstall(os: Os): string {
  switch (os) {
    case "macos":
      return "brew install ocrmypdf tesseract-lang";
    case "linux":
      return "sudo apt install ocrmypdf tesseract-ocr-rus";
    case "windows":
      return "ocrmypdf и Tesseract с русским языком — по инструкции https://ocrmypdf.readthedocs.io/en/latest/installation.html";
  }
}
