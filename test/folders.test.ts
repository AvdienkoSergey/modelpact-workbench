/**
 * Тесты списка папок в боковой панели.
 *
 * Зачем: если сломается, панель покажет скрытые файлы или книги без названий.
 */
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readFolder } from "../src/folders.js";
import type { Folder, FolderPath, Label, Ordinal } from "../src/ui/index.js";

test("panel folder: subfolders first, hidden files not shown, books have titles from their tables of contents", () => {
  const home = mkdtempSync(join(tmpdir(), "wb-folders-"));
  mkdirSync(join(home, "library", "datasheets"), { recursive: true });
  for (const name of [".gitkeep", "errata.md", "borisov.pdf"])
    writeFileSync(join(home, "library", name), "");
  const folder: Folder = {
    path: "library" as FolderPath,
    count: 5 as Ordinal,
    name: "Книги" as Label,
  };
  const view = readFolder(
    folder,
    new Map([["library/borisov.pdf", "Борисов (1985)"]]),
    home,
  );
  assert.deepEqual(view.listing, {
    kind: "listed",
    entries: [
      { name: "datasheets", isDir: true },
      { name: "Борисов (1985)", isDir: false },
      { name: "errata.md", isDir: false },
    ],
  });
  assert.deepEqual(
    readFolder({ ...folder, path: "nope" as FolderPath }, new Map(), home)
      .listing,
    { kind: "missing" },
  );
});
