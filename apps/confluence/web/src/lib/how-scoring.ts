/**
 * how-scoring.ts — v2.10 (WP37, plan rev 2 item 4, audit P-26 / L-4): the model of the "How scoring works" page. Pure.
 *
 * Everything the page states about the engine is READ FROM THE ENGINE here, never typed by hand:
 *   - the 18 voting and 3 informational indicators: `VOTING_SLOT_IDS` (which calculator votes), `VOTING_INDICATORS`
 *     (their names) and, for the informational ones, the name each calculator reports;
 *   - the four voting blocs: `VOTING_BLOCS` (order) and the bloc each calculator reports in `runConfluence`;
 *   - the bloc weights: probed from `runConfluence` on the engine's own fingerprint series — a bloc whose weight is 1 at
 *     every probe is "equal"; one whose weight is (1 − g) of the efficiency-ratio gate is "gated";
 *   - the engine id (`engineConfigId()`), version and window (ENGINE_BARS), and Confluence v2's version and id.
 * The worked example is `scoreSeries` (the scan's own scoring path) on the closed candles the scan already holds; a
 * candle that has not closed is dropped first (`dropUnclosed`) and shown, never counted. Never a vote, never an order.
 */
import {
  ER_GATE_HIGH, ER_GATE_LOW, ER_PERIOD, MIN_VALID_VOTING_SHARE, NEUTRAL_BAND, STRONG_BAND,
  VOTING_BLOCS, VOTING_SLOT_IDS, runConfluence,
  type BlocName, type ConfluenceOptions, type ConfluenceResult, type Kline, type SignalState,
} from "./indicators";
import { VOTING_INDICATORS, type ScoringProfile } from "./scoring-profile";
import { ENGINE_VERSION, engineConfigId, fingerprintSeries } from "./engine-config";
import { ENGINE_BARS, MIN_ENGINE_BARS } from "./engine-window";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2";
import { scoreSeries } from "./scan-pipeline";
import { barCloseTime, dropUnclosed } from "./market-client";
import type { AssetClass } from "./ledger-metrics";

/** The engine lists the page is built from (a parameter only so a test can show that a changed engine changes the page). */
export interface EngineLists {
  slots: readonly (string | null)[];
  names: readonly { id: string; name: string }[];
  blocs: readonly BlocName[];
  run: (k: Kline[], o: ConfluenceOptions) => ConfluenceResult;
}
export const LIVE_ENGINE: EngineLists = { slots: VOTING_SLOT_IDS, names: VOTING_INDICATORS, blocs: VOTING_BLOCS, run: runConfluence };

export type BlocWeight = "equal" | "gated" | "other";
export interface ScoringModel {
  engineId: string;
  engineVersion: string;
  engineBars: number;
  minEngineBars: number;
  voting: { id: string; name: string; bloc: BlocName }[];
  informational: { name: string; bloc: BlocName }[];
  blocs: { bloc: BlocName; members: string[]; weight: BlocWeight }[];
  gate: { period: number; low: number; high: number };
  bands: { neutral: number; strong: number };
  /** Voting indicators that must be valid before a score is published. */
  minValid: number;
  v2: { version: string; configId: string };
}

const H = 3_600_000;
/** Cut points of the fingerprint series the weights are probed on (trend legs and a range: g = 0, 0 < g < 1, g = 1). */
const PROBE_CUTS = [120, 260, 410, 600, 800, 1100];

function weightRule(engine: EngineLists, bloc: BlocName, probes: ConfluenceResult[]): BlocWeight {
  const seen = probes.flatMap((p) => p.blocs.filter((b) => b.bloc === bloc).map((b) => ({ w: b.weight, g: p.trendGate ?? 0 })));
  if (!seen.length) return "other";
  if (seen.every((x) => x.w === 1)) return "equal";
  if (seen.every((x) => Math.abs(x.w - (1 - x.g)) < 1e-12) && seen.some((x) => x.g > 0)) return "gated";
  return "other";
}

let cached: ScoringModel | null = null;

/** The page model of the live engine (computed once; a few runs of the engine on its fingerprint series). */
export function scoringModel(engine: EngineLists = LIVE_ENGINE): ScoringModel {
  if (engine === LIVE_ENGINE && cached) return cached;
  const series = fingerprintSeries();
  const opts = { volumeAvailable: true, intervalMs: H };
  const full = engine.run(series, opts);
  const probes = PROBE_CUTS.map((n) => (n >= series.length ? full : engine.run(series.slice(0, n), opts))).filter((p) => !p.suppressed);
  const voting: ScoringModel["voting"] = [];
  const informational: ScoringModel["informational"] = [];
  engine.slots.forEach((id, i) => {
    const r = full.indicators[i];
    if (!r) return;
    if (id === null) informational.push({ name: r.name, bloc: r.bloc });
    else voting.push({ id, name: engine.names.find((x) => x.id === id)?.name ?? id, bloc: r.bloc });
  });
  const model: ScoringModel = {
    engineId: engineConfigId(),
    engineVersion: ENGINE_VERSION,
    engineBars: ENGINE_BARS,
    minEngineBars: MIN_ENGINE_BARS,
    voting,
    informational,
    blocs: engine.blocs.map((bloc) => ({ bloc, members: voting.filter((v) => v.bloc === bloc).map((v) => v.id), weight: weightRule(engine, bloc, probes) })),
    gate: { period: ER_PERIOD, low: ER_GATE_LOW, high: ER_GATE_HIGH },
    bands: { neutral: NEUTRAL_BAND, strong: STRONG_BAND },
    minValid: Math.ceil(voting.length * MIN_VALID_VOTING_SHARE),
    v2: { version: V2_ENGINE_VERSION, configId: v2ConfigId() },
  };
  if (engine === LIVE_ENGINE) cached = model;
  return model;
}

export type Vote = "bull" | "bear" | "neutral" | "invalid" | "off";
export interface ExampleVote { id: string; name: string; bloc: BlocName; vote: Vote }
export interface ExampleBloc {
  bloc: BlocName;
  votes: ExampleVote[];
  bull: number;
  bear: number;
  valid: number;
  /** The engine's bloc score, −1 … +1. */
  score: number;
  /** The engine's bloc weight (mean reversion: 1 − g). */
  weight: number;
  /** Points this bloc adds to the score: 100 × weight × score ÷ total weight (0 when the bloc does not count). */
  contribution: number;
}
export interface WorkedExample {
  usable: boolean;
  /** The engine's reason when it publishes no score. */
  reason: string | null;
  /** Closed candles the engine evaluated (≤ ENGINE_BARS). */
  windowBars: number;
  /** The candle scored: the newest closed one. */
  last: Kline;
  /** Up to `strip` closed candles ending with `last`, for the picture. */
  recent: Kline[];
  /** The candle after `last`: still forming at `now`, never counted. `bar` holds its prices when the series had them. */
  forming: { open: number; close: number; counted: false; bar: Kline | null } | null;
  votes: ExampleVote[];
  er: number | null;
  g: number;
  blocs: ExampleBloc[];
  totalWeight: number;
  /** 100 × Σ(weight × score) ÷ Σ weight, before rounding; the score is its rounding. */
  raw: number;
  score: number;
  master: SignalState;
  strength: "STRONG" | "MODERATE" | "WEAK";
}

/**
 * The engine's score of the newest CLOSED candle of `klines`, broken down vote by vote — `scoreSeries`, the scan's
 * own path, with the scan's options (volume decided on the window, the asset class, the user's scoring profile).
 */
export function workedExample(klines: readonly Kline[], o: { intervalMs: number; assetClass: AssetClass; profile: ScoringProfile | null; now: number; strip?: number }): WorkedExample | null {
  const all = [...klines].sort((a, b) => a.time - b.time);
  const closed = dropUnclosed(all, o.intervalMs, o.now);
  if (!closed.length) return null;
  const last = closed[closed.length - 1];
  const s = scoreSeries(closed, { intervalMs: o.intervalMs, volumeAvailable: true, assetClass: o.assetClass, profile: o.profile });
  const c = s.confluence;
  const formingOpen = barCloseTime(last.time, o.intervalMs);
  const formingClose = barCloseTime(formingOpen, o.intervalMs);
  const forming = o.now < formingClose
    ? { open: formingOpen, close: formingClose, counted: false as const, bar: all.find((b) => b.time === formingOpen) ?? null }
    : null;
  const names = new Map(VOTING_INDICATORS.map((x) => [x.id as string, x.name]));
  const votes: ExampleVote[] = c.indicators.length === VOTING_SLOT_IDS.length
    ? VOTING_SLOT_IDS.flatMap((id, i) => {
      if (id === null) return [];
      const r = c.indicators[i];
      const vote: Vote = r.informational ? "off" : !r.valid ? "invalid" : r.state === "BULLISH" ? "bull" : r.state === "BEARISH" ? "bear" : "neutral";
      return [{ id, name: names.get(id) ?? id, bloc: r.bloc, vote }];
    })
    : [];
  const usable = s.usable && !c.suppressed;
  const counted = c.blocs.filter((b) => b.valid > 0 && b.weight > 0);
  const totalWeight = usable ? counted.reduce((a, b) => a + b.weight, 0) : 0;
  const blocs: ExampleBloc[] = usable
    ? c.blocs.map((b) => ({
      bloc: b.bloc, votes: votes.filter((v) => v.bloc === b.bloc), bull: b.bull, bear: b.bear, valid: b.valid, score: b.score, weight: b.weight,
      contribution: totalWeight > 0 && b.valid > 0 && b.weight > 0 ? (100 * b.weight * b.score) / totalWeight : 0,
    }))
    : [];
  const raw = totalWeight > 0 ? (100 * counted.reduce((a, b) => a + b.weight * b.score, 0)) / totalWeight : 0;
  const strip = o.strip ?? 12;
  return {
    usable,
    reason: usable ? null : c.warnings[0] ?? null,
    windowBars: Math.min(closed.length, ENGINE_BARS),
    last,
    recent: closed.slice(-strip),
    forming,
    votes,
    er: c.er ?? null,
    g: c.trendGate ?? 0,
    blocs,
    totalWeight,
    raw,
    score: c.score,
    master: c.master,
    strength: c.strength,
  };
}

/** The example's row: the selected pair if it is in the scan, else the top-ranked row with a score, else the top row. */
export function pickExampleRow<R extends { pair: string; rank: number; confluence: { score: number; suppressed: boolean } }>(rows: readonly R[], selected: string | null): R | null {
  if (!rows.length) return null;
  const pick = selected ? rows.find((r) => r.pair === selected) : undefined;
  if (pick) return pick;
  const ranked = [...rows].sort((a, b) => a.rank - b.rank);
  return ranked.find((r) => !r.confluence.suppressed) ?? ranked[0];
}
