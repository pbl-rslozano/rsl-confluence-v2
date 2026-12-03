/**
 * darvas.ts — automatic Darvas boxes for the chart (ADR-0022). Display only: no vote, ledger field or alert.
 *
 * A forward-only state machine advanced once per CLOSED bar (adapted from Linnsoft's five-state Darvas box):
 *   SEEK_TOP           a bar makes a new `lookback`-bar high → it is the candidate top (TOP_CONFIRMING).
 *   TOP_CONFIRMING     a higher high replaces the top (strict tie rule); after N bars without one, the bottom is
 *                      the lowest low from the top bar on (BOTTOM_CONFIRMING).
 *   BOTTOM_CONFIRMING  a high above the top restarts the search (on that bar); a lower low replaces the bottom; after
 *                      N bars without one the box is confirmed (BOX_ACTIVE) unless it is degenerate.
 *   BOX_ACTIVE         a CLOSE above the top is an up breakout (the search starts again from that bar); a close below
 *                      the bottom is a down breakout.
 *   A missing candle (data gap) ends any box and restarts the search.
 * A box is known only from `confirmedAt`; the chart draws it from that bar on, never back at the top bar, and a
 * restart only changes future bars. The candles passed in are closed bars (market-client drops the forming bar).
 */
import type { Kline } from "./indicators";
import { barInterval } from "./swings";

/** Bars that must hold below the top (and above the bottom) to confirm it. */
export const DARVAS_N = 3;
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** New-high lookback by bar interval: about a year on 1d (365 bars, 24/7 markets), 52 bars on 1w and above. */
export function darvasLookback(intervalMs: number): number {
  if (intervalMs >= 6 * DAY) return 52;
  if (intervalMs >= DAY) return 365;
  if (intervalMs >= HOUR) return 500;
  return 240;
}

export interface DarvasBox {
  top: number;
  bottom: number;
  topIdx: number;
  bottomIdx: number;
  /** Bar on which the box was confirmed (drawn from here). */
  confirmedAt: number;
  /** Bar on which it ended (breakout or data gap), or null while still active on the newest bar. */
  endedAt: number | null;
  end: "up" | "down" | "gap" | null;
  /** On an up breakout: the breakout bar's volume was above its 20-bar average (a flag, not a filter). */
  volumeOk: boolean | null;
}

export interface DarvasResult {
  boxes: DarvasBox[];
  lookback: number;
  /** True when the series is shorter than lookback + 2N + 1 bars (nothing can be confirmed yet). */
  insufficient: boolean;
}

type State = "SEEK_TOP" | "TOP_CONFIRMING" | "BOTTOM_CONFIRMING" | "BOX_ACTIVE";
const fin = (v: number) => typeof v === "number" && Number.isFinite(v);

export function darvasBoxes(k: readonly Kline[], intervalMs = barInterval(k), lookback = darvasLookback(intervalMs)): DarvasResult {
  const n = k.length;
  const boxes: DarvasBox[] = [];
  let state = "SEEK_TOP" as State;
  let top = NaN, topIdx = -1, cnt = 0, bottom = NaN, bottomIdx = -1, bcnt = 0;
  let active = null as DarvasBox | null;

  const seekTop = (t: number): void => {
    if (t < lookback) return; // not enough history to call a new high
    let max = -Infinity;
    for (let i = t - lookback; i < t; i++) if (k[i].high > max) max = k[i].high;
    if (k[t].high <= max) return;
    top = k[t].high; topIdx = t; cnt = 0; state = "TOP_CONFIRMING";
  };
  const volAboveAvg = (t: number): boolean | null => {
    if (t < 20) return null;
    let s = 0;
    for (let i = t - 20; i < t; i++) s += k[i].volume;
    return fin(k[t].volume) && s > 0 ? k[t].volume > s / 20 : null;
  };

  for (let t = 0; t < n; t++) {
    const c = k[t];
    if (!fin(c.high) || !fin(c.low) || !fin(c.close)) continue;
    if (t > 0 && intervalMs > 0 && c.time - k[t - 1].time > intervalMs * 1.5) {
      if (active) { active.endedAt = t; active.end = "gap"; active = null; }
      state = "SEEK_TOP";
    }
    switch (state) {
      case "SEEK_TOP":
        seekTop(t);
        break;
      case "TOP_CONFIRMING":
        if (c.high > top) { top = c.high; topIdx = t; cnt = 0; break; }
        cnt += 1;
        if (cnt === DARVAS_N) {
          bottom = Infinity;
          for (let i = topIdx; i <= t; i++) if (k[i].low < bottom) { bottom = k[i].low; bottomIdx = i; }
          bcnt = t - bottomIdx;
          state = "BOTTOM_CONFIRMING";
          confirmBottom(t);
        }
        break;
      case "BOTTOM_CONFIRMING":
        if (c.high > top) { state = "SEEK_TOP"; seekTop(t); break; }
        if (c.low < bottom) { bottom = c.low; bottomIdx = t; bcnt = 0; }
        else bcnt += 1;
        confirmBottom(t);
        break;
      case "BOX_ACTIVE":
        if (c.close > top) {
          active!.endedAt = t; active!.end = "up"; active!.volumeOk = volAboveAvg(t); active = null;
          state = "SEEK_TOP"; seekTop(t);
        } else if (c.close < bottom) {
          active!.endedAt = t; active!.end = "down"; active = null;
          state = "SEEK_TOP";
        }
        break;
    }
  }

  function confirmBottom(t: number): void {
    if (bcnt < DARVAS_N) return;
    if (!(top - bottom > Math.abs(top) * 1e-9)) { state = "SEEK_TOP"; return; } // degenerate box
    active = { top, bottom, topIdx, bottomIdx, confirmedAt: t, endedAt: null, end: null, volumeOk: null };
    boxes.push(active);
    state = "BOX_ACTIVE";
  }

  return { boxes, lookback, insufficient: n < lookback + 2 * DARVAS_N + 1 };
}
