/**
 * conditions-tf.ts — v2.9 (WP31, ADR-0024)
 * Timeframes for rule sets: bar lengths, higher-timeframe alignment without look-ahead, and resampling of a lower
 * timeframe into a higher one from complete buckets only. Pure; no network, never a vote.
 *
 * `Kline.time` is the bar's OPEN time, so a bar closes at `time + intervalMs`. A higher-timeframe bar may be used at a
 * base bar only when it closed at or before that base bar's close.
 */
import type { Kline } from "./indicators";

const M = 60_000, H = 60 * M, D = 24 * H;

/** Timeframes a rule set may use: the app's fixed-length intervals (market-client INTERVAL_MS, without the calendar month). */
const TF_MS: Record<string, number> = {
  "1m": M, "5m": 5 * M, "15m": 15 * M, "1h": H, "4h": 4 * H, "6h": 6 * H, "8h": 8 * H, "12h": 12 * H,
  "1d": D, "2d": 2 * D, "4d": 4 * D, "1w": 7 * D,
};
export const CONDITION_TFS: readonly string[] = Object.keys(TF_MS);

/** Bar length of a timeframe in ms, or null when rule sets do not support it. */
export function tfMs(tf: string): number | null {
  return Object.prototype.hasOwnProperty.call(TF_MS, tf) ? TF_MS[tf] : null;
}

/** Weekly buckets start on Monday 00:00 UTC (5 Jan 1970), as exchanges' weekly candles do. */
export const WEEK_ANCHOR_MS = 4 * D;

/**
 * Index of the last higher-timeframe bar that closed at or before `baseCloseMs`, or -1 when none has.
 * `htf` must be sorted by time (open times).
 */
export function alignIndex(htf: readonly Pick<Kline, "time">[], htfMs: number, baseCloseMs: number): number {
  let lo = 0, hi = htf.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (htf[mid].time + htfMs <= baseCloseMs) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/**
 * Build `toMs` bars from `fromMs` bars. `toMs` must be a whole multiple of `fromMs`. Buckets are aligned to UTC
 * (weeks to Monday 00:00 UTC); only buckets holding every one of their `toMs / fromMs` bars are returned, so a gap or a
 * partly formed bucket at either end never produces a bar. Volume is summed when every bar has a finite volume.
 */
export function resample(k: readonly Kline[], fromMs: number, toMs: number): Kline[] {
  if (!(fromMs > 0) || !(toMs >= fromMs) || toMs % fromMs !== 0) throw new Error(`resample: ${toMs} ms is not a whole multiple of ${fromMs} ms`);
  const per = toMs / fromMs;
  const anchor = toMs % (7 * D) === 0 ? WEEK_ANCHOR_MS : 0;
  const out: Kline[] = [];
  let i = 0;
  while (i < k.length) {
    const start = Math.floor((k[i].time - anchor) / toMs) * toMs + anchor;
    let j = i, expected = start, complete = true;
    while (j < k.length && k[j].time < start + toMs) {
      if (k[j].time !== expected) complete = false;
      expected += fromMs;
      j++;
    }
    if (complete && j - i === per) {
      let high = -Infinity, low = Infinity, volume = 0, volOk = true;
      for (let x = i; x < j; x++) {
        if (k[x].high > high) high = k[x].high;
        if (k[x].low < low) low = k[x].low;
        if (Number.isFinite(k[x].volume)) volume += k[x].volume; else volOk = false;
      }
      out.push({ time: start, open: k[i].open, high, low, close: k[j - 1].close, volume: volOk ? volume : NaN });
    }
    i = j;
  }
  return out;
}
