// v2.9 (WP32): scanner rules — which higher timeframes to build or fetch, venue limits, row evaluation, regime tags.
// Run: node scripts/run-engine-tests.mjs rule-scan.test.mjs
import { validateRuleSet, ruleId } from "./conditions.ts";
import { UPBIT_ORIGIN_WINDOW_MS } from "./upbit.ts";
import { COINSPH_MIN_SPACING_MS } from "./coinsph.ts";
import {
  HTF_MIN_BARS, RULE_FETCH_BUDGET, ALT_VENUES, canResample, htfFromBase, venuePaceMs, fetchEstimate,
  evaluateRow, missingTfs, regimeOf, ruleNeedsFetch, rebaseRules,
  levelsChoices, effectiveLevels, swingLevelParams,
} from "./rule-scan.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H = 3_600_000;
const T0 = Date.UTC(2025, 0, 6);
const line = (n, start, step, iv = H) => Array.from({ length: n }, (_, i) => {
  const c = start + i * step, o = c - step;
  return { time: T0 + i * iv, open: o, high: Math.max(o, c) + Math.abs(step) * 0.1, low: Math.min(o, c) - Math.abs(step) * 0.1, close: c, volume: 1000 };
});
const flat = (n, iv = H) => Array.from({ length: n }, (_, i) => ({ time: T0 + i * iv, open: 100, high: 100.5, low: 99.5, close: 100 + (i % 2 ? 0.01 : -0.01), volume: 1000 }));
const c = (kind, params, extra = {}) => ({ kind, params, ...extra });
const rs = (items, tfs = ["1h"], op = "all") => ({ v: 1, name: "t", tfs, root: { op, items } });

console.log("\n# resampling plan");
ok("HTF_MIN_BARS is 250 (EMA 200 plus margin)", HTF_MIN_BARS === 250);
ok("1h → 4h from 1,000 bars (250 bars) is built locally", canResample("1h", "4h", 1000));
ok("1h → 4h from 900 bars (225) is fetched", !canResample("1h", "4h", 900));
ok("1h → 1d from 1,000 bars (41) is fetched", !canResample("1h", "1d", 1000));
ok("15m → 1h from 1,000 bars is built locally", canResample("15m", "1h", 1000));
ok("4h → 6h is not a whole multiple: fetched", !canResample("4h", "6h", 5000));
ok("unknown timeframe never resamples", !canResample("1h", "3h", 5000) && !canResample("1M", "1w", 5000));
{
  const k = line(1000, 100, 0.1);
  const h4 = htfFromBase(k, "1h", "4h");
  ok("htfFromBase builds complete 4h bars from 1h", h4 && h4.length === 250 && h4.every((b) => b.time % (4 * H) === 0), h4 && h4.length);
  ok("htfFromBase returns null when it cannot build enough bars", htfFromBase(k, "1h", "1d") === null);
}

console.log("\n# venue limits");
ok("Upbit (pacing not known yet) counts as tight: one request per origin window", venuePaceMs("upbit") === UPBIT_ORIGIN_WINDOW_MS);
ok("Coins.ph is tight: its minimum spacing", venuePaceMs("coinsph") === COINSPH_MIN_SPACING_MS);
ok("Binance, OKX, Bybit, Gate.io are not tight", ["binance", "okx", "bybit-spot", "gate"].every((s) => venuePaceMs(s) === null));
ok("alternatives offered: Binance, OKX, Bybit, Gate.io", JSON.stringify(ALT_VENUES) === JSON.stringify(["binance", "okx", "bybit-spot", "gate"]));
{
  const e = fetchEstimate("upbit", 40);
  ok("estimate on Upbit: 40 series → 40 requests, 40 × window", e.requests === 40 && e.ms === 40 * UPBIT_ORIGIN_WINDOW_MS && e.tight);
  const b = fetchEstimate("binance", 40);
  ok("estimate on Binance: not tight, no time promise", !b.tight && b.ms === null);
  ok("ask first on a tight venue, or above the budget elsewhere",
    ruleNeedsFetch("upbit", 1) === "ask" && ruleNeedsFetch("binance", RULE_FETCH_BUDGET) === "fetch" && ruleNeedsFetch("binance", RULE_FETCH_BUDGET + 1) === "ask" && ruleNeedsFetch("binance", 0) === "none");
}

console.log("\n# row evaluation");
{
  const up = line(300, 100, 0.5);
  const conf = { master: "BULLISH", strength: "STRONG", score: 72, suppressed: false, indicators: [] };
  const row = { klines: up, confluence: conf };
  const r1 = evaluateRow(rs([c("ma", { type: "ema", len: 20, side: "below" }), c("supertrend", { dir: "up" }, { tf: 1 })], ["1h", "4h"]), row, () => undefined);
  ok("a false base condition decides an all-group without the higher timeframe", r1.value === false && missingTfs(r1).length === 0);
  const rule = rs([c("ma", { type: "ema", len: 20, side: "above" }), c("supertrend", { dir: "up" }, { tf: 1 })], ["1h", "4h"]);
  const r2 = evaluateRow(rule, row, () => undefined);
  ok("an undecided row names the timeframes it needs", r2.value === null && JSON.stringify(missingTfs(r2)) === "[1]", JSON.stringify(r2));
  const h4 = line(300, 100, 2, 4 * H).map((b, i) => ({ ...b, time: up.at(-1).time + H - (300 - i) * 4 * H }));
  const r3 = evaluateRow(rule, row, (j) => (j === 1 ? h4 : undefined));
  ok("with the higher timeframe supplied it is answered", r3.value === true, JSON.stringify(r3.conditions));
  ok("engine-backed base condition reads the row's own result (last bar)", evaluateRow(rs([c("signal", { min: 2 })]), row, () => undefined).value === true &&
    evaluateRow(rs([c("score", { op: "gte", x: 80 })]), row, () => undefined).value === false);
  ok("engine-backed higher-timeframe condition uses the engine callback", evaluateRow(rs([c("score", { op: "gte", x: 10 }, { tf: 1 })], ["1h", "4h"]), row,
    (j) => (j === 1 ? h4 : undefined), { engineFor: () => (i) => (i === h4.length - 1 ? { ...conf, score: 30 } : null) }).value === true);
}

console.log("\n# regime tags");
ok("straight uptrend → bull", regimeOf(line(300, 100, 0.5), "1h") === "bull");
ok("straight downtrend → bear", regimeOf(line(300, 300, -0.5), "1h") === "bear");
ok("flat zigzag → squeeze (checked before range)", regimeOf(flat(300), "1h") === "squeeze");
ok("too few bars → null", regimeOf(line(30, 100, 0.5), "1h") === null);
// v2.10 (F1, K-Dense MTF audit): while the bull/bear presets are still warming up (EMA 200), a squeeze or range tag
// would be a guess about a young pair's bias — no tag instead.
ok("warm-up (150 bars, flat) → null, not squeeze", regimeOf(flat(150), "1w") === null, String(regimeOf(flat(150), "1w")));

console.log("\n# rebase on a timeframe change");
{
  const r = rs([c("rsi", { lo: 30, hi: 50 }), c("macd", { side: "above" }, { tf: 1 }), c("adx", { op: "gte", x: 20 }, { tf: 2 })], ["1h", "4h", "1d"]);
  ok("same base: unchanged", rebaseRules(r, "1h") === r);
  const r4 = rebaseRules(r, "4h");
  ok("base 1h → 4h: the 4h timeframe and its conditions go, 1d shifts to index 1", JSON.stringify(r4.tfs) === '["4h","1d"]' &&
    r4.root.items.length === 2 && r4.root.items[1].kind === "adx" && r4.root.items[1].tf === 1, JSON.stringify(r4));
  const r1d = rebaseRules(r, "1w");
  ok("base above every higher timeframe: only base conditions stay", JSON.stringify(r1d.tfs) === '["1w"]' && r1d.root.items.length === 1);
  ok("all conditions gone → null", rebaseRules(rs([c("macd", { side: "above" }, { tf: 1 })], ["1h", "4h"]), "1d") === null);
  // v2.10 (K-Dense MTF H-1): a ladder-A rule handed to a 4h scan loses its 1h and 4h parts — why the view never hands it
  // over unless the scan runs on 15m. swingLevel's `levels` index is re-indexed (or dropped) like `tf`.
  const ladderA = rs([c("supertrend", { dir: "up", event: "flip" }), c("swingLevel", { dir: "up", levels: 1 }), c("swingLevel", { dir: "up", levels: 3 }),
    c("signal", { min: 1 }, { tf: 2 }), c("signal", { min: 0 }, { tf: 3 })], ["15m", "1h", "4h", "1d"]);
  const a4 = rebaseRules(ladderA, "4h");
  ok("rebaseRules(ladderA, 4h).tfs = [4h, 1d]", JSON.stringify(a4.tfs) === '["4h","1d"]', JSON.stringify(a4.tfs));
  const sl = a4.root.items.filter((x) => x.kind === "swingLevel");
  ok("a swingLevel on a dropped levels timeframe goes; one on 1d is re-indexed to 1", sl.length === 1 && sl[0].params.levels === 1, JSON.stringify(sl));
  ok("the rebased ladder still validates", validateRuleSet(a4).ok, validateRuleSet(a4).errors.join("; "));
}

console.log("\n# a base condition that reads a higher timeframe (swingLevel levels) asks for it");
{
  const k = line(300, 100, 0.5);
  const r = evaluateRow(rs([c("swingLevel", { dir: "up", levels: 1 })], ["1h", "4h"]), { klines: k, confluence: null }, () => undefined);
  ok("missingTfs names the levels' timeframe", JSON.stringify(missingTfs(r)) === "[1]", JSON.stringify(r.conditions));
}
// M2: a swingLevel whose own timeframe AND levels timeframe are both missing names both at once, so one fetch round
// loads both (before, the levels timeframe was found only on the next scan).
{
  const k = line(300, 100, 0.5);
  const rule = rs([c("swingLevel", { dir: "up", levels: 2 }, { tf: 1 })], ["1h", "4h", "1d"]);
  const r = evaluateRow(rule, { klines: k, confluence: null }, () => undefined);
  ok("swingLevel tf 1, levels 2, neither loaded -> missingTfs [1,2]", JSON.stringify(missingTfs(r)) === "[1,2]", JSON.stringify(r.conditions));
  const h4 = line(300, 100, 2, 4 * H).map((b, i) => ({ ...b, time: k.at(-1).time + H - (300 - i) * 4 * H }));
  const r2 = evaluateRow(rule, { klines: k, confluence: null }, (j) => (j === 1 ? h4 : undefined));
  ok("with tf 1 loaded, only the levels timeframe is still named", JSON.stringify(missingTfs(r2)) === "[2]", JSON.stringify(r2.conditions));
  const d1 = line(300, 100, 2, 24 * H).map((b, i) => ({ ...b, time: k.at(-1).time + H - (300 - i) * 24 * H }));
  const r3 = evaluateRow(rule, { klines: k, confluence: null }, (j) => (j === 2 ? d1 : undefined));
  ok("with only the levels timeframe loaded, tf 1 is named", JSON.stringify(missingTfs(r3)) === "[1]", JSON.stringify(r3.conditions));
  const same = rs([c("swingLevel", { dir: "up" }, { tf: 1 })], ["1h", "4h"]);
  ok("levels = own timeframe (default) -> just that timeframe", JSON.stringify(missingTfs(evaluateRow(same, { klines: k, confluence: null }, () => undefined))) === "[1]");
}

console.log("\n# M3: the condition editor's \"Levels from\" (swingLevel)");
{
  ok("choices start at the condition's own timeframe", JSON.stringify(levelsChoices(4, 0)) === "[0,1,2,3]" && JSON.stringify(levelsChoices(4, 2)) === "[2,3]" && JSON.stringify(levelsChoices(2, 1)) === "[1]");
  ok("no choice left -> empty", levelsChoices(2, 2).length === 0);
  ok("the default (nothing chosen) is the condition's own timeframe", effectiveLevels(undefined, 1) === 1 && effectiveLevels(undefined, 0) === 0);
  ok("a choice below the condition's timeframe moves up to it", effectiveLevels(0, 1) === 1 && effectiveLevels(3, 1) === 3);
  ok("levels equal to the own timeframe are omitted", JSON.stringify(swingLevelParams({ dir: "up", size: "medium", levels: 1 }, 1)) === JSON.stringify({ dir: "up", size: "medium" }));
  ok("levels above the own timeframe are kept", JSON.stringify(swingLevelParams({ dir: "up", size: "medium", levels: 2 }, 1)) === JSON.stringify({ dir: "up", size: "medium", levels: 2 }));
  // Scenario A: "Reclaimed a swing low", Timeframe 1h on a [15m, 1h] rule, "Levels from" left at its default.
  const tfs = ["15m", "1h"];
  const p = swingLevelParams({ dir: "up", size: "medium" }, 1);
  const v = validateRuleSet({ v: 1, tfs, root: { op: "all", items: [{ kind: "swingLevel", params: p, tf: 1 }] } });
  ok("scenario A: the default on a higher timeframe validates", v.ok, JSON.stringify(v.errors));
  // Scenario B: the editor's rule and the same logic written without `levels` have one fingerprint.
  const ed = { v: 1, tfs, root: { op: "all", items: [{ kind: "swingLevel", params: swingLevelParams({ dir: "up", size: "medium", levels: 0 }, 0) }] } };
  const hand = { v: 1, tfs, root: { op: "all", items: [{ kind: "swingLevel", params: { dir: "up", size: "medium" } }] } };
  ok("scenario B: same logic, same ruleId", ruleId(ed, "x") === ruleId(hand, "x"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
