/**
 * conditions.ts — v2.9 (WP31, ADR-0024): the condition engine behind the Scanner filter bar, the chart read, the
 * Strategy Lab and rule alerts.
 *
 * A rule set is JSON: up to 4 timeframes (base first; 3 before v2.10, ADR-0028) and a tree of all/any groups whose leaves are conditions from a
 * fixed catalogue. It is evaluated on CLOSED bars only: the answer at base bar i uses base bars 0..i and, on a higher
 * timeframe, only bars that closed at or before base bar i's close (conditions-tf `alignIndex`). Each answer is
 * three-valued — true, false, or unavailable (null) with a reason — so missing data never reads as "no".
 *
 * Never a vote: nothing here feeds the 18 votes, the score, the Master Signal, the ledger's engine fields or the engine
 * id. The engine-backed kinds (signal, score, vote) read an engine result the CALLER supplies per bar; this module never
 * runs the engine. Pure; no network.
 */
import {
  atr, ema, macdHistogram, rollingStdDev, sma, ER_PERIOD, VOTING_SLOT_IDS,
  type ConfluenceResult, type IndicatorResult, type Kline,
} from "./indicators";
import { engineConfigId, hash64, stableStringify } from "./engine-config";
import { supertrendSeries, type SupertrendSeries } from "./supertrend";
import { darvasBoxes, darvasLookback } from "./darvas";
import { fibGrids, fibPrice, type FibGrid } from "./fibonacci";
import { elliottCounts } from "./elliott";
import { confirmedSwings, type SwingSize } from "./swings";
import { alignIndex, tfMs } from "./conditions-tf";

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Types and limits
 * ------------------------------------------------------------------------------------------------------------------ */

export const CONDITION_KINDS = [
  "signal", "score", "vote", "ma", "maStack", "supertrend", "darvas", "fib", "elliott",
  "efficiency", "adx", "rsi", "macd", "squeeze", "relVolume", "change",
  // v2.10 (D2, ADR-0028): reclaim (up) / rejection (down) of the newest confirmed swing level.
  "swingLevel",
] as const;
export type CondKind = (typeof CONDITION_KINDS)[number];

/** v2.10 (D3, ADR-0028): 4 (was 3), so a whole multi-timeframe ladder can be one rule set. */
export const MAX_TFS = 4;
export const MAX_DEPTH = 3;
export const MAX_CONDITIONS = 24;
export const MAX_WITHIN = 50;

export interface Condition {
  kind: CondKind;
  /** Index into RuleSet.tfs (0 = base timeframe, the default). */
  tf?: number;
  params: Record<string, string | number>;
  not?: boolean;
  /** True when the condition held on any of the last N closed bars of its own timeframe (default 1 = this bar). */
  within?: number;
}
export interface Group { op: "all" | "any"; items: (Condition | Group)[] }
export interface RuleSet {
  v: 1;
  /** Display name only; not part of the fingerprint. */
  name?: string;
  /** 1–4 timeframes, strictly ascending, base first. */
  tfs: string[];
  root: Group;
}

/** true / false, or null when it cannot be answered (see `Why`). */
export type Tri = boolean | null;
export type Why = "warmup" | "noData" | "stale" | "noEngine" | "suppressed" | "invalid";

/** The part of an engine result the engine-backed kinds read. */
export type EngineView = Pick<ConfluenceResult, "master" | "strength" | "score" | "suppressed"> & {
  indicators: readonly Pick<IndicatorResult, "state" | "valid" | "informational">[];
};
/** One timeframe's closed bars. `engine(i)` returns the engine result for bar i (the caller computes and caches it). */
export interface TfSeries {
  k: readonly Kline[];
  intervalMs?: number;
  engine?: (i: number) => EngineView | null;
}
export interface CondResult {
  /** Position in the tree: item indices from the root, joined by "." (e.g. "1.0"). */
  path: string;
  kind: CondKind;
  tf: number;
  value: Tri;
  why?: Why;
  /** The measured value on the evaluated bar when the kind has one (RSI, ADX, score, % change …). */
  val?: number;
  /**
   * v2.10: the timeframe indices whose data is missing when that is not just `tf` (swingLevel's levels timeframe, and
   * both it and `tf` when neither is loaded, so one fetch round asks for both).
   */
  need?: number[];
}
export interface EvalResult { value: Tri; conditions: CondResult[] }

const isGroup = (n: Condition | Group): n is Group => (n as Group).op !== undefined;
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Catalogue: parameters of each kind
 * ------------------------------------------------------------------------------------------------------------------ */

type Spec = { t: "enum"; v: readonly (string | number)[]; opt?: true } | { t: "num"; min: number; max: number; int?: true; opt?: true };
const OP: Spec = { t: "enum", v: ["gte", "lte"] };
const DIR: Spec = { t: "enum", v: ["up", "down"] };
const VOTING_IDS = VOTING_SLOT_IDS.filter((x): x is NonNullable<typeof x> => x !== null);

const SPECS: Record<CondKind, Record<string, Spec>> = {
  signal: { min: { t: "num", min: -2, max: 2, int: true, opt: true }, max: { t: "num", min: -2, max: 2, int: true, opt: true } },
  score: { op: OP, x: { t: "num", min: -100, max: 100 } },
  vote: { id: { t: "enum", v: VOTING_IDS }, state: { t: "enum", v: ["BULLISH", "BEARISH", "NEUTRAL"] } },
  ma: { type: { t: "enum", v: ["ema", "sma"] }, len: { t: "enum", v: [20, 50, 100, 200] }, side: { t: "enum", v: ["above", "below"] } },
  maStack: { dir: DIR },
  supertrend: { dir: DIR, event: { t: "enum", v: ["flip"], opt: true } },
  darvas: { state: { t: "enum", v: ["active", "breakUp", "breakDown"] } },
  fib: { lo: { t: "num", min: 0, max: 1 }, hi: { t: "num", min: 0, max: 1 } },
  elliott: { dir: DIR, size: { t: "enum", v: ["small", "medium", "large"], opt: true } },
  efficiency: { op: OP, x: { t: "num", min: 0, max: 1 } },
  adx: { op: OP, x: { t: "num", min: 0, max: 100 } },
  rsi: { lo: { t: "num", min: 0, max: 100 }, hi: { t: "num", min: 0, max: 100 } },
  macd: { side: { t: "enum", v: ["above", "below"] } },
  squeeze: {},
  relVolume: { x: { t: "num", min: 0, max: 100 } },
  change: { bars: { t: "num", min: 1, max: 500, int: true }, op: OP, x: { t: "num", min: -100, max: 1000 } },
  // dir up: a candle trades below the newest confirmed swing LOW and closes back above it (reclaim); dir down: above
  // the newest confirmed swing HIGH and closes back below it (rejection). `levels` = index into tfs of the timeframe
  // whose swings give the level (default: the condition's own; never below it).
  swingLevel: { dir: DIR, size: { t: "enum", v: ["small", "medium", "large"], opt: true }, levels: { t: "num", min: 0, max: MAX_TFS - 1, int: true, opt: true } },
};

function checkParams(kind: CondKind, params: Record<string, unknown>, at: string, errors: string[]): void {
  const spec = SPECS[kind];
  // v2.10 (WP39 review I-1): own keys only — `in` also found "__proto__", "constructor", "toString" … on the prototype.
  for (const key of Object.keys(params)) if (!Object.prototype.hasOwnProperty.call(spec, key)) errors.push(`${at}: ${kind}: unknown param ${key}`);
  for (const [key, s] of Object.entries(spec)) {
    const v = params[key];
    if (v === undefined) { if (!s.opt) errors.push(`${at}: ${kind}: ${key} is required`); continue; }
    if (s.t === "enum") { if (!s.v.includes(v as string | number)) errors.push(`${at}: ${kind}: ${key} must be one of ${s.v.join(", ")}`); }
    else if (!fin(v) || v < s.min || v > s.max || (s.int && !Number.isInteger(v))) errors.push(`${at}: ${kind}: ${key} must be a ${s.int ? "whole " : ""}number ${s.min}..${s.max}`);
  }
  const p = params as Record<string, number>;
  if (kind === "signal") {
    if (p.min === undefined && p.max === undefined) errors.push(`${at}: signal needs min or max`);
    else if (fin(p.min) && fin(p.max) && p.min > p.max) errors.push(`${at}: signal min is above max`);
  }
  if ((kind === "rsi" || kind === "fib") && fin(p.lo) && fin(p.hi) && !(p.lo < p.hi)) errors.push(`${at}: ${kind} lo must be below hi`);
}

/** v2.10 (WP39): the parameter names a kind accepts (empty for an unknown kind), for rebuilding imported conditions. */
export function paramKeys(kind: string): string[] {
  return Object.prototype.hasOwnProperty.call(SPECS, kind) ? Object.keys(SPECS[kind as CondKind]) : [];
}

/** Structural and parameter check. A rule set must pass before it is saved, scanned, tested or alerted on. */
export function validateRuleSet(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const rs = input as Partial<RuleSet> | null;
  if (!rs || typeof rs !== "object") return { ok: false, errors: ["not an object"] };
  if (rs.v !== 1) errors.push("v must be 1");
  const tfs = Array.isArray(rs.tfs) ? rs.tfs : [];
  if (tfs.length < 1 || tfs.length > MAX_TFS) errors.push(`tfs: 1 to ${MAX_TFS} timeframes`);
  let prevMs = 0;
  for (const tf of tfs) {
    const ms = typeof tf === "string" ? tfMs(tf) : null;
    if (ms === null) { errors.push(`tfs: unknown timeframe ${String(tf)}`); continue; }
    if (ms <= prevMs) errors.push("tfs must ascend (base first)");
    prevMs = ms;
  }
  let count = 0;
  const walk = (node: unknown, at: string, depth: number): void => {
    if (!node || typeof node !== "object") { errors.push(`${at}: not a group or condition`); return; }
    const n = node as Condition & Group;
    if (n.op !== undefined) {
      if (depth > MAX_DEPTH) { errors.push(`${at}: nesting depth above ${MAX_DEPTH}`); return; }
      if (n.op !== "all" && n.op !== "any") errors.push(`${at}: op must be all or any`);
      if (!Array.isArray(n.items) || n.items.length === 0) { errors.push(`${at}: empty group`); return; }
      n.items.forEach((item, i) => walk(item, `${at}.${i}`, depth + 1));
      return;
    }
    count++;
    if (!(CONDITION_KINDS as readonly string[]).includes(n.kind)) { errors.push(`${at}: unknown kind ${String(n.kind)}`); return; }
    const tf = n.tf ?? 0;
    if (!Number.isInteger(tf) || tf < 0 || tf >= Math.max(1, tfs.length)) errors.push(`${at}: tf ${String(tf)} is beyond tfs (${tfs.length})`);
    if (n.not !== undefined && typeof n.not !== "boolean") errors.push(`${at}: not must be true or false`);
    if (n.within !== undefined && (!Number.isInteger(n.within) || n.within < 1 || n.within > MAX_WITHIN)) errors.push(`${at}: within must be a whole number 1..${MAX_WITHIN}`);
    if (!n.params || typeof n.params !== "object") { errors.push(`${at}: params missing`); return; }
    checkParams(n.kind, n.params, at, errors);
    if (n.kind === "swingLevel" && n.params.levels !== undefined) {
      const lv = n.params.levels as number;
      if (Number.isInteger(tf) && lv < tf) errors.push(`${at}: swingLevel levels ${lv} is below its own timeframe (${tf})`);
      if (lv >= Math.max(1, tfs.length)) errors.push(`${at}: swingLevel levels ${lv} is beyond tfs (${tfs.length})`);
    }
  };
  if (!rs.root || (rs.root as Group).op === undefined) errors.push("root must be a group");
  else walk(rs.root, "root", 1);
  if (count > MAX_CONDITIONS) errors.push(`more than ${MAX_CONDITIONS} conditions (${count})`);
  return { ok: errors.length === 0, errors };
}

/**
 * v2.10: a condition with its timeframe indices moved — `tf` and, for swingLevel, `params.levels`. `to(j)` gives the new
 * index of old index j, or -1 when that timeframe is gone (then the condition goes too: null). Index 0 is written as no
 * `tf` field, as everywhere else.
 */
export function reindexCondition(n: Condition, to: (j: number) => number): Condition | null {
  const tf = to(n.tf ?? 0);
  if (tf < 0) return null;
  const { tf: _tf, ...rest } = n;
  void _tf;
  let params = n.params;
  if (n.kind === "swingLevel" && n.params.levels !== undefined) {
    const lv = to(Number(n.params.levels));
    if (lv < 0) return null;
    params = { ...n.params, levels: lv };
  }
  return { ...rest, params, ...(tf ? { tf } : {}) };
}

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Fingerprint
 * ------------------------------------------------------------------------------------------------------------------ */

function canonNode(n: Condition | Group): unknown {
  if (isGroup(n)) return { op: n.op, items: n.items.map(canonNode) };
  return {
    kind: n.kind,
    params: n.params,
    ...(n.tf ? { tf: n.tf } : {}),
    ...(n.not ? { not: true } : {}),
    ...(n.within && n.within > 1 ? { within: n.within } : {}),
  };
}

/** The logic of a rule set without its name or default fields. Item order is kept (it is how the user reads it). */
export function canonicalRuleSet(rs: RuleSet): { v: 1; tfs: string[]; root: unknown } {
  return { v: 1, tfs: [...rs.tfs], root: canonNode(rs.root) };
}

/**
 * 16-hex id of a rule set's logic under one engine build (the app's 64-bit hash, as the engine id). Stored with every
 * scan result, backtest trial, forward-test row and alert, so results of different rules or engines never mix.
 */
export function ruleId(rs: RuleSet, engineId: string = engineConfigId()): string {
  return hash64(stableStringify({ rules: canonicalRuleSet(rs), engine: engineId }));
}

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Per-bar series (each equal to the engine's last-bar function on the prefix; see the tests)
 * ------------------------------------------------------------------------------------------------------------------ */

/** Kaufman efficiency ratio per bar (as `efficiencyRatio` on k[0..i]); NaN before `period`. */
export function erSeries(k: readonly Kline[], period = ER_PERIOD): number[] {
  const out = new Array<number>(k.length).fill(NaN);
  for (let i = period; i < k.length; i++) {
    let path = 0;
    for (let x = i - period + 1; x <= i; x++) path += Math.abs(k[x].close - k[x - 1].close);
    const net = Math.abs(k[i].close - k[i - period].close);
    if (fin(path) && fin(net)) out[i] = path === 0 ? 0 : net / path;
  }
  return out;
}

/** Wilder ADX(14) per bar, the same recursion as the engine's ADX vote (indADX). */
export function adxSeries(k: readonly Kline[], period = 14): number[] {
  const n = k.length;
  const plusDM = new Array<number>(n).fill(0), minusDM = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = k[i].high - k[i - 1].high, down = k[i - 1].low - k[i].low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const a = atr(k as Kline[], period);
  const dx = new Array<number>(n).fill(NaN);
  if (n > period) {
    let p = 0, m = 0;
    for (let i = 1; i <= period; i++) { p += plusDM[i]; m += minusDM[i]; }
    for (let i = period; i < n; i++) {
      if (i > period) { p = p - p / period + plusDM[i]; m = m - m / period + minusDM[i]; }
      if (fin(a[i]) && a[i] > 0) {
        const pdi = (100 * (p / period)) / a[i], mdi = (100 * (m / period)) / a[i];
        dx[i] = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
      }
    }
  }
  const out = new Array<number>(n).fill(NaN);
  if (n > 2 * period) {
    let s = 0, c = 0;
    for (let i = period; i < 2 * period; i++) if (fin(dx[i])) { s += dx[i]; c++; }
    if (c === period) {
      out[2 * period - 1] = s / period;
      for (let i = 2 * period; i < n; i++) if (fin(out[i - 1]) && fin(dx[i])) out[i] = (out[i - 1] * (period - 1) + dx[i]) / period;
    }
  }
  return out;
}

/** Wilder RSI(14) per bar, as the engine's RSI vote (flat series → 50). */
export function rsiSeries(k: readonly Kline[], period = 14): number[] {
  const out = new Array<number>(k.length).fill(NaN);
  if (k.length < period + 1) return out;
  const rsiOf = (g: number, l: number) => (g === 0 && l === 0 ? 50 : l === 0 ? 100 : 100 - 100 / (1 + g / l));
  let g = 0, l = 0;
  for (let i = 1; i <= period; i++) { const ch = k[i].close - k[i - 1].close; if (ch >= 0) g += ch; else l -= ch; }
  g /= period; l /= period;
  out[period] = rsiOf(g, l);
  for (let i = period + 1; i < k.length; i++) {
    const ch = k[i].close - k[i - 1].close;
    g = (g * (period - 1) + (ch >= 0 ? ch : 0)) / period;
    l = (l * (period - 1) + (ch < 0 ? -ch : 0)) / period;
    out[i] = rsiOf(g, l);
  }
  return out;
}

/** Master Signal as a level: strong buy 2, buy 1, neutral 0, sell −1, strong sell −2; null when suppressed. */
export function signalLevel(r: Pick<ConfluenceResult, "master" | "strength" | "suppressed">): number | null {
  if (r.suppressed) return null;
  if (r.master === "NEUTRAL") return 0;
  const s = r.strength === "STRONG" ? 2 : 1;
  return r.master === "BULLISH" ? s : -s;
}

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Preparation and evaluation
 * ------------------------------------------------------------------------------------------------------------------ */

interface Ctx {
  k: readonly Kline[];
  ms: number;
  engine?: (i: number) => EngineView | null;
  /** Higher timeframes: index of the aligned bar for each base bar (-1 none) and whether it is stale. */
  align: Int32Array | null;
  stale: Uint8Array | null;
  cache: Map<string, unknown>;
}
export interface Prepared { rs: RuleSet; ctx: (Ctx | null)[]; n: number }

function memo<T>(ctx: Ctx, key: string, make: () => T): T {
  if (!ctx.cache.has(key)) ctx.cache.set(key, make());
  return ctx.cache.get(key) as T;
}

/**
 * Bind a rule set to its series: `series[j]` holds the closed bars of `rs.tfs[j]`. Series are computed lazily, once.
 * The rule set must have passed `validateRuleSet`.
 */
export function prepare(rs: RuleSet, series: readonly (TfSeries | undefined)[]): Prepared {
  const ctx: (Ctx | null)[] = rs.tfs.map((tf, j) => {
    const s = series[j];
    if (!s) return null;
    return { k: s.k, ms: s.intervalMs ?? tfMs(tf) ?? 0, engine: s.engine, align: null, stale: null, cache: new Map() };
  });
  const base = ctx[0];
  const n = base ? base.k.length : 0;
  if (base) {
    for (let j = 1; j < ctx.length; j++) {
      const c = ctx[j];
      if (!c) continue;
      c.align = new Int32Array(n);
      c.stale = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const close = base.k[i].time + base.ms;
        const a = alignIndex(c.k, c.ms, close);
        c.align[i] = a;
        // The aligned bar must be the newest one that could have closed by then: an older one means missing data.
        c.stale[i] = a >= 0 && close - (c.k[a].time + c.ms) >= c.ms ? 1 : 0;
      }
    }
  }
  return { rs, ctx, n };
}

type Raw = { value: Tri; why?: Why; val?: number; need?: number[] };
const U = (why: Why): Raw => ({ value: null, why });
const cmp = (op: string | number, v: number, x: number): boolean => (op === "gte" ? v >= x : v <= x);

/** Answer one condition (without `within` / `not`) on bar j of its own timeframe. */
function rawAt(c: Ctx, cond: Condition, j: number): Raw {
  const p = cond.params;
  const k = c.k;
  if (j < 0 || j >= k.length) return U("noData");
  const closes = memo(c, "close", () => k.map((b) => b.close));
  switch (cond.kind) {
    case "signal": case "score": case "vote": {
      if (!c.engine) return U("noEngine");
      const view = c.engine(j);
      if (!view) return U("noData");
      if (view.suppressed) return U("suppressed");
      if (cond.kind === "score") return fin(view.score) ? { value: cmp(p.op, view.score, p.x as number), val: view.score } : U("invalid");
      if (cond.kind === "signal") {
        const lvl = signalLevel(view);
        if (lvl === null) return U("suppressed");
        return { value: (p.min === undefined || lvl >= (p.min as number)) && (p.max === undefined || lvl <= (p.max as number)), val: lvl };
      }
      const ind = view.indicators[VOTING_SLOT_IDS.indexOf(p.id as never)];
      if (!ind || !ind.valid || ind.informational) return U("invalid");
      return { value: ind.state === p.state };
    }
    case "ma": {
      const m = memo(c, `${p.type}${p.len}`, () => (p.type === "ema" ? ema : sma)(closes, p.len as number))[j];
      if (!fin(m)) return U("warmup");
      return { value: p.side === "above" ? closes[j] > m : closes[j] < m, val: m };
    }
    case "maStack": {
      const e = [20, 50, 200].map((len) => memo(c, `ema${len}`, () => ema(closes, len))[j]);
      if (!e.every(fin)) return U("warmup");
      return { value: p.dir === "up" ? e[0] > e[1] && e[1] > e[2] : e[0] < e[1] && e[1] < e[2] };
    }
    case "supertrend": {
      const st = memo<SupertrendSeries>(c, "st", () => supertrendSeries(k));
      if (st.warmupEnd < 0 || j < st.warmupEnd || st.dir[j] === 0) return U("warmup");
      const want = p.dir === "up" ? 1 : -1;
      if (p.event === "flip") return { value: st.flips.some((f) => f.idx === j && f.dir === want) };
      return { value: st.dir[j] === want, val: st.line[j] };
    }
    case "darvas": {
      const d = memo(c, "darvas", () => {
        const res = darvasBoxes(k, c.ms);
        const active = new Uint8Array(k.length), up = new Uint8Array(k.length), down = new Uint8Array(k.length);
        for (const b of res.boxes) {
          const end = b.endedAt ?? k.length;
          for (let x = b.confirmedAt; x < end; x++) active[x] = 1;
          if (b.endedAt !== null && b.end === "up") up[b.endedAt] = 1;
          if (b.endedAt !== null && b.end === "down") down[b.endedAt] = 1;
        }
        return { active, up, down, lookback: darvasLookback(c.ms) };
      });
      if (j < d.lookback) return U("warmup");
      const arr = p.state === "active" ? d.active : p.state === "breakUp" ? d.up : d.down;
      return { value: arr[j] === 1 };
    }
    case "fib": {
      const grids = memo<FibGrid[]>(c, "fib", () => fibGrids(k, c.ms).grids);
      let g: FibGrid | undefined;
      for (let x = grids.length - 1; x >= 0; x--) if (grids[x].from <= j) { g = grids[x]; break; }
      if (!g || j > g.to) return U("warmup");
      const a = fibPrice(g.a.price, g.b.price, p.lo as number), b = fibPrice(g.a.price, g.b.price, p.hi as number);
      return { value: closes[j] >= Math.min(a, b) && closes[j] <= Math.max(a, b) };
    }
    case "elliott": {
      const size = (p.size as SwingSize | undefined) ?? "medium";
      const counts = memo(c, `ew${size}`, () => elliottCounts(k, size, c.ms));
      return { value: counts.some((x) => x.detectedAt === j && x.dir === p.dir) };
    }
    case "efficiency": {
      const v = memo(c, "er", () => erSeries(k))[j];
      return fin(v) ? { value: cmp(p.op, v, p.x as number), val: v } : U("warmup");
    }
    case "adx": {
      const v = memo(c, "adx", () => adxSeries(k))[j];
      return fin(v) ? { value: cmp(p.op, v, p.x as number), val: v } : U("warmup");
    }
    case "rsi": {
      const v = memo(c, "rsi", () => rsiSeries(k))[j];
      return fin(v) ? { value: v >= (p.lo as number) && v <= (p.hi as number), val: v } : U("warmup");
    }
    case "macd": {
      const h = memo(c, "macd", () => macdHistogram(k as Kline[]).map((x) => x.histogram))[j];
      return fin(h) ? { value: p.side === "above" ? h > 0 : h < 0, val: h } : U("warmup");
    }
    case "squeeze": {
      // TTM-style squeeze: Bollinger 20/2 entirely inside Keltner EMA 20 ± 1.5 × ATR(20). (The engine's Keltner vote
      // uses 20/10 × 2; this is a separate, display-only definition.)
      const m = memo(c, "sma20", () => sma(closes, 20))[j];
      const sd = memo(c, "sd20", () => rollingStdDev(closes, 20))[j];
      const e = memo(c, "ema20", () => ema(closes, 20))[j];
      const a = memo(c, "atr20", () => atr(k as Kline[], 20))[j];
      if (![m, sd, e, a].every(fin)) return U("warmup");
      return { value: m + 2 * sd <= e + 1.5 * a && m - 2 * sd >= e - 1.5 * a };
    }
    case "relVolume": {
      if (j < 20) return U("warmup");
      let s = 0;
      for (let x = j - 20; x < j; x++) s += k[x].volume;
      const mean = s / 20;
      if (!fin(mean) || mean <= 0 || !fin(k[j].volume)) return U("noData");
      const r = k[j].volume / mean;
      return { value: r >= (p.x as number), val: r };
    }
    case "swingLevel": return U("invalid"); // answered in condAt (it reads a second timeframe)
    case "change": {
      const bars = p.bars as number;
      if (j < bars) return U("warmup");
      const ref = closes[j - bars];
      if (!fin(ref) || ref <= 0 || !fin(closes[j])) return U("noData");
      const pct = (closes[j] / ref - 1) * 100;
      return { value: cmp(p.op, pct, p.x as number), val: pct };
    }
  }
}

/** Swing levels of one timeframe by kind, each with the time it became known (close of its confirming bar). */
type Levels = { known: number[]; price: number[] };
function levelsOf(c: Ctx, size: SwingSize): { H: Levels; L: Levels } {
  return memo(c, `lv${size}`, () => {
    const out = { H: { known: [] as number[], price: [] as number[] }, L: { known: [] as number[], price: [] as number[] } };
    const sw = [...confirmedSwings(c.k as Kline[], size, c.ms || undefined).swings].sort((a, b) => a.confirmedAt - b.confirmedAt);
    for (const s of sw) { const l = out[s.kind]; l.known.push(c.k[s.confirmedAt].time + c.ms); l.price.push(s.price); }
    return out;
  });
}

/**
 * swingLevel on candle j of `c`, against the newest swing of `lc` (the levels' timeframe) that was KNOWN when the
 * candle opened — so the candle that sets or confirms a level never triggers on it. The levels' timeframe must be
 * current at that moment (its newest closed bar no older than one bar), else the answer is "stale", never an old level.
 */
function swingLevelAt(c: Ctx, lc: Ctx, cond: Condition, j: number): Raw {
  const k = c.k;
  if (j < 0 || j >= k.length) return U("noData");
  const open = k[j].time;
  const a = alignIndex(lc.k, lc.ms, open);
  if (a < 0) return U("warmup");
  if (open - (lc.k[a].time + lc.ms) >= lc.ms) return U("stale");
  const size = (cond.params.size as SwingSize | undefined) ?? "medium";
  const up = cond.params.dir === "up";
  const lv = levelsOf(lc, size)[up ? "L" : "H"];
  let lo = 0, hi = lv.known.length - 1, x = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (lv.known[mid] <= open) { x = mid; lo = mid + 1; } else hi = mid - 1; }
  if (x < 0) return U("warmup");
  const level = lv.price[x], b = k[j];
  if (![b.low, b.high, b.close].every(fin)) return U("noData");
  return { value: up ? b.low < level && b.close > level : b.high > level && b.close < level, val: level };
}

function condAt(p: Prepared, cond: Condition, i: number): Raw {
  const tf = cond.tf ?? 0;
  const c = p.ctx[tf];
  if (i < 0 || i >= p.n) return U("noData");
  if (!c) {
    const lt = cond.kind === "swingLevel" ? ((cond.params.levels as number | undefined) ?? tf) : tf;
    return lt !== tf && !p.ctx[lt] ? { ...U("noData"), need: [tf, lt] } : U("noData");
  }
  let j = i;
  if (tf > 0) {
    j = c.align![i];
    if (j < 0) return U("noData");
    if (c.stale![i]) return U("stale");
  }
  let at = (x: number): Raw => rawAt(c, cond, x);
  if (cond.kind === "swingLevel") {
    const lt = (cond.params.levels as number | undefined) ?? tf;
    const lc = p.ctx[lt];
    if (!lc) return { ...U("noData"), need: [lt] };
    at = (x) => swingLevelAt(c, lc, cond, x);
  }
  const within = cond.within ?? 1;
  let out: Raw = at(j);
  if (within > 1 && out.value !== true) {
    let unknown = out.value === null;
    for (let x = j - 1; x > j - within; x--) {
      const r = x < 0 ? U("warmup") : at(x);
      if (r.value === true) { out = { ...r, val: out.val ?? r.val }; unknown = false; break; }
      if (r.value === null) unknown = true;
    }
    if (out.value !== true && unknown) out = { value: null, why: out.why ?? "warmup", val: out.val };
  }
  if (cond.not && out.value !== null) out = { ...out, value: !out.value };
  return out;
}

function evalNode(p: Prepared, node: Condition | Group, i: number, path: string, out: CondResult[] | null): Tri {
  if (!isGroup(node)) {
    const r = condAt(p, node, i);
    if (out) out.push({ path, kind: node.kind, tf: node.tf ?? 0, value: r.value, ...(r.why ? { why: r.why } : {}), ...(fin(r.val) ? { val: r.val } : {}), ...(r.need !== undefined ? { need: r.need } : {}) });
    return r.value;
  }
  let anyTrue = false, anyFalse = false, anyNull = false;
  node.items.forEach((item, x) => {
    const v = evalNode(p, item, i, path === "" ? String(x) : `${path}.${x}`, out);
    if (v === true) anyTrue = true; else if (v === false) anyFalse = true; else anyNull = true;
  });
  if (node.op === "all") return anyFalse ? false : anyNull ? null : true;
  return anyTrue ? true : anyNull ? null : false;
}

/** The rule set's answer on base bar i, with every condition's answer (for the chips, the chart read and alerts). */
export function evaluateAt(p: Prepared, i: number): EvalResult {
  const conditions: CondResult[] = [];
  const value = evalNode(p, p.rs.root, i, "", conditions);
  return { value, conditions };
}

const ENGINE_KINDS = new Set<CondKind>(["signal", "score", "vote"]);
const costly = (n: Condition | Group): boolean => (isGroup(n) ? n.items.some(costly) : ENGINE_KINDS.has(n.kind));

/**
 * The same answer as evaluateAt, faster: children are read cheapest first (engine-backed kinds last) and a group stops
 * as soon as its answer is decided (all: a false; any: a true). Three-valued all/any do not depend on order.
 */
function fastNode(p: Prepared, node: Condition | Group, i: number): Tri {
  if (!isGroup(node)) return condAt(p, node, i).value;
  let anyNull = false;
  for (const pass of [false, true]) {
    for (const item of node.items) {
      if (costly(item) !== pass) continue;
      const v = fastNode(p, item, i);
      if (node.op === "all" && v === false) return false;
      if (node.op === "any" && v === true) return true;
      if (v === null) anyNull = true;
    }
  }
  return anyNull ? null : node.op === "all";
}

/** The answer alone (backtests, scans): equal to evaluateAt(p, i).value, with engine results read only when needed. */
export function matchAt(p: Prepared, i: number): Tri {
  return fastNode(p, p.rs.root, i);
}

/** The answer on the newest closed base bar. */
export function evaluateLast(p: Prepared): EvalResult {
  return evaluateAt(p, p.n - 1);
}
