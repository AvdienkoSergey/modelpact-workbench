/**
 * Правила для модели, которые человек пишет сам, обычным Markdown.
 *
 * Зачем: менять поведение модели без правки кода.
 *
 * Как:
 * - `agent.md` в корне мастерской — правила на всегда, целиком входят в каждый чат.
 * - `skills/<имя>.md` — навыки по темам. Входят по необходимости: командой `/skill <имя>` или
 *   по решению модели, если вопрос подходит под описание навыка. В начале файла — короткое
 *   описание, по нему модель решает, нужен ли навык:
 *
 *     ---
 *     description: Как вести и сжимать конспекты
 *     ---
 *     …правила…
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { HOME } from "./config.js";

export const AGENT_FILE = resolve(HOME, "agent.md");
export const SKILLS_DIR = resolve(HOME, "skills");

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}

export async function readAgentRules(): Promise<string> {
  try {
    return (await readFile(AGENT_FILE, "utf8")).trim();
  } catch {
    return "";
  }
}

/** Первая непустая строка текста без знаков заголовка Markdown. */
function findFirstLine(body: string): string | undefined {
  return body
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
}

/** Описание — из `description:` в шапке, иначе первая строка текста, иначе имя. */
export function parseSkill(name: string, source: string): Skill {
  const match = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/.exec(
    source.replace(/\r\n/g, "\n"),
  );
  const front = match?.[1] ?? "";
  const body = (match?.[2] ?? source).trim();
  const declared = /^description:\s*(.+)$/m.exec(front)?.[1]?.trim();
  const description = declared ?? findFirstLine(body) ?? name;
  return { name, description, body };
}

const isSkillFile = (file: string): boolean =>
  file.endsWith(".md") && !file.startsWith(".");

/** Нет папки skills/ — нет навыков. */
async function findSkillFiles(): Promise<string[]> {
  try {
    const files = await readdir(SKILLS_DIR);
    return files.filter(isSkillFile).sort();
  } catch {
    return [];
  }
}

async function readSkill(file: string): Promise<Skill> {
  // macOS хранит кириллицу в именах файлов разложенной (NFD) — приводим к обычной форме.
  const name = basename(file, ".md").normalize("NFC");
  const source = await readFile(resolve(SKILLS_DIR, file), "utf8");
  return parseSkill(name, source);
}

export async function listSkills(): Promise<Skill[]> {
  const files = await findSkillFiles();
  const skills: Skill[] = [];
  for (const file of files) skills.push(await readSkill(file));
  return skills;
}

/** Грубая оценка токенов: на русском тексте Gemma тратит около 1 токена на 3 знака. */
export const estimateTokens = (text: string): number =>
  Math.ceil(text.length / 3);
