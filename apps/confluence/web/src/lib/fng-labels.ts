/**
 * fng-labels.ts — v2.11 (WP47) which Fear & Greed bars carry a value label, and the remembered "Show values" switch.
 *
 * The bars are equally spaced across the chart, so a label's centre is the bar's centre. Labels are thinned to every k-th
 * bar, counted back from the newest (which is always labelled), where k is the smallest stride whose centre-to-centre
 * distance is at least `minGapPx`. The default 20 px keeps two 3-digit values ("100" ≈ 18.4 px wide at 11 px) apart.
 * Display only: nothing here reaches scoring.
 */

export const FNG_VALUES_KEY = "rsl-fng-values";

/** Indices (ascending) of the bars to label, for `n` bars spread over `widthPx`. The newest (`n - 1`) is always included. */
export function labelsToShow(n: number, widthPx: number, minGapPx = 20): number[] {
  if (!Number.isFinite(n) || n < 1) return [];
  const count = Math.floor(n);
  const step = Number.isFinite(widthPx) && widthPx > 0 ? widthPx / count : 0;
  if (step <= 0) return [count - 1];
  const stride = Math.max(1, Math.ceil(minGapPx / step - 1e-9));
  if (stride >= count) return [count - 1];
  const out: number[] = [];
  for (let i = count - 1; i >= 0; i -= stride) out.push(i);
  return out.reverse();
}

/** Whether the switch is on (off by default, and whenever storage is missing, refuses or holds anything but "1"). */
export function readShowValues(): boolean {
  try {
    return globalThis.localStorage?.getItem(FNG_VALUES_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers the switch on this device; a storage failure is ignored (the switch still works for this session). */
export function writeShowValues(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(FNG_VALUES_KEY, on ? "1" : "0");
  } catch {
    /* storage refused: keep the in-memory state only */
  }
}
