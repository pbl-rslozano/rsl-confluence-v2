/**
 * conditions-presets.ts — v2.9 (WP31, ADR-0024): named rule sets for common regimes and setups (the Scanner's preset
 * menu, the chart read's regime badge and Strategy Lab templates). Each is an ordinary rule set on the base timeframe;
 * the user can edit it and add higher timeframes. Display and filtering only — never a vote.
 */
import type { Condition, Group, RuleSet } from "./conditions";

export type PresetId = "bullTrend" | "bearTrend" | "sideways" | "squeezeBreakout" | "trendPullback";
export interface Preset { id: PresetId; root: Group }

const c = (kind: Condition["kind"], params: Condition["params"], extra: Partial<Condition> = {}): Condition => ({ kind, params, ...extra });
const all = (...items: (Condition | Group)[]): Group => ({ op: "all", items });

export const PRESETS: readonly Preset[] = [
  // Trend: price above the 200 EMA, EMAs stacked, SuperTrend with it, ADX says a trend is present.
  { id: "bullTrend", root: all(c("ma", { type: "ema", len: 200, side: "above" }), c("maStack", { dir: "up" }), c("supertrend", { dir: "up" }), c("adx", { op: "gte", x: 20 })) },
  { id: "bearTrend", root: all(c("ma", { type: "ema", len: 200, side: "below" }), c("maStack", { dir: "down" }), c("supertrend", { dir: "down" }), c("adx", { op: "gte", x: 20 })) },
  // Range: low efficiency (the engine's own regime gate, ER ≤ 0.30) and a weak ADX.
  { id: "sideways", root: all(c("efficiency", { op: "lte", x: 0.3 }), c("adx", { op: "lte", x: 20 })) },
  // A squeeze in the last 10 bars that has just released, on above-average volume, with momentum up.
  { id: "squeezeBreakout", root: all(c("squeeze", {}, { within: 10 }), c("squeeze", {}, { not: true }), c("relVolume", { x: 1.5 }), c("macd", { side: "above" })) },
  // Uptrend pulling back into the 38.2–61.8 % zone of the current Fibonacci grid.
  { id: "trendPullback", root: all(c("ma", { type: "ema", len: 200, side: "above" }), c("supertrend", { dir: "up" }), c("fib", { lo: 0.382, hi: 0.618 })) },
];

/** A preset as a rule set on the given timeframes (its conditions use the first, the base). */
export function presetRuleSet(id: PresetId, tfs: string[]): RuleSet {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset ${id}`);
  return { v: 1, name: id, tfs: [...tfs], root: structuredClone(p.root) };
}

/*
 * v2.10 (WP40, audit L-5): a multi-timeframe preset — a preset on the scan timeframe plus conditions on a higher one
 * (`tf: 1`). Kept apart from PRESETS (the single-timeframe menu) because it needs two timeframes: [scan, higher].
 */
export type MtfPresetId = "mtfBullTrend";
export interface MtfPreset { id: MtfPresetId; root: Group }

export const MTF_PRESETS: readonly MtfPreset[] = [
  // Bullish trend on the scan timeframe, and the higher timeframe above its 200 EMA with SuperTrend up.
  { id: "mtfBullTrend", root: all(...PRESETS.find((p) => p.id === "bullTrend")!.root.items, c("ma", { type: "ema", len: 200, side: "above" }, { tf: 1 }), c("supertrend", { dir: "up" }, { tf: 1 })) },
];

/** A multi-timeframe preset as a rule set on [scan timeframe, higher timeframe, …] (at least two). */
export function mtfPresetRuleSet(id: MtfPresetId, tfs: string[]): RuleSet {
  const p = MTF_PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset ${id}`);
  if (tfs.length < 2) throw new Error(`preset ${id} needs a higher timeframe`);
  return { v: 1, name: id, tfs: [...tfs], root: structuredClone(p.root) };
}
