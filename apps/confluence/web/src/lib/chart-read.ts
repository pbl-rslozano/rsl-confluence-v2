/**
 * chart-read.ts — v2.9 (WP33, ADR-0024): the rule-based chart read. A structured, display-only description of the
 * newest closed bar: regime (rule-scan presets), SuperTrend, trend strength (efficiency ratio / ADX), Darvas, Fibonacci,
 * Elliott, higher-timeframe agreement and, when given, the owner's own ledger for the same setup. The UI turns the items
 * into sentences; "Copy for Claude" copies the same object. Pure; never a vote, never a forecast, never an order.
 */
import { ER_GATE_HIGH, ER_GATE_LOW, type Kline } from "./indicators";
import { supertrendSeries } from "./supertrend";
import { darvasBoxes, darvasLookback } from "./darvas";
import { fibGrids, FIB_LEVELS } from "./fibonacci";
import { elliottAllSizes } from "./elliott";
import type { SwingSize } from "./swings";
import { adxSeries, erSeries } from "./conditions";
import { tfMs } from "./conditions-tf";
import { htfFromBase, regimeOf, type Regime } from "./rule-scan";
import type { PresetId } from "./conditions-presets";
import { bootstrapMean } from "./ledger-metrics";

/** A Darvas breakout is reported when it happened within this many bars. */
export const READ_RECENT_BARS = 20;
/** An Elliott impulse is reported when it was confirmed within this many bars. */
export const READ_EW_BARS = 50;
/** Timeframes the read looks at above the chart's own (the next two). */
export const CHART_READ_TFS = ["15m", "1h", "4h", "1d", "1w"] as const;

export interface LedgerSummary {
  /** Rows of the same asset, timeframe, engine and signal label with a known outcome. */
  n: number;
  /** Horizon in bars. */
  h: number;
  /** Mean net return after fees (fraction) and its bootstrap 95 % range (null under 5 rows). */
  mean: number;
  lo: number | null;
  hi: number | null;
}

export type ReadItem =
  | { id: "trend"; dir: "up" | "down"; since: number | null }
  | { id: "strength"; kind: "trending" | "ranging" | "mixed"; er: number | null; adx: number | null }
  | { id: "darvas"; state: "inside" }
  | { id: "darvas"; state: "brokeUp" | "brokeDown"; ago: number }
  | { id: "fib"; lo: number; hi: number }
  | { id: "fib"; beyond: "newer" | "older" }
  | { id: "elliott"; dir: "up" | "down"; size: SwingSize; ago: number }
  | { id: "htf"; tags: { tf: string; regime: Regime | null }[]; agree: "agree" | "disagree" | "mixed" | null }
  | ({ id: "ledger" } & LedgerSummary);

export interface ChartRead {
  v: 1;
  tf: string;
  /** Close time of the newest closed bar (ms). */
  bar: number;
  regime: Regime | null;
  /** The preset a "Scan for this setup" uses (null when the regime has none). */
  preset: PresetId | null;
  items: ReadItem[];
}

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function presetForRegime(r: Regime | null): PresetId | null {
  return r === "bull" ? "bullTrend" : r === "bear" ? "bearTrend" : r === "squeeze" ? "squeezeBreakout" : r === "range" ? "sideways" : null;
}

/** The next two timeframes of CHART_READ_TFS above `tf`. */
export function higherReadTfs(tf: string): string[] {
  const ms = tfMs(tf) ?? Infinity;
  return CHART_READ_TFS.filter((x) => (tfMs(x) ?? 0) > ms).slice(0, 2);
}

/**
 * A higher-timeframe series already known without a request: built from the chart's bars when possible, else the
 * cached series when its newest bar closed less than one interval before the chart's newest close.
 */
export function knownHtfSeries(k: readonly Kline[], baseTf: string, tf: string, cached: readonly Kline[] | undefined): readonly Kline[] | undefined {
  const local = htfFromBase(k, baseTf, tf);
  if (local) return local;
  const last = cached?.at(-1), b = k.at(-1), baseMs = tfMs(baseTf), htfMs = tfMs(tf);
  if (!last || !b || baseMs === null || htfMs === null) return undefined;
  return b.time + baseMs - (last.time + htfMs) < htfMs ? cached : undefined;
}

/** n, mean and (from 5 rows) a bootstrap 95 % range of net returns after fees; null without rows. */
export function ledgerSummary(nets: readonly number[], h: number): LedgerSummary | null {
  const x = nets.filter(fin);
  if (!x.length) return null;
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const [lo, hi] = x.length >= 5 ? bootstrapMean([...x]) : [NaN, NaN];
  return { n: x.length, h, mean, lo: fin(lo) ? lo : null, hi: fin(hi) ? hi : null };
}

export function chartRead(k: readonly Kline[], tf: string, opts: { htf?: { tf: string; k: readonly Kline[] }[]; ledger?: LedgerSummary | null } = {}): ChartRead {
  const n = k.length - 1;
  const ms = tfMs(tf) ?? 0;
  const regime = n >= 0 ? regimeOf(k, tf) : null;
  const items: ReadItem[] = [];
  if (n >= 0) {
    const st = supertrendSeries(k);
    if (st.warmupEnd >= 0 && n >= st.warmupEnd && st.dir[n] !== 0) {
      const last = st.flips.at(-1);
      items.push({ id: "trend", dir: st.dir[n] === 1 ? "up" : "down", since: last ? n - last.idx : null });
    }
    const er = erSeries(k)[n], adx = adxSeries(k)[n];
    if (fin(er) || fin(adx)) {
      const kind = (fin(er) && er >= ER_GATE_HIGH) || (fin(adx) && adx >= 25) ? "trending"
        : (!fin(er) || er <= ER_GATE_LOW) && (!fin(adx) || adx < 20) ? "ranging" : "mixed";
      items.push({ id: "strength", kind, er: fin(er) ? er : null, adx: fin(adx) ? adx : null });
    }
    if (n >= darvasLookback(ms)) {
      const boxes = darvasBoxes(k, ms).boxes;
      const active = boxes.find((b) => b.confirmedAt <= n && b.endedAt === null);
      if (active) items.push({ id: "darvas", state: "inside" });
      else {
        const recent = [...boxes].reverse().find((b) => b.endedAt !== null && n - b.endedAt <= READ_RECENT_BARS && (b.end === "up" || b.end === "down"));
        if (recent) items.push({ id: "darvas", state: recent.end === "up" ? "brokeUp" : "brokeDown", ago: n - recent.endedAt! });
      }
    }
    const g = fibGrids(k, ms).grids.filter((x) => x.from <= n && n <= x.to).pop();
    if (g && g.a.price !== g.b.price) {
      const r = (k[n].close - g.b.price) / (g.a.price - g.b.price);
      if (r < 0) items.push({ id: "fib", beyond: "newer" });
      else if (r > 1) items.push({ id: "fib", beyond: "older" });
      else {
        let lo: number = FIB_LEVELS[0], hi: number = FIB_LEVELS[FIB_LEVELS.length - 1];
        for (let i = 0; i < FIB_LEVELS.length - 1; i++) if (FIB_LEVELS[i] <= r && r <= FIB_LEVELS[i + 1]) { lo = FIB_LEVELS[i]; hi = FIB_LEVELS[i + 1]; break; }
        items.push({ id: "fib", lo, hi });
      }
    }
    const latest = Object.values(elliottAllSizes(k, ms)).flat().sort((a, b) => b.detectedAt - a.detectedAt)[0];
    if (latest && latest.detectedAt <= n && n - latest.detectedAt <= READ_EW_BARS) items.push({ id: "elliott", dir: latest.dir, size: latest.size, ago: n - latest.detectedAt });
  }
  if (opts.htf?.length) {
    const tags = opts.htf.map((x) => ({ tf: x.tf, regime: x.k.length ? regimeOf(x.k, x.tf) : null }));
    const dir = (r: Regime | null) => (r === "bull" ? 1 : r === "bear" ? -1 : 0);
    const base = dir(regime);
    const others = tags.map((x) => dir(x.regime));
    const agree = base === 0 ? null : others.every((d) => d === base) ? "agree" : others.every((d) => d === -base) ? "disagree" : "mixed";
    items.push({ id: "htf", tags, agree });
  }
  if (opts.ledger) items.push({ id: "ledger", ...opts.ledger });
  return { v: 1, tf, bar: n >= 0 ? k[n].time + ms : 0, regime, preset: presetForRegime(regime), items };
}
