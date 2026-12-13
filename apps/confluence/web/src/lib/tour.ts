/**
 * tour.ts — v2.10 (WP40, plan rev 2 item 3, decision D5, audit M-5 / L-5): the guided first run's logic. Pure.
 *
 * Every step is computed on the data the app holds now — never scripted:
 *   1. a multi-timeframe scan: the `mtfBullTrend` preset on the scan timeframe plus its next higher timeframe;
 *   3. a Lab example after fees: two proposed strategies (one trend, one mean-reversion) backtested with
 *      `trials: 1` through the caller's `runBacktestAsync` — never the Strategy Lab path, so no trial is registered;
 *   4. a replay of a forward test's rule on past candles ("replay, not a forward test"): the forward test's own
 *      functions (`startForwardTest`, `shadowTrades`, `mergeShadow`, `forwardProgress`) on the 90 days that end at the
 *      newest closed candle, so the pass rule and the verdict are exactly a forward test's, pass or fail.
 * Nothing here reads or writes storage, registers a trial, saves, paper-trades or alerts. Never a vote, never an order.
 */
import type { Kline } from "./indicators";
import { validateRuleSet, type RuleSet } from "./conditions";
import { tfMs } from "./conditions-tf";
import { mtfPresetRuleSet } from "./conditions-presets";
import { validateStrategy, type BacktestResult, type Strategy } from "./strategy";
import type { BacktestRequest } from "./strategy-run";
import type { AssetClass, CostModel } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";
import { PREREG_MIN_DAYS } from "./signal-ledger";
import { FT_MIN_TRADES, forwardProgress, mergeShadow, shadowTrades, startForwardTest, type PassRule } from "./forward-test";
import { strategySeries } from "./forward-run";

const DAY = 86_400_000;

/** The timeframe the tour's scan adds above each scan timeframe (null: none above it). */
const HIGHER: Record<string, string> = { "1m": "15m", "5m": "1h", "15m": "1h", "1h": "4h", "4h": "1d", "6h": "1d", "8h": "1d", "12h": "1w", "1d": "1w", "2d": "1w", "4d": "1w" };

export function tourHigherTf(tf: string): string | null {
  return Object.prototype.hasOwnProperty.call(HIGHER, tf) ? HIGHER[tf] : null;
}

/** Step 1: the multi-timeframe preset on [scan timeframe, higher timeframe], or null when there is no higher one. */
export function tourScanRuleSet(tf: string): RuleSet | null {
  const htf = tourHigherTf(tf);
  if (!htf || tfMs(tf) === null) return null;
  const rs: RuleSet = { ...mtfPresetRuleSet("mtfBullTrend", [tf, htf]), name: undefined };
  return validateRuleSet(rs).ok ? rs : null;
}

export type TourStrategyKind = "trend" | "meanReversion";
export interface TourStrategy { kind: TourStrategyKind; strategy: Strategy }

/** Step 3 (D5): two proposed strategies on the scan timeframe — one trend, one mean-reversion. Labelled "Tour · …". */
export function tourStrategies(tf: string): TourStrategy[] {
  return [
    {
      kind: "trend",
      strategy: {
        v: 1, name: "Tour · trend", side: "long",
        // SuperTrend turns up while the price is above its 200 EMA; out when SuperTrend points down.
        entry: { v: 1, tfs: [tf], root: { op: "all", items: [{ kind: "supertrend", params: { dir: "up", event: "flip" } }, { kind: "ma", params: { type: "ema", len: 200, side: "above" } }] } },
        exit: { op: "any", items: [{ kind: "supertrend", params: { dir: "down" } }] },
        stopAtr: 2, takeProfitR: null, maxBars: null, riskPct: 0.5, maxOpen: 3,
      },
    },
    {
      kind: "meanReversion",
      strategy: {
        v: 1, name: "Tour · mean reversion", side: "long",
        // RSI(14) at or below 30 in a low-efficiency (ranging) market; out when RSI is back at 50, or after 20 candles.
        entry: { v: 1, tfs: [tf], root: { op: "all", items: [{ kind: "rsi", params: { lo: 0, hi: 30 } }, { kind: "efficiency", params: { op: "lte", x: 0.3 } }] } },
        exit: { op: "any", items: [{ kind: "rsi", params: { lo: 50, hi: 100 } }] },
        stopAtr: 1.5, takeProfitR: null, maxBars: 20, riskPct: 0.5, maxOpen: 3,
      },
    },
  ];
}

/**
 * Review I-1: which steps a scan timeframe supports. Rule sets (scanner filters, Strategy Lab, forward tests) know no
 * calendar month, so on Monthly ("unsupportedTf") the scan, Lab and replay steps say so instead of running; on Weekly
 * the scan has no higher timeframe ("noHigher") while the Lab and replay run.
 */
export function tourSupport(tf: string): { scan: "ok" | "noHigher" | "unsupportedTf"; lab: "ok" | "unsupportedTf" } {
  if (tfMs(tf) === null) return { scan: "unsupportedTf", lab: "unsupportedTf" };
  const lab = tourStrategies(tf).every((s) => validateStrategy(s.strategy).ok) ? "ok" : "unsupportedTf";
  return { scan: tourScanRuleSet(tf) ? "ok" : "noHigher", lab };
}

/** The tour's Lab was asked to run a strategy that is not valid on this timeframe (nothing was run). */
export class TourUnsupportedError extends Error {
  constructor(tf: string) { super(`tour strategies are not valid on ${tf}`); this.name = "TourUnsupportedError"; }
}
const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });

/**
 * Step 3: backtest each strategy once through `backtest` (the app's `runBacktestAsync`) with `trials: 1`. The Strategy
 * Lab's own run registers a trial first; this runner has no ledger and registers none.
 */
export async function runTourLab(opts: {
  strategies: readonly TourStrategy[];
  assets: BacktestRequest["assets"];
  profile: ScoringProfile | null;
  backtest: (req: BacktestRequest, o?: { signal?: AbortSignal }) => Promise<BacktestResult>;
  /** Closing the tour aborts: the running backtest is stopped and no further strategy runs. */
  signal?: AbortSignal;
}): Promise<{ kind: TourStrategyKind; strategy: Strategy; result: BacktestResult }[]> {
  // An invalid strategy would "backtest" to 0 trades — not a real result (review I-1): refuse before running anything.
  const bad = opts.strategies.find((s) => !validateStrategy(s.strategy).ok);
  if (bad) throw new TourUnsupportedError(bad.strategy.entry.tfs[0] ?? "?");
  const out: { kind: TourStrategyKind; strategy: Strategy; result: BacktestResult }[] = [];
  for (const s of opts.strategies) {
    if (opts.signal?.aborted) throw abortError();
    const result = await opts.backtest({ strategy: s.strategy, assets: opts.assets, trials: 1, profile: opts.profile }, { signal: opts.signal });
    if (opts.signal?.aborted) throw abortError();
    out.push({ kind: s.kind, strategy: s.strategy, result });
  }
  return out;
}

/** Candles a pair needs before the replay window (EMA 200 plus margin, as rule-scan's HTF_MIN_BARS). */
export const TOUR_REPLAY_WARMUP_BARS = 250;

export interface ReplayAsset { pair: string; klines: readonly Kline[]; costs: CostModel; assetClass: AssetClass }
export type ReplayVerdict =
  /** The strategy is not valid on this timeframe (Monthly): no verdict at all. */
  | { status: "unsupported"; pairs: 0; left: number; days: number; rule: PassRule }
  | { status: "passed" | "failed"; closed: number; open: number; avgNet: number | null; pairs: number; left: number; from: number; to: number; days: number; rule: PassRule }
  /** No pair has the window plus warm-up in its candles: not decided, and not a pass. */
  | { status: "short"; pairs: 0; left: number; haveDays: number; days: number; rule: PassRule };

/**
 * Step 4: a forward test's rule replayed on past candles. The forward test "starts" 90 days (PREREG_MIN_DAYS) before
 * the newest closed candle, so its decision date is that close; its shadow log and verdict come from forward-test.ts.
 * Pairs whose candles do not reach back over the window plus TOUR_REPLAY_WARMUP_BARS are left out (and counted).
 */
export function replayForwardRule(strategy: Strategy, assets: readonly ReplayAsset[], opts: { tf: string; source: string; profile?: ScoringProfile | null }): ReplayVerdict {
  const ms = tfMs(opts.tf) ?? 0;
  if (!(ms > 0) || !validateStrategy(strategy).ok) {
    return { status: "unsupported", pairs: 0, left: assets.length, days: PREREG_MIN_DAYS, rule: { minAvgNet: 0, minTrades: FT_MIN_TRADES } };
  }
  const ends = assets.filter((a) => a.klines.length).map((a) => a.klines[a.klines.length - 1].time + ms);
  const end = ends.length ? Math.max(...ends) : 0;
  const start = end - PREREG_MIN_DAYS * DAY;
  const ok = assets.filter((a) => a.klines.length && a.klines[0].time <= start - TOUR_REPLAY_WARMUP_BARS * ms);
  const ft = startForwardTest(strategy, { name: strategy.name ?? "tour", source: opts.source, tf: opts.tf, universe: ok.map((a) => a.pair), now: start });
  const left = assets.length - ok.length;
  if (!ok.length) {
    const haveDays = assets.reduce((m, a) => (a.klines.length ? Math.max(m, (end - a.klines[0].time) / DAY) : m), 0);
    return { status: "short", pairs: 0, left, haveDays: Math.floor(haveDays), days: ft.minDays, rule: ft.rule };
  }
  let log: ReturnType<typeof mergeShadow> = [];
  for (const a of ok) {
    // The forward test's own series (forward-run `strategySeries`: higher timeframes built from the bars, engine).
    const series = strategySeries(ft, { pair: a.pair, klines: a.klines, assetClass: a.assetClass }, () => undefined, opts.profile ?? null);
    log = mergeShadow(log, shadowTrades(ft, a.pair, series, a.costs, log), ft);
  }
  const p = forwardProgress(ft, log, ft.decisionDate);
  return { status: p.status === "passed" ? "passed" : "failed", closed: p.closed, open: p.open, avgNet: p.avgNet, pairs: ok.length, left, from: ft.startedAt, to: ft.decisionDate, days: ft.minDays, rule: ft.rule };
}
