/**
 * Папки мастерской для боковой панели: что лежит в каждой папке из side-panel.ts.
 *
 * Зачем: чтение диска остаётся здесь — панель получает готовый список и только рисует его.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { HOME } from "./config.js";
import { tocFile } from "./kb/toc-store.js";
import { array, object, refined, string } from "./ui/decode.js";
import type { Folder, FolderEntry, FolderView } from "./ui/index.js";
import { labelOr, parseLabel } from "./ui/refine.js";

const tocTitles = array(object({ file: string, title: refined(parseLabel) }));

/** Названия книг из оглавлений: `library/x.pdf` → «Борисов, «Юный радиолюбитель» (1985)». Нет файла — нет названий. */
export function readBookTitles(file = tocFile()): ReadonlyMap<string, string> {
  try {
    const parsed = tocTitles(
      JSON.parse(readFileSync(file, "utf8")),
      "оглавления.json",
    );
    return parsed.ok
      ? new Map(parsed.value.map((toc) => [toc.file, toc.title]))
      : new Map();
  } catch {
    return new Map();
  }
}

const isVisible = (name: string): boolean => !name.startsWith(".");
const filePath = (folder: Folder, name: string): string =>
  folder.path === "." ? name : `${folder.path}/${name}`;

/** Сначала папки, потом файлы; внутри группы — по имени. */
const byKindThenName = (a: FolderEntry, b: FolderEntry): number =>
  Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, "ru");

export function readFolder(
  folder: Folder,
  titles: ReadonlyMap<string, string>,
  home = HOME,
): FolderView {
  let names: { readonly name: string; readonly isDir: boolean }[];
  try {
    names = readdirSync(resolve(home, folder.path), {
      withFileTypes: true,
    }).map((entry) => ({
      name: entry.name.normalize("NFC"),
      isDir: entry.isDirectory(),
    }));
  } catch {
    return { folder, listing: { kind: "missing" } };
  }
  const visible = names.filter((entry) => isVisible(entry.name));
  const entries = visible.map((entry): FolderEntry => ({
    name: labelOr(
      titles.get(filePath(folder, entry.name)) ?? entry.name,
      "файл",
    ),
    isDir: entry.isDir,
  }));
  return {
    folder,
    listing: { kind: "listed", entries: entries.sort(byKindThenName) },
  };
}

export function readFolders(
  folders: readonly Folder[],
  home = HOME,
): FolderView[] {
  if (folders.length === 0) return [];
  const titles = readBookTitles();
  return folders.map((folder) => readFolder(folder, titles, home));
}
