// v2.10 (WP42 M6): the Multi-timeframe loader honours "no network" until the owner presses Load, and judges freshness
// on the clock its caller decided with. Run: node scripts/run-engine-tests.mjs progressive-load.test.mjs
import { loadSeries, seriesKey } from "./progressive-load.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };

const M15 = 900_000;
const sent = [];
globalThis.fetch = async (url) => { sent.push(String(url)); throw new Error("network is off in this test"); };
const bars = (n, lastOpen) => Array.from({ length: n }, (_, i) => ({ time: lastOpen - (n - 1 - i) * M15, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
const DECIDED = Date.UTC(2026, 11, 9, 10, 14, 59); // the decision: the 09:45 candle is the newest closed one → fresh
const key = seriesKey("binance", "15m", "BTCUSDT");

const ac = new AbortController();
{
  const cache = new Map([[key, bars(500, Date.UTC(2026, 11, 9, 9, 45))]]);
  // Real time is far past 10:15 here, so Date.now() alone would call the cached series stale and fetch.
  const k = await loadSeries("binance", "15m", "BTCUSDT", cache, ac.signal, { noFetch: true, now: DECIDED });
  ok("fresh at the decision time → the cached series, no request", k?.length === 500 && sent.length === 0, sent.join(","));
}
{
  const cache = new Map([[key, bars(500, Date.UTC(2026, 11, 9, 9, 30))]]);
  const k = await loadSeries("binance", "15m", "BTCUSDT", cache, ac.signal, { noFetch: true, now: Date.UTC(2026, 11, 9, 10, 15, 1) });
  ok("not fresh and no network allowed → nothing, and no request (a candle boundary cannot send one before Load)", k === undefined && sent.length === 0, sent.join(","));
}
{
  const k = await loadSeries("binance", "15m", "ETHUSDT", new Map(), ac.signal, { noFetch: true });
  ok("empty cache, no stored history, no network allowed → nothing, no request", k === undefined && sent.length === 0);
}
{
  let threw = false;
  try { await loadSeries("binance", "15m", "ETHUSDT", new Map(), ac.signal); } catch { threw = true; }
  ok("without the flag (after Load) the loader does request", threw && sent.length >= 1);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
