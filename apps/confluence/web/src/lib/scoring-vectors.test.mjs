// WP38 step 1 — golden test vectors for the Classic engine (docs/scoring-vectors/vectors.json).
// Run: node scripts/run-engine-tests.mjs scoring-vectors.test.mjs
// Regenerate after an INTENDED engine change: node scripts/gen-scoring-vectors.mjs
//
// Fails when
//   - the engine version or config id differs from the one the vectors were made with (engine-id guard),
//   - the seeded generator no longer produces the stored inputs,
//   - the live engine's output on any stored input differs in any field (per-indicator value / state / vote,
//     bloc results, efficiency ratio and gate, score, label, strength).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_VERSION, engineConfigId } from "./engine-config.ts";
import { VECTOR_CASES, caseBars, computeCase, buildVectors, VECTORS_FORMAT, stateTrace } from "./scoring-vectors.mjs";
import { engineSource } from "./engine-source.mjs";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};
/** First differing path between two JSON values ("" = equal). */
const diff = (a, b, path = "$") => {
  if (Object.is(a, b)) return "";
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return `${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array/object`;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) { const d = diff(a[k], b[k], `${path}.${k}`); if (d) return d; }
  return "";
};

const FILE = join(process.cwd(), "..", "..", "..", "docs", "scoring-vectors", "vectors.json");
ok("docs/scoring-vectors/vectors.json exists", existsSync(FILE), FILE);
const stored = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { cases: [] };

console.log("\n# Engine-id guard");
const liveId = engineConfigId();
ok("live engine is 2.4.0 / 5c30b5c39f5ba3f2 (this WP changes no scoring)", ENGINE_VERSION === "2.4.0" && liveId === "5c30b5c39f5ba3f2", `${ENGINE_VERSION} ${liveId}`);
ok("vectors were made with the live engine version", stored.engineVersion === ENGINE_VERSION,
  `vectors ${stored.engineVersion}, engine ${ENGINE_VERSION} — regenerate with node scripts/gen-scoring-vectors.mjs`);
ok("vectors were made with the live config id", stored.configId === liveId,
  `vectors ${stored.configId}, engine ${liveId} — regenerate with node scripts/gen-scoring-vectors.mjs`);
ok("format version", stored.format === VECTORS_FORMAT, String(stored.format));

console.log("\n# Cases");
ok("every defined case is stored, in order", JSON.stringify(stored.cases.map((c) => c.id)) === JSON.stringify(VECTOR_CASES.map((c) => c.id)),
  stored.cases.map((c) => c.id).join(","));
for (const def of VECTOR_CASES) {
  const s = stored.cases.find((c) => c.id === def.id);
  if (!s) { ok(`${def.id}: stored`, false); continue; }
  const bars = caseBars(def);
  const din = diff(s.input.bars, bars.map((b) => [b.open, b.high, b.low, b.close, b.volume]));
  ok(`${def.id}: seeded generator reproduces the stored ${bars.length} bars`, !din && s.input.t0 === bars[0].time && s.input.intervalMs === def.intervalMs, din);
  const live = computeCase(def, s.input);
  const dout = diff(s.output, live);
  ok(`${def.id}: live engine output equals the vector`, !dout, dout);
}

console.log("\n# Edge cases are covered");
const out = Object.fromEntries(stored.cases.map((c) => [c.id, c.output]));
ok("warm-up: some indicators null (invalid) on a short series", (out["warm-up-40"]?.indicators ?? []).some((i) => !i.valid && i.value === null));
ok("too short for the window: not usable, suppressed", out["short-60"]?.usable === false && out["short-60"]?.suppressed === true);
const flatInd = (id) => out["flat"]?.indicators.find((i) => i.id === id);
ok("flat prices: NEUTRAL; ADX invalid (ATR 0); Supertrend votes −1 (close = ST is not above it); RSI 50, Williams −50",
  out["flat"]?.master === "NEUTRAL" && flatInd("adx")?.valid === false && flatInd("supertrend")?.vote === -1 && flatInd("rsi")?.value === 50 && flatInd("williams")?.value === -50,
  JSON.stringify(["adx", "supertrend", "rsi", "williams"].map(flatInd)));
ok("low-volatility cap: a STRONG score (|score| ≥ 70) shown as MODERATE", Math.abs(out["trend-down"]?.score) >= 70 && out["trend-down"]?.strength === "MODERATE" && out["trend-down"]?.lowVolatility === true);
ok("strong trend: gate g = 1 (mean reversion weight 0) and a STRONG BUY", out["trend-up"]?.g === 1 && out["trend-up"]?.master === "BULLISH" && out["trend-up"]?.strength === "STRONG",
  JSON.stringify([out["trend-up"]?.g, out["trend-up"]?.master, out["trend-up"]?.strength]));
ok("range: gate g = 0 (mean reversion at full weight)", out["range"]?.g === 0, String(out["range"]?.g));
{
  // The planted gap must add an open gap: compare with the same seed and path without it (gap 0 keeps the RNG in step).
  const gapDef = VECTOR_CASES.find((c) => c.id === "gap-up");
  const plain = { ...gapDef, gap: 0 };
  const plainBars = caseBars(plain);
  const plainOut = computeCase(plain, { t0: plainBars[0].time, intervalMs: plain.intervalMs, bars: plainBars.map((b) => [b.open, b.high, b.low, b.close, b.volume]) });
  const withGap = out["gap-up"]?.indicators.find((i) => i.id === "fvg")?.value ?? 0;
  const without = plainOut.indicators.find((i) => i.id === "fvg")?.value ?? 0;
  ok("gap: the planted 6 % gap adds an open fair-value gap (vs the same series without it)", withGap > without, `${withGap} vs ${without}`);
}
ok("no volume: the four volume voters are excluded", ["vwap", "obv", "cmf", "mfi"].every((id) => out["no-volume"]?.indicators.find((i) => i.id === id)?.valid === false));
ok("long series: scored on exactly ENGINE_BARS = 1000 bars", out["window-1100"]?.warmBars === 1000);

console.log("\n# State trace: every indicator's state on every bar of the engine's fingerprint series");
// Pinned per engine id. A threshold change that flips any indicator on any of the 1,021 bars fails here even when the
// config id and the last-bar vectors do not move (the config id samples only a few aggregate outputs).
const trace = stateTrace();
ok("vectors carry a state trace for this engine", !!stored.stateTrace && stored.stateTrace.configId === liveId, stored.stateTrace?.configId);
if (stored.stateTrace) {
  ok("state trace covers the same bars", stored.stateTrace.from === trace.from && stored.stateTrace.to === trace.to && stored.stateTrace.window === trace.window,
    JSON.stringify([stored.stateTrace.from, stored.stateTrace.to, stored.stateTrace.window]));
  const changed = trace.perIndicator.filter((p, i) => JSON.stringify(p) !== JSON.stringify(stored.stateTrace.perIndicator[i])).map((p) => p.id);
  ok("state trace hash unchanged (no indicator flipped on any bar)", stored.stateTrace.hash === trace.hash,
    `stored ${stored.stateTrace.hash}, live ${trace.hash}; indicators whose counts differ: ${changed.join(", ") || "none (an exact-boundary change)"}`);
}

console.log("\n# Engine-source guard (comments and whitespace ignored)");
const src = engineSource();
ok("vectors carry the engine-source hash", !!stored.engineSource?.hash, "");
if (stored.engineSource?.hash) {
  const changedParts = src.parts.filter((p) => stored.engineSource.parts?.find((q) => q.name === p.name)?.hash !== p.hash).map((p) => p.name);
  ok("engine source unchanged for ENGINE_VERSION " + ENGINE_VERSION, stored.engineVersion !== ENGINE_VERSION || stored.engineSource.hash === src.hash,
    `engine code changed in ${changedParts.join(", ")} while ENGINE_VERSION is still ${ENGINE_VERSION}. Bump ENGINE_VERSION in engine-config.ts `
      + "(new config id = new ledger cohort; owner decision) and run node scripts/gen-scoring-vectors.mjs; a refactor that keeps every vector and the "
      + "state trace identical can be re-pinned with node scripts/gen-scoring-vectors.mjs --refactor");
}

console.log("\n# Rebuild is deterministic");
const a = JSON.stringify(buildVectors());
ok("two builds are identical", a === JSON.stringify(buildVectors()));
ok("a fresh build equals the stored file", a === JSON.stringify(stored));

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
