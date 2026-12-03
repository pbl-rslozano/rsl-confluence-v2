/**
 * fibonacci.ts — Auto Fibonacci retracement grids for the chart (ADR-0022). Display only: no vote, ledger field or alert.
 *
 * Each grid sits on one confirmed medium-size leg from swings.ts (from swing `a` to the newer swing `b`). The grid
 * starts on the bar that confirmed `b` and runs until the next grid takes over, so the chart shows what the terminal
 * knew at each moment and never draws levels back to the extreme bar. 0 % is the newer swing `b`, 100 % is `a`.
 * Levels are linear (the chart's price axis is linear). Extensions are off.
 */
import type { Kline } from "./indicators";
import { barInterval, confirmedSwings, type Swing } from "./swings";

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
/** Levels drawn on phones (the rest stay in the desktop chart). */
export const FIB_PHONE_LEVELS = [0.382, 0.5, 0.618] as const;

export interface FibGrid {
  /** Older and newer anchor of the leg. */
  a: Swing;
  b: Swing;
  /** First bar of the grid (the bar that confirmed `b`) and its last bar (inclusive). */
  from: number;
  to: number;
  /** True for the newest grid. */
  current: boolean;
  /** Price of each level in FIB_LEVELS order. */
  prices: number[];
}

export interface FibResult {
  grids: FibGrid[];
  /** Newest confirmed swing and the extreme tracked after it (the unconfirmed leg), or null. */
  pendingLeg: { from: Swing; idx: number; price: number } | null;
}

export function fibPrice(a: number, b: number, ratio: number): number {
  return b + (a - b) * ratio;
}

/** Grids for every confirmed medium leg. Pure; prefix-stable (a grid's anchors never change once shown). */
export function fibGrids(k: readonly Kline[], intervalMs = barInterval(k)): FibResult {
  const { swings, pending } = confirmedSwings(k, "medium", intervalMs);
  const grids: FibGrid[] = [];
  for (let j = 1; j < swings.length; j++) {
    const a = swings[j - 1], b = swings[j];
    const to = j + 1 < swings.length ? swings[j + 1].confirmedAt - 1 : k.length - 1;
    grids.push({ a, b, from: b.confirmedAt, to, current: j === swings.length - 1, prices: FIB_LEVELS.map((r) => fibPrice(a.price, b.price, r)) });
  }
  const last = swings[swings.length - 1];
  const pendingLeg = last && pending ? { from: last, idx: pending.idx, price: pending.price } : null;
  return { grids, pendingLeg };
}
