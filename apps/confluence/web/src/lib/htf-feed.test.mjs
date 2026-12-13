// v2.10 (WP42, K-Dense audit H-1): higher-timeframe feed for the recorder. Run: node scripts/run-engine-tests.mjs htf-feed.test.mjs
// No test touches the network: the fetcher is a stub and the clock is injected.
import { createHtfFeed, HTF_PAIR_CAP } from "./htf-feed.ts";
import { HTF_FETCH_BARS } from "./rule-scan.ts";
import { PRIORITY_TOP } from "./progressive-scan.ts";
import { RateLimitError, rateLimitCooldown, resetRateLimitForTests, noteVenueRateLimit } from "./market-client.ts";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};

const M15 = 900_000, H = 3_600_000, H4 = 4 * H, D = 24 * H;
const T0 = Date.UTC(2026, 11, 9, 10, 15, 0); // Wednesday 9 Dec 2026, 10:15 UTC (a 15m close)
const bar = (time) => ({ time, open: 100, high: 101, low: 99, close: 100 + Math.sin(time / H4), volume: 10 });

/** A venue stub: every request returns `bars` candles of `tf` ending with the candle still forming at `clock.now`. */
function venue({ rateLimitOn = null, failOn = null } = {}) {
  const clock = { now: T0 };
  const calls = [];
  const deps = {
    async fetchSeries(source, interval, symbol, bars, signal) {
      calls.push({ source, interval, symbol, bars, at: clock.now });
      if (signal?.aborted) throw new DOMException("x", "AbortError");
      if (rateLimitOn && symbol === rateLimitOn) throw new RateLimitError("429", 30_000);
      if (failOn && symbol === failOn) throw new Error("HTTP 500");
      const ms = { "1h": H, "4h": H4, "1d": D, "1w": 7 * D }[interval];
      const forming = Math.floor(clock.now / ms) * ms;
      return Array.from({ length: bars }, (_, i) => bar(forming - (bars - 1 - i) * ms));
    },
  };
  return { clock, calls, deps };
}

async function main() {
  console.log("htf feed");
  ok("cap is the app's other-timeframe prefetch number (PRIORITY_TOP = 10, D7)", HTF_PAIR_CAP === PRIORITY_TOP && HTF_PAIR_CAP === 10);

  // Closed candles only, HTF_FETCH_BARS per request, cached by source/tf/pair.
  {
    resetRateLimitForTests();
    const v = venue();
    const feed = createHtfFeed(v.deps);
    const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0);
    const k = feed.get("binance", "4h", "BTCUSDT");
    ok("one request of HTF_FETCH_BARS bars", r.requests === 1 && v.calls.length === 1 && v.calls[0].bars === HTF_FETCH_BARS && v.calls[0].interval === "4h");
    ok("the forming candle is dropped (closed candles only)", k.length === HTF_FETCH_BARS - 1 && k.at(-1).time + H4 <= T0, new Date(k.at(-1).time).toISOString());
    ok("keyed by source, timeframe and pair", feed.get("okx", "4h", "BTCUSDT") === undefined && feed.get("binance", "1h", "BTCUSDT") === undefined && feed.get("binance", "4h", "ETHUSDT") === undefined);
  }

  // (c) one 4h fetch per new 4h close over 16 15m cycles (10:15 … 14:00: the 4h candle closing 12:00 is the only new one).
  {
    resetRateLimitForTests();
    const v = venue();
    const feed = createHtfFeed(v.deps);
    const perCycle = [];
    for (let c = 0; c < 16; c++) {
      v.clock.now = T0 + c * M15;
      const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], v.clock.now);
      perCycle.push(r.requests);
    }
    const at = v.calls.map((x) => new Date(x.at).toISOString().slice(11, 16));
    ok("16 cycles → 2 requests: the cold start (10:15) and the first cycle after the 12:00 close", v.calls.length === 2 && at.join(",") === "10:15,12:00", at.join(","));
    ok("due() follows the next close, not the cycle", perCycle.reduce((a, b) => a + b, 0) === 2);
    ok("after the refresh the newest closed 4h candle opens 08:00", new Date(feed.get("binance", "4h", "BTCUSDT").at(-1).time).toISOString().slice(11, 16) === "08:00");
  }

  // (d) a missed refresh (fetch failed): the cached series is kept and stays due; it is not passed off as current.
  {
    resetRateLimitForTests();
    const v = venue();
    const feed = createHtfFeed(v.deps);
    await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0);
    const broken = venue({ failOn: "BTCUSDT" });
    const feed2 = createHtfFeed({ fetchSeries: async (...a) => (a[2] === "BTCUSDT" && broken.clock.now > T0 ? broken.deps.fetchSeries(...a) : v.deps.fetchSeries(...a)) });
    await feed2.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0);
    broken.clock.now = T0 + 2 * H; // 12:15: the 12:00 candle has closed
    const r = await feed2.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], broken.clock.now);
    ok("a failed refresh is reported", r.errors.length === 1 && /HTTP 500/.test(r.errors[0].message));
    ok("…the old series stays (its newest candle opens 04:00) and is still due", new Date(feed2.get("binance", "4h", "BTCUSDT").at(-1).time).toISOString().slice(11, 16) === "04:00" && feed2.due("binance", "4h", "BTCUSDT", broken.clock.now));
    ok("…and is flagged stale for the caller", feed2.stale("binance", "4h", "BTCUSDT", broken.clock.now) === true && feed2.stale("binance", "4h", "BTCUSDT", T0) === false);
  }

  // Venue cooldown respected (no request), and the first rate limit halts the rest of the batch.
  {
    resetRateLimitForTests();
    const v = venue();
    const feed = createHtfFeed(v.deps);
    noteVenueRateLimit("binance", new RateLimitError("429", 60_000));
    const cooling = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0);
    ok("cooling venue: no request, reported as rate limited", v.calls.length === 0 && cooling.rateLimited instanceof RateLimitError);
    resetRateLimitForTests();
    const v2 = venue({ rateLimitOn: "ETHUSDT" });
    const feed2 = createHtfFeed(v2.deps);
    const r = await feed2.load("binance", ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"].map((symbol) => ({ symbol, tf: "4h" })), T0);
    ok("a 429 halts the batch: nothing after it is requested", v2.calls.map((x) => x.symbol).join(",") === "BTCUSDT,ETHUSDT" && r.rateLimited instanceof RateLimitError && r.skipped === 2, v2.calls.map((x) => x.symbol).join(","));
    ok("…and the venue cooldown is set", rateLimitCooldown("binance") > 0);
    resetRateLimitForTests();
  }

  // A timeframe with no fixed length (1M) is never requested.
  {
    const v = venue();
    const feed = createHtfFeed(v.deps);
    const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "1M" }], T0);
    ok("1M: no request, one error", v.calls.length === 0 && r.errors.length === 1);
  }

  // Abort stops at once.
  {
    const v = venue();
    const feed = createHtfFeed(v.deps);
    const ac = new AbortController();
    ac.abort();
    let threw = false;
    try { await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0, ac.signal); } catch (e) { threw = e?.name === "AbortError"; }
    ok("an aborted load throws AbortError and requests nothing", threw && v.calls.length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
