// v2.9 (WP34): Strategy Lab — strategies, the per-asset backtest, the portfolio and its statistics.
// Run: node scripts/run-engine-tests.mjs strategy.test.mjs
import { atr } from "./indicators.ts";
import { engineConfigId } from "./engine-config.ts";
import { sharpeStats } from "./ledger-metrics.ts";
import {
  validateStrategy, strategyId, backtestAsset, simulatePortfolio, summarize, walkForward, buyAndHold, runBacktest,
  STOP_ATR_PERIOD, WF_PERIODS, defaultStrategy,
} from "./strategy.ts";
import { runBacktestRequest } from "./strategy-run.ts";
import { costsForPair as labCosts, costsAcross } from "./ledger-metrics.ts";
import { handleWorkerRequest } from "./report-handlers.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));
const H = 3_600_000, T0 = Date.UTC(2025, 0, 6);
const NO_COST = { feeBps: 0, slipBps: 0, fundingBpsPer8h: 0 };
/** Bars from closes: open = previous close, high/low = max/min ± w. */
function bars(closes, w = 0.2, t0 = T0) {
  return closes.map((c, i) => { const o = i ? closes[i - 1] : c; return { time: t0 + i * H, open: o, high: Math.max(o, c) + w, low: Math.min(o, c) - w, close: c, volume: 1000 }; });
}
const rs = (items, tfs = ["1h"]) => ({ v: 1, tfs, root: { op: "all", items } });
const cond = (kind, params, extra = {}) => ({ kind, params, ...extra });
/** A strategy whose entry is "% change over 1 bar ≥ x" (fires on a jump), long, stop k × ATR. */
const strat = (over = {}) => ({ ...defaultStrategy(["1h"]), entry: rs([cond("change", { bars: 1, op: "gte", x: 4 })]), exit: null, stopAtr: 2, takeProfitR: null, maxBars: null, ...over });

console.log("\n# validation and id");
{
  ok("default strategy validates (no entry yet → invalid until a condition is added)", !validateStrategy(defaultStrategy(["4h"])).ok && validateStrategy(strat()).ok, validateStrategy(strat()).errors.join("; "));
  const bad = (name, s, frag) => { const v = validateStrategy(s); ok(name, !v.ok && v.errors.some((e) => e.includes(frag)), v.errors.join("; ")); };
  bad("side long or short", strat({ side: "up" }), "side");
  bad("stop 0.5–10 × ATR", strat({ stopAtr: 0 }), "stopAtr");
  bad("target 0.5–20 R or none", strat({ takeProfitR: 0.1 }), "takeProfitR");
  bad("max bars 1–500 or none", strat({ maxBars: 0 }), "maxBars");
  bad("risk 0.1–5 % per trade", strat({ riskPct: 9 }), "riskPct");
  bad("max open 1–20", strat({ maxOpen: 0 }), "maxOpen");
  bad("entry rules validated", strat({ entry: rs([cond("rsi", { lo: 70, hi: 30 })]) }), "rsi");
  bad("exit rules on the entry timeframes", strat({ exit: { op: "any", items: [cond("macd", { side: "below" }, { tf: 1 })] } }), "tf");
  ok("strategyId: 16 hex, ignores the name, changes with a parameter", /^[0-9a-f]{16}$/.test(strategyId(strat())) && strategyId(strat({ name: "x" })) === strategyId(strat({ name: "y" })) && strategyId(strat()) !== strategyId(strat({ stopAtr: 3 })));
  ok("strategyId includes the engine id", strategyId(strat(), "0000000000000000") !== strategyId(strat()));
  ok("STOP_ATR_PERIOD 14, WF_PERIODS 5", STOP_ATR_PERIOD === 14 && WF_PERIODS === 5);
}

// 40 flat bars at 100, a +5 % jump on bar 40 (signal), then a path we control.
const base = Array.from({ length: 40 }, () => 100);
const withPath = (path) => bars([...base, 105, ...path]);

console.log("\n# entries and exits (closed bars only, next-bar open)");
{
  const k = withPath([106, 107, 108, 109, 110]);
  const a = atr(k, 14);
  const t = backtestAsset(strat(), "X", [{ k }], NO_COST);
  ok("one trade: signal on bar 40, filled at bar 41's open", t.length === 1 && t[0].entryIdx === 41 && t[0].entry === k[41].open, JSON.stringify(t[0]));
  ok("stop = entry − 2 × ATR(14) of the signal bar", near(t[0].stop, k[41].open - 2 * a[40]));
  ok("no exit rule, no stop hit: closed at the last close (reason end, marked open)", t[0].reason === "end" && t[0].exit === k.at(-1).close && t[0].open === true);
  const crash = withPath([104, 94, 93]);
  crash[42] = { ...crash[42], open: 95, high: 95.2 }; // gaps down through the stop at bar 42's open
  const s = backtestAsset(strat(), "X", [{ k: crash }], NO_COST)[0];
  ok("stop hit on a gap: exit at that bar's open (worse than the stop)", s.reason === "stop" && s.exitIdx === 42 && s.exit === crash[42].open && s.exit < s.stop, JSON.stringify(s));
  const both = bars([...base, 105, 105]).concat([{ time: T0 + 42 * H, open: 105, high: 130, low: 80, close: 105, volume: 1 }]);
  const b = backtestAsset(strat({ takeProfitR: 1 }), "X", [{ k: both }], NO_COST)[0];
  ok("stop and target in the same bar: the stop counts first", b.reason === "stop" && b.exit === b.stop, JSON.stringify(b));
  const tgt = withPath([106, 112, 125, 126]);
  const g = backtestAsset(strat({ takeProfitR: 1 }), "X", [{ k: tgt }], NO_COST)[0];
  ok("target = entry + R × stop distance; exits at the target price", g.reason === "target" && near(g.exit, g.entry + (g.entry - g.stop)) && near(g.r, 1), JSON.stringify(g));
  const mb = backtestAsset(strat({ maxBars: 2 }), "X", [{ k: withPath([105.5, 106, 106.5, 107]) }], NO_COST)[0];
  ok("max bars 2: held for bars 41 and 42, exit at bar 43's open", mb.reason === "time" && mb.exitIdx === 43, JSON.stringify(mb));
  const ex = strat({ exit: { op: "any", items: [cond("change", { bars: 1, op: "lte", x: -1 })] } });
  const xk = withPath([106, 107, 105, 104, 103]);
  const x = backtestAsset(ex, "X", [{ k: xk }], NO_COST)[0];
  ok("exit rule true at a bar's close → exit at the next bar's open", x.reason === "exit" && x.exitIdx === 44 && x.exit === xk[44].open, JSON.stringify(x));
  const two = bars([...base, 105, 106, 80, ...Array(20).fill(80), 84, 85]);
  const tt = backtestAsset(strat(), "X", [{ k: two }], NO_COST);
  ok("one position per asset; a new signal after the exit opens a new trade", tt.length === 2 && tt[1].entryIdx > tt[0].exitIdx - 1, JSON.stringify(tt.map((y) => [y.entryIdx, y.exitIdx, y.reason])));
  const sig = backtestAsset(strat(), "X", [{ k: bars([...base, 105]) }], NO_COST);
  ok("a signal on the newest bar opens nothing (no next bar to fill on)", sig.length === 0);
}

console.log("\n# fromTime (forward tests start flat)");
{
  // Signals on bars 40 and 44; with maxBars 10 the first trade blocks the second.
  const k = bars([...base, 105, 105, 105, 105, 110.5, 111, 111, 111, 111, 111, 111, 111, 111, 111, 111, 111, 111]);
  const s = strat({ maxBars: 10 });
  const all = backtestAsset(s, "X", [{ k }], NO_COST);
  ok("fixture: one trade from bar 40 blocks bar 44's signal", all.length === 1 && all[0].entryIdx === 41, JSON.stringify(all.map((x) => x.entryIdx)));
  const from = backtestAsset(s, "X", [{ k }], NO_COST, { fromTime: k[42].time });
  ok("fromTime: no entry before it, and the earlier position does not exist (flat start)", from.length === 1 && from[0].entryIdx === 45, JSON.stringify(from.map((x) => x.entryIdx)));
  ok("fromTime equal to an entry bar's time keeps that entry", backtestAsset(s, "X", [{ k }], NO_COST, { fromTime: k[41].time })[0]?.entryIdx === 41);
}

console.log("\n# short side and costs");
{
  const k = bars([...base, 95.2, 94, 93, 92, 91]);
  const s = strat({ side: "short", entry: rs([cond("change", { bars: 1, op: "lte", x: -4 })]) });
  const t = backtestAsset(s, "X", [{ k }], NO_COST)[0];
  ok("short: stop above the entry, gross = (entry − exit) / entry", t.side === "short" && t.stop > t.entry && near(t.gross, (t.entry - t.exit) / t.entry), JSON.stringify(t));
  const c = { feeBps: 10, slipBps: 5, fundingBpsPer8h: 1 };
  const tc = backtestAsset(s, "X", [{ k }], c)[0];
  const hours = (tc.exitTime - tc.entryTime) / H;
  ok("net = gross − 2 × (fee + slippage) − direction × funding (a short receives it)", near(tc.net, tc.gross - 2 * 15 / 1e4 + (1 / 1e4) * hours / 8), JSON.stringify(tc));
  ok("R = net / (stop distance / entry)", near(tc.r, tc.net / ((tc.stop - tc.entry) / tc.entry)));
}

console.log("\n# portfolio, sizing and statistics");
{
  const mk = (pair, entryTime, exitTime, r) => ({ pair, side: "long", entryIdx: 0, exitIdx: 1, entryTime, exitTime, entry: 100, exit: 100, stop: 99, target: null, reason: "exit", gross: r / 100, net: r / 100, r, riskFrac: 0.01, open: false });
  // Independent cash ledger, 1% risk: 100 → 101 → 99.99 → 101.9898.
  const events = [mk("prior", 1, 2, 1), mk("A", 2, 2, -1), mk("B", 2, 2, 5), mk("next", 3, 3, 2)];
  for (const input of [events, [...events].reverse()]) {
    const book = simulatePortfolio(input, { riskPct: 1, maxOpen: 1 });
    ok("same-bar exits settle once and do not fund competing same-open entries",
      book.taken.map(x => x.pair).join() === "prior,A,next" && book.skipped === 1 &&
      book.returns.length === 3 && book.equity.length === 4 &&
      book.equity.every((point, i) => near(point.v, [1, 1.01, 0.9999, 1.019898][i])) &&
      near(summarize(book, 1).maxDrawdown, -0.01));
  }
  const trades = [mk("A", 1, 10, 1), mk("B", 2, 11, -1), mk("C", 3, 12, 2), mk("A", 20, 30, 1)];
  const p = simulatePortfolio(trades, { riskPct: 1, maxOpen: 2 });
  ok("max open 2: C (third concurrent entry) is skipped", p.taken.length === 3 && p.skipped === 1 && !p.taken.some((t) => t.pair === "C"));
  ok("risk 1 % per trade: equity = (1 + 0.01)(1 − 0.01 × 1.01/1.01…) sized on equity at entry", near(p.equity.at(-1).v, 1 + 0.01 + -0.01 + 0.01 * (1.0), 1e-3), JSON.stringify(p.equity));
  ok("the curve starts at the first entry and has a point at each taken trade's exit, in order", p.equity.map((e) => e.t).join(",") === "1,10,11,30", p.equity.map((e) => e.t).join(","));
  const s = summarize(p, 3);
  const rets = p.returns;
  ok("summary: trades, win rate, average net, max drawdown, Sharpe and deflated Sharpe with the trials count",
    s.trades === 3 && near(s.winRate, 2 / 3) && near(s.avgNet, (0.01 - 0.01 + 0.01) / 3) && s.maxDrawdown < 0 && near(s.sharpe.sr, sharpeStats(rets, 3).sr) && near(s.sharpe.dsr, sharpeStats(rets, 3).dsr, 1e-12) || (Number.isNaN(s.sharpe.dsr) && Number.isNaN(sharpeStats(rets, 3).dsr)), JSON.stringify(s));
  const dd = simulatePortfolio([mk("A", 1, 2, 2), mk("A", 3, 4, -1), mk("A", 5, 6, -1), mk("A", 7, 8, 3)], { riskPct: 1, maxOpen: 1 });
  const peak = 1.02, trough = 1.02 * 0.99 * 0.99;
  ok("max drawdown from the closed-trade equity peak", near(summarize(dd, 1).maxDrawdown, trough / peak - 1, 1e-9), String(summarize(dd, 1).maxDrawdown));
  const wf = walkForward(p, 0, 50);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  ok("walk-forward: 5 consecutive periods by exit time; returns summed per period; positive count", wf.periods.length === WF_PERIODS && near(sum(wf.periods), sum(p.returns)) &&
    wf.positive === wf.periods.filter((x) => x > 0).length && near(wf.periods[1], 0) && near(wf.periods[3], 0.01), JSON.stringify(wf));
  const bh = buyAndHold([{ pair: "A", k: bars([100, 110]) }, { pair: "B", k: bars([100, 90]) }]);
  ok("buy and hold: equal-weight mean of first-to-last close", near(bh, 0));
}

console.log("\n# the whole run on a trending series");
{
  const closes = Array.from({ length: 600 }, (_, i) => 100 * (1 + 0.002 * i) * (1 + 0.02 * Math.sin(i / 7)));
  const k = bars(closes, 0.3);
  const s = { ...defaultStrategy(["1h"]), entry: rs([cond("supertrend", { dir: "up", event: "flip" })]), exit: { op: "any", items: [cond("supertrend", { dir: "down", event: "flip" })] }, stopAtr: 3 };
  const r = runBacktest(s, [{ pair: "X", series: [{ k }], costs: { feeBps: 10, slipBps: 5, fundingBpsPer8h: 0 }, assetClass: "crypto" }], { trials: 1 });
  ok("trades on SuperTrend flips, exits on the opposite flip or the stop", r.summary.trades >= 3 && r.trades.every((t) => ["exit", "stop", "end"].includes(t.reason)), JSON.stringify(r.summary));
  ok("every trade enters after its signal bar (never on it)", r.trades.every((t) => t.entryIdx >= 1 && k[t.entryIdx].open === t.entry));
  ok("result carries the strategy id, buy and hold, walk-forward and the equity curve", /^[0-9a-f]{16}$/.test(r.id) && typeof r.buyHold === "number" && r.walkForward.periods.length === 5 && r.equity.length === r.summary.trades + 1);
  const cut = runBacktest(s, [{ pair: "X", series: [{ k: k.slice(0, 400) }], costs: { feeBps: 10, slipBps: 5, fundingBpsPer8h: 0 }, assetClass: "crypto" }], { trials: 1 });
  const closedEarly = r.trades.filter((t) => t.exitIdx < 399 && !t.open);
  ok("no look-ahead: trades closed before bar 399 are identical with the later bars removed",
    JSON.stringify(closedEarly) === JSON.stringify(cut.trades.filter((t) => t.exitIdx < 399 && !t.open)), `${closedEarly.length}`);
}

console.log("\n# worker request: engine-backed entry on the scan's fixed window");
{
  const closes = Array.from({ length: 400 }, (_, i) => 100 * (1 + 0.001 * i) * (1 + 0.08 * Math.sin(i / 9)));
  const k = bars(closes, 0.3);
  const s = { ...defaultStrategy(["1h"]), entry: rs([cond("supertrend", { dir: "up", event: "flip" }), cond("score", { op: "gte", x: -100 })]), exit: { op: "any", items: [cond("supertrend", { dir: "down", event: "flip" })] } };
  const req = { strategy: s, assets: [{ pair: "X", series: [{ k, intervalMs: H }], costs: NO_COST, assetClass: "crypto" }], trials: 2, profile: null };
  const direct = runBacktestRequest(req);
  const plain = runBacktest({ ...s, entry: rs([cond("supertrend", { dir: "up", event: "flip" })]) }, [{ pair: "X", series: [{ k, intervalMs: H }], costs: NO_COST }], { trials: 2 });
  ok("score ≥ −100 is always true once the engine can score: same trades as without it, from 80 bars on",
    direct.trades.length > 0 && JSON.stringify(direct.trades) === JSON.stringify(plain.trades.filter((t) => t.entryIdx > 80)), `${direct.trades.length} vs ${plain.trades.length}`);
  const viaWorker = handleWorkerRequest({ kind: "backtest", id: 7, req });
  ok("the report worker's backtest message returns the same result", viaWorker.id === 7 && JSON.stringify(viaWorker.backtest) === JSON.stringify(direct));
  ok("trials count reaches the deflated Sharpe", direct.summary.trials === 2);
}

console.log("\n# costs per pair (F2, K-Dense MTF audit)");
ok("Upbit KRW pair uses the KRW fee (5 bp), not the 25 bp default", labCosts("upbit", "crypto", "BTCKRW").feeBps === 5, String(labCosts("upbit", "crypto", "BTCKRW").feeBps));
ok("Upbit BTC-quoted pair keeps the default fee", labCosts("upbit", "crypto", "SOLBTC").feeBps === 25);
ok("other venues unchanged", labCosts("binance", "crypto", "BTCUSDT").feeBps === 10 && labCosts("binance", "crypto", "BTCUSDT").slipBps === 5);

console.log("\n# WP42 M11 — the Lab's shown costs follow each asset's quote");
{
  const one = costsAcross("binance", [{ pair: "BTCUSDT", assetClass: "crypto" }, { pair: "ETHUSDT", assetClass: "crypto" }]);
  ok("one quote: one cost line, as for each asset", one.groups.length === 1 && JSON.stringify(one.groups[0].costs) === JSON.stringify(labCosts("binance", "crypto", "BTCUSDT")) && one.groups[0].n === 2);
  const up = costsAcross("upbit", [{ pair: "BTCUSDT", assetClass: "crypto" }, { pair: "BTCKRW", assetClass: "crypto" }, { pair: "ETHKRW", assetClass: "crypto" }]);
  const krw = up.groups.find((g) => g.quotes.includes("KRW")), usdt = up.groups.find((g) => g.quotes.includes("USDT"));
  ok("Upbit KRW and USDT rows: two lines, each with its own fee (not the first row's)", up.groups.length === 2 && krw.costs.feeBps === labCosts("upbit", "crypto", "BTCKRW").feeBps
    && usdt.costs.feeBps === labCosts("upbit", "crypto", "BTCUSDT").feeBps && krw.costs.feeBps !== usdt.costs.feeBps && krw.n === 2 && usdt.n === 1, JSON.stringify(up));
  ok("…the range spans both fees", up.feeRange[0] === Math.min(krw.costs.feeBps, usdt.costs.feeBps) && up.feeRange[1] === Math.max(krw.costs.feeBps, usdt.costs.feeBps));
  ok("no assets: no line", costsAcross("binance", []).groups.length === 0);
}

console.log("\n# engine untouched");
ok("engine config id is still 5c30b5c39f5ba3f2", engineConfigId() === "5c30b5c39f5ba3f2");

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
