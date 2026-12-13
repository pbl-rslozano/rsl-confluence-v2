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
import type { RuleSet, TfSeries } from "./conditions";
import { tfMs } from "./conditions-tf";
import { mtfPresetRuleSet } from "./conditions-presets";
import { htfFromBase } from "./rule-scan";
import type { BacktestResult, Strategy } from "./strategy";
import type { BacktestRequest } from "./strategy-run";
import type { CostModel } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";
import { PREREG_MIN_DAYS } from "./signal-ledger";
import { forwardProgress, mergeShadow, shadowTrades, startForwardTest, type PassRule } from "./forward-test";

const DAY = 86_400_000;

/** The timeframe the tour's scan adds above each scan timeframe (null: none above it). */
const HIGHER: Record<string, string> = { "1m": "15m", "5m": "1h", "15m": "1h", "1h": "4h", "4h": "1d", "6h": "1d", "8h": "1d", "12h": "1w", "1d": "1w", "2d": "1w", "4d": "1w" };

export function tourHigherTf(tf: string): string | null {
  return Object.prototype.hasOwnProperty.call(HIGHER, tf) ? HIGHER[tf] : null;
}

/** Step 1: the multi-timeframe preset on [scan timeframe, higher timeframe], or null when there is no higher one. */
export function tourScanRuleSet(tf: string): RuleSet | null {
  const htf = tourHigherTf(tf);
  return htf ? { ...mtfPresetRuleSet("mtfBullTrend", [tf, htf]), name: undefined } : null;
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
 * Step 3: backtest each strategy once through `backtest` (the app's `runBacktestAsync`) with `trials: 1`. The Strategy
 * Lab's own run registers a trial first; this runner has no ledger and registers none.
 */
export async function runTourLab(opts: {
  strategies: readonly TourStrategy[];
  assets: BacktestRequest["assets"];
  profile: ScoringProfile | null;
  backtest: (req: BacktestRequest) => Promise<BacktestResult>;
}): Promise<{ kind: TourStrategyKind; strategy: Strategy; result: BacktestResult }[]> {
  const out: { kind: TourStrategyKind; strategy: Strategy; result: BacktestResult }[] = [];
  for (const s of opts.strategies) out.push({ kind: s.kind, strategy: s.strategy, result: await opts.backtest({ strategy: s.strategy, assets: opts.assets, trials: 1, profile: opts.profile }) });
  return out;
}

/** Candles a pair needs before the replay window (EMA 200 plus margin, as rule-scan's HTF_MIN_BARS). */
export const TOUR_REPLAY_WARMUP_BARS = 250;

export interface ReplayAsset { pair: string; klines: readonly Kline[]; costs: CostModel }
export type ReplayVerdict =
  | { status: "passed" | "failed"; closed: number; open: number; avgNet: number | null; pairs: number; left: number; from: number; to: number; days: number; rule: PassRule }
  /** No pair has the window plus warm-up in its candles: not decided, and not a pass. */
  | { status: "short"; pairs: 0; left: number; haveDays: number; days: number; rule: PassRule };

/**
 * Step 4: a forward test's rule replayed on past candles. The forward test "starts" 90 days (PREREG_MIN_DAYS) before
 * the newest closed candle, so its decision date is that close; its shadow log and verdict come from forward-test.ts.
 * Pairs whose candles do not reach back over the window plus TOUR_REPLAY_WARMUP_BARS are left out (and counted).
 */
export function replayForwardRule(strategy: Strategy, assets: readonly ReplayAsset[], opts: { tf: string; source: string }): ReplayVerdict {
  const ms = tfMs(opts.tf) ?? 0;
  const ends = assets.filter((a) => a.klines.length).map((a) => a.klines[a.klines.length - 1].time + ms);
  const end = ends.length ? Math.max(...ends) : 0;
  const start = end - PREREG_MIN_DAYS * DAY;
  const ok = assets.filter((a) => a.klines.length && a.klines[0].time <= start - TOUR_REPLAY_WARMUP_BARS * ms);
  const ft = startForwardTest(strategy, { name: strategy.name ?? "tour", source: opts.source, tf: opts.tf, universe: ok.map((a) => a.pair), now: start });
  const left = assets.length - ok.length;
  if (!ok.length || !(ms > 0)) {
    const haveDays = assets.reduce((m, a) => (a.klines.length ? Math.max(m, (end - a.klines[0].time) / DAY) : m), 0);
    return { status: "short", pairs: 0, left, haveDays: Math.floor(haveDays), days: ft.minDays, rule: ft.rule };
  }
  let log: ReturnType<typeof mergeShadow> = [];
  for (const a of ok) {
    const series: (TfSeries | undefined)[] = strategy.entry.tfs.map((tf, j) => {
      const k = j === 0 ? a.klines : htfFromBase(a.klines, opts.tf, tf);
      return k?.length ? { k, intervalMs: tfMs(tf) ?? 0 } : undefined;
    });
    log = mergeShadow(log, shadowTrades(ft, a.pair, series, a.costs, log), ft);
  }
  const p = forwardProgress(ft, log, ft.decisionDate);
  return { status: p.status === "passed" ? "passed" : "failed", closed: p.closed, open: p.open, avgNet: p.avgNet, pairs: ok.length, left, from: ft.startedAt, to: ft.decisionDate, days: ft.minDays, rule: ft.rule };
}
