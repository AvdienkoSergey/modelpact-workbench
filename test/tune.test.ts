/**
 * Тесты выбора размера окна контекста под память GPU.
 *
 * Зачем: если сломается, модель не поместится на GPU и станет медленной, или окно будет слишком маленьким.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startFakeOllama, type FakeOllama } from "./fake-ollama.js";

let fake: FakeOllama;
let home: string;
let tune: typeof import("../src/tune.js").tune;

before(async () => {
  fake = await startFakeOllama();
  home = await mkdtemp(join(tmpdir(), "wb-tune-"));
  process.env.WB_OLLAMA_HOST = fake.url;
  process.env.WB_HOME = home;
  ({ tune } = await import("../src/tune.js"));
});

after(() => fake.close());

test("takes the biggest window that fits fully on the GPU", async () => {
  const result = await tune(() => {}, {
    totalMemory: 32e9,
    memory: async () => null,
    unloadPauseMs: 0,
  });
  assert.equal(result.maxWindow, 131072);
  assert.equal(result.chosen, 65536);
  assert.equal(result.measurements.at(-1)!.window, 98304);
  assert.equal(result.measurements.at(-1)!.onGpu, false);
  const saved = JSON.parse(
    await readFile(join(home, "data", "settings.json"), "utf8"),
  ) as { contextWindow?: number };
  assert.equal(saved.contextWindow, 65536);
});

test("leaves memory for the system: with 16 GB the window is smaller", async () => {
  const result = await tune(() => {}, {
    totalMemory: 16e9,
    memory: async () => null,
    unloadPauseMs: 0,
  });
  assert.equal(result.chosen, 16384);
});

/** Машина, у которой память растёт на `grows[i]` ГБ при i-й загрузке, своп — на `swaps[i]` ГБ. */
function machine(
  grows: readonly number[],
  swaps: readonly number[] = [],
): () => Promise<{ usedBytes: number; swapBytes: number }> {
  let call = 0;
  return async () => {
    const load = Math.floor(call / 2);
    const isAfter = call % 2 === 1;
    call++;
    const used = 4e9 + (isAfter ? (grows[load] ?? 0) * 1e9 : 0);
    const swap = 1e9 + (isAfter ? (swaps[load] ?? 0) * 1e9 : 0);
    return { usedBytes: used, swapBytes: swap };
  };
}

test("the machine's growth counts, not /api/ps: Ollama under-reports the window's memory", async () => {
  // /api/ps говорит 8.7–9.3 ГБ; машина на деле растёт на 9, 10, 12, 18 ГБ.
  const result = await tune(() => {}, {
    totalMemory: 24e9,
    memory: machine([9, 10, 12, 18]),
    unloadPauseMs: 0,
  });
  assert.equal(result.chosen, 32768);
  assert.equal(result.measurements.at(-1)!.source, "system");
  assert.equal(result.measurements.at(-1)!.withinBudget, false);
});

test("a window that pushes memory into swap does not fit, even within the budget", async () => {
  const result = await tune(() => {}, {
    totalMemory: 64e9,
    memory: machine([9, 9, 9, 9], [0, 0, 0, 3]),
    unloadPauseMs: 0,
  });
  assert.equal(result.chosen, 32768);
  assert.ok(result.measurements.at(-1)!.swapGrowth > 2e9);
});
