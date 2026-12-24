/**
 * Тесты индексации файлов, которые человек положил в папки мастерской сам.
 *
 * Зачем: чат индексирует их при старте, и человек может прервать это Ctrl+C. Если сломается,
 * прерванный обход сотрёт из поиска книги, до которых не дошёл.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;
let library: string;

before(async () => {
  fake = await startFakeOllama();
  const home = await mkdtemp(join(tmpdir(), "wb-index-"));
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = home;
  library = join(home, "library");
  await mkdir(library);
});

after(() => fake.close());

test("new files are indexed once, and a stopped run keeps what was already found", async () => {
  const { indexAll } = await import("../src/kb/ingest.js");
  const { KnowledgeStore } = await import("../src/kb/store.js");
  const store = new KnowledgeStore(":memory:");
  await writeFile(join(library, "a.md"), "Реле включает мотор.");

  const first = await indexAll(store);
  assert.deepEqual(first.added, ["library/a.md"]);
  const second = await indexAll(store);
  assert.deepEqual(second.added, []);
  assert.equal(second.unchanged, 1);

  await writeFile(join(library, "b.md"), "Диод гасит выброс.");
  const stopped = await indexAll(store, undefined, AbortSignal.abort());
  assert.deepEqual(stopped.added, []);
  assert.deepEqual(stopped.removed, []);
  assert.deepEqual(store.paths(), ["library/a.md"]);

  await rm(join(library, "a.md"));
  const third = await indexAll(store);
  assert.deepEqual(third.added, ["library/b.md"]);
  assert.deepEqual(third.removed, ["library/a.md"]);
  store.close();
});
