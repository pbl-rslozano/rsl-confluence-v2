/**
 * forward-run.ts — v2.9 (WP35): the forward-test heartbeat. On each scan, every forward test on the scan's source and
 * timeframe replays its strategy on the scan's closed bars (higher timeframes built locally or taken from the cache —
 * never fetched here) and merges new shadow trades into its log. Tests with "Paper it" on also report entry signals on
 * the newest closed bar, which the paper dialog turns into proposals (owner approval, unchanged risk engine).
 * Nothing here places or relays an order.
 */
import type { Kline } from "./indicators";
import type { TfSeries } from "./conditions";
import { tfMs } from "./conditions-tf";
import { costsForPair, type AssetClass } from "./ledger-metrics";
import { htfFromBase } from "./rule-scan";
import { engineSeries } from "./strategy-run";
import type { ScoringProfile } from "./scoring-profile";
import type { Trade } from "./strategy";
import { entryOnLastBar, forwardProgress, mergeShadow, shadowTrades, type ForwardTest } from "./forward-test";

/** A forward test: strategy × source × timeframe × start (one running at a time per strategy, source and timeframe). */
export const forwardKey = (ft: Pick<ForwardTest, "id" | "source" | "tf" | "startedAt">) => `${ft.id}|${ft.source}|${ft.tf}|${ft.startedAt}`;

export interface ForwardRow { pair: string; klines: readonly Kline[]; assetClass: AssetClass }
export interface StrategyEntry { key: string; name: string; pair: string; side: "long" | "short"; barTime: number }

/** The strategy's series for one row: the scan's bars, then each higher timeframe (built or cached), with the engine. */
export function strategySeries(ft: ForwardTest, row: ForwardRow, htf: (tf: string, pair: string) => readonly Kline[] | undefined, profile: ScoringProfile | null): (TfSeries | undefined)[] {
  return ft.strategy.entry.tfs.map((tf, j) => {
    const ms = tfMs(tf) ?? 0;
    const k = j === 0 ? row.klines : htfFromBase(row.klines, ft.tf, tf) ?? htf(tf, row.pair);
    if (!k?.length) return undefined;
    return { k, intervalMs: ms, engine: engineSeries(k as Kline[], ms, row.assetClass, profile) };
  });
}

/** Sanitize a stored log (the trades' own fields are re-checked; anything malformed is dropped). */
export function readLog(v: unknown): Trade[] {
  const doc = v as { version?: unknown; trades?: unknown } | null;
  if (doc?.version !== 1 || !Array.isArray(doc.trades)) return [];
  return doc.trades.filter((t): t is Trade => !!t && typeof t.pair === "string" && (t.side === "long" || t.side === "short")
    && [t.entryTime, t.exitTime, t.entry, t.exit, t.net].every((x) => typeof x === "number" && Number.isFinite(x)) && typeof t.open === "boolean");
}

export function forwardHeartbeat(
  tests: readonly ForwardTest[],
  logs: Readonly<Record<string, readonly Trade[]>>,
  rows: readonly ForwardRow[],
  opts: { source: string; tf: string; now: number; htf: (tf: string, pair: string) => readonly Kline[] | undefined; profile: ScoringProfile | null },
): { logs: Record<string, Trade[]>; changed: string[]; entries: StrategyEntry[] } {
  const out: Record<string, Trade[]> = {};
  const changed: string[] = [];
  const entries: StrategyEntry[] = [];
  const byPair = new Map(rows.map((r) => [r.pair, r]));
  for (const ft of tests) {
    const key = forwardKey(ft);
    const before = [...(logs[key] ?? [])];
    out[key] = before;
    if (ft.source !== opts.source || ft.tf !== opts.tf || ft.stoppedAt !== null) continue;
    let log = before;
    const series = new Map<string, (TfSeries | undefined)[]>();
    for (const pair of ft.universe) {
      const row = byPair.get(pair);
      if (!row || row.klines.length < 2) continue;
      const s = strategySeries(ft, row, opts.htf, opts.profile);
      series.set(pair, s);
      log = mergeShadow(log, shadowTrades(ft, pair, s, costsForPair(ft.source, row.assetClass, pair), log), ft);
    }
    if (JSON.stringify(log) !== JSON.stringify(before)) { out[key] = log; changed.push(key); }
    const status = forwardProgress(ft, log, opts.now).status;
    if (!ft.paper || status === "failed" || status === "stopped") continue;
    for (const [pair, s] of series) {
      const row = byPair.get(pair)!;
      if (entryOnLastBar(ft, pair, s, costsForPair(ft.source, row.assetClass, pair), log)) {
        entries.push({ key, name: ft.name, pair, side: ft.strategy.side, barTime: row.klines[row.klines.length - 1].time });
      }
    }
  }
  return { logs: out, changed, entries };
}
