/**
 * forward-test.ts — v2.9 (WP35, ADR-0024): forward tests of Strategy Lab strategies. A forward test is a
 * pre-registration — decision date (≥ PREREG_MIN_DAYS after the start) and pass rule fixed when it starts — plus a
 * shadow log: every trade the strategy would have taken on bars that closed AFTER the start is logged automatically
 * (no approval, no order), with the backtest's own rules. Because the backtest is prefix-stable, re-running it on each
 * scan's closed bars and keeping trades whose entry is after the start gives the same log however often it runs.
 * Never a vote; nothing here places or relays an order. "Paper it" only proposes through the paper broker (owner approval).
 */
import type { Kline } from "./indicators";
import type { TfSeries } from "./conditions";
import { backtestAsset, strategyId, validateStrategy, type Strategy, type Trade } from "./strategy";
import { PREREG_MIN_DAYS } from "./signal-ledger";
import type { CostModel } from "./ledger-metrics";

export const FT_MIN_TRADES = 30;
const DAY = 86_400_000;

export interface PassRule {
  /** The mean net return per closed trade after costs must be above this (fraction), with at least `minTrades`. */
  minAvgNet: number;
  minTrades: number;
}

export interface ForwardTest {
  v: 1;
  /** strategyId at the start (engine id included). */
  id: string;
  name: string;
  strategy: Strategy;
  source: string;
  tf: string;
  /** Pairs fixed at the start. */
  universe: string[];
  startedAt: number;
  decisionDate: number;
  minDays: number;
  rule: PassRule;
  stoppedAt: number | null;
  /** "Paper it": propose paper trades on new entry signals (owner approval, unchanged risk engine). */
  paper: boolean;
  /** "Alert me" before the test passed, recorded with its time (null = not overridden). */
  alertOverrideAt: number | null;
}

export type ForwardStatus = "running" | "passed" | "failed" | "stopped";

export function startForwardTest(strategy: Strategy, opts: { name: string; source: string; tf: string; universe: string[]; now: number; minDays?: number; engineId?: string }): ForwardTest {
  if (!validateStrategy(strategy).ok) throw new Error("invalid strategy");
  const minDays = Math.max(PREREG_MIN_DAYS, Math.round(opts.minDays ?? PREREG_MIN_DAYS));
  return {
    v: 1, id: strategyId(strategy, opts.engineId), name: opts.name, strategy, source: opts.source, tf: opts.tf, universe: [...opts.universe],
    startedAt: opts.now, decisionDate: opts.now + minDays * DAY, minDays, rule: { minAvgNet: 0, minTrades: FT_MIN_TRADES },
    stoppedAt: null, paper: false, alertOverrideAt: null,
  };
}

/** A stored forward test, or null when anything is off (fixed fields cannot be edited into an easier test). */
export function sanitizeForwardTest(x: unknown): ForwardTest | null {
  const f = x as Partial<ForwardTest> | null;
  if (!f || f.v !== 1 || typeof f.id !== "string" || !/^[0-9a-f]{16}$/.test(f.id) || typeof f.name !== "string") return null;
  if (!validateStrategy(f.strategy).ok || typeof f.source !== "string" || typeof f.tf !== "string" || !Array.isArray(f.universe) || !f.universe.every((p) => typeof p === "string")) return null;
  if (typeof f.startedAt !== "number" || typeof f.minDays !== "number" || f.minDays < PREREG_MIN_DAYS || f.decisionDate !== f.startedAt + f.minDays * DAY) return null;
  if (!f.rule || typeof f.rule.minAvgNet !== "number" || typeof f.rule.minTrades !== "number" || f.rule.minTrades < FT_MIN_TRADES || f.rule.minAvgNet < 0) return null;
  return {
    v: 1, id: f.id, name: f.name.slice(0, 60), strategy: f.strategy!, source: f.source, tf: f.tf, universe: f.universe.slice(0, 50), startedAt: f.startedAt,
    decisionDate: f.decisionDate, minDays: f.minDays, rule: { minAvgNet: f.rule.minAvgNet, minTrades: f.rule.minTrades },
    stoppedAt: typeof f.stoppedAt === "number" ? f.stoppedAt : null, paper: f.paper === true, alertOverrideAt: typeof f.alertOverrideAt === "number" ? f.alertOverrideAt : null,
  };
}

/**
 * Shadow trades of one pair: the strategy replayed on these closed bars from a flat start, keeping trades whose signal
 * bar closed at or after the start and before the decision date (the fill is the next bar's open, so entryTime is the
 * signal bar's close). The replay starts after the pair's last closed logged trade (flat between trades, so this is
 * exact and only new bars are evaluated); a trade still open whose entry has left the bars is kept as logged.
 */
export function shadowTrades(ft: ForwardTest, pair: string, series: readonly (TfSeries | undefined)[], costs: CostModel, log: readonly Trade[] = []): Trade[] {
  const k = series[0]?.k ?? [];
  if (k.length < 2) return [];
  const mine = log.filter((t) => t.pair === pair);
  if (mine.some((t) => t.open && t.entryTime < k[0].time)) return [];
  const lastExit = mine.reduce((m, t) => (t.open ? m : Math.max(m, t.exitTime)), -Infinity);
  const fromTime = Math.max(ft.startedAt, lastExit + 1);
  return backtestAsset(ft.strategy, pair, series, costs, { fromTime }).filter((t) => t.entryTime < ft.decisionDate);
}

/**
 * Merge new shadow trades into the log: a trade is keyed by pair and entry time; a closed trade is final, an open one
 * ("end") is replaced by its newer version. A stopped test's log is frozen.
 */
export function mergeShadow(log: readonly Trade[], fresh: readonly Trade[], ft: ForwardTest): Trade[] {
  if (ft.stoppedAt !== null) return [...log];
  const key = (t: Trade) => `${t.pair}|${t.entryTime}`;
  const out = new Map(log.map((t) => [key(t), t]));
  for (const t of fresh) {
    if (t.entryTime < ft.startedAt || t.entryTime >= ft.decisionDate) continue;
    const prev = out.get(key(t));
    if (!prev || prev.open) out.set(key(t), t);
  }
  return [...out.values()].sort((a, b) => a.entryTime - b.entryTime || a.pair.localeCompare(b.pair));
}

export interface ForwardProgress {
  status: ForwardStatus;
  day: number;
  days: number;
  closed: number;
  open: number;
  avgNet: number | null;
  /** Whether the pass rule holds on the closed trades so far (shown before the decision date as "on track"). */
  onTrack: boolean;
  alertsAllowed: boolean;
}

export function forwardProgress(ft: ForwardTest, log: readonly Trade[], now: number): ForwardProgress {
  // Only trades closed before the decision date count, so the verdict cannot change after that date.
  const closed = log.filter((t) => !t.open && t.exitTime < ft.decisionDate);
  const avgNet = closed.length ? closed.reduce((a, t) => a + t.net, 0) / closed.length : null;
  const onTrack = closed.length >= ft.rule.minTrades && avgNet !== null && avgNet > ft.rule.minAvgNet;
  const decided = now >= ft.decisionDate;
  const status: ForwardStatus = ft.stoppedAt !== null ? "stopped" : !decided ? "running" : onTrack ? "passed" : "failed";
  return {
    status,
    day: Math.max(1, Math.min(ft.minDays, Math.floor((Math.min(now, ft.decisionDate) - ft.startedAt) / DAY) + 1)),
    days: ft.minDays,
    closed: closed.length,
    open: log.filter((t) => t.open).length,
    avgNet,
    onTrack,
    alertsAllowed: status === "passed" || ft.alertOverrideAt !== null,
  };
}

/**
 * Whether the strategy enters on the bar after the newest closed bar (for "Paper it" proposals): no shadow position is
 * open on the pair and the entry rules hold on the newest closed bar (only that bar is evaluated).
 */
export function entryOnLastBar(ft: ForwardTest, pair: string, series: readonly (TfSeries | undefined)[], costs: CostModel, log: readonly Trade[] = []): boolean {
  const k: readonly Kline[] = series[0]?.k ?? [];
  if (k.length < 2 || log.some((t) => t.pair === pair && t.open)) return false;
  // The backtest fills at the next bar's open; a synthetic next bar at the newest close lets it show that entry.
  const last = k[k.length - 1];
  const ms = series[0]?.intervalMs ?? last.time - k[k.length - 2].time;
  const probe = [...k, { ...last, time: last.time + ms, open: last.close, high: last.close, low: last.close, volume: 0 }];
  const s = [{ ...series[0]!, k: probe }, ...series.slice(1)];
  return backtestAsset(ft.strategy, pair, s, costs, { fromTime: probe[probe.length - 1].time }).length > 0;
}
