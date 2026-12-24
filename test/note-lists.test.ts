/**
 * Тест списков конспекта в чате: /open без номера и /del без номеров.
 *
 * Зачем: только там человек видит номера для /open, /save, /del и /squeeze. Если сломается, конспект
 * нельзя ни открыть, ни поправить.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { startFakeOllama } from "./fake-ollama.js";

/** Вывод чата, в который ввели эти строки по очереди. */
async function runChat(lines: readonly string[]): Promise<string> {
  const ollama = await startFakeOllama();
  const home = await mkdtemp(join(tmpdir(), "wb-note-lists-"));
  try {
    const app = join(import.meta.dirname, "wb-app.ts");
    const running = promisify(execFile)(
      process.execPath,
      ["--import", "tsx", app],
      {
        timeout: 30_000,
        env: {
          ...process.env,
          WB_HOME: home,
          WB_OLLAMA_HOST: ollama.url,
          WB_CLOUD: "off",
          NO_COLOR: "1",
        },
      },
    );
    running.child.stdin?.end(`${lines.join("\n")}\n`);
    const { stdout } = await running;
    return stdout;
  } finally {
    await ollama.close();
  }
}

test("/open without a number lists the notes, /del without numbers lists the turns and deletes nothing", async () => {
  const stdout = await runChat([
    "что такое реле?",
    "/save new Реле",
    "/open",
    "/del",
    "/quit",
  ]);
  assert.match(stdout, /1\. Реле · ходов: 1 .*● текущий/);
  assert.match(stdout, /\[1\] .* что такое реле\?\nудалить: \/del 7/);
  assert.doesNotMatch(stdout, /будет удалено/);
});
