/**
 * strategy.ts — v2.9 (WP34, ADR-0024): Strategy Lab. A strategy is an entry rule set, optional exit rules on the same
 * timeframes, a stop in ATR multiples, an optional target in R, an optional time stop, risk per trade and a cap on open
 * positions. The backtest is paper arithmetic on closed bars:
 *   - the entry rule is read at a bar's close; the trade fills at the NEXT bar's open (never on the signal bar);
 *   - the stop is k × ATR(14) of the signal bar away; within a bar a gap through the stop or target fills at the open;
 *     when one bar touches both, the stop counts first;
 *   - exit rules and the time stop are read at a bar's close and fill at the next bar's open;
 *   - one position per asset; costs and funding as the ledger (2 × (fee + slippage), funding by direction);
 *   - the portfolio sizes each trade to risk `riskPct` of equity at entry and skips entries beyond `maxOpen`.
 * Results are past results, not a forecast. Never a vote; nothing here can place or relay an order.
 */
import { atr, type Kline } from "./indicators";
import { canonicalRuleSet, matchAt, prepare, validateRuleSet, type EngineView, type Group, type RuleSet, type TfSeries } from "./conditions";
import { engineConfigId, hash64, stableStringify } from "./engine-config";
import { sharpeStats, type CostModel, type SharpeStats } from "./ledger-metrics";

export const STOP_ATR_PERIOD = 14;
export const WF_PERIODS = 5;

export interface Strategy {
  v: 1;
  /** Display name only; not part of the id. */
  name?: string;
  side: "long" | "short";
  entry: RuleSet;
  /** Exit rules on the entry's timeframes (null = stop, target and time stop only). */
  exit: Group | null;
  /** Stop distance in ATR(14) of the signal bar (0.5–10). */
  stopAtr: number;
  /** Target in R (multiples of the stop distance, 0.5–20), or null. */
  takeProfitR: number | null;
  /** Time stop: exit after this many bars held (1–500), or null. */
  maxBars: number | null;
  /** Equity risked per trade, % (0.1–5). */
  riskPct: number;
  /** Most positions open at once across the universe (1–20). */
  maxOpen: number;
}

export function defaultStrategy(tfs: string[]): Strategy {
  return { v: 1, side: "long", entry: { v: 1, tfs: [...tfs], root: { op: "all", items: [] } }, exit: null, stopAtr: 2, takeProfitR: null, maxBars: null, riskPct: 0.5, maxOpen: 3 };
}

const inRange = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;

export function validateStrategy(input: unknown): { ok: boolean; errors: string[] } {
  const s = input as Partial<Strategy> | null;
  if (!s || typeof s !== "object") return { ok: false, errors: ["not an object"] };
  const errors: string[] = [];
  if (s.v !== 1) errors.push("v must be 1");
  if (s.side !== "long" && s.side !== "short") errors.push("side must be long or short");
  if (!inRange(s.stopAtr, 0.5, 10)) errors.push("stopAtr must be 0.5–10");
  if (s.takeProfitR !== null && !inRange(s.takeProfitR, 0.5, 20)) errors.push("takeProfitR must be 0.5–20 or none");
  if (s.maxBars !== null && !(inRange(s.maxBars, 1, 500) && Number.isInteger(s.maxBars))) errors.push("maxBars must be a whole number 1–500 or none");
  if (!inRange(s.riskPct, 0.1, 5)) errors.push("riskPct must be 0.1–5");
  if (!(inRange(s.maxOpen, 1, 20) && Number.isInteger(s.maxOpen))) errors.push("maxOpen must be a whole number 1–20");
  const entry = validateRuleSet(s.entry);
  errors.push(...entry.errors.map((e) => `entry: ${e}`));
  if (s.exit !== null && s.exit !== undefined) {
    const exit = validateRuleSet({ v: 1, tfs: s.entry?.tfs ?? [], root: s.exit });
    errors.push(...exit.errors.map((e) => `exit: ${e}`));
  } else if (s.exit === undefined) errors.push("exit must be a group or null");
  return { ok: errors.length === 0, errors };
}

/** 16-hex id of the strategy's logic under one engine build (name excluded). */
export function strategyId(s: Strategy, engineId: string = engineConfigId()): string {
  const exit = s.exit ? canonicalRuleSet({ v: 1, tfs: s.entry.tfs, root: s.exit }).root : null;
  return hash64(stableStringify({
    strategy: { v: 1, side: s.side, entry: canonicalRuleSet(s.entry), exit, stopAtr: s.stopAtr, takeProfitR: s.takeProfitR, maxBars: s.maxBars, riskPct: s.riskPct, maxOpen: s.maxOpen },
    engine: engineId,
  }));
}

export interface Trade {
  pair: string;
  side: "long" | "short";
  entryIdx: number;
  exitIdx: number;
  entryTime: number;
  exitTime: number;
  entry: number;
  exit: number;
  stop: number;
  target: number | null;
  reason: "stop" | "target" | "exit" | "time" | "end";
  /** Direction-adjusted return before and after costs (fractions). */
  gross: number;
  net: number;
  /** Net result in R (net / riskFrac) and the stop distance as a fraction of the entry. */
  r: number;
  riskFrac: number;
  /** True when the data ended with the trade still open (closed at the last close). */
  open: boolean;
}

/**
 * Trades of one asset. `series[j]` are the closed bars of `s.entry.tfs[j]`; `engine` supplies engine-backed kinds.
 * `fromTime` (WP35 forward tests): no entry fills before it and no position exists before it (a flat start); entry
 * rules are not evaluated before then.
 */
export function backtestAsset(s: Strategy, pair: string, series: readonly (TfSeries | undefined)[], costs: CostModel, opts: { fromTime?: number } = {}): Trade[] {
  const k = series[0]?.k ?? [];
  const n = k.length;
  if (n < 2) return [];
  const entryP = prepare(s.entry, series);
  const exitP = s.exit ? prepare({ v: 1, tfs: s.entry.tfs, root: s.exit }, series) : null;
  const a = atr(k as Kline[], STOP_ATR_PERIOD);
  const dir = s.side === "long" ? 1 : -1;
  const ms = series[0]?.intervalMs ?? (n > 1 ? k[1].time - k[0].time : 0);
  const from = opts.fromTime ?? -Infinity;
  const trades: Trade[] = [];
  type Pos = { f: number; entry: number; stop: number; target: number | null; d: number; exitAt: number | null; exitReason: Trade["reason"] | null };
  let pos: Pos | null = null;
  const close = (p: Pos, idx: number, price: number, reason: Trade["reason"], open = false) => {
    const entryTime = k[p.f].time, exitTime = reason === "end" ? k[idx].time + ms : k[idx].time;
    const gross = dir === 1 ? price / p.entry - 1 : (p.entry - price) / p.entry;
    const hours = Math.max(0, exitTime - entryTime) / 3_600_000;
    const fundingLong = (costs.fundingBpsPer8h / 1e4) * (hours / 8);
    const net = gross - (2 * (costs.feeBps + costs.slipBps)) / 1e4 - dir * fundingLong;
    const riskFrac = p.d / p.entry;
    trades.push({ pair, side: s.side, entryIdx: p.f, exitIdx: idx, entryTime, exitTime, entry: p.entry, exit: price, stop: p.stop, target: p.target, reason, gross, net, r: net / riskFrac, riskFrac, open });
  };
  for (let i = 0; i < n; i++) {
    const b = k[i];
    if (pos && pos.exitAt === i) { close(pos, i, b.open, pos.exitReason!); pos = null; }
    if (pos && i >= pos.f) {
      // Intrabar: the stop first, then the target; a gap through either fills at the open.
      const hitStop = dir === 1 ? b.low <= pos.stop : b.high >= pos.stop;
      const hitTarget = pos.target !== null && (dir === 1 ? b.high >= pos.target : b.low <= pos.target);
      if (hitStop) {
        const gap = dir === 1 ? b.open <= pos.stop : b.open >= pos.stop;
        close(pos, i, gap ? b.open : pos.stop, "stop"); pos = null;
      } else if (hitTarget) {
        const gap = dir === 1 ? b.open >= pos.target! : b.open <= pos.target!;
        close(pos, i, gap ? b.open : pos.target!, "target"); pos = null;
      }
    }
    if (pos && pos.exitAt === null && i + 1 < n) {
      if (s.maxBars !== null && i - pos.f + 1 >= s.maxBars) { pos.exitAt = i + 1; pos.exitReason = "time"; }
      else if (exitP && matchAt(exitP, i) === true) { pos.exitAt = i + 1; pos.exitReason = "exit"; }
    }
    if (!pos && i + 1 < n && k[i + 1].time >= from && Number.isFinite(a[i]) && a[i] > 0 && matchAt(entryP, i) === true) {
      const e = k[i + 1].open, d = s.stopAtr * a[i];
      if (e > 0 && d > 0) {
        pos = { f: i + 1, entry: e, d, stop: e - dir * d, target: s.takeProfitR !== null ? e + dir * s.takeProfitR * d : null, exitAt: null, exitReason: null };
        if (dir === 1 && pos.stop <= 0) pos = null; // a stop at or below zero is not a stop
      }
    }
  }
  if (pos) close(pos, n - 1, k[n - 1].close, "end", true);
  return trades;
}

export interface Portfolio {
  taken: Trade[];
  skipped: number;
  /** Return on equity of each taken trade (riskPct % × R, sized on equity at entry), in exit order. */
  returns: number[];
  equity: { t: number; v: number }[];
}

/** Trades of all assets through the portfolio: maxOpen cap at entry, riskPct of equity at entry, equity at each exit. */
export function simulatePortfolio(trades: readonly Trade[], opts: { riskPct: number; maxOpen: number }): Portfolio {
  const byEntry = [...trades].sort((x, y) => x.entryTime - y.entryTime || x.pair.localeCompare(y.pair));
  type Ev = { t: number; kind: 0 | 1 | 2; trade: Trade }; // Prior exits, simultaneous entries, then exits of newly entered trades.
  const events: Ev[] = byEntry.flatMap((trade) => [{ t: trade.entryTime, kind: 1 as const, trade }, { t: trade.exitTime, kind: trade.exitTime === trade.entryTime ? 2 as const : 0 as const, trade }]);
  events.sort((x, y) => x.t - y.t || x.kind - y.kind);
  const open = new Map<Trade, number>(); // trade → equity at entry
  const taken: Trade[] = [];
  const returns: number[] = [];
  let skipped = 0, equity = 1;
  const curve = [{ t: byEntry[0]?.entryTime ?? 0, v: 1 }];
  for (const ev of events) {
    if (ev.kind === 1) {
      if (open.size >= opts.maxOpen) { skipped++; continue; }
      open.set(ev.trade, equity);
      taken.push(ev.trade);
    } else if (open.has(ev.trade)) {
      const atEntry = open.get(ev.trade)!;
      open.delete(ev.trade);
      const ret = (opts.riskPct / 100) * ev.trade.r;
      returns.push(ret);
      equity = Math.max(0, equity + atEntry * ret);
      curve.push({ t: ev.t, v: equity });
    }
  }
  return { taken, skipped, returns, equity: curve };
}

export interface Summary {
  trades: number;
  winRate: number;
  /** Mean net return per trade after costs (fraction of the position). */
  avgNet: number;
  totalReturn: number;
  maxDrawdown: number;
  sharpe: SharpeStats;
  trials: number;
}

export function summarize(p: Portfolio, trials: number): Summary {
  const nets = p.taken.map((t) => t.net);
  let peak = -Infinity, mdd = 0;
  for (const e of p.equity) { peak = Math.max(peak, e.v); if (peak > 0) mdd = Math.min(mdd, e.v / peak - 1); }
  return {
    trades: p.taken.length,
    winRate: nets.length ? nets.filter((x) => x > 0).length / nets.length : NaN,
    avgNet: nets.length ? nets.reduce((a, b) => a + b, 0) / nets.length : NaN,
    totalReturn: (p.equity.at(-1)?.v ?? 1) - 1,
    maxDrawdown: mdd,
    sharpe: sharpeStats(p.returns, Math.max(1, trials)),
    trials: Math.max(1, trials),
  };
}

/** Returns summed per period over WF_PERIODS equal consecutive periods of [t0, t1] (by exit time); positive periods. */
export function walkForward(p: Portfolio, t0: number, t1: number): { periods: number[]; positive: number } {
  const periods = new Array<number>(WF_PERIODS).fill(0);
  const span = Math.max(1, t1 - t0);
  // Returns are in exit order, as the curve's points after its start.
  p.equity.slice(1).forEach((e, i) => {
    const j = Math.min(WF_PERIODS - 1, Math.max(0, Math.floor(((e.t - t0) / span) * WF_PERIODS)));
    periods[j] += p.returns[i];
  });
  return { periods, positive: periods.filter((x) => x > 0).length };
}

/** Equal-weight buy and hold over each asset's bars (first open to last close). */
export function buyAndHold(assets: readonly { pair: string; k: readonly Kline[] }[]): number {
  const r = assets.filter((x) => x.k.length > 1 && x.k[0].open > 0).map((x) => x.k.at(-1)!.close / x.k[0].open - 1);
  return r.length ? r.reduce((a, b) => a + b, 0) / r.length : NaN;
}

export interface BacktestAsset {
  pair: string;
  series: (TfSeries | undefined)[];
  costs: CostModel;
  assetClass?: string;
}

export interface BacktestResult {
  id: string;
  trades: Trade[];
  summary: Summary;
  skipped: number;
  walkForward: { periods: number[]; positive: number };
  buyHold: number;
  equity: { t: number; v: number }[];
  /** Base bars used per asset and the time span. */
  bars: number;
  from: number;
  to: number;
}

export function runBacktest(s: Strategy, assets: readonly BacktestAsset[], opts: { trials: number; engineFor?: (asset: BacktestAsset, j: number) => ((i: number) => EngineView | null) | undefined }): BacktestResult {
  const trades = assets.flatMap((asset) => {
    const series = asset.series.map((x, j) => (x && opts.engineFor ? { ...x, engine: x.engine ?? opts.engineFor(asset, j) } : x));
    return backtestAsset(s, asset.pair, series, asset.costs);
  });
  const p = simulatePortfolio(trades, s);
  const bases = assets.map((x) => x.series[0]?.k ?? []).filter((k) => k.length);
  const from = Math.min(...bases.map((k) => k[0].time)), to = Math.max(...bases.map((k) => k.at(-1)!.time));
  return {
    id: strategyId(s),
    trades: p.taken,
    summary: summarize(p, opts.trials),
    skipped: p.skipped,
    walkForward: walkForward(p, Number.isFinite(from) ? from : 0, Number.isFinite(to) ? to : 0),
    buyHold: buyAndHold(assets.map((x) => ({ pair: x.pair, k: x.series[0]?.k ?? [] }))),
    equity: p.equity,
    bars: bases.reduce((m, k) => Math.max(m, k.length), 0),
    from: Number.isFinite(from) ? from : 0,
    to: Number.isFinite(to) ? to : 0,
  };
}
