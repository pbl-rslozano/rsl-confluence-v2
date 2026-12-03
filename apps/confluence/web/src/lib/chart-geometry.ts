/**
 * chart-geometry.ts — v2.8 (WP22 Step 5 Task 4). Pure helpers for the price chart: the existing
 * end-aligned bucketing (moved out of price-chart.tsx unchanged), start-aligned buckets for the
 * simulated candles, Heikin-Ashi conversion, projection slots and the Play state machine.
 * Display only: nothing here reaches scoring, rules, alerts or the Radar.
 */
import type { Band, Ohlc, Scenario } from "./scenarios";

export const SC_PLAY_MS = 250;

/**
 * End-aligned buckets of k bars (the chart's "never more than one candle per 1.5 px" rule).
 * Open is the first bar's, high/low the extremes, close the last bar's, volume summed.
 * `ends[i]` is the slice index of bucket i's last bar. k = 1 returns the slice itself.
 */
export function bucketBars<T extends Ohlc & { time: number; volume: number }>(slice: T[], k: number): { bars: T[]; ends: number[] } {
  const ends: number[] = [];
  for (let e = slice.length - 1; e >= 0; e -= k) ends.unshift(e);
  const bars = (k === 1 ? slice : ends.map((e) => {
    const b = slice.slice(Math.max(0, e - k + 1), e + 1);
    let hi2 = -Infinity, lo2 = Infinity, vol2 = 0;
    for (const c of b) { if (c.high > hi2) hi2 = c.high; if (c.low < lo2) lo2 = c.low; vol2 += c.volume; }
    return { time: b[0].time, open: b[0].open, high: hi2, low: lo2, close: b[b.length - 1].close, volume: vol2 };
  })) as T[];
  return { bars, ends };
}

/** Start-aligned buckets of the simulated candles: [1..k], [k+1..2k], ...; the last may be partial. */
export function bucketForward(c: Ohlc[], k: number): Ohlc[] {
  const kk = Math.max(1, Math.floor(k));
  const out: Ohlc[] = [];
  for (let s = 0; s < c.length; s += kk) {
    const b = c.slice(s, s + kk);
    let hi = -Infinity, lo = Infinity;
    for (const x of b) { if (x.high > hi) hi = x.high; if (x.low < lo) lo = x.low; }
    out.push({ open: b[0].open, high: hi, low: lo, close: b[b.length - 1].close });
  }
  return out;
}

/** Heikin-Ashi candles. `prev` is the preceding HA bar's open/close (continuation); else the first open is (O+C)/2. */
export function heikinAshi(bars: Ohlc[], prev?: { open: number; close: number }): Ohlc[] {
  const out: Ohlc[] = [];
  let pOpen = prev?.open, pClose = prev?.close;
  for (const b of bars) {
    const close = (b.open + b.high + b.low + b.close) / 4;
    const open = pOpen !== undefined && pClose !== undefined ? (pOpen + pClose) / 2 : (b.open + b.close) / 2;
    out.push({ open, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close), close });
    pOpen = open;
    pClose = close;
  }
  return out;
}

/** Empty slots the projection adds to the time axis. */
export function projectionSlots(h: number, k: number): number {
  return Math.ceil(h / k);
}

/** The band at each forward bucket's last step (`bands[s - 1]` is step s). */
export function bandsAtSlots(bands: Band[], k: number): Band[] {
  const kk = Math.max(1, Math.floor(k));
  const out: Band[] = [];
  for (let s = kk; ; s += kk) {
    out.push(bands[Math.min(s, bands.length) - 1]);
    if (s >= bands.length) break;
  }
  return bands.length ? out : [];
}

export type PlayState = { count: number; playing: boolean; started: boolean };
export type PlayAction = "play" | "tick" | "pause" | "reset";

/**
 * Play / Pause / Replay state. The initial state is `reset`: all H candles shown, not started.
 * `play` resumes after a mid-way pause; from the first view or the end it starts again at 0.
 */
export function playReducer(s: PlayState, a: PlayAction, h: number, reduced: boolean): PlayState {
  switch (a) {
    case "play":
      if (reduced) return { count: h, playing: false, started: true };
      if (s.started && s.count < h) return { count: s.count, playing: true, started: true };
      return { count: 0, playing: true, started: true };
    case "tick": { const count = Math.min(h, s.count + 1); return { count, playing: s.playing && count < h, started: s.started }; }
    case "pause": return { count: s.count, playing: false, started: s.started };
    case "reset": return { count: h, playing: false, started: false };
  }
}

/** Button label key: Pause while playing, Replay at the end of a run, otherwise Play. */
export function playLabel(s: PlayState, h: number): "sc.pausePlay" | "sc.replay" | "sc.play" {
  if (s.playing) return "sc.pausePlay";
  return s.started && s.count >= h ? "sc.replay" : "sc.play";
}

/** Pixel span (view units) that the view's real bars cover: all of chartW, or less when the projection takes slots. */
export function plotSpan(chartW: number, step: number, nBars: number, hasProjection: boolean): number {
  return hasProjection ? step * nBars : chartW;
}

/** Pointer offset from the plot's left edge (view units) → fraction across the real bars, clamped to 0..1. */
export function plotFrac(relX: number, span: number): number {
  return Math.max(0, Math.min(1, relX / span));
}

/** What the chart draws for a projection (built by the page, Task 5). `paths` are in tab order; empty `candles` = no path. */
export interface ChartProjection {
  horizon: number;
  bands: Band[];
  paths: { id: Scenario; label: string; candles: Ohlc[] }[];
  initial: Scenario;
}

/** The tab shown first: `initial`, or the first path with candles when `initial`'s path is empty (else `initial`). */
export function initialTab(p: ChartProjection): Scenario {
  const named = p.paths.find((x) => x.id === p.initial);
  if (named && named.candles.length > 0) return p.initial;
  return p.paths.find((x) => x.candles.length > 0)?.id ?? p.initial;
}

/**
 * The price pane's one y-mapping (Reflect view, WP24). Normal: high at the top. Reflected: low at the top.
 * `top` is the pane's top (PAD_T), `height` its price height. Display only.
 */
export function priceY(price: number, g: { lo: number; hi: number; top: number; height: number; reflect: boolean }): number {
  // Same value as top + (hi - price)·k (reflected: top + (price - lo)·k), written as a fraction of the span so the
  // unreflected result is bit-for-bit the v2.7 expression and the two endpoints mirror exactly.
  const f = (price - g.lo) / (g.hi - g.lo);
  return g.reflect ? g.top + f * g.height : g.top + (1 - f) * g.height;
}

/** The box between two y values, whichever is higher on screen. */
export function spanRect(a: number, b: number): { y: number; h: number } {
  return { y: Math.min(a, b), h: Math.abs(a - b) };
}

/**
 * v2.8.1 (ADR-0022): position of a series bar on the drawn axis, in bucket units. `i` is the slice index (bar index
 * minus the view start), `n` the slice length, `k` bars per drawn candle (end-aligned, as bucketBars). The result is
 * fractional only for bars outside the slice (chart studies extrapolate there and the price-pane clip cuts them);
 * inside the slice it is the bucket that holds the bar.
 */
export function bucketPos(i: number, n: number, k: number): number {
  const nb = Math.ceil(n / k);
  if (i >= 0 && i < n) return Math.max(0, nb - 1 - Math.floor((n - 1 - i) / k));
  return nb - 1 - (n - 1 - i) / k;
}
