/** Извлечение текста из HTML: что попадает в поиск. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { extractPages, isReadable } from "../src/kb/extract.js";

async function textOfHtml(html: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "wb-extract-"));
  try {
    const file = join(folder, "page.html");
    await writeFile(file, html);
    const pages = await extractPages(file);
    return pages.map((page) => page.text.trim()).join("\n");
  } finally {
    await rm(folder, { recursive: true });
  }
}

test("html: entities are unescaped once", async () => {
  assert.equal(
    await textOfHtml("<p>write &amp;lt; to get &lt;</p>"),
    "write &lt; to get <",
  );
  assert.equal(await textOfHtml("<p>R&amp;D, 5 &lt; 7</p>"), "R&D, 5 < 7");
});

test("html: script and style are dropped however the closing tag is written", async () => {
  assert.equal(await textOfHtml("<script>alert(1)</script>text"), "text");
  assert.equal(await textOfHtml("<script>alert(1)</script >text"), "text");
  assert.equal(await textOfHtml("<style>p{}</STYLE\n>text"), "text");
});

test("sql: a script is read as plain text", async () => {
  const folder = await mkdtemp(join(tmpdir(), "wb-extract-"));
  try {
    const file = join(folder, "schema.sql");
    await writeFile(file, "CREATE TABLE orders (id int);");
    assert.equal(isReadable(file), true);
    assert.deepEqual(await extractPages(file), [
      { text: "CREATE TABLE orders (id int);" },
    ]);
  } finally {
    await rm(folder, { recursive: true });
  }
});
