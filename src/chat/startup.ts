/**
 * Что сказать человеку при старте чата, если чего-то не хватает.
 *
 * Зачем: без этого чат говорит только «Ollama не отвечает», а отсутствие модели эмбеддингов
 * всплывает гораздо позже, на первом поиске. Здесь человек видит проблему и способ её решить
 * под свою ОС до первого вопроса.
 *
 * Как: чистая функция «факты → строки»; repl.ts собирает факты и печатает строки.
 */
import { describeModelRole, type OllamaHealth } from "../ollama.js";
import {
  describeOllamaInstall,
  describeOllamaStart,
} from "../platform/advice.js";
import type { Os } from "../platform/system.js";
import { bad, muted, warn, type Block } from "../ui/index.js";

export interface StartupFacts {
  readonly os: Os;
  readonly host: string;
  readonly health: OllamaHealth;
  /** Есть ли программа `ollama` в PATH: тогда её надо только запустить, а не ставить. */
  readonly ollamaInstalled: boolean;
  /** Сессия чата не открылась: почему (null — открылась). */
  readonly sessionProblem: string | null;
}

/** Строки о проблемах при старте; пусто — всё в порядке. */
export function describeStartupProblems(facts: StartupFacts): Block {
  if (facts.health.kind === "down") {
    const fix = facts.ollamaInstalled
      ? describeOllamaStart(facts.os)
      : `установите Ollama: ${describeOllamaInstall(facts.os)}`;
    return [
      [
        bad(
          `✗ Ollama не отвечает на ${facts.host} — без неё модель не ответит`,
        ),
      ],
      [muted(`  → ${fix}; потом /new. Всё проверить: wb doctor`)],
    ];
  }
  const session =
    facts.sessionProblem === null ? [] : [[bad(`✗ ${facts.sessionProblem}`)]];
  // Отсутствие основной модели уже в sessionProblem; здесь — остальные.
  const others = facts.health.missing.filter((model) => model.role !== "main");
  const models = others.map((model) => [
    warn(`! нет модели ${model.name}: ${describeModelRole(model.role)}`),
    muted(`  → ollama pull ${model.name}`),
  ]);
  return [...session, ...models];
}
