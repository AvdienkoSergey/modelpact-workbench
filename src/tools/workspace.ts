/**
 * Проекты мастерской (projects/<имя>/): создание с README, текущий проект, имя папки.
 *
 * Зачем: проект держит вместе файлы и конспекты одной сборки, а текущий проект запоминается
 * между запусками — чат и его инструменты знают, где работать.
 *
 * Как: чтение, запись и поиск файлов внутри проекта — в modelpact-tools/files (см. src/core/tools/index.ts).
 */
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { config } from "../config.js";
import { fillTemplate } from "../subject.js";

/** Путь внутри корня или ошибка: `..` и абсолютные пути не выпускают наружу. */
export function resolveWithin(root: string, asked: string): string {
  if (asked.trim() === "") throw new Error("путь пустой");
  const full = resolve(root, asked);
  const rel = relative(root, full);
  const escapes = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (escapes) throw new Error(`путь выходит за пределы папки: ${asked}`);
  return full;
}

const TRANSLIT: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "c",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

/** «Мигалка на 555!» → `migalka-na-555`. Латиница, цифры и дефисы. */
export function slugify(name: string): string {
  const chars = name.toLowerCase().split("");
  const latin = chars.map((ch) => TRANSLIT[ch] ?? ch).join("");
  const slug = latin
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug === "" ? "project" : slug;
}

const isProjectDir = (entry: Dirent): boolean =>
  entry.isDirectory() && !entry.name.startsWith(".");

export async function listProjects(): Promise<string[]> {
  try {
    const entries = await readdir(config.paths.projects, {
      withFileTypes: true,
    });
    const projectDirs = entries.filter(isProjectDir);
    return projectDirs.map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Папка и README по шаблону предмета `template` ({{name}}, {{date}}, {{goal}}); существующий README не трогается. Возвращает имя папки. */
export async function createProject(
  name: string,
  goal: string,
  template: string,
): Promise<string> {
  const slug = slugify(name);
  const dir = resolveWithin(config.paths.projects, slug);
  await mkdir(dir, { recursive: true });
  const readme = resolve(dir, "README.md");
  const found = await exists(readme);
  if (found) return slug;
  const date = new Date().toISOString().slice(0, 10);
  await writeFile(readme, fillTemplate(template, { name, goal, date }), "utf8");
  return slug;
}

/** Текущий проект между запусками: data/state.json. */
const stateFilePath = (): string => resolve(config.paths.data, "state.json");

/** Содержимое state.json → имя проекта, если оно там есть. */
function parseSavedProject(json: unknown): string | null {
  if (typeof json !== "object" || json === null || !("project" in json))
    return null;
  return typeof json.project === "string" ? json.project : null;
}

export async function loadCurrentProject(): Promise<string | null> {
  try {
    const text = await readFile(stateFilePath(), "utf8");
    const saved = parseSavedProject(JSON.parse(text));
    if (saved === null) return null;
    const projects = await listProjects();
    return projects.includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

export async function saveCurrentProject(slug: string | null): Promise<void> {
  await mkdir(config.paths.data, { recursive: true });
  await writeFile(
    stateFilePath(),
    JSON.stringify({ project: slug }, null, 2),
    "utf8",
  );
}
