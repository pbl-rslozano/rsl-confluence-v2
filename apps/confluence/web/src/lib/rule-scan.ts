/**
 * rule-scan.ts — v2.9 (WP32, ADR-0024): the Scanner's rules around the condition engine.
 *
 * - Higher timeframes are built from the row's own closed bars when that gives at least HTF_MIN_BARS complete bars
 *   (`canResample`); otherwise they are fetched, but only for rows the base timeframe could not decide (`missingTfs`).
 * - Venues with tight request limits (Upbit on web/desktop, Coins.ph) are flagged before any fetch, with an estimate;
 *   elsewhere the scanner asks first above RULE_FETCH_BUDGET series (owner decision, 4 Dec 2026).
 * - `regimeOf` tags a timeframe as bull / bear / squeeze / range / mixed from the presets (display only).
 * Pure apart from reading the venues' pacing state; never a vote and never an order.
 */
import type { Kline } from "./indicators";
import { evaluateLast, prepare, reindexCondition, type EngineView, type EvalResult, type RuleSet, type TfSeries } from "./conditions";
import { resample, tfMs } from "./conditions-tf";
import { presetRuleSet } from "./conditions-presets";
import { upbitPacing, UPBIT_ORIGIN_WINDOW_MS } from "./upbit";
import { COINSPH_MIN_SPACING_MS } from "./coinsph";

/** A higher timeframe built locally must have at least this many complete bars (EMA 200 plus margin). */
export const HTF_MIN_BARS = 250;
/** Bars fetched for a higher-timeframe series. */
export const HTF_FETCH_BARS = 1000;
/** Higher-timeframe series fetched without asking on a venue without a tight limit. */
export const RULE_FETCH_BUDGET = 120;
/** Venues offered by "View on …" when the current one is slow for multi-timeframe rules. */
export const ALT_VENUES = ["binance", "okx", "bybit-spot", "gate"] as const;

/** True when `htf` can be built from `bars` bars of `baseTf` (whole multiple, enough complete bars). */
export function canResample(baseTf: string, htf: string, bars: number): boolean {
  const b = tfMs(baseTf), h = tfMs(htf);
  if (b === null || h === null || h <= b || h % b !== 0) return false;
  return Math.floor((bars * b) / h) >= HTF_MIN_BARS;
}

/** `htf` bars built from the base series, or null when `canResample` says it would be too short or impossible. */
export function htfFromBase(k: readonly Kline[], baseTf: string, htf: string): Kline[] | null {
  if (!canResample(baseTf, htf, k.length)) return null;
  const out = resample(k, tfMs(baseTf)!, tfMs(htf)!);
  return out.length >= HTF_MIN_BARS ? out : null;
}

/** Spacing between requests on a venue with a tight limit, or null. Upbit counts as tight until it is known to be unpaced. */
export function venuePaceMs(source: string): number | null {
  if (source === "upbit") return upbitPacing() === "normal" ? null : UPBIT_ORIGIN_WINDOW_MS;
  if (source === "coinsph") return COINSPH_MIN_SPACING_MS;
  return null;
}

/** Requests for `series` higher-timeframe series (one page each) and, on a tight venue, the time they take. */
export function fetchEstimate(source: string, series: number): { requests: number; ms: number | null; tight: boolean } {
  const pace = venuePaceMs(source);
  return { requests: series, ms: pace === null ? null : series * pace, tight: pace !== null };
}

/** What to do about `series` missing series: nothing, fetch them, or ask the owner first. */
export function ruleNeedsFetch(source: string, series: number): "none" | "fetch" | "ask" {
  if (series <= 0) return "none";
  return venuePaceMs(source) !== null || series > RULE_FETCH_BUDGET ? "ask" : "fetch";
}

export interface RuleRow {
  klines: readonly Kline[];
  /** The engine result the scan computed for the row's newest closed bar (base timeframe). */
  confluence?: EngineView | null;
}

/**
 * Evaluate a row on its newest closed base bar. `htf(j)` returns the bars of `rs.tfs[j]` (j ≥ 1) when known.
 * `engineFor(j, bars)` supplies engine results for a higher timeframe (engine-backed kinds there); the base timeframe
 * uses the row's own result.
 */
export function evaluateRow(
  rs: RuleSet,
  row: RuleRow,
  htf: (j: number) => readonly Kline[] | undefined,
  opts: { engineFor?: (j: number, k: readonly Kline[]) => ((i: number) => EngineView | null) | undefined } = {},
): EvalResult {
  const n = row.klines.length;
  const series: (TfSeries | undefined)[] = rs.tfs.map((_, j) => {
    if (j === 0) return { k: row.klines, engine: row.confluence ? (i: number) => (i === n - 1 ? row.confluence! : null) : undefined };
    const k = htf(j);
    return k ? { k, engine: opts.engineFor?.(j, k) } : undefined;
  });
  return evaluateLast(prepare(rs, series));
}

/** Higher-timeframe indices an undecided row still needs (empty when the row is decided). */
export function missingTfs(r: EvalResult): number[] {
  if (r.value !== null) return [];
  return [...new Set(r.conditions.filter((c) => c.why === "noData").flatMap((c) => c.need ?? [c.tf]).filter((j) => j > 0))].sort((a, b) => a - b);
}

export type Regime = "bull" | "bear" | "squeeze" | "range" | "mixed";

/** Regime tag of a series on its newest closed bar (display only): the first that holds of bull, bear, squeeze, range;
 * "mixed" when none does; null while one of them cannot be answered yet. */
export function regimeOf(k: readonly Kline[], tf: string): Regime | null {
  const ask = (id: "bullTrend" | "bearTrend" | "sideways") => evaluateLast(prepare(presetRuleSet(id, [tf]), [{ k }])).value;
  const squeeze = evaluateLast(prepare({ v: 1, tfs: [tf], root: { op: "all", items: [{ kind: "squeeze", params: {} }] } }, [{ k }])).value;
  const bull = ask("bullTrend"), bear = ask("bearTrend"), range = ask("sideways");
  if (bull) return "bull";
  if (bear) return "bear";
  // v2.10 (F1): no squeeze/range tag while the trend presets are still warming up — that would be a guess. An "all"
  // group can answer false before its EMA 200 is warm, so ask the EMA 200 condition itself.
  if (bull === null || bear === null) return null;
  const ema200 = evaluateLast(prepare({ v: 1, tfs: [tf], root: { op: "all", items: [{ kind: "ma", params: { type: "ema", len: 200, side: "above" } }] } }, [{ k }])).value;
  if (ema200 === null) return null;
  if (squeeze) return "squeeze";
  if (range) return "range";
  // Not every regime could be answered yet (warm-up): no tag rather than a guess.
  if (bull === null || bear === null || range === null) return null;
  return "mixed";
}

/**
 * The rule set on a new scan timeframe: the base becomes `baseTf`; higher timeframes that are no longer above it are
 * dropped with their conditions (later ones shift down). Returns the same object when nothing changes, null when no
 * condition is left.
 */
export function rebaseRules(rs: RuleSet, baseTf: string): RuleSet | null {
  if (rs.tfs[0] === baseTf) return rs;
  const baseMs = tfMs(baseTf) ?? 0;
  const keep = rs.tfs.map((tf, j) => j === 0 || (tfMs(tf) ?? 0) > baseMs);
  const newIndex = keep.map((k, j) => (k ? keep.slice(0, j + 1).filter(Boolean).length - 1 : -1));
  type Node = RuleSet["root"] | RuleSet["root"]["items"][number];
  const fix = (n: Node): Node | null => {
    if ("op" in n) {
      const items = n.items.map(fix).filter((x): x is Node => x !== null);
      return items.length ? { ...n, items } : null;
    }
    return reindexCondition(n, (j) => newIndex[j] ?? -1);
  };
  const root = fix(rs.root) as RuleSet["root"] | null;
  if (!root) return null;
  return { ...rs, tfs: [baseTf, ...rs.tfs.filter((_, j) => j > 0 && keep[j])], root };
}

/* v2.10 (WP41, M3): the condition editor's "Levels from" for a swingLevel condition on timeframe index `tf`. */
/** Timeframe indices "Levels from" may name: the condition's own timeframe and those above it (never below). */
export function levelsChoices(tfCount: number, tf: number): number[] {
  return Array.from({ length: Math.max(0, tfCount - tf) }, (_, x) => tf + x);
}
/** The levels timeframe in effect: the condition's own unless a higher one was chosen. */
export function effectiveLevels(chosen: number | undefined, tf: number): number {
  return chosen === undefined || !Number.isInteger(chosen) || chosen < tf ? tf : chosen;
}
/** The params as saved: `levels` is left out when it is the condition's own timeframe (the default), so the same logic has one fingerprint. */
export function swingLevelParams<P extends Record<string, unknown>>(params: P & { levels?: number }, tf: number): Omit<P, "levels"> & { levels?: number } {
  const { levels, ...rest } = params;
  const l = effectiveLevels(levels, tf);
  return l === tf ? rest : { ...rest, levels: l };
}
