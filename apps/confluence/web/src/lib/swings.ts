/**
 * swings.ts — confirmed swing points for the chart studies (Auto Fibonacci, Elliott impulse). Display only.
 *
 * Rule (ADR-0022): an ATR-reversal ZigZag on CLOSED bars.
 *  - After a confirmed swing low, track the highest high since that low. It is confirmed as a swing high only when a
 *    later closed bar CLOSES at least `mult` × ATR(14) below it, and no earlier than `minSpan` bars after the previous
 *    swing. Lows are the mirror image. Before the first swing, both extremes are tracked from the first ATR bar.
 *  - The anchor price is the wick (high or low); the confirmation is close-based.
 *  - Highs and lows alternate by construction, so no pivot is ever replaced, moved or inferred.
 *
 * Contract: every swing carries `confirmedAt`, the bar that confirmed it. For any n,
 *   confirmedSwings(k.slice(0, n)) deep-equals confirmedSwings(k).filter((s) => s.confirmedAt < n)
 * — a swing, once shown, never changes (no repaint). The candles passed in are closed bars (market-client drops the
 * forming bar). Nothing here votes, logs or alerts.
 */
import { atr, type Kline } from "./indicators";

export type SwingSize = "small" | "medium" | "large";
export const SWING_SIZES: readonly SwingSize[] = ["small", "medium", "large"];

/** Reversal threshold in ATR(14) multiples and minimum bars between swings (ADR-0022, fixed: no user inputs). */
export const SWING_PRESETS: Record<SwingSize, { mult: number; minSpan: number }> = {
  small: { mult: 1.5, minSpan: 5 },
  medium: { mult: 3, minSpan: 10 },
  large: { mult: 6, minSpan: 20 },
};
/** Shorter minimum spans on weekly and monthly charts, where a coin may have few bars. */
export const SWING_SPANS_WEEKLY: Record<SwingSize, number> = { small: 3, medium: 5, large: 10 };
export const SWING_SPANS_MONTHLY: Record<SwingSize, number> = { small: 2, medium: 3, large: 5 };
export const SWING_ATR_PERIOD = 14;

const DAY = 86_400_000;

export interface Swing {
  kind: "H" | "L";
  /** Bar index of the extreme (the wick). */
  idx: number;
  time: number;
  price: number;
  /** Bar index of the closed bar that confirmed the swing (always > idx). */
  confirmedAt: number;
}

export interface SwingResult {
  swings: Swing[];
  /** The extreme being tracked after the last swing (not confirmed; never carries levels or labels). */
  pending: { kind: "H" | "L"; idx: number; price: number } | null;
}

/** Median spacing of the candles in ms (0 when fewer than two candles). */
export function barInterval(k: readonly Pick<Kline, "time">[]): number {
  const gaps: number[] = [];
  for (let i = Math.max(1, k.length - 200); i < k.length; i++) {
    const d = k[i].time - k[i - 1].time;
    if (d > 0) gaps.push(d);
  }
  if (!gaps.length) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** Minimum span for a swing size on this bar interval. */
export function swingSpan(size: SwingSize, intervalMs: number): number {
  if (intervalMs >= 27 * DAY) return SWING_SPANS_MONTHLY[size];
  if (intervalMs >= 6 * DAY) return SWING_SPANS_WEEKLY[size];
  return SWING_PRESETS[size].minSpan;
}

const fin = (v: number) => typeof v === "number" && Number.isFinite(v);

/** Confirmed swings for one size. Pure; O(n). */
export function confirmedSwings(k: readonly Kline[], size: SwingSize, intervalMs = barInterval(k)): SwingResult {
  const { mult } = SWING_PRESETS[size];
  const minSpan = swingSpan(size, intervalMs);
  const a = atr(k as Kline[], SWING_ATR_PERIOD);
  const swings: Swing[] = [];
  // Before the first swing: track both extremes.
  let hiIdx = -1, loIdx = -1;
  // After a swing: the extreme of the opposite kind being tracked.
  let next: "H" | "L" | null = null;
  let candIdx = -1;
  const push = (kind: "H" | "L", idx: number, t: number) => {
    swings.push({ kind, idx, time: k[idx].time, price: kind === "H" ? k[idx].high : k[idx].low, confirmedAt: t });
  };
  for (let t = 0; t < k.length; t++) {
    const c = k[t];
    if (!fin(a[t]) || !fin(c.high) || !fin(c.low) || !fin(c.close)) continue;
    const band = mult * a[t];
    if (next === null) {
      if (hiIdx < 0 || c.high > k[hiIdx].high) hiIdx = t;
      if (loIdx < 0 || c.low < k[loIdx].low) loIdx = t;
      const hiOk = hiIdx < t && c.close <= k[hiIdx].high - band;
      const loOk = loIdx < t && c.close >= k[loIdx].low + band;
      if (hiOk && (!loOk || hiIdx >= loIdx)) {
        push("H", hiIdx, t);
        next = "L";
        candIdx = lowestLow(k, hiIdx + 1, t);
      } else if (loOk) {
        push("L", loIdx, t);
        next = "H";
        candIdx = highestHigh(k, loIdx + 1, t);
      }
      continue;
    }
    const last = swings[swings.length - 1];
    if (next === "H") {
      if (candIdx < 0 || c.high > k[candIdx].high) candIdx = t;
      if (candIdx < t && t - last.idx >= minSpan && c.close <= k[candIdx].high - band) {
        push("H", candIdx, t);
        next = "L";
        candIdx = lowestLow(k, candIdx + 1, t);
      }
    } else {
      if (candIdx < 0 || c.low < k[candIdx].low) candIdx = t;
      if (candIdx < t && t - last.idx >= minSpan && c.close >= k[candIdx].low + band) {
        push("L", candIdx, t);
        next = "H";
        candIdx = highestHigh(k, candIdx + 1, t);
      }
    }
  }
  const pending = next !== null && candIdx >= 0
    ? { kind: next, idx: candIdx, price: next === "H" ? k[candIdx].high : k[candIdx].low }
    : null;
  return { swings, pending };
}

function highestHigh(k: readonly Kline[], from: number, to: number): number {
  let best = -1;
  for (let i = from; i <= to; i++) if (fin(k[i].high) && (best < 0 || k[i].high > k[best].high)) best = i;
  return best;
}

function lowestLow(k: readonly Kline[], from: number, to: number): number {
  let best = -1;
  for (let i = from; i <= to; i++) if (fin(k[i].low) && (best < 0 || k[i].low < k[best].low)) best = i;
  return best;
}
