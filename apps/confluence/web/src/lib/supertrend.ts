/**
 * supertrend.ts — the SuperTrend 10/3 line and its flips for the chart (ADR-0022). Display only.
 *
 * This is the same calculation as vote 6 (`indSupertrend` in indicators.ts), repeated here so that the engine files
 * stay untouched (the engine id `5c30b5c39f5ba3f2` hashes behaviour, and parity tests tie the two together):
 *  - Wilder ATR(10) from the engine's exported `atr()`; basis (high + low) / 2; bands basis ± 3 × ATR;
 *  - the upper band only falls and the lower band only rises until a close breaks through;
 *  - direction is seeded from price on the first ATR bar (close >= basis → up), then flips on a strict close beyond
 *    the active band.
 * The chart shows the vote's own rule on every bar: `voteUp[i]` is `close > line` (the vote's strict test), which can
 * differ from `dir` only when a close sits exactly on the line.
 * Bar i reads only bars 0..i, so nothing repaints. Arrows are drawn only for flips at or after `warmupEnd`, never
 * at the seed, because the ATR seed still weighs on the first bars.
 */
import { atr, type Kline } from "./indicators";

export const ST_PERIOD = 10;
export const ST_MULT = 3;
/** Bars after the first ATR bar before a flip is drawn as an arrow (the seed's weight is about 4 % after 30 bars). */
export const ST_WARMUP_BARS = 20;

export interface SupertrendSeries {
  /** Active band per bar (NaN before the first ATR bar). */
  line: number[];
  /** 1 up, -1 down, 0 before the seed. */
  dir: (1 | -1 | 0)[];
  /** The vote's reading per bar: true when close > line (null before the seed). */
  voteUp: (boolean | null)[];
  /** Bars where the direction changed (never the seed). */
  flips: { idx: number; dir: 1 | -1 }[];
  /** First bar with a line (-1 if none) and first bar whose flips are drawn. */
  firstValid: number;
  warmupEnd: number;
}

const fin = (v: number) => typeof v === "number" && Number.isFinite(v);

export function supertrendSeries(k: readonly Kline[]): SupertrendSeries {
  const n = k.length;
  const a = atr(k as Kline[], ST_PERIOD);
  const line: number[] = new Array(n).fill(NaN);
  const dirs: (1 | -1 | 0)[] = new Array(n).fill(0);
  const voteUp: (boolean | null)[] = new Array(n).fill(null);
  const flips: { idx: number; dir: 1 | -1 }[] = [];
  let upper = NaN, lower = NaN, prevUpper = NaN, prevLower = NaN;
  let dir: 1 | -1 | 0 = 0;
  let firstValid = -1;
  for (let i = 0; i < n; i++) {
    if (!fin(a[i])) continue;
    const basis = (k[i].high + k[i].low) / 2;
    const ub = basis + ST_MULT * a[i];
    const lb = basis - ST_MULT * a[i];
    upper = i > 0 && fin(prevUpper) ? (ub < prevUpper || k[i - 1].close > prevUpper ? ub : prevUpper) : ub;
    lower = i > 0 && fin(prevLower) ? (lb > prevLower || k[i - 1].close < prevLower ? lb : prevLower) : lb;
    const before = dir;
    if (dir === 0) dir = k[i].close >= basis ? 1 : -1;
    else if (dir === 1 && k[i].close < lower) dir = -1;
    else if (dir === -1 && k[i].close > upper) dir = 1;
    if (before !== 0 && before !== dir) flips.push({ idx: i, dir });
    if (firstValid < 0) firstValid = i;
    line[i] = dir === 1 ? lower : upper;
    dirs[i] = dir;
    voteUp[i] = fin(line[i]) ? k[i].close > line[i] : null;
    prevUpper = upper;
    prevLower = lower;
  }
  const warmupEnd = firstValid < 0 ? -1 : firstValid + ST_WARMUP_BARS;
  return { line, dir: dirs, voteUp, flips, firstValid, warmupEnd };
}
