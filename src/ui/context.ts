/**
 * Насколько заполнено окно контекста модели.
 *
 * Зачем: из `ContextUsage` modelpact делаем свой тип. В нём есть случай «без предела» (unbounded),
 * и он молча не превращается в «неизвестно».
 */
import type { ContextUsage } from "modelpact";

import {
  type Count,
  type Ratio,
  clampCount,
  ratio,
  parseCount,
  ok,
  fail,
  type Result,
} from "./refine.js";

/** total > 0: окна нулевого размера не бывает. */
export type PositiveCount = Count & { readonly positive: true };

export type ContextFill =
  | { readonly kind: "unknown" }
  | { readonly kind: "unbounded"; readonly used: Count }
  | {
      readonly kind: "bounded";
      readonly used: Count;
      readonly total: PositiveCount;
    };

/** Насколько заполнено: от этого зависят цвет полосы и предупреждение. */
export type Pressure = "roomy" | "tight" | "critical";

export const parsePositive = (n: unknown): Result<PositiveCount> => {
  const count = parseCount(n);
  return count.ok && count.value > 0
    ? ok(count.value as PositiveCount)
    : fail(`ожидалось целое > 0, а не ${JSON.stringify(n)}`);
};

export function contextFill(usage: ContextUsage): ContextFill {
  if (usage.kind === "unknown") return { kind: "unknown" };
  const used = clampCount(Number(usage.used));
  if (usage.kind === "unbounded") return { kind: "unbounded", used };
  const total = parsePositive(Number(usage.total));
  return total.ok
    ? { kind: "bounded", used, total: total.value }
    : { kind: "unbounded", used };
}

/** Свободная доля; она есть только у окна с пределом. */
export const freeShare = (fill: ContextFill & { kind: "bounded" }): Ratio =>
  ratio(fill.total - Math.min(fill.used, fill.total), fill.total);

/** Пороги в одном месте — полоса и предупреждение всегда считают по одним числам. */
export function pressure(fill: ContextFill): Pressure {
  if (fill.kind !== "bounded") return "roomy";
  const free = freeShare(fill);
  return free < 0.15 ? "critical" : free < 0.35 ? "tight" : "roomy";
}

export const tokens = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
