// WP38 step 1 — the scoring-maths table (scoring-maths.ts) against the live engine.
// Run: node scripts/run-engine-tests.mjs scoring-maths.test.mjs
//
// The table is what the in-app "Scoring maths" page and docs/scoring-maths.md show. This suite proves it
// describes the engine as the code runs it:
//   1. its order, ids, names, blocs and categories equal INDICATORS / VOTING_SLOT_IDS / VOTING_INDICATORS
//      and what runConfluence actually returns;
//   2. every parameter, vote rule and validity rule quotes a fragment found verbatim in that indicator's
//      function in indicators.ts (or fvg.ts), and every number in its text occurs in that fragment;
//   3. the page model reads the engine constants (bands, gate, window, ids) and not copies of them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INDICATORS, VOTING_SLOT_IDS, VOTING_BLOCS, runConfluence, NEUTRAL_BAND, STRONG_BAND, MIN_VALID_VOTING_SHARE,
  LOW_VOLATILITY_PERCENTILE, ER_PERIOD, ER_GATE_LOW, ER_GATE_HIGH,
} from "./indicators.ts";
import { VOTING_INDICATORS } from "./scoring-profile.ts";
import { ENGINE_VERSION, ENGINE_BARS, MIN_ENGINE_BARS, engineConfigId, fingerprintSeries } from "./engine-config.ts";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2.ts";
import { FVG_DEFAULTS } from "./fvg.ts";
import { SCORING_MATHS, scoringMathsModel, SCORING_MATHS_DOC_PATH, SCORING_MATHS_DOC_URL } from "./scoring-maths.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};

const LIB = join(process.cwd(), "src", "lib");
const SRC = { "indicators.ts": readFileSync(join(LIB, "indicators.ts"), "utf8"), "fvg.ts": readFileSync(join(LIB, "fvg.ts"), "utf8") };
/** Source text of `export function <fn>(…) { … }` in indicators.ts (up to the closing brace at column 0). */
const body = (fn) => {
  const src = SRC["indicators.ts"];
  const start = src.indexOf(`export function ${fn}(`);
  if (start < 0) return "";
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end + 2);
};
const numbers = (text) => (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
const numbersIn = (text, code) => {
  const have = new Set(numbers(code));
  return numbers(text).filter((x) => !have.has(x));
};

console.log("\n# Order, ids and names");
ok("21 rows, one per INDICATORS calculator", SCORING_MATHS.length === 21 && INDICATORS.length === 21, String(SCORING_MATHS.length));
ok("18 voting rows, 3 informational", SCORING_MATHS.filter((r) => r.voting).length === 18 && SCORING_MATHS.filter((r) => !r.voting).length === 3);
ok("row i is INDICATORS[i] (function name)", SCORING_MATHS.every((r, i) => INDICATORS[i].name === r.fn), SCORING_MATHS.map((r, i) => `${r.fn}/${INDICATORS[i]?.name}`).join(" "));
ok("voting ids follow VOTING_SLOT_IDS (null = informational)",
  SCORING_MATHS.every((r, i) => (r.voting ? VOTING_SLOT_IDS[i] === r.id : VOTING_SLOT_IDS[i] === null)));
const votingRows = SCORING_MATHS.filter((r) => r.voting);
ok("voting ids and names equal VOTING_INDICATORS (scoring-profile.ts)",
  JSON.stringify(votingRows.map((r) => [r.id, r.name]).sort()) === JSON.stringify(VOTING_INDICATORS.map((v) => [v.id, v.name]).sort()));
ok("ids are unique", new Set(SCORING_MATHS.map((r) => r.id)).size === 21);

console.log("\n# Blocs, categories and names as the engine returns them");
const series = fingerprintSeries();
const run = runConfluence(series.slice(0, 600), { volumeAvailable: true, intervalMs: 3_600_000 });
ok("engine returns 21 results", run.indicators.length === 21);
for (const [i, r] of SCORING_MATHS.entries()) {
  const got = run.indicators[i];
  ok(`${r.id}: bloc ${r.bloc}, category ${r.category}, ${r.voting ? "votes" : "informational"}`,
    got.bloc === r.bloc && got.category === r.category && !!got.informational === !r.voting && r.resultNames.includes(got.name),
    `${got.bloc}/${got.category}/${got.informational}/${got.name}`);
}
ok("bloc membership 9/4/3/2 over the four voting blocs", JSON.stringify(VOTING_BLOCS.map((b) => votingRows.filter((r) => r.bloc === b).length)) === "[9,4,2,3]"
  && VOTING_BLOCS.join() === "trend,meanReversion,breakout,flow", VOTING_BLOCS.map((b) => votingRows.filter((r) => r.bloc === b).length).join("/"));
ok("informational rows sit in the non-voting volatility bloc", SCORING_MATHS.filter((r) => !r.voting).every((r) => r.bloc === "volatility"));

console.log("\n# Warm-up: fewest bars for a valid result");
for (const [i, r] of SCORING_MATHS.entries()) {
  const fn = INDICATORS[i];
  const ctx = { intervalMs: 3_600_000 };
  // A calculator that throws counts as invalid, as in runConfluence (VWAP throws on an empty series).
  const valid = (n) => { try { return fn(series.slice(0, n), ctx).valid; } catch { return false; } };
  const at = valid(r.minBars);
  const below = r.minBars > 0 ? valid(r.minBars - 1) : false;
  ok(`${r.id}: valid from ${r.minBars} bars, not before`, at === true && below === false, `${r.minBars}: ${at}, ${r.minBars - 1}: ${below}`);
}

console.log("\n# Every rule quotes the code verbatim");
for (const r of SCORING_MATHS) {
  const fnSrc = body(r.fn);
  ok(`${r.id}: function ${r.fn} found`, fnSrc.length > 0);
  const where = (src) => (src ? SRC[src] : fnSrc);
  for (const p of r.params) {
    const inSrc = where(p.src).includes(p.code);
    ok(`${r.id}: parameter ${p.name} = ${p.value} — "${p.code}"`, inSrc && numbers(p.code).includes(p.value), inSrc ? "value not in fragment" : "fragment not in source");
  }
  for (const [kind, rule] of [["+1", r.bull], ["−1", r.bear], ["valid", r.valid]]) {
    if (!rule) { ok(`${r.id}: no ${kind} rule (informational)`, !r.voting && kind !== "valid"); continue; }
    const codes = Array.isArray(rule.code) ? rule.code : [rule.code];
    const missing = codes.filter((c) => !fnSrc.includes(c));
    ok(`${r.id}: ${kind} "${rule.text}" quotes ${codes.length} fragment(s) of ${r.fn}`, missing.length === 0, missing.join(" | "));
    const extra = numbersIn(rule.text, codes.join(" "));
    ok(`${r.id}: ${kind} numbers appear in the code`, extra.length === 0, extra.join(","));
  }
  ok(`${r.id}: has a formula`, typeof r.formula === "string" && r.formula.length > 10);
}
ok("FVG value is documented as capped at maxZones (review M-1)", (() => {
  const fvg = SCORING_MATHS.find((r) => r.id === "fvg");
  const cap = fvg.params.find((p) => p.name === "maxZones");
  return cap?.value === FVG_DEFAULTS.maxZones && fvg.formula.includes(`at most the ${FVG_DEFAULTS.maxZones} most recent`);
})());
ok("FVG parameters equal FVG_DEFAULTS", (() => {
  const fvg = SCORING_MATHS.find((r) => r.id === "fvg");
  return fvg.params.every((p) => FVG_DEFAULTS[p.name] === p.value);
})());

console.log("\n# Page model reads the live constants");
const m = scoringMathsModel();
ok("engine version and config id", m.engineVersion === ENGINE_VERSION && m.configId === engineConfigId() && m.configId === "5c30b5c39f5ba3f2", m.configId);
ok("Confluence v2 named as a separate score with its own id", m.v2.version === V2_ENGINE_VERSION && m.v2.configId === v2ConfigId() && m.v2.configId !== m.configId, m.v2.configId);
ok("bands, gate, window", m.neutralBand === NEUTRAL_BAND && m.strongBand === STRONG_BAND && m.erPeriod === ER_PERIOD && m.erGateLow === ER_GATE_LOW
  && m.erGateHigh === ER_GATE_HIGH && m.engineBars === ENGINE_BARS && m.minEngineBars === MIN_ENGINE_BARS
  && m.minValidShare === MIN_VALID_VOTING_SHARE && m.lowVolatilityPercentile === LOW_VOLATILITY_PERCENTILE);
ok("minimum valid voters = ceil(18 × 0.7) = 13", m.minValid === Math.ceil(18 * MIN_VALID_VOTING_SHARE) && m.minValid === 13, String(m.minValid));
ok("model rows are the table rows", m.indicators === SCORING_MATHS);
ok("model blocs: four voting blocs with members, mean reversion weighted 1 − g",
  m.blocs.length === 4 && m.blocs.map((b) => b.members.length).join("/") === "9/4/2/3"
    && m.blocs.every((b) => (b.bloc === "meanReversion" ? b.gated : !b.gated)), JSON.stringify(m.blocs.map((b) => [b.bloc, b.members.length, b.gated])));
ok("document path and link", SCORING_MATHS_DOC_PATH === "docs/scoring-maths.md" && SCORING_MATHS_DOC_URL.endsWith("/docs/scoring-maths.md") && SCORING_MATHS_DOC_URL.startsWith("https://"));
ok("engine id unchanged after importing scoring-maths", engineConfigId() === "5c30b5c39f5ba3f2", engineConfigId());

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
