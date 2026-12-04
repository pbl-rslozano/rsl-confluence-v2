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

export function runBacktestRequest(req: BacktestRequest): BacktestResult {
  const assets: BacktestAsset[] = req.assets.map((a) => ({ pair: a.pair, costs: a.costs, assetClass: a.assetClass, series: a.series.map((x) => x ?? undefined) }));
  return runBacktest(req.strategy, assets, {
    trials: req.trials,
    engineFor: (asset, j) => {
      const s = asset.series[j];
      if (!s) return undefined;
      const memo = new Map<number, EngineView | null>();
      return (i: number) => {
        if (memo.has(i)) return memo.get(i)!;
        const window = s.k.slice(Math.max(0, i - ENGINE_BARS + 1), i + 1) as Kline[];
        const r = scoreSeries(window, { intervalMs: s.intervalMs ?? 0, volumeAvailable: true, assetClass: asset.assetClass as AssetClass, profile: req.profile });
        const v = r.usable ? r.confluence : null;
        memo.set(i, v);
        return v;
      };
    },
  });
}
