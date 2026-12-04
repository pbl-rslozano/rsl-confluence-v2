/**
 * strategy-run.ts — v2.9 (WP34): a Strategy Lab backtest request as plain data (for the report worker and its
 * main-thread fallback). Engine-backed conditions (Master Signal, score, a vote) read the engine on the same fixed
 * window the scan uses (the last ENGINE_BARS closed bars at that bar), computed only on bars where the cheaper
 * conditions leave the answer open (conditions `matchAt`), and memoised per bar.
 */
import type { Kline } from "./indicators";
import type { EngineView } from "./conditions";
import { scoreSeries } from "./scan-pipeline";
import { ENGINE_BARS } from "./engine-window";
import { runBacktest, type BacktestAsset, type BacktestResult, type Strategy } from "./strategy";
import type { CostModel, AssetClass } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";

export interface BacktestRequest {
  strategy: Strategy;
  assets: { pair: string; series: ({ k: Kline[]; intervalMs: number } | null)[]; costs: CostModel; assetClass: AssetClass }[];
  trials: number;
  profile: ScoringProfile | null;
}

/** The engine on the scan's fixed window (the last ENGINE_BARS closed bars at bar i), memoised per bar. */
export function engineSeries(k: Kline[], intervalMs: number, assetClass: AssetClass, profile: ScoringProfile | null): (i: number) => EngineView | null {
  const memo = new Map<number, EngineView | null>();
  return (i: number) => {
    if (memo.has(i)) return memo.get(i)!;
    const window = k.slice(Math.max(0, i - ENGINE_BARS + 1), i + 1);
    const r = scoreSeries(window, { intervalMs, volumeAvailable: true, assetClass, profile });
    const v = r.usable ? r.confluence : null;
    memo.set(i, v);
    return v;
  };
}

export function runBacktestRequest(req: BacktestRequest): BacktestResult {
  const assets: BacktestAsset[] = req.assets.map((a) => ({ pair: a.pair, costs: a.costs, assetClass: a.assetClass, series: a.series.map((x) => x ?? undefined) }));
  return runBacktest(req.strategy, assets, {
    trials: req.trials,
    engineFor: (asset, j) => {
      const s = asset.series[j];
      return s ? engineSeries(s.k as Kline[], s.intervalMs ?? 0, asset.assetClass as AssetClass, req.profile) : undefined;
    },
  });
}
