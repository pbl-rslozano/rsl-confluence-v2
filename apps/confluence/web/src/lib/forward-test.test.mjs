// v2.9 (WP35): forward tests — pre-registration, the shadow log, progress and the verdict.
// Run: node scripts/run-engine-tests.mjs forward-test.test.mjs
import { defaultStrategy, strategyId, backtestAsset } from "./strategy.ts";
import { PREREG_MIN_DAYS } from "./signal-ledger.ts";
import {
  FT_MIN_TRADES, startForwardTest, sanitizeForwardTest, shadowTrades, mergeShadow, forwardProgress, entryOnLastBar,
} from "./forward-test.ts";
import { forwardHeartbeat, forwardKey, readLog, strategySeries } from "./forward-run.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H = 3_600_000, DAY = 86_400_000, T0 = Date.UTC(2025, 0, 6);
const NO_COST = { feeBps: 0, slipBps: 0, fundingBpsPer8h: 0 };
function bars(closes, w = 0.2, t0 = T0) {
  return closes.map((c, i) => { const o = i ? closes[i - 1] : c; return { time: t0 + i * H, open: o, high: Math.max(o, c) + w, low: Math.min(o, c) - w, close: c, volume: 1000 }; });
}
const rs = (items, tfs = ["1h"]) => ({ v: 1, tfs, root: { op: "all", items } });
/** Entry: +4 % over one bar; exit after 2 bars; long; stop 2 × ATR. */
const strat = (over = {}) => ({ ...defaultStrategy(["1h"]), entry: rs([{ kind: "change", params: { bars: 1, op: "gte", x: 4 } }]), exit: null, stopAtr: 2, takeProfitR: null, maxBars: 2, ...over });
/** 30 flat bars, then jumps every 6 bars (each a signal), price drifting up. */
function jumps(n) {
  const c = Array.from({ length: 30 }, () => 100);
  let p = 100;
  for (let i = 0; i < n; i++) { p *= 1.05; c.push(p, p * 1.001, p * 1.002, p * 1.003, p * 1.004, p * 1.005); p *= 1.005; }
  return bars(c);
}
const opts = (now, over = {}) => ({ name: "Jump", source: "binance", tf: "1h", universe: ["BTCUSDT"], now, ...over });

console.log("\n# pre-registration");
{
  const ft = startForwardTest(strat(), opts(T0));
  ok("decision date fixed at start + 90 days; rule ≥ 30 trades, mean net > 0", ft.decisionDate === T0 + PREREG_MIN_DAYS * DAY && ft.minDays === 90 && ft.rule.minTrades === FT_MIN_TRADES && FT_MIN_TRADES === 30 && ft.rule.minAvgNet === 0);
  ok("id is the strategy id (engine id included)", ft.id === strategyId(strat()));
  ok("a shorter test is not possible (minDays below 90 → 90)", startForwardTest(strat(), opts(T0, { minDays: 10 })).minDays === 90);
  ok("a longer test is allowed", startForwardTest(strat(), opts(T0, { minDays: 120 })).decisionDate === T0 + 120 * DAY);
  let threw = false; try { startForwardTest(strat({ stopAtr: 0 }), opts(T0)); } catch { threw = true; }
  ok("an invalid strategy cannot be started", threw);
  ok("paper off and no alert override at start", ft.paper === false && ft.alertOverrideAt === null && ft.stoppedAt === null);
  ok("round-trips through sanitize", JSON.stringify(sanitizeForwardTest(JSON.parse(JSON.stringify(ft)))) === JSON.stringify(ft));
  ok("edited decision date rejected", sanitizeForwardTest({ ...ft, decisionDate: ft.decisionDate - DAY }) === null);
  ok("edited minDays below 90 rejected", sanitizeForwardTest({ ...ft, minDays: 30, decisionDate: ft.startedAt + 30 * DAY }) === null);
  ok("eased pass rule rejected (fewer trades, negative bar)", sanitizeForwardTest({ ...ft, rule: { minAvgNet: 0, minTrades: 5 } }) === null && sanitizeForwardTest({ ...ft, rule: { minAvgNet: -0.01, minTrades: 30 } }) === null);
  ok("bad id / strategy rejected", sanitizeForwardTest({ ...ft, id: "x" }) === null && sanitizeForwardTest({ ...ft, strategy: { ...ft.strategy, riskPct: 99 } }) === null && sanitizeForwardTest(null) === null);
}

console.log("\n# shadow log");
{
  const k = jumps(10);
  const all = backtestAsset(strat(), "BTCUSDT", [{ k }], NO_COST);
  ok("fixture: 10 backtest trades", all.length === 10, String(all.length));
  const start = all[4].entryTime; // the 5th signal bar closed exactly at the start
  const ft = startForwardTest(strat(), opts(start));
  const sh = shadowTrades(ft, "BTCUSDT", [{ k }], NO_COST);
  ok("only trades whose signal closed at/after the start", sh.length === 6 && sh.every((t) => t.entryTime >= start), String(sh.length));
  const ftLate = startForwardTest(strat(), opts(start + 1));
  ok("a signal that closed before the start is not logged", shadowTrades(ftLate, "BTCUSDT", [{ k }], NO_COST).length === 5);
  const window = startForwardTest(strat(), opts(all[7].entryTime - 90 * DAY));
  ok("signals at/after the decision date are not shadow trades", shadowTrades(window, "BTCUSDT", [{ k }], NO_COST).length === 7);
  // Prefix-stable: the log built bar by bar equals the log built at once.
  let log = [];
  for (let n = 40; n <= k.length; n++) log = mergeShadow(log, shadowTrades(ft, "BTCUSDT", [{ k: k.slice(0, n) }], NO_COST), ft);
  ok("built bar by bar = built at once", JSON.stringify(log) === JSON.stringify(mergeShadow([], sh, ft)));
  ok("merging the same trades twice adds nothing", mergeShadow(log, sh, ft).length === log.length);
  const openNow = shadowTrades(ft, "BTCUSDT", [{ k: k.slice(0, 30 + 6 * 5 + 2) }], NO_COST).at(-1);
  ok("fixture: a trade open at the end of a prefix", openNow?.open === true);
  const later = mergeShadow(mergeShadow([], [openNow], ft), sh, ft).find((t) => t.entryTime === openNow.entryTime);
  ok("an open trade is replaced by its closed version", later.open === false && later.reason === "time");
  const closedFirst = mergeShadow(mergeShadow([], sh, ft), [{ ...sh[0], net: 9 }], ft).find((t) => t.entryTime === sh[0].entryTime);
  ok("a closed trade is final (not rewritten)", closedFirst.net === sh[0].net);
  const stopped = { ...ft, stoppedAt: start };
  ok("a stopped test's log is frozen", mergeShadow(log.slice(0, 2), sh, stopped).length === 2);
  // Replay from the last closed trade: same log, and a trade open whose entry left the bars is kept as logged.
  let log2 = [];
  for (let n = 40; n <= k.length; n++) log2 = mergeShadow(log2, shadowTrades(ft, "BTCUSDT", [{ k: k.slice(0, n) }], NO_COST, log2), ft);
  ok("anchored replay (after the last closed trade) = full replay", JSON.stringify(log2) === JSON.stringify(log));
  const tail = k.slice(-20);
  ok("anchored replay works on a shorter window of bars", JSON.stringify(mergeShadow(log, shadowTrades(ft, "BTCUSDT", [{ k: tail }], NO_COST, log), ft)) === JSON.stringify(log));
  const stuck = [{ ...openNow, entryTime: tail[0].time - H }];
  ok("an open trade whose entry left the window: nothing replayed for that pair", shadowTrades(ft, "BTCUSDT", [{ k: tail }], NO_COST, stuck).length === 0);
  const short = startForwardTest(strat(), opts(start, { minDays: 90 }));
  const beyond = { ...sh[0], entryTime: short.decisionDate };
  ok("a trade entered at/after the decision date is not added", mergeShadow([], [beyond], short).length === 0);
}

console.log("\n# progress and verdict");
{
  const ft = startForwardTest(strat(), opts(T0));
  const tr = (i, net, extra = {}) => ({ pair: "BTCUSDT", side: "long", entryIdx: i, exitIdx: i + 1, entryTime: T0 + i * H, exitTime: T0 + (i + 1) * H, entry: 1, exit: 1, stop: 0.9, target: null, reason: "time", gross: net, net, r: 0, riskFrac: 0.1, open: false, ...extra });
  const wins = Array.from({ length: 30 }, (_, i) => tr(i, 0.01));
  let p = forwardProgress(ft, [], T0);
  ok("day 1 of 90, running, nothing yet", p.status === "running" && p.day === 1 && p.days === 90 && p.closed === 0 && p.avgNet === null && !p.onTrack);
  p = forwardProgress(ft, wins, T0 + 10 * DAY + 5);
  ok("day 11, on track with 30 winners, still running (not decided early)", p.day === 11 && p.status === "running" && p.onTrack && p.closed === 30);
  ok("alerts stay off while running", p.alertsAllowed === false);
  p = forwardProgress(ft, wins, ft.decisionDate);
  ok("passed at the decision date; alerts allowed", p.status === "passed" && p.alertsAllowed && p.day === 90);
  p = forwardProgress(ft, wins.slice(0, 29), ft.decisionDate + DAY);
  ok("29 trades: failed (too few), day capped at 90", p.status === "failed" && p.day === 90);
  p = forwardProgress(ft, [...wins, ...Array.from({ length: 30 }, (_, i) => tr(40 + i, -0.011))], ft.decisionDate);
  ok("mean net ≤ 0 after costs: failed", p.status === "failed" && p.avgNet < 0);
  p = forwardProgress(ft, [...wins, tr(99, 0.5, { open: true })], ft.decisionDate);
  ok("open trades shown but not counted", p.open === 1 && p.closed === 30 && p.status === "passed");
  const late = tr(100, -5, { exitTime: ft.decisionDate + H });
  ok("a trade closing after the decision date cannot change the verdict", forwardProgress(ft, [...wins, late], ft.decisionDate + 2 * DAY).status === "passed");
  ok("stopped beats everything", forwardProgress({ ...ft, stoppedAt: T0 + DAY }, wins, ft.decisionDate).status === "stopped");
  ok("alert override recorded → alerts allowed while running", forwardProgress({ ...ft, alertOverrideAt: T0 + DAY }, [], T0 + 2 * DAY).alertsAllowed === true);
}

console.log("\n# Paper it: entry on the newest closed bar");
{
  const ft = startForwardTest(strat(), opts(T0));
  const k = bars([...Array.from({ length: 30 }, () => 100), 105]);
  ok("signal on the newest closed bar → entry", entryOnLastBar(ft, "BTCUSDT", [{ k }], NO_COST) === true);
  ok("no signal → no entry", entryOnLastBar(ft, "BTCUSDT", [{ k: bars([...Array.from({ length: 30 }, () => 100), 101]) }], NO_COST) === false);
  const busy = bars([...Array.from({ length: 30 }, () => 100), 105, 106, 112]);
  const st = { ...ft, strategy: strat({ maxBars: 10 }) };
  const openLog = shadowTrades(st, "BTCUSDT", [{ k: busy }], NO_COST);
  ok("fixture: the shadow log holds an open position", openLog.length === 1 && openLog[0].open);
  ok("shadow position still open → no new entry", entryOnLastBar(st, "BTCUSDT", [{ k: busy }], NO_COST, openLog) === false);
  ok("no shadow position → the newest bar's signal is an entry", entryOnLastBar(st, "BTCUSDT", [{ k: busy }], NO_COST, []) === true);
  ok("an open position on another pair does not block", entryOnLastBar(st, "BTCUSDT", [{ k: busy }], NO_COST, openLog.map((t) => ({ ...t, pair: "ETHUSDT" }))) === true);
  const entered = bars([...Array.from({ length: 30 }, () => 100), 105, 105.5]);
  ok("no signal on the newest bar (the signal was one bar earlier) → no entry", entryOnLastBar(st, "BTCUSDT", [{ k: entered }], NO_COST) === false);
  ok("too little data → false", entryOnLastBar(ft, "BTCUSDT", [{ k: k.slice(0, 1) }], NO_COST) === false && entryOnLastBar(ft, "BTCUSDT", [], NO_COST) === false);
}

console.log("\n# heartbeat (per scan)");
{
  const k = jumps(10);
  const all = backtestAsset(strat(), "BTCUSDT", [{ k }], NO_COST);
  const ft = startForwardTest(strat(), opts(all[4].entryTime, { universe: ["BTCUSDT", "ETHUSDT"] }));
  const key = forwardKey(ft);
  const rows = [{ pair: "BTCUSDT", klines: k, assetClass: "crypto" }, { pair: "SOLUSDT", klines: k, assetClass: "crypto" }];
  const hb = (tests, logs, over = {}) => forwardHeartbeat(tests, logs, rows, { source: "binance", tf: "1h", now: all[4].entryTime + DAY, htf: () => undefined, profile: null, ...over });
  const r = hb([ft], {});
  ok("logs the universe pairs present in the scan (not other rows)", r.changed.length === 1 && r.logs[key].length === 6 && r.logs[key].every((t) => t.pair === "BTCUSDT"), String(r.logs[key]?.length));
  ok("a second identical scan changes nothing", hb([ft], r.logs).changed.length === 0);
  ok("another source or timeframe: untouched", hb([ft], {}, { source: "okx" }).changed.length === 0 && hb([ft], {}, { tf: "4h" }).changed.length === 0);
  ok("a stopped test: untouched", hb([{ ...ft, stoppedAt: ft.startedAt + H }], {}).changed.length === 0);
  ok("costs follow the source (net below gross)", r.logs[key].every((t) => t.net < t.gross));
  const sig = bars([...Array.from({ length: 30 }, () => 100), 105]);
  const ft2 = { ...startForwardTest(strat(), opts(T0)), paper: true };
  const r2 = forwardHeartbeat([ft2], {}, [{ pair: "BTCUSDT", klines: sig, assetClass: "crypto" }], { source: "binance", tf: "1h", now: T0 + DAY, htf: () => undefined, profile: null });
  ok("paper on: entry on the newest closed bar, with the strategy's side and bar time", r2.entries.length === 1 && r2.entries[0].side === "long" && r2.entries[0].barTime === sig.at(-1).time && r2.entries[0].key === forwardKey(ft2) && r2.entries[0].name === "Jump");
  const failedNow = forwardHeartbeat([ft2], {}, [{ pair: "BTCUSDT", klines: sig, assetClass: "crypto" }], { source: "binance", tf: "1h", now: ft2.decisionDate + 1, htf: () => undefined, profile: null });
  const off = forwardHeartbeat([{ ...ft2, paper: false }], {}, [{ pair: "BTCUSDT", klines: sig, assetClass: "crypto" }], { source: "binance", tf: "1h", now: T0 + DAY, htf: () => undefined, profile: null });
  ok("paper off: no entries on the same signal", off.entries.length === 0);
  const stoppedP = forwardHeartbeat([{ ...ft2, stoppedAt: T0 + H }], {}, [{ pair: "BTCUSDT", klines: sig, assetClass: "crypto" }], { source: "binance", tf: "1h", now: T0 + DAY, htf: () => undefined, profile: null });
  ok("a stopped test proposes nothing", stoppedP.entries.length === 0);
  ok("a failed test proposes nothing", failedNow.entries.length === 0);
  ok("log round-trip and sanitize", JSON.stringify(readLog(JSON.parse(JSON.stringify({ version: 1, trades: r.logs[key] })))) === JSON.stringify(r.logs[key]) && readLog({ version: 1, trades: [{ pair: 1 }] }).length === 0 && readLog(null).length === 0);
  const multi = { ...ft, strategy: strat({ entry: rs([{ kind: "change", params: { bars: 1, op: "gte", x: 4 } }], ["1h", "4h"]) }) };
  const ser = strategySeries(multi, rows[0], (tf) => (tf === "4h" ? [{ time: 0, open: 1, high: 1, low: 1, close: 1, volume: 1 }] : undefined), null);
  ok("higher timeframe from the cache when it cannot be built; engine attached", ser.length === 2 && ser[1].k.length === 1 && ser[1].intervalMs === 4 * H && typeof ser[0].engine === "function");
  ok("missing higher timeframe → undefined (unknown, never a match)", strategySeries(multi, rows[0], () => undefined, null)[1] === undefined);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
