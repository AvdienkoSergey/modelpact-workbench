/**
 * Сколько памяти занято на всём компьютере и сколько в свопе.
 *
 * Зачем: `wb tune` не может верить /api/ps. На Ollama 0.31 он показывал 1,6 ГБ для модели в 8 ГБ
 * и одни и те же 12,2 ГБ при любом окне: KV-кэш в это число не входит. Настоящий расход —
 * системный: сколько занято после загрузки модели минус сколько было до.
 *
 * Как: macOS — `vm_stat` (свободные, неактивные, спекулятивные и purgeable страницы доступны)
 * и `sysctl vm.swapusage`; Linux — /proc/meminfo. Где-то ещё — null, и tune берёт /api/ps.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface MemoryUse {
  /** Занято всем на компьютере, в байтах. */
  readonly usedBytes: number;
  readonly swapBytes: number;
}

/** `vm_stat` → байты, которые программы ещё могут получить: свободные, неактивные, спекулятивные и purgeable страницы. */
export function parseVmStat(text: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!Number.isFinite(pageSize)) return null;
  const pages = (name: string): number =>
    Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0);
  return (
    (pages("free") +
      pages("inactive") +
      pages("speculative") +
      pages("purgeable")) *
    pageSize
  );
}

/** `sysctl vm.swapusage` → занятый своп в байтах. */
export function parseSwapUsage(text: string): number {
  const used = /used = ([\d.]+)([MG])/.exec(text);
  if (used === null) return 0;
  return Number(used[1]) * (used[2] === "G" ? 1024 ** 3 : 1024 ** 2);
}

/** /proc/meminfo → { доступно, занято свопа } в байтах. */
export function parseMeminfo(
  text: string,
): { availableBytes: number; swapBytes: number } | null {
  const kb = (name: string): number | null => {
    const value = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1];
    return value === undefined ? null : Number(value) * 1024;
  };
  const available = kb("MemAvailable");
  if (available === null) return null;
  return {
    availableBytes: available,
    swapBytes: (kb("SwapTotal") ?? 0) - (kb("SwapFree") ?? 0),
  };
}

async function readMacMemory(): Promise<MemoryUse | null> {
  const [{ stdout: vm }, { stdout: swap }] = await Promise.all([
    run("vm_stat"),
    run("sysctl", ["vm.swapusage"]),
  ]);
  const available = parseVmStat(vm);
  return available === null
    ? null
    : { usedBytes: totalmem() - available, swapBytes: parseSwapUsage(swap) };
}

async function readLinuxMemory(): Promise<MemoryUse | null> {
  const info = parseMeminfo(await readFile("/proc/meminfo", "utf8"));
  return info === null
    ? null
    : {
        usedBytes: totalmem() - info.availableBytes,
        swapBytes: info.swapBytes,
      };
}

/** Расход памяти всего компьютера сейчас; null, где его не прочитать. */
export async function readMemory(
  platform: NodeJS.Platform = process.platform,
): Promise<MemoryUse | null> {
  try {
    if (platform === "darwin") return await readMacMemory();
    if (platform === "linux") return await readLinuxMemory();
    return null;
  } catch {
    return null;
  }
}
