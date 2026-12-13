// v2.10 (WP42, K-Dense audit H-1): higher-timeframe feed for the recorder. Run: node scripts/run-engine-tests.mjs htf-feed.test.mjs
// No test touches the network: the fetcher is a stub and the clock is injected.
import { createHtfFeed, HTF_PAIR_CAP } from "./htf-feed.ts";
import { HTF_FETCH_BARS } from "./rule-scan.ts";
import { PRIORITY_TOP } from "./progressive-scan.ts";
import { RateLimitError, rateLimitCooldown, resetRateLimitForTests, noteVenueRateLimit, fetchSeries, StaleFeedError } from "./market-client.ts";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};

const M15 = 900_000, H = 3_600_000, H4 = 4 * H, D = 24 * H;
const T0 = Date.UTC(2026, 11, 9, 10, 15, 0); // Wednesday 9 Dec 2026, 10:15 UTC (a 15m close)
const bar = (time) => ({ time, open: 100, high: 101, low: 99, close: 100 + Math.sin(time / H4), volume: 10 });

/** A venue stub: every request returns `bars` candles of `tf` ending with the candle still forming at `clock.now`. */
function venue({ rateLimitOn = null, failOn = null, empty = false } = {}) {
  const clock = { now: T0 };
  const calls = [];
  const deps = {
    // Like market-client fetchSeries: with a delta plan, `plan.limit + 1` candles from the overlap, merged; else `bars`.
    async fetchSeries(source, interval, symbol, bars, signal, plan, merge) {
      calls.push({ source, interval, symbol, bars, at: clock.now, plan: plan ? { ...plan } : null });
      if (signal?.aborted) throw new DOMException("x", "AbortError");
      if (rateLimitOn && symbol === rateLimitOn) throw new RateLimitError("429", 30_000);
      if (failOn && symbol === failOn) throw new Error("HTTP 500");
      const ms = { "1h": H, "4h": H4, "1d": D, "1w": 7 * D }[interval];
      const anchor = ms === 7 * D ? 4 * D : 0;
      const forming = Math.floor((clock.now - anchor) / ms) * ms + anchor;
      if (empty) return [bar(forming)]; // a young listing: only the candle still forming
      if (plan && merge) {
        const fresh = Array.from({ length: plan.limit + 1 }, (_, i) => bar(plan.overlapOpenTime + i * ms));
        const m = merge(fresh, plan.overlapOpenTime);
        if (m) return m;
      }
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
    ok("one request of HTF_FETCH_BARS bars", r.series === 1 && v.calls.length === 1 && v.calls[0].bars === HTF_FETCH_BARS && v.calls[0].interval === "4h");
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
      perCycle.push(r.series);
    }
    const at = v.calls.map((x) => new Date(x.at).toISOString().slice(11, 16));
    ok("16 cycles → 2 requests: the cold start (10:15) and the first cycle after the 12:00 close", v.calls.length === 2 && at.join(",") === "10:15,12:00", at.join(","));
    ok("due() follows the next close, not the cycle", perCycle.reduce((a, b) => a + b, 0) === 2);
    ok("after the refresh the newest closed 4h candle opens 08:00", new Date(feed.get("binance", "4h", "BTCUSDT").at(-1).time).toISOString().slice(11, 16) === "08:00");
    // m-1: the refresh asks only for the new candles (delta from the cached series), not 1,000 again.
    ok("the refresh is a delta request (limit ≤ 3 from the newest cached candle)", v.calls[0].plan === null && v.calls[1].plan !== null && v.calls[1].plan.limit <= 3, JSON.stringify(v.calls[1].plan));
    ok("…and the merged series keeps at most HTF_FETCH_BARS closed candles", feed.get("binance", "4h", "BTCUSDT").length === HTF_FETCH_BARS);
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
    ok("…the old series stays (its newest candle opens 04:00): the condition engine answers it 'stale', never as current", new Date(feed2.get("binance", "4h", "BTCUSDT").at(-1).time).toISOString().slice(11, 16) === "04:00");
    ok("…retried after the back-off (15 min by default), not at once", !feed2.due("binance", "4h", "BTCUSDT", broken.clock.now + 60_000) && feed2.due("binance", "4h", "BTCUSDT", broken.clock.now + 15 * 60_000));
  }

  // I-3 (review): a young pair with no closed weekly candle is asked again only after the next weekly close.
  {
    resetRateLimitForTests();
    const v = venue({ empty: true });
    const feed = createHtfFeed(v.deps);
    let errors = 0;
    for (let c = 0; c < 16; c++) { v.clock.now = T0 + c * H; const r = await feed.load("binance", [{ symbol: "NEWUSDT", tf: "1w" }], v.clock.now, undefined, { retryMs: H }); feed.markReported(r.errors); errors += r.errors.length; }
    ok("empty 1w over 16 hourly cycles → 1 request, 1 error reported", v.calls.length === 1 && errors === 1, `${v.calls.length} requests, ${errors} errors`);
    const monday = Date.UTC(2026, 11, 14, 0, 0, 30); // the Monday close of the week that was forming
    v.clock.now = monday - 60_000;
    feed.markReported((await feed.load("binance", [{ symbol: "NEWUSDT", tf: "1w" }], v.clock.now, undefined, { retryMs: H })).errors);
    v.clock.now = monday;
    const r = await feed.load("binance", [{ symbol: "NEWUSDT", tf: "1w" }], v.clock.now, undefined, { retryMs: H });
    ok("…one more request only after the Monday close, and the same error is not reported again", v.calls.length === 2 && r.errors.length === 0 && r.series === 1, `${v.calls.length}`);
  }
  // I-3 (review): a failing series backs off (base interval, doubling, at most 4 base intervals) and is reported once.
  {
    resetRateLimitForTests();
    const v = venue({ failOn: "BTCUSDT" });
    const feed = createHtfFeed(v.deps);
    let errors = 0;
    for (let c = 0; c < 12; c++) { v.clock.now = T0 + c * M15; const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], v.clock.now, undefined, { retryMs: M15 }); feed.markReported(r.errors); errors += r.errors.length; }
    const at = v.calls.map((x) => (x.at - T0) / M15);
    ok("HTTP 500 over 12 15m cycles → requests at +0, +1, +3, +7, +11 cycles (never more than one per base interval)", at.join(",") === "0,1,3,7,11", at.join(","));
    ok("…reported once until it succeeds", errors === 1, String(errors));
    const ok2 = venue();
    const feed2 = createHtfFeed({ fetchSeries: async (...a) => (v.clock.now < T0 + 12 * M15 ? v.deps.fetchSeries(...a) : ok2.deps.fetchSeries(...a)) });
    for (let c = 0; c < 13; c++) { v.clock.now = T0 + c * M15; ok2.clock.now = v.clock.now; await feed2.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], v.clock.now, undefined, { retryMs: M15 }); }
    v.clock.now = ok2.clock.now = T0 + 12 * M15 + 60 * 60_000;
    const back = await feed2.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], v.clock.now, undefined, { retryMs: M15 });
    ok("after a success the series is current again", feed2.get("binance", "4h", "BTCUSDT")?.length > 0 && back.errors.length === 0);
  }

  // Fix round 2 (I-3 remainder): the REAL fetchers throw StaleFeedError("<SYM>: no closed candles returned.") for a
  // young pair (assertFresh) — they never return an empty list. With the real fetchSeries and the Binance fetcher, a
  // young pair's 1w series is requested once over 24 hourly cycles, then again only after the weekly close.
  {
    resetRateLimitForTests();
    const realNow = Date.now, realFetch = globalThis.fetch;
    const W = 7 * D, A = 4 * D;
    let now = T0, calls = 0;
    Date.now = () => now;
    globalThis.fetch = async () => {
      calls++;
      const forming = Math.floor((now - A) / W) * W + A;
      const row = [forming, "1", "1", "1", "1", "1", forming + W - 1, "1", 1, "0.5", "0.5", "0"];
      return new Response(JSON.stringify([row]), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
      const feed = createHtfFeed({ fetchSeries });
      const logged = [];
      for (let c = 0; c < 24; c++) {
        now = T0 + c * H;
        const r = await feed.load("binance", [{ symbol: "NEWUSDT", tf: "1w" }], now, undefined, { retryMs: H });
        feed.markReported(r.errors);
        logged.push(...r.errors.map((e) => e.message));
      }
      ok("real Binance fetcher, young pair: 1 request over 24 hourly cycles, 1 report", calls === 1 && logged.length === 1, `${calls} requests, ${logged.length} reports`);
      now = Date.UTC(2026, 11, 14, 0, 0, 30);
      await feed.load("binance", [{ symbol: "NEWUSDT", tf: "1w" }], now, undefined, { retryMs: H });
      ok("…one more only after the Monday close", calls === 2, String(calls));
    } finally { Date.now = realNow; globalThis.fetch = realFetch; }
  }
  // …but with a series already held, the same answer is a venue glitch: normal back-off, not a week's wait.
  {
    resetRateLimitForTests();
    const v = venue();
    let fail = false;
    const feed = createHtfFeed({ fetchSeries: async (...a) => { if (fail) { v.calls.push({ at: v.clock.now }); throw new StaleFeedError("BTCUSDT: no closed candles returned."); } return v.deps.fetchSeries(...a); } });
    v.clock.now = Date.UTC(2026, 11, 9, 10, 15);
    await feed.load("binance", [{ symbol: "BTCUSDT", tf: "1w" }], v.clock.now, undefined, { retryMs: H });
    fail = true;
    v.clock.now = Date.UTC(2026, 11, 14, 0, 30); // the weekly close passed: due
    await feed.load("binance", [{ symbol: "BTCUSDT", tf: "1w" }], v.clock.now, undefined, { retryMs: H });
    ok("held 1w series + empty answer: retried after retryMs (1 h), not after next week's close", feed.due("binance", "1w", "BTCUSDT", v.clock.now + H) && !feed.due("binance", "1w", "BTCUSDT", v.clock.now + H - 60_000));
  }
  // N-2: report-once is keyed by the kind of failure, not by a message that carries the age in seconds.
  {
    resetRateLimitForTests();
    const v = venue();
    let age = 0, fail = false;
    const feed = createHtfFeed({ fetchSeries: async (...a) => { if (fail) { age += 900; throw new StaleFeedError(`BTCUSDT: newest closed bar is ${36000 + age}s old (> 2.5 bars).`); } return v.deps.fetchSeries(...a); } });
    await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], T0, undefined, { retryMs: M15 });
    fail = true;
    let reports = 0;
    for (let c = 0; c < 40; c++) {
      const now = T0 + 2 * H + c * M15;
      const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "4h" }], now, undefined, { retryMs: M15 });
      feed.markReported(r.errors);
      reports += r.errors.length;
    }
    ok("a stale answer whose age grows each attempt is reported once", reports === 1 && age >= 9 * 900, `${reports} reports over ${age / 900} attempts`);
  }
  // N-3: a series that loads but stays behind backs off and is reported once after one full interval of that timeframe.
  {
    resetRateLimitForTests();
    const v = venue();
    const T1 = Date.UTC(2026, 11, 9, 10, 15);
    let behind = false;
    const feed = createHtfFeed({ fetchSeries: async (source, tf, sym, bars) => {
      v.calls.push({ at: v.clock.now });
      const lastOpen = behind ? Date.UTC(2026, 11, 9, 9) : Math.floor(v.clock.now / H) * H; // stuck at the 09:00 candle
      return Array.from({ length: bars }, (_, i) => bar(lastOpen - (bars - 1 - i) * H));
    } });
    v.clock.now = T1;
    await feed.load("binance", [{ symbol: "BTCUSDT", tf: "1h" }], T1, undefined, { retryMs: M15 });
    behind = true;
    v.calls.length = 0;
    const reports = [];
    for (let c = 1; c <= 16; c++) {
      v.clock.now = T1 + c * M15; // 10:30 … 14:15
      const r = await feed.load("binance", [{ symbol: "BTCUSDT", tf: "1h" }], v.clock.now, undefined, { retryMs: M15 });
      feed.markReported(r.errors);
      reports.push(...r.errors.map((e) => `${new Date(v.clock.now).toISOString().slice(11, 16)} ${e.message}`));
    }
    const at = v.calls.map((x) => new Date(x.at).toISOString().slice(11, 16));
    ok("behind from 11:00: requests back off (11:00, 11:15, 11:45, 12:45, 13:45)", at.join(",") === "11:00,11:15,11:45,12:45,13:45", at.join(","));
    ok("…reported once, after it stayed behind one full hour", reports.length === 1 && /^12:45 .*has not published the 1h candle closing 2026-12-09T11:00/.test(reports[0]), reports.join(" | "));
  }
  // N-1: a failure the caller did not log (cut to 5 per cycle) is offered again the next time it fails.
  {
    resetRateLimitForTests();
    const v = venue({ failOn: "*" });
    const syms = Array.from({ length: 8 }, (_, i) => `S${i}USDT`);
    const feed = createHtfFeed({ fetchSeries: async () => { throw new Error("HTTP 503"); } });
    const r1 = await feed.load("binance", syms.map((symbol) => ({ symbol, tf: "4h" })), T0, undefined, { retryMs: M15 });
    feed.markReported(r1.errors.slice(0, 5));
    const r2 = await feed.load("binance", syms.map((symbol) => ({ symbol, tf: "4h" })), T0 + M15, undefined, { retryMs: M15 });
    feed.markReported(r2.errors);
    const r3 = await feed.load("binance", syms.map((symbol) => ({ symbol, tf: "4h" })), T0 + 3 * M15, undefined, { retryMs: M15 });
    ok("8 failures, 5 logged: the 3 not logged are offered at the next failure, then none", r1.errors.length === 8 && r2.errors.map((e) => e.symbol).join(",") === "S5USDT,S6USDT,S7USDT" && r3.errors.length === 0,
      `${r1.errors.length} / ${r2.errors.map((e) => e.symbol)} / ${r3.errors.length}`);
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
    ok("…and the 429 is not a series error (rate limits are reported by the caller)", r.errors.length === 0);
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
