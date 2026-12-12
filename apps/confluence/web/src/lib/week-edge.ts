/**
 * week-edge.ts — v2.10 (F3, K-Dense MTF audit): native weekly candles are assumed to open Monday 00:00 UTC (the
 * scan, the multi-timeframe view and `alignIndex` rely on it). Upbit and Gate.io already skip rows off their bucket
 * edge; this applies the same rule to the other venues' native 1w candles. A row on another alignment (a Sunday or a
 * UTC+8 week) is skipped rather than mislabelled. Other intervals are returned unchanged.
 */
import type { Kline } from "./indicators";

/** Monday 5 Jan 1970 00:00 UTC: weekly buckets are anchored here (the epoch itself is a Thursday). */
export const MONDAY_ANCHOR_MS = 4 * 86_400_000;
const WEEK_MS = 7 * 86_400_000;

/** `k` without weekly rows that do not open on a Monday 00:00 UTC edge; the same array for other intervals. */
export function weekAligned(k: Kline[], interval: string): Kline[] {
  if (interval !== "1w") return k;
  const out = k.filter((b) => (((b.time - MONDAY_ANCHOR_MS) % WEEK_MS) + WEEK_MS) % WEEK_MS === 0);
  return out.length === k.length ? k : out;
}
