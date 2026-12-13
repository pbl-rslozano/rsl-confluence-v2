// v2.10 (WP40): guided first run — the multi-timeframe preset, the tour's strategies, the replay of a forward test's
// rule on past candles (same pass rule as forward tests) and the tour's Lab runner (no Strategy Lab trial).
// Run: node scripts/run-engine-tests.mjs tour.test.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateRuleSet } from "./conditions.ts";
import { PRESETS, MTF_PRESETS, mtfPresetRuleSet } from "./conditions-presets.ts";
import { validateStrategy } from "./strategy.ts";
import { PREREG_MIN_DAYS } from "./signal-ledger.ts";
import { FT_MIN_TRADES, forwardProgress, mergeShadow, shadowTrades, startForwardTest } from "./forward-test.ts";
import { TOUR_KEY, markTourOffer, readTourState, writeTourState } from "./tour-state.ts";
import { TOUR_REPLAY_WARMUP_BARS, TourUnsupportedError, replayForwardRule, runTourLab, tourHigherTf, tourScanRuleSet, tourStrategies, tourSupport } from "./tour.ts";
import { INTERVAL_MS } from "./market-client.ts";
import { forwardHeartbeat, forwardKey } from "./forward-run.ts";
import { costsForPair } from "./ledger-metrics.ts";
import { chartRead } from "./chart-read.ts";
import { runBacktestAsync } from "./report-runner.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H4 = 4 * 3_600_000, DAY = 86_400_000, T0 = Date.UTC(2025, 0, 6);
const COSTS = { feeBps: 10, slipBps: 5, fundingBpsPer8h: 0 };

/** `n` bars of `step`, each closing `drift` (fraction) above its open, with a small wick. */
function trend(n, drift, step = H4, t0 = T0) {
  const out = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p; p = o * (1 + drift);
    out.push({ time: t0 + i * step, open: o, high: Math.max(o, p) * 1.0005, low: Math.min(o, p) * 0.9995, close: p, volume: 1000 });
  }
  return out;
}
/** Long every bar (any change over one bar), out after `maxBars`, stop far away. */
const always = (tf, maxBars = 1) => ({ v: 1, name: "fixture", side: "long", entry: { v: 1, tfs: [tf], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: -100 } }] } },
  exit: null, stopAtr: 10, takeProfitR: null, maxBars, riskPct: 0.5, maxOpen: 3 });

console.log("\n# multi-timeframe preset (L-5)");
{
  ok("the five single-timeframe presets are unchanged", PRESETS.length === 5);
  const mtf = MTF_PRESETS.find((p) => p.id === "mtfBullTrend");
  ok("a multi-timeframe preset exists", !!mtf);
  const rs = mtfPresetRuleSet("mtfBullTrend", ["4h", "1d"]);
  const v = validateRuleSet(rs);
  ok("validateRuleSet accepts it on [4h, 1d]", v.ok, v.errors.join("; "));
  const flat = rs.root.items.filter((x) => !("op" in x));
  ok("it has a higher-timeframe condition (tf: 1)", flat.some((x) => x.tf === 1));
  ok("its scan-timeframe part is the Bullish trend preset", JSON.stringify(flat.filter((x) => (x.tf ?? 0) === 0)) === JSON.stringify(PRESETS.find((p) => p.id === "bullTrend").root.items));
  let threw = false; try { mtfPresetRuleSet("mtfBullTrend", ["4h"]); } catch { threw = true; }
  ok("it cannot be used on one timeframe", threw);
  ok("the tour scans 4h with 1d, 1h with 4h, 15m with 1h, 1d with 1w", tourHigherTf("4h") === "1d" && tourHigherTf("1h") === "4h" && tourHigherTf("15m") === "1h" && tourHigherTf("1d") === "1w");
  ok("no higher timeframe above 1w", tourHigherTf("1w") === null && tourScanRuleSet("1w") === null);
  const tour = tourScanRuleSet("4h");
  ok("the tour's scan rule set is the preset on [4h, 1d]", JSON.stringify(tour.tfs) === JSON.stringify(["4h", "1d"]) && validateRuleSet(tour).ok);
}

console.log("\n# the tour's two strategies (D5)");
{
  const s = tourStrategies("4h");
  ok("two strategies: one trend, one mean-reversion", s.length === 2 && s[0].kind === "trend" && s[1].kind === "meanReversion");
  ok("both are valid, long, on the scan timeframe", s.every((x) => validateStrategy(x.strategy).ok && x.strategy.side === "long" && x.strategy.entry.tfs.join() === "4h"));
  ok("both are labelled tour", s.every((x) => /^Tour · /.test(x.strategy.name)));
}

console.log("\n# replay of a forward test's rule on past candles (M-5)");
{
  const pass = replayForwardRule(always("4h"), [{ pair: "UPUSDT", klines: trend(1000, 0.005), costs: COSTS, assetClass: "crypto" }], { tf: "4h", source: "binance" });
  ok("a fixture that passes shows PASS", pass.status === "passed", JSON.stringify(pass));
  ok("…with at least 30 closed trades and mean net above 0 after costs", pass.status === "passed" && pass.closed >= FT_MIN_TRADES && pass.avgNet > 0);
  ok("the window is 90 days ending at the newest close", pass.status === "passed" && pass.to - pass.from === PREREG_MIN_DAYS * DAY && pass.to === T0 + 1000 * H4);
  ok("the rule is the forward test's rule", pass.status === "passed" && pass.rule.minTrades === FT_MIN_TRADES && pass.rule.minAvgNet === 0);

  const fail = replayForwardRule(always("4h"), [{ pair: "DNUSDT", klines: trend(1000, -0.005), costs: COSTS, assetClass: "crypto" }], { tf: "4h", source: "binance" });
  ok("a fixture that fails shows FAIL", fail.status === "failed" && fail.closed >= FT_MIN_TRADES && fail.avgNet < 0, JSON.stringify(fail));

  const few = replayForwardRule(always("1d", 10), [{ pair: "UPUSDT", klines: trend(400, 0.01, DAY), costs: COSTS, assetClass: "crypto" }], { tf: "1d", source: "binance" });
  ok("fewer than 30 trades is not a pass (even with mean net above 0)", few.status === "failed" && few.closed < FT_MIN_TRADES && few.avgNet > 0, JSON.stringify(few));

  const short = replayForwardRule(always("4h"), [{ pair: "UPUSDT", klines: trend(300, 0.005), costs: COSTS, assetClass: "crypto" }], { tf: "4h", source: "binance" });
  ok("candles shorter than the window plus warm-up: not decided, not a pass", short.status === "short" && short.pairs === 0, JSON.stringify(short));
  ok("warm-up is 250 candles before the window", TOUR_REPLAY_WARMUP_BARS === 250);

  // The verdict is forward-test.ts's own: the same ForwardTest, shadow log and progress give the same answer.
  const k = trend(1000, 0.005), end = k.at(-1).time + H4;
  const ft = startForwardTest(always("4h"), { name: "x", source: "binance", tf: "4h", universe: ["UPUSDT"], now: end - PREREG_MIN_DAYS * DAY });
  const log = mergeShadow([], shadowTrades(ft, "UPUSDT", [{ k, intervalMs: H4 }], COSTS), ft);
  const fp = forwardProgress(ft, log, end);
  ok("same status and counts as forwardProgress on the equivalent forward test", pass.status === fp.status && pass.closed === fp.closed && pass.avgNet === fp.avgNet, JSON.stringify(fp));

  const mixed = replayForwardRule(always("4h"), [
    { pair: "UPUSDT", klines: trend(1000, 0.005), costs: COSTS, assetClass: "crypto" },
    { pair: "NEWUSDT", klines: trend(300, 0.005, H4, T0 + 700 * H4), costs: COSTS, assetClass: "crypto" }, // listed later: same newest candle, 300 candles
  ], { tf: "4h", source: "binance" });
  ok("pairs without enough candles are left out and counted", mixed.status === "passed" && mixed.pairs === 1 && mixed.left === 1);
}

console.log("\n# the tour's Lab runner registers no trial (M-5, P-32)");
{
  const seen = [];
  const backtest = async (req) => { seen.push(req); return { id: "x", trades: [], summary: { trades: 0 } }; };
  const out = await runTourLab({ strategies: tourStrategies("4h"), assets: [], profile: null, backtest });
  ok("one backtest per strategy, each with trials: 1", seen.length === 2 && seen.every((r) => r.trials === 1) && out.length === 2);
  ok("each run is labelled tour", seen.every((r) => /^Tour · /.test(r.strategy.name)));
  const src = readFileSync(fileURLToPath(new URL("./tour.ts", import.meta.url)), "utf8");
  ok("the tour library never registers a trial", !/registerTrial|\.trials\(/.test(src));
}

console.log("\n# every scan timeframe the app offers, Monthly included (review I-1)");
{
  const tfs = Object.keys(INTERVAL_MS);
  ok("the app's 13 scan timeframes, 1M among them", tfs.length === 13 && tfs.includes("1M"));
  for (const tf of tfs) {
    const sup = tourSupport(tf);
    const strategiesValid = tourStrategies(tf).every((s) => validateStrategy(s.strategy).ok);
    ok(`${tf}: the Lab and replay steps are offered only when both strategies are valid`, (sup.lab === "ok") === strategiesValid, JSON.stringify(sup));
    const rs = tourScanRuleSet(tf);
    ok(`${tf}: the scan step is offered only with a valid multi-timeframe rule set`, (sup.scan === "ok") === (rs !== null && validateRuleSet(rs).ok), JSON.stringify(sup));
    const step = INTERVAL_MS[tf];
    const k = trend(400, 0.002, step);
    let threw = null, v = null;
    try { v = replayForwardRule(tourStrategies(tf)[0].strategy, [{ pair: "UPUSDT", klines: k, costs: COSTS, assetClass: "crypto" }], { tf, source: "binance" }); } catch (e) { threw = e; }
    ok(`${tf}: the replay never throws`, threw === null, String(threw));
    ok(`${tf}: an unsupported timeframe gives "unsupported", never a verdict`, sup.lab === "ok" ? v?.status !== "unsupported" : v?.status === "unsupported");
    let readErr = null; try { chartRead(k, tf); } catch (e) { readErr = e; }
    ok(`${tf}: the chart read does not throw`, readErr === null, String(readErr));
  }
  const m = tourSupport("1M");
  ok("Monthly: scan and Lab are 'unsupportedTf' (rule sets do not support 1M)", m.scan === "unsupportedTf" && m.lab === "unsupportedTf");
  ok("Weekly: no higher timeframe, the Lab is fine", tourSupport("1w").scan === "noHigher" && tourSupport("1w").lab === "ok");
  const seen = [];
  let err = null;
  try { await runTourLab({ strategies: tourStrategies("1M"), assets: [], profile: null, backtest: async (r) => { seen.push(r); return {}; } }); } catch (e) { err = e; }
  ok("Monthly: the tour's Lab refuses before any backtest (no '0 trades' result)", err instanceof TourUnsupportedError && seen.length === 0, String(err));
}

console.log("\n# closing the tour stops its Lab (review I-2, Minor 4)");
{
  const ac = new AbortController();
  const seen = [];
  const backtest = async (req, opts) => { seen.push({ req, signal: opts?.signal }); ac.abort(); return { id: "x", trades: [], summary: { trades: 0 } }; };
  let err = null;
  try { await runTourLab({ strategies: tourStrategies("4h"), assets: [], profile: null, backtest, signal: ac.signal }); } catch (e) { err = e; }
  ok("the signal reaches the backtest", seen.length === 1 && seen[0].signal === ac.signal);
  ok("after an abort the next strategy is not run and the runner rejects with AbortError", seen.length === 1 && err?.name === "AbortError", String(err));
  let err2 = null; const seen2 = [];
  try { await runTourLab({ strategies: tourStrategies("4h"), assets: [], profile: null, backtest: async (r) => { seen2.push(r); return {}; }, signal: AbortSignal.abort() }); } catch (e) { err2 = e; }
  ok("an already-closed tour runs nothing", seen2.length === 0 && err2?.name === "AbortError");
}

console.log("\n# runBacktestAsync can be stopped (review Minor 4)");
{
  const req = { strategy: tourStrategies("4h")[0].strategy, assets: [{ pair: "UPUSDT", series: [{ k: trend(600, 0.002), intervalMs: H4 }], costs: COSTS, assetClass: "crypto" }], trials: 1, profile: null };
  let err = null;
  try { await runBacktestAsync(req, { signal: AbortSignal.abort() }); } catch (e) { err = e; }
  ok("an aborted request is not run (AbortError)", err?.name === "AbortError", String(err));
  const r = await runBacktestAsync(req, { signal: new AbortController().signal });
  ok("a request that is not aborted returns the same result as without a signal", JSON.stringify(r) === JSON.stringify(await runBacktestAsync(req)));
}

console.log("\n# the replay equals a real forward test fed one closed bar at a time (review Minor 1)");
{
  // Random-walk 4h candles; the forward test sees the scan's sliding 1,000-bar window on each new bar, as forward-run does.
  const walk = (n, seed) => { let s = seed, p = 100; const out = []; for (let i = 0; i < n; i++) { s = (s * 16807) % 2147483647; const o = p; p = o * Math.exp(((s / 2147483647) - 0.5) * 0.03 + Math.sin(i / 15) * 0.004); out.push({ time: T0 + i * H4, open: o, high: Math.max(o, p) * 1.002, low: Math.min(o, p) * 0.998, close: p, volume: 1000 }); } return out; };
  const series = { AAAUSDT: walk(1400, 7), BBBUSDT: walk(1400, 99) };
  for (const ts of tourStrategies("4h")) {
    const s = ts.strategy;
    const assets = Object.entries(series).map(([pair, k]) => ({ pair, klines: k, costs: costsForPair("binance", "crypto", pair), assetClass: "crypto" }));
    const replay = replayForwardRule(s, assets, { tf: "4h", source: "binance" });
    const end = series.AAAUSDT.at(-1).time + H4, start = end - PREREG_MIN_DAYS * DAY;
    const ft = startForwardTest(s, { name: s.name, source: "binance", tf: "4h", universe: Object.keys(series), now: start });
    let logs = {};
    const first = series.AAAUSDT.findIndex((b) => b.time + H4 > start);
    for (let i = first; i < series.AAAUSDT.length; i++) {
      const rows = Object.entries(series).map(([pair, k]) => ({ pair, klines: k.slice(Math.max(0, i - 999), i + 1), assetClass: "crypto" }));
      logs = forwardHeartbeat([ft], logs, rows, { source: "binance", tf: "4h", now: series.AAAUSDT[i].time + H4, htf: () => undefined, profile: null }).logs;
    }
    const fp = forwardProgress(ft, logs[forwardKey(ft)] ?? [], end);
    ok(`${ts.kind}: same verdict, closed trades and mean net as the heartbeat-fed forward test`, replay.status === fp.status && replay.closed === fp.closed && replay.avgNet === fp.avgNet, `${replay.status}/${replay.closed}/${replay.avgNet} vs ${fp.status}/${fp.closed}/${fp.avgNet}`);
  }
}

console.log("\n# offer once, remembered per browser");
{
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); }, removeItem: (k) => { mem.delete(k); } };
  ok("nothing stored: no state (an existing install is not offered the tour)", readTourState() === null);
  markTourOffer();
  ok("after the first-run wizard the tour is offered", readTourState() === "offer" && mem.get(TOUR_KEY) === "offer");
  writeTourState("dismissed");
  markTourOffer();
  ok("once dismissed it is not offered again (a later wizard run does not re-offer)", readTourState() === "dismissed");
  writeTourState("done");
  ok("finished is remembered", readTourState() === "done");
  mem.set(TOUR_KEY, "garbage");
  ok("an unknown stored value reads as dismissed (never re-offered)", readTourState() === "dismissed");
  globalThis.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  let threw = false; try { markTourOffer(); writeTourState("done"); } catch { threw = true; }
  ok("blocked storage never throws (and offers nothing)", !threw && readTourState() === null);
  delete globalThis.localStorage;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
