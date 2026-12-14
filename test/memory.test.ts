/**
 * Тесты чтения памяти машины для `wb tune` (src/core/platform/memory.ts).
 *
 * Зачем: если сломается, tune снова поверит /api/ps и выберет окно, которое не помещается.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseMeminfo,
  parseSwapUsage,
  parseVmStat,
} from "../src/platform/memory.js";

test("vm_stat: free, inactive, speculative and purgeable pages are what apps can still get", () => {
  const text =
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      100.\nPages active:  500.\nPages inactive:  200.\nPages speculative:  10.\nPages purgeable:  5.\n";
  assert.equal(parseVmStat(text), (100 + 200 + 10 + 5) * 16384);
  assert.equal(parseVmStat("garbage"), null);
});

test("sysctl vm.swapusage: used swap in M or G", () => {
  assert.equal(
    parseSwapUsage(
      "total = 4096.00M  used = 3009.81M  free = 1086.19M  (encrypted)",
    ),
    3009.81 * 1024 ** 2,
  );
  assert.equal(parseSwapUsage("total = 0.00M  used = 0.00M  free = 0.00M"), 0);
});

test("/proc/meminfo: available memory and used swap", () => {
  const text =
    "MemTotal: 16000000 kB\nMemAvailable: 6000000 kB\nSwapTotal: 2000000 kB\nSwapFree: 1500000 kB\n";
  assert.deepEqual(parseMeminfo(text), {
    availableBytes: 6000000 * 1024,
    swapBytes: 500000 * 1024,
  });
});
