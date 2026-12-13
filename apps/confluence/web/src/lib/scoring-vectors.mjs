// WP38 step 1 — golden test vectors for the Classic engine (engine 2.4.0, config id 5c30b5c39f5ba3f2).
//
// Seeded, network-free OHLCV inputs and the engine's exact output on the last (closed) bar of each.
// Built with + − × ÷ and Math.round only, like the engine's fingerprint series, so every JavaScript engine
// produces the same bars. Run through scripts/run-engine-tests.mjs (it rewrites the .ts imports):
//
//   node scripts/gen-scoring-vectors.mjs            writes docs/scoring-vectors/vectors.json
//   node scripts/run-engine-tests.mjs scoring-vectors.test.mjs     checks it against the live engine
//
// Every bar of an input is closed: the engine scores the last element as the newest closed candle (the
// data layer has already dropped the forming one, market-client.ts dropUnclosed).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { runConfluence } from "./indicators.ts";
import { scoreSeries } from "./scan-pipeline.ts";
import { ENGINE_VERSION, ENGINE_BARS, MIN_ENGINE_BARS, engineConfigId, fingerprintSeries, hash64 } from "./engine-config.ts";
import { SCORING_MATHS } from "./scoring-maths.ts";
import { engineSource } from "./engine-source.mjs";

export const VECTORS_FORMAT = 1;
const H = 3_600_000;
const D = 86_400_000;
const T0 = Date.UTC(2026, 0, 5); // a Monday, 00:00 UTC

/**
 * The cases. `kind` shapes the price path; `path` is the entry point scored:
 * "scoreSeries" = the production path (fixed ENGINE_BARS window, volume detection, MIN_ENGINE_BARS),
 * "runConfluence" = the aggregation alone (used to show warm-up nulls below MIN_ENGINE_BARS).
 */
export const VECTOR_CASES = [
  { id: "trend-up", note: "Strong steady uptrend: efficiency ratio above 0.60, so g = 1 and the mean-reversion bloc has weight 0.", kind: "trend", drift: 0.004, noise: 0.004, bars: 300, intervalMs: H, seed: 101, path: "scoreSeries" },
  { id: "trend-down", note: "Strong steady downtrend. Its ATR is in the bottom decile of its own range (prices fell, so ranges shrank), so the STRONG score is capped to MODERATE.", kind: "trend", drift: -0.004, noise: 0.004, bars: 300, intervalMs: H, seed: 102, path: "scoreSeries" },
  { id: "range", note: "Price oscillating inside a band (triangle wave, period 40 bars): low efficiency ratio, g = 0.", kind: "range", amplitude: 0.05, period: 40, noise: 0.003, bars: 300, intervalMs: H, seed: 103, path: "scoreSeries" },
  { id: "flat", note: "Every bar O = H = L = C = 100 with constant volume: zero-range edge cases (RSI and MFI midpoints, Stochastic 50, Williams −50, CCI 0, ADX invalid, Supertrend −1 because close = ST).", kind: "flat", bars: 120, intervalMs: H, seed: 104, path: "scoreSeries" },
  { id: "gap-up", note: "Random walk, then a 6% gap up three bars before the end that stays open (one open fair-value gap).", kind: "gap", gapAt: 297, gap: 0.06, noise: 0.006, bars: 300, intervalMs: H, seed: 105, path: "scoreSeries" },
  { id: "warm-up-40", note: "40 bars through runConfluence directly: indicators without enough history are null and excluded (warm-up).", kind: "walk", noise: 0.01, bars: 40, intervalMs: H, seed: 106, path: "runConfluence" },
  { id: "short-60", note: "60 bars through the production path: below MIN_ENGINE_BARS (80), so not usable and suppressed.", kind: "walk", noise: 0.01, bars: 60, intervalMs: H, seed: 107, path: "scoreSeries" },
  { id: "no-volume", note: "Zero volume on every bar: VWAP, OBV, CMF and MFI are excluded; the flow bloc has no valid member.", kind: "walk", noise: 0.01, bars: 300, intervalMs: H, seed: 108, zeroVolume: true, path: "scoreSeries" },
  { id: "window-1100", note: "1,100 bars: the production path scores only the last ENGINE_BARS = 1000.", kind: "walk", noise: 0.01, bars: 1100, intervalMs: H, seed: 109, path: "scoreSeries" },
  { id: "daily", note: "Daily bars: VWAP uses the last 20 bars instead of the UTC session.", kind: "walk", noise: 0.02, drift: 0.001, bars: 250, intervalMs: D, seed: 110, path: "scoreSeries" },
];

const r2 = (x) => Math.round(x * 100) / 100;

/** The seeded bars of a case (time, open, high, low, close, volume), oldest first. */
export function caseBars(def) {
  let seed = def.seed * 7919 + 13;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = [];
  let px = 100;
  for (let i = 0; i < def.bars; i++) {
    const o = px;
    if (def.kind === "flat") {
      px = 100;
    } else if (def.kind === "range") {
      const phase = (i % def.period) / def.period; // 0 … 1
      const tri = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase; // −1 … 1 … −1
      px = 100 * (1 + def.amplitude * tri + (rnd() - 0.5) * def.noise);
    } else if (def.kind === "gap" && i === def.gapAt) {
      px = px * (1 + def.gap);
    } else {
      px = px * (1 + (def.drift ?? 0) + (rnd() - 0.5) * 2 * def.noise);
    }
    let open = r2(o);
    let close = r2(px);
    if (def.kind === "gap" && i === def.gapAt) open = close; // the gap sits between the bars
    const flat = def.kind === "flat";
    const high = r2(Math.max(open, close) * (1 + (flat ? 0 : rnd() * 0.003)));
    const low = r2(Math.min(open, close) * (1 - (flat ? 0 : rnd() * 0.003)));
    const volume = def.zeroVolume ? 0 : flat ? 1000 : 500 + Math.round(rnd() * 1000);
    out.push({ time: T0 + i * def.intervalMs, open, high, low, close, volume });
    px = close;
  }
  return out;
}

const voteOf = (i) => (!i.valid || i.informational ? null : i.state === "BULLISH" ? 1 : i.state === "BEARISH" ? -1 : 0);
const num = (v) => (v === undefined || v === null || !Number.isFinite(v) ? null : v);

/** The engine's output on the last bar of a stored input. */
export function computeCase(def, input) {
  const bars = input.bars.map(([open, high, low, close, volume], i) => ({ time: input.t0 + i * input.intervalMs, open, high, low, close, volume }));
  let usable = true;
  let warmBars = bars.length;
  let c;
  if (def.path === "runConfluence") {
    c = runConfluence(bars, { volumeAvailable: true, intervalMs: input.intervalMs });
  } else {
    const s = scoreSeries(bars, { intervalMs: input.intervalMs, volumeAvailable: true });
    usable = s.usable;
    warmBars = s.warmBars;
    c = s.confluence;
  }
  const last = bars[bars.length - 1];
  return {
    lastClosedBar: { time: last.time, close: last.close },
    usable,
    warmBars,
    suppressed: c.suppressed,
    validCount: c.validCount,
    bull: c.bull,
    bear: c.bear,
    neutral: c.neutral,
    er: num(c.er),
    g: num(c.trendGate),
    blocs: c.blocs.map((b) => ({ bloc: b.bloc, bull: b.bull, bear: b.bear, neutral: b.neutral, valid: b.valid, score: b.score, weight: b.weight })),
    score: c.score,
    master: c.master,
    strength: c.strength,
    lowVolatility: c.lowVolatility,
    indicators: c.indicators.map((i, n) => ({
      id: SCORING_MATHS[n]?.id ?? null, name: i.name, valid: i.valid, value: num(i.value), state: i.state, vote: voteOf(i),
    })),
  };
}

/**
 * State trace (WP38 fix wave): every indicator's state (B bull, S bear, N neutral, x invalid) on every bar of the
 * engine's own fingerprint series (engine-config.ts fingerprintSeries, 1,100 hourly bars), scoring bars
 * MIN_ENGINE_BARS … 1,100 on a window of at most ENGINE_BARS — 1,021 evaluations. A threshold change that flips
 * any indicator on any of those bars changes the hash, even when the config id does not.
 */
export function stateTrace() {
  const series = fingerprintSeries();
  const code = { BULLISH: "B", BEARISH: "S", NEUTRAL: "N" };
  const per = SCORING_MATHS.map((r) => ({ id: r.id, bull: 0, bear: 0, neutral: 0, invalid: 0, flips: 0 }));
  const prev = [];
  const rows = [];
  for (let n = MIN_ENGINE_BARS; n <= series.length; n++) {
    const c = runConfluence(series.slice(Math.max(0, n - ENGINE_BARS), n), { volumeAvailable: true, intervalMs: H });
    let row = "";
    c.indicators.forEach((ind, i) => {
      const ch = ind.valid ? code[ind.state] : "x";
      const p = per[i];
      if (ch === "B") p.bull++; else if (ch === "S") p.bear++; else if (ch === "N") p.neutral++; else p.invalid++;
      if (prev[i] !== undefined && prev[i] !== ch) p.flips++;
      prev[i] = ch;
      row += ch;
    });
    rows.push(row);
  }
  return { series: "fingerprintSeries", from: MIN_ENGINE_BARS, to: series.length, window: ENGINE_BARS, configId: engineConfigId(), hash: hash64(rows.join("\n")), perIndicator: per };
}

/** The whole vectors document. */
export function buildVectors() {
  return {
    format: VECTORS_FORMAT,
    engineVersion: ENGINE_VERSION,
    configId: engineConfigId(),
    engineBars: ENGINE_BARS,
    note: "Golden vectors for the Classic engine. Each input is a list of closed bars [open, high, low, close, volume]; bar i opens at t0 + i × intervalMs (UTC ms). "
      + "output is the engine's result on the last bar: per-indicator value, state and vote (+1, −1, 0; null = invalid or informational), the four voting blocs, "
      + "the efficiency ratio er and gate g, the score and its label. See docs/scoring-maths.md.",
    engineSource: engineSource(),
    stateTrace: stateTrace(),
    cases: VECTOR_CASES.map((def) => {
      const bars = caseBars(def);
      const input = { t0: bars[0].time, intervalMs: def.intervalMs, path: def.path, bars: bars.map((b) => [b.open, b.high, b.low, b.close, b.volume]) };
      return { id: def.id, note: def.note, input, output: computeCase(def, input) };
    }),
  };
}

/** Compact JSON: one bar or indicator per line, so a diff shows what changed. */
export function formatVectors(doc) {
  const lines = JSON.stringify(doc, null, 1).split("\n");
  // Collapse the innermost arrays/objects (bars, indicators, blocs) onto one line each.
  const text = lines.join("\n").replace(/\[\n\s*([^[\]{}]*?)\n\s*\]/g, (_m, inner) => `[${inner.split(/,\n\s*/).join(", ")}]`)
    .replace(/\{\n\s*([^[\]{}]*?)\n\s*\}/g, (_m, inner) => `{ ${inner.split(/,\n\s*/).join(", ")} }`);
  return text + "\n";
}

const outIdx = process.argv.indexOf("--write");
if (outIdx > 0) {
  const target = process.argv[outIdx + 1];
  if (!target) throw new Error("--write needs a path");
  const doc = buildVectors();
  const old = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : null;
  // Engine-source guard: the same ENGINE_VERSION must mean the same scoring code. Only a refactor proven to keep
  // every vector and the state trace identical may be re-pinned without a version bump.
  if (old && old.engineVersion === doc.engineVersion && old.engineSource?.hash && old.engineSource.hash !== doc.engineSource.hash) {
    const same = JSON.stringify(old.cases) === JSON.stringify(doc.cases) && old.stateTrace?.hash === doc.stateTrace.hash;
    if (!process.argv.includes("--refactor") || !same) {
      console.error(`Engine code changed but ENGINE_VERSION is still ${doc.engineVersion}. `
        + (process.argv.includes("--refactor") ? "--refactor refused: the vectors or the state trace changed, so behaviour changed. " : "")
        + "Bump ENGINE_VERSION in engine-config.ts (a new config id starts a new ledger cohort: owner decision) and run this again. "
        + "A refactor that keeps every output identical: run with --refactor.");
      process.exit(1);
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, formatVectors(doc));
  console.log(`wrote ${doc.cases.length} cases for engine ${doc.engineVersion} (${doc.configId}) to ${target}`);
}
