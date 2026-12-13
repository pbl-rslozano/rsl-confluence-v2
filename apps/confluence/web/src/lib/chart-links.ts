/**
 * chart-links.ts — WP41. Pure position helpers for the optional link props of PriceChart
 * (hover guide, forming shade, level lines, band, markers). Display only. All `times` are
 * ascending candle open times in ms; indices are into the array passed in (the chart passes the
 * visible slice, so anything outside the view naturally resolves to "none").
 */

/** Candle interval in ms: the median positive gap between neighbours (robust to a missing candle); 0 if unknown. */
export function detectInterval(times: readonly number[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const d = times[i] - times[i - 1];
    if (d > 0 && Number.isFinite(d)) gaps.push(d);
  }
  if (gaps.length === 0) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/** Index of the first time >= t (times.length when none). */
export function firstIndexAtOrAfter(times: readonly number[], t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Index of the candle with time <= t < time + interval, or -1 (t before the first candle, past the last, or in a gap). */
export function indexContaining(times: readonly number[], interval: number, t: number): number {
  const i = firstIndexAtOrAfter(times, t + 1) - 1; // last time <= t
  if (i < 0) return -1;
  if (interval > 0 ? t < times[i] + interval : times[i] === t) return i;
  return -1;
}

/** Close time of candle `i` (open + interval); null when out of range or the interval is unknown. */
export function closeTimeAt(times: readonly number[], interval: number, i: number): number | null {
  if (!(interval > 0) || i < 0 || i >= times.length) return null;
  return times[i] + interval;
}

/** Drawn bucket that holds slice index `i` (`ends[b]` = last slice index of bucket b); -1 when past the last. */
export function bucketOf(ends: readonly number[], i: number): number {
  let lo = 0, hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] < i) lo = mid + 1; else hi = mid;
  }
  return lo < ends.length ? lo : -1;
}

/** Candles from the first with open >= `from` to the newest: the forming region. null when none is in view. */
export function formingSpan(times: readonly number[], from: number): { i0: number; i1: number } | null {
  const i0 = firstIndexAtOrAfter(times, from);
  return i0 < times.length ? { i0, i1: times.length - 1 } : null;
}

/**
 * Band over the time span [from, to): from the first candle at/after `from` to the last candle that opens before `to`
 * (clamped to the newest), so the band's right edge — where its marker is drawn — is `to` itself (M1: the signal
 * candle's close, not one lower candle later). null when outside the view.
 */
export function bandSpan(times: readonly number[], _interval: number, from: number, to: number): { i0: number; i1: number } | null {
  const n = times.length;
  if (n === 0 || to <= times[0]) return null;
  const i0 = firstIndexAtOrAfter(times, from);
  if (i0 >= n) return null;
  const i1 = firstIndexAtOrAfter(times, to) - 1; // last open < to (n - 1 when `to` is past the newest)
  return { i0, i1: Math.max(i0, Math.min(n - 1, i1)) };
}

/** Candle whose open time is exactly `t`, or -1. */
export function indexOfOpen(times: readonly number[], t: number): number {
  const i = firstIndexAtOrAfter(times, t);
  return i < times.length && times[i] === t ? i : -1;
}
