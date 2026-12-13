/**
 * mtf-view.ts — v2.10 (WP41): the pure logic of the Multi-timeframe workspace (one asset on four linked charts).
 *
 * Display only: nothing here is a vote, changes a score, the Master Signal or the ledger, or touches an order path.
 * Closed candles only; a higher-timeframe value for a lower candle comes only from higher candles closed by that
 * candle's close, and a value that is missing or stale is "na", never an older candle's value.
 * Reason strings are i18n keys under `mtf.r.` (the strings are added with the UI).
 */
import type { Kline } from "./indicators";
import { matchAt, prepare, signalLevel, type RuleSet } from "./conditions";
import { tfMs } from "./conditions-tf";
import { ENGINE_BARS } from "./engine-window";
import { costsForPair, type AssetClass } from "./ledger-metrics";
import type { Regime } from "./rule-scan";
import { scoreSeries } from "./scan-pipeline";
import type { ScoringProfile } from "./scoring-profile";
import type { Swing } from "./swings";
import { newBarDue } from "./progressive-scan";
import { baseOf, normalizeQuoteMode } from "./quotes";

export type LadderId = "A" | "B";
export type Role = "bias" | "signal" | "structure" | "entry";
export const ROLES: readonly Role[] = ["bias", "signal", "structure", "entry"];
/** Timeframes from bias to entry. */
export const LADDERS: Record<LadderId, readonly [string, string, string, string]> = {
  A: ["1d", "4h", "1h", "15m"],
  B: ["1w", "1d", "4h", "1h"],
};
/** Candles each pane shows (series hold up to ENGINE_BARS). */
export const MTF_SHOWN_BARS = 300;
/** An entry trigger counts when it fired within this many of the newest closed entry candles. */
export const ENTRY_WINDOW = 4;
/** A series with fewer closed candles than this is not scored ("short"). */
export const MIN_SCORE_BARS = 80;

/** The ladder's timeframes for a rule set: entry first, ascending (the condition engine's order). */
export function ladderRuleTfs(id: LadderId): string[] {
  return [...LADDERS[id]].reverse();
}

/** Timeframes that must be loaded when the ladder changes (the rest are reused). */
export function newTfOnSwitch(from: LadderId, to: LadderId): string[] {
  const have = new Set(LADDERS[from]);
  return LADDERS[to].filter((t) => !have.has(t));
}

/**
 * The higher-timeframe candle that contains a hovered candle closing at `hoverCloseMs`: the one with
 * `time <= hoverCloseMs - 1 < time + htfMs`. `forming` is true while that candle ends after the hovered close
 * (its values are not final and must not be used). A candle closing exactly at `hoverCloseMs` is closed.
 */
export function containingIndex(htf: readonly Pick<Kline, "time">[], htfMs: number, hoverCloseMs: number): { index: number; forming: boolean } {
  const at = hoverCloseMs - 1;
  let lo = 0, hi = htf.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (htf[mid].time <= at) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ans < 0 || !(at < htf[ans].time + htfMs)) return { index: -1, forming: false };
  return { index: ans, forming: htf[ans].time + htfMs > hoverCloseMs };
}

export interface ProjectedLevel { kind: "H" | "L"; price: number; fromTime: number }

/** Swing levels as drawn on a lower timeframe: a level exists from the open of the candle after the one that confirmed it. */
export function projectSwings(swings: readonly Swing[], k: readonly Kline[], ms: number): ProjectedLevel[] {
  return swings.map((s) => ({ kind: s.kind, price: s.price, fromTime: k[s.confirmedAt].time + ms }));
}

export type Dir = "up" | "down";
export interface EntryTriggers { flip: number[]; level: number[] }

/**
 * Entry triggers over the whole entry series, in the direction asked: SuperTrend flip and a swing-level reclaim
 * or rejection against the structure timeframe's swings. Built on the condition engine, so identical to a rule set
 * with tfs [entryTf, structureTf].
 */
export function entryTriggers(entry: readonly Kline[], entryTf: string, structure: readonly Kline[], structureTf: string, dir: Dir): EntryTriggers {
  const series = [{ k: entry }, { k: structure }];
  const rule = (item: RuleSet["root"]["items"][number]): RuleSet => ({ v: 1, tfs: [entryTf, structureTf], root: { op: "all", items: [item] } });
  const scan = (rs: RuleSet): number[] => {
    const p = prepare(rs, series);
    const out: number[] = [];
    for (let i = 0; i < entry.length; i++) if (matchAt(p, i) === true) out.push(i);
    return out;
  };
  return {
    flip: scan(rule({ kind: "supertrend", params: { dir, event: "flip" } })),
    level: scan(rule({ kind: "swingLevel", params: { dir, levels: 1 } })),
  };
}

export type BreakDir = Dir | null;

/**
 * The newest candle whose close is beyond the newest swing (high: up, low: down) confirmed before that candle
 * (`confirmedAt < index`, so a swing never breaks on the candle that confirms it).
 */
export function lastBreak(k: readonly Kline[], swings: readonly Swing[]): { dir: BreakDir; index: number | null } {
  const sw = [...swings].sort((a, b) => a.confirmedAt - b.confirmedAt);
  let p = 0, hi: Swing | null = null, lo: Swing | null = null;
  let dir: BreakDir = null, index: number | null = null;
  for (let i = 0; i < k.length; i++) {
    while (p < sw.length && sw[p].confirmedAt < i) { if (sw[p].kind === "H") hi = sw[p]; else lo = sw[p]; p++; }
    const c = k[i].close;
    if (hi && c > hi.price) { dir = "up"; index = i; } else if (lo && c < lo.price) { dir = "down"; index = i; }
  }
  return { dir, index };
}

/** The closest known level below (support) and above (resistance) `close`, among levels that exist at `atTime`. */
export function nearestLevels(levels: readonly ProjectedLevel[], close: number, atTime: number): { support: number | null; resistance: number | null } {
  let support: number | null = null, resistance: number | null = null;
  for (const l of levels) {
    if (l.fromTime > atTime) continue;
    if (l.price < close && (support === null || l.price > support)) support = l.price;
    else if (l.price > close && (resistance === null || l.price < resistance)) resistance = l.price;
  }
  return { support, resistance };
}

export type PaneLevel = ProjectedLevel & { nearest?: "support" | "resistance" };

/**
 * The structure levels as the structure and entry panes draw them (one array for both, from the same series), with the
 * nearest support and resistance flagged: the newest level at that price already known at `atTime`. Never mutates.
 */
export function withNearest(levels: readonly ProjectedLevel[], nearest: { support: number | null; resistance: number | null }, atTime: number): PaneLevel[] {
  let si = -1, ri = -1;
  levels.forEach((l, i) => {
    if (l.fromTime > atTime) return;
    if (nearest.support !== null && l.price === nearest.support && (si < 0 || l.fromTime >= levels[si].fromTime)) si = i;
    if (nearest.resistance !== null && l.price === nearest.resistance && (ri < 0 || l.fromTime >= levels[ri].fromTime)) ri = i;
  });
  return levels.map((l, i) => (i === si ? { ...l, nearest: "support" } : i === ri ? { ...l, nearest: "resistance" } : { ...l }));
}

export type Mark = "yes" | "no" | "na";
export interface PaneState { level: number | null; regime: Regime | null; stale: boolean; short: boolean; cold: boolean }
export interface StepResult { role: Role; mark: Mark; reason: string /* i18n key */; params?: Record<string, string | number> }
export interface Alignment { dir: Dir | null; steps: StepResult[]; overall: "long" | "short" | "none" }

const unavailable = (p: PaneState) => p.stale || p.short;
const whyUnavailable = (p: PaneState) => (p.short ? "mtf.r.short" : "mtf.r.stale");

/** The four-step alignment strip, from the signal pane's direction. Display only. */
export function alignment(input: {
  bias: PaneState;
  signal: PaneState;
  structure: { state: PaneState; brk: BreakDir };
  entry: { state: PaneState; up: EntryTriggers; down: EntryTriggers; n: number };
}): Alignment {
  const { bias, signal, structure, entry } = input;
  const sigOk = !unavailable(signal) && signal.level !== null;
  const lvl = sigOk ? (signal.level as number) : 0;
  const dir: Dir | null = !sigOk || lvl === 0 ? null : lvl > 0 ? "up" : "down";

  const signalStep: StepResult = dir
    ? { role: "signal", mark: "yes", reason: dir === "up" ? "mtf.r.signalLong" : "mtf.r.signalShort", params: { level: lvl } }
    : !sigOk
      ? { role: "signal", mark: "na", reason: unavailable(signal) ? whyUnavailable(signal) : "mtf.r.noScore" }
      : { role: "signal", mark: "no", reason: "mtf.r.signalNeutral" };
  if (!dir) {
    const wait = (role: Role): StepResult => ({ role, mark: "na", reason: "mtf.r.waitSignal" });
    return { dir: null, steps: [wait("bias"), signalStep, wait("structure"), wait("entry")], overall: "none" };
  }

  const sign = dir === "up" ? 1 : -1;
  let biasStep: StepResult;
  if (unavailable(bias)) biasStep = { role: "bias", mark: "na", reason: whyUnavailable(bias) };
  // I1: a suppressed bias (no level) has no verdict even when its regime reads; a Neutral bias needs its regime, and
  // while that cannot be read yet (warm-up, F1) the step is "–", never ✗.
  else if (bias.level === null) biasStep = { role: "bias", mark: "na", reason: "mtf.r.noScore" };
  else if (bias.level === 0 && bias.regime === null) biasStep = { role: "bias", mark: "na", reason: "mtf.r.noRegime" };
  else if (bias.level !== null && bias.level * sign > 0) biasStep = { role: "bias", mark: "yes", reason: "mtf.r.biasAgrees", params: { level: bias.level } };
  else if (bias.level === 0 && bias.regime !== null && (dir === "up" ? ["bull", "squeeze", "range"] : ["bear", "squeeze", "range"]).includes(bias.regime)) {
    biasStep = { role: "bias", mark: "yes", reason: "mtf.r.biasRegime", params: { regime: bias.regime } };
  } else if (bias.level !== null && bias.level * sign < 0) biasStep = { role: "bias", mark: "no", reason: "mtf.r.biasAgainst", params: { level: bias.level } };
  else biasStep = { role: "bias", mark: "no", reason: "mtf.r.biasNoSupport", ...(bias.regime ? { params: { regime: bias.regime } } : {}) };

  let structureStep: StepResult;
  if (unavailable(structure.state)) structureStep = { role: "structure", mark: "na", reason: whyUnavailable(structure.state) };
  else if (structure.brk === dir) structureStep = { role: "structure", mark: "yes", reason: "mtf.r.structureBreak" };
  else if (structure.brk === null) structureStep = { role: "structure", mark: "no", reason: "mtf.r.structureNone" };
  else structureStep = { role: "structure", mark: "no", reason: "mtf.r.structureOpposite" };

  let entryStep: StepResult;
  if (unavailable(entry.state)) entryStep = { role: "entry", mark: "na", reason: whyUnavailable(entry.state) };
  else {
    const t = dir === "up" ? entry.up : entry.down;
    const recent = (xs: readonly number[]) => xs.some((i) => i >= entry.n - ENTRY_WINDOW);
    const f = recent(t.flip), l = recent(t.level);
    entryStep = f || l
      ? { role: "entry", mark: "yes", reason: f && l ? "mtf.r.entryBoth" : f ? "mtf.r.entryFlip" : "mtf.r.entryLevel", params: { n: ENTRY_WINDOW } }
      : { role: "entry", mark: "no", reason: "mtf.r.entryNone", params: { n: ENTRY_WINDOW } };
  }

  const steps = [biasStep, signalStep, structureStep, entryStep];
  return { dir, steps, overall: steps.every((s) => s.mark === "yes") ? (dir === "up" ? "long" : "short") : "none" };
}

/** What a round trip costs on this venue and how far a typical candle moves, both in basis points (context for the entry pane). */
export function costNote(source: string, assetClass: AssetClass, pair: string, k: readonly Kline[]): { roundTripBps: number; medianRangeBps: number | null } {
  const c = costsForPair(source, assetClass, pair);
  const recent = k.slice(-100);
  let medianRangeBps: number | null = null;
  if (recent.length >= 20) {
    const r = recent.map((b) => ((b.high - b.low) / b.close) * 1e4).filter(Number.isFinite).sort((a, b) => a - b);
    if (r.length >= 20) medianRangeBps = r.length % 2 ? r[(r.length - 1) / 2] : (r[r.length / 2 - 1] + r[r.length / 2]) / 2;
  }
  return { roundTripBps: 2 * (c.feeBps + c.slipBps), medianRangeBps };
}

/** One pane's Master Signal level and score on its newest closed candle, scored exactly as the scan does. */
export function paneVerdict(k: readonly Kline[], tf: string, assetClass: AssetClass, profile: ScoringProfile | null): { level: number | null; score: number | null; cold: boolean; short: boolean } {
  const ms = tfMs(tf);
  if (k.length < MIN_SCORE_BARS || ms === null) return { level: null, score: null, cold: false, short: true };
  const s = scoreSeries(k as Kline[], { intervalMs: ms, volumeAvailable: true, assetClass, profile });
  if (!s.usable) return { level: null, score: null, cold: s.warmBars < ENGINE_BARS, short: false };
  return { level: signalLevel(s.confluence), score: s.confluence.score, cold: s.warmBars < ENGINE_BARS, short: false };
}

/* -------------------------------------------------------------------------------------------------------------- *
 *  Task 3 helpers used by the workspace (pure, tested)
 * -------------------------------------------------------------------------------------------------------------- */

/** A timeframe as the strip and pane headers write it: 1D, 4H, 1W, 15m (technical token, never translated). */
export function tfShort(tf: string): string {
  return tf.replace(/[dhw]$/, (c) => c.toUpperCase());
}

/**
 * For a pane of `paneMs` candles while a pane of `hoverMs` candles is hovered at `hoverCloseMs`: the open time of the
 * containing candle when it is still forming (shade it; its values are not used), else null. Only a higher pane shades.
 */
export function formingFromFor(k: readonly Pick<Kline, "time">[], paneMs: number, hoverMs: number, hoverCloseMs: number | null): number | null {
  if (hoverCloseMs === null || !(paneMs > hoverMs)) return null;
  const c = containingIndex(k, paneMs, hoverCloseMs);
  return c.index >= 0 && c.forming ? k[c.index].time : null;
}

/**
 * The ladder as a rule set (entry timeframe first): an entry trigger in `dir` on the entry timeframe — SuperTrend flip
 * or a swing-level reclaim/rejection of the structure timeframe's levels — with the signal timeframe's Master Signal
 * Buy or better (Sell or worse) and the bias timeframe's not against it.
 */
export function ladderRuleSet(id: LadderId, dir: Dir): RuleSet {
  const up = dir === "up";
  return {
    v: 1,
    tfs: ladderRuleTfs(id),
    root: {
      op: "all",
      items: [
        { op: "any", items: [{ kind: "supertrend", params: { dir, event: "flip" } }, { kind: "swingLevel", params: { dir, levels: 1 } }] },
        { kind: "signal", tf: 2, params: up ? { min: 1 } : { max: -1 } },
        { kind: "signal", tf: 3, params: up ? { min: 0 } : { max: 0 } },
      ],
    },
  };
}

export type LabHandover = { kind: "ok"; rules: RuleSet } | { kind: "switch"; tf: string } | { kind: "noDir" };

/**
 * "Test in Strategy Lab": the Lab bases every rule set on the scan's timeframe, so the ladder is handed over only while
 * both the rows on screen (`scanTf`) and the header (`headerTf`) are on the ladder's entry timeframe; otherwise the
 * workspace offers to switch the scan first and hands over nothing (a re-based ladder would drop timeframes).
 */
export function labHandover(id: LadderId, scanTf: string, headerTf: string, dir: Dir | null): LabHandover {
  if (!dir) return { kind: "noDir" };
  const entry = LADDERS[id][3];
  if (scanTf !== entry || headerTf !== entry) return { kind: "switch", tf: entry };
  return { kind: "ok", rules: ladderRuleSet(id, dir) };
}

/** The signal pane's newest closed candle (the one that produced the current signal): open to close. */
export function signalBand(k: readonly Pick<Kline, "time">[], ms: number): { from: number; to: number } | null {
  const last = k.at(-1);
  return last ? { from: last.time, to: last.time + ms } : null;
}

/* ---------------- v2.10 (WP42) M5: the scan row is used for its own timeframe only while it is current ---------------- */

export type PaneLoadStatus = "wait" | "loading" | "ok" | "failed";
interface ScanRowLike { tf: string; klines: readonly Kline[] }

/** The scan row stands for its own timeframe while its newest closed candle is not missing (same test as the panes). */
export function scanRowCurrent(scanRow: ScanRowLike | null, tf: string, now: number): boolean {
  if (!scanRow || scanRow.tf !== tf || !scanRow.klines.length) return false;
  return !newBarDue(scanRow.klines[scanRow.klines.length - 1].time, tfMs(tf) ?? 0, now);
}

/**
 * The candles a pane shows. A current scan row stands for its own timeframe (scored by the scan); when it is stale the
 * pane loads and scores its own series like the other panes, and draws the stale scan row (shown as "–") until that
 * newer series is there. WP41 used the scan row always, so the pane stayed "–" until the next rescan.
 */
export function paneSource<K extends readonly Kline[]>(scanRow: (ScanRowLike & { klines: K }) | null, stored: { k: K | null; status: PaneLoadStatus } | undefined, tf: string, now: number):
  { k: K | null; status: PaneLoadStatus; fromScan: boolean } {
  if (scanRow && scanRowCurrent(scanRow, tf, now)) return { k: scanRow.klines, status: "ok", fromScan: true };
  const scanK = scanRow && scanRow.tf === tf && scanRow.klines.length ? scanRow.klines : null;
  const own = stored?.status === "ok" && stored.k?.length ? stored.k : null;
  if (own && (!scanK || own[own.length - 1].time >= scanK[scanK.length - 1].time)) return { k: own, status: "ok", fromScan: false };
  if (scanK) return { k: scanK, status: "ok", fromScan: true };
  return { k: stored?.k ?? null, status: stored?.status ?? "wait", fromScan: false };
}

/* ---------------- v2.10 (WP42) M8: "View on …" keeps the asset ---------------- */

/** The same base asset on another venue, under that venue's main quote (Coins.ph BTCPHP → Binance BTCUSDT). */
export function viewOnPair(pair: string, from: string, to: string): string {
  return `${baseOf(pair, from)}${normalizeQuoteMode(to, undefined)}`;
}

/**
 * The row the workspace shows for `selected`: that pair on that venue; else the same base asset there under another
 * quote; once the venue's scan is on screen and holds neither, none (`missing`: the workspace says the pair is not
 * listed there instead of showing the top row). While another venue's rows are still on screen (a switch in progress),
 * the same pair or asset from them; with nothing selected, the top row.
 */
export function pickMtfRow<R extends { pair: string; src: string; symbol: string }>(rows: readonly R[], selected: { pair: string; src: string } | null):
  { row: R | null; missing: boolean } {
  if (!rows.length) return { row: null, missing: false };
  if (!selected) return { row: rows[0], missing: false };
  const base = baseOf(selected.pair, selected.src);
  const exact = rows.find((r) => r.pair === selected.pair && r.src === selected.src) ?? rows.find((r) => r.src === selected.src && r.symbol === base);
  if (exact) return { row: exact, missing: false };
  if (rows.some((r) => r.src === selected.src)) return { row: null, missing: true };
  return { row: rows.find((r) => r.pair === selected.pair) ?? rows.find((r) => r.symbol === base) ?? rows[0], missing: false };
}
