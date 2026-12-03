// Bitget pacing — exchange-scan audit of 28 Nov 2026 (finding B1).
// Run: npm run test:bitget   (node scripts/run-engine-tests.mjs bitget-pace.test.mjs)
//
// Bitget documents about 20 public requests per second per IP for its market endpoints. Before this fix the scan
// sent six series at once, each paging its history back to back, with a pause only between batches, so a fast
// network could burst past the limit and one 429 halted the scan. Every request to api.bitget.com now passes one
// shared sliding-window gate at BITGET_REQUESTS_PER_S.
import {
  BITGET_REQUESTS_PER_S, fetchJson, resetRateLimitForTests, setBitgetClockForTests,
} from "./market-client.ts";

let passed = 0, failed = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { passed++; console.log(`  ok   - ${name}`); } else { failed++; console.log(`  FAIL - ${name}${detail ? ` (${detail})` : ""}`); }
};

function virtualClock(start = Date.now()) {
  let t = start;
  const timers = [];
  return {
    now: () => t,
    sleep(ms, signal) {
      return new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const tm = { at: t + Math.max(0, ms), resolve };
        timers.push(tm);
        signal?.addEventListener("abort", () => { const i = timers.indexOf(tm); if (i >= 0) timers.splice(i, 1); resolve(); }, { once: true });
      });
    },
    async run(promise) {
      let done = false;
      const settled = promise.then((v) => { done = true; return v; }, (e) => { done = true; throw e; });
      for (let guard = 0; !done && guard < 1_000_000; guard++) {
        await new Promise((r) => setImmediate(r));
        if (done || !timers.length) continue;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        t = Math.max(t, next.at);
        next.resolve();
      }
      return settled;
    },
  };
}
const maxPerSecond = (times) => {
  const s = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; i < s.length; i++) { while (s[i] - s[j] >= 1000) j++; best = Math.max(best, i - j + 1); }
  return best;
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

console.log("Bitget shared rate gate (B1)");
ok("gate is half of Bitget's ~20 requests per second per IP", BITGET_REQUESTS_PER_S === 10);
{
  const clock = virtualClock();
  setBitgetClockForTests(clock);
  resetRateLimitForTests();
  const times = { bitget: [], other: [] };
  globalThis.fetch = async (url) => {
    const u = String(url);
    (u.startsWith("https://api.bitget.com") ? times.bitget : times.other).push(clock.now());
    return json({ code: "00000", data: [] });
  };
  // 60 Bitget calls at once (six series x ten pages, as a deep-chart scan would make) plus 20 Binance calls.
  const calls = [
    ...Array.from({ length: 60 }, (_, i) => fetchJson(`https://api.bitget.com/api/v2/spot/market/history-candles?symbol=S${i}USDT&granularity=4h&endTime=1&limit=200`, "Bitget candles")),
    ...Array.from({ length: 20 }, (_, i) => fetchJson(`https://data-api.binance.vision/api/v3/klines?symbol=B${i}USDT&interval=4h&limit=1`, "Binance candles")),
  ];
  await clock.run(Promise.all(calls));
  ok("60 concurrent Bitget requests: at most 10 in any 1-s window", times.bitget.length === 60 && maxPerSecond(times.bitget) === BITGET_REQUESTS_PER_S, String(maxPerSecond(times.bitget)));
  ok("60 requests at 10/s take about 5-6 s of virtual time, no longer", times.bitget.at(-1) - times.bitget[0] >= 5000 && times.bitget.at(-1) - times.bitget[0] < 6000, String(times.bitget.at(-1) - times.bitget[0]));
  ok("other venues are not slowed by the Bitget gate", times.other.length === 20 && times.other.every((t) => t === times.other[0]));

  // An aborted caller leaves the queue with an AbortError and sends nothing.
  const before = times.bitget.length;
  const ctrl = new AbortController();
  const queued = Array.from({ length: 15 }, () => fetchJson("https://api.bitget.com/api/v2/spot/market/tickers", "Bitget tickers", ctrl.signal));
  ctrl.abort();
  const results = await clock.run(Promise.allSettled(queued));
  const aborted = results.filter((r) => r.status === "rejected" && r.reason?.name === "AbortError").length;
  ok("aborted queued Bitget requests are never sent", aborted >= 5 && times.bitget.length - before + aborted === 15, `${aborted} aborted, ${times.bitget.length - before} sent`);
  setBitgetClockForTests(null);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
