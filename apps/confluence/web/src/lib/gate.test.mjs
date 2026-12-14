// Gate.io spot scan source — exchange-scan audit of 28 Nov 2026 (owner request: "add Gate.io").
// Run: npm run test:gate   (node scripts/run-engine-tests.mjs gate.test.mjs)
//
// Fixtures follow the Gate API v4 reference as known before 28 Nov 2026 (the page refused automated reading that day)
// and are [not verified by probe]: candle rows [t (s), quote volume, close, high, low, open, base volume, window_closed],
// tickers {currency_pair, last, change_percentage, quote_volume}, pairs {id, base, quote, trade_status}.
import {
  GATE_CONCURRENCY, GATE_MAX_POINTS, GATE_REQUESTS_PER_S, GateFeedError, fetchGateKlines, fetchGateOrderBook, fetchGateTickers,
  gateBucketStart, gateInterval, parseGateCandles, resetGateForTests, setGateClockForTests,
} from "./gate.ts";
import {
  DATA_SOURCES, INTERVAL_MS, RateLimitError, deltaSupported, fetchDirectMarketData, fetchHistory, rateLimitCooldown, resetRateLimitForTests,
} from "./market-client.ts";
import { DEFAULT_COSTS } from "./ledger-metrics.ts";
import { exchangeUrl } from "./exchange-links.ts";
import { PROVIDERS } from "./providers.ts";
import { forgetPairsForTests, normalizeQuoteMode, quoteModesFor } from "./quotes.ts";
import { healthFromError } from "./source-health.ts";

let passed = 0, failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const H1 = INTERVAL_MS["1h"], D1 = INTERVAL_MS["1d"], W1 = INTERVAL_MS["1w"];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/* ---- a candlestick endpoint like Gate's: [from, to] in seconds, ascending, the forming bar flagged ---- */
function candleServer({ exclusiveTo = false, listedAt = -Infinity } = {}) {
  return (u) => {
    const tf = u.searchParams.get("interval");
    const ms = INTERVAL_MS[tf];
    const from = Number(u.searchParams.get("from")) * 1000;
    const to = Number(u.searchParams.get("to")) * 1000;
    const forming = Math.floor(Date.now() / ms) * ms;
    const rows = [];
    for (let t = Math.ceil(from / ms) * ms; exclusiveTo ? t < to : t <= to; t += ms) {
      if (t < listedAt || t > forming) continue;
      const px = 100 + (Math.floor(t / ms) % 50);
      rows.push([String(t / 1000), "1000", String(px + 1), String(px + 2), String(px - 1), String(px), "10", t === forming ? "false" : "true"]);
    }
    if (rows.length > GATE_MAX_POINTS) return json({ label: "INVALID_PARAM_VALUE", message: "too many points" }, 400);
    return json(rows);
  };
}
const PAIRS = [
  { id: "BTC_USDT", base: "BTC", quote: "USDT", trade_status: "tradable" },
  { id: "ETH_USDT", base: "ETH", quote: "USDT", trade_status: "tradable" },
  { id: "SOL_USDC", base: "SOL", quote: "USDC", trade_status: "tradable" },
  { id: "USDC_USDT", base: "USDC", quote: "USDT", trade_status: "tradable" },
  { id: "OLD_USDT", base: "OLD", quote: "USDT", trade_status: "untradable" },
  { id: "BTC_ETH", base: "BTC", quote: "ETH", trade_status: "tradable" },
  { id: "A.B_USDT", base: "A.B", quote: "USDT", trade_status: "tradable" },
];
const TICKERS = [
  { currency_pair: "BTC_USDT", last: "91000", change_percentage: "1.25", base_volume: "1000", quote_volume: "91000000" },
  { currency_pair: "ETH_USDT", last: "3200", change_percentage: "-0.5", base_volume: "5000", quote_volume: "16000000" },
  { currency_pair: "SOL_USDC", last: "140", change_percentage: "2", base_volume: "10000", quote_volume: "1400000" },
  { currency_pair: "USDC_USDT", last: "0.9995", change_percentage: "0", base_volume: "1", quote_volume: "50000000" },
  { currency_pair: "OLD_USDT", last: "1", change_percentage: "0", base_volume: "1", quote_volume: "99000000000" },
  { currency_pair: "BTC_ETH", last: "28", change_percentage: "0", base_volume: "1", quote_volume: "10" },
  { currency_pair: "A.B_USDT", last: "1", change_percentage: "0", base_volume: "1", quote_volume: "99000000000" },
];

let calls = [];
let route = () => json({ label: "NOT_FOUND" }, 404);
globalThis.fetch = async (url) => {
  const u = new URL(String(url), "https://page.example");
  calls.push(u);
  return route(u);
};
const universeRoute = (u) => {
  const p = u.pathname.replace(/^\/x\/gate/, "");
  if (p === "/api/v4/spot/currency_pairs") return json(PAIRS);
  if (p === "/api/v4/spot/tickers") return json(TICKERS);
  if (p === "/api/v4/spot/candlesticks") return candleServer()(u);
  if (p === "/api/v4/spot/order_book") return json({ bids: [["90990", "1.5"], ["0", "1"]], asks: [["91010", "2"]] });
  return json({ label: "NOT_FOUND" }, 404);
};
const skipClock = () => { let off = 0; return { now: () => Date.now() + off, sleep: async (ms) => { off += Math.max(0, ms); } }; };
const fresh = () => { resetRateLimitForTests(); setGateClockForTests(skipClock()); resetGateForTests(); forgetPairsForTests(); calls = []; route = universeRoute; };

console.log("source entry, quotes, costs, links");
{
  const e = DATA_SOURCES.find((s) => s.value === "gate");
  ok("DATA_SOURCES has Gate.io Spot, public only (no privateApi)", e?.label === "Gate.io Spot" && !("privateApi" in e) && e.maxAssets === 200);
  ok("quotes: USDT default, USDC offered, Best with two USD stablecoins", normalizeQuoteMode("gate", undefined) === "USDT" && quoteModesFor("gate").join() === "USDT,USDC,BEST", quoteModesFor("gate").join());
  ok("a cost model exists (fee placeholder)", DEFAULT_COSTS.gate?.feeBps === 20);
  ok("View on Gate.io link", exchangeUrl("gate", "BTCUSDT") === "https://www.gate.com/trade/BTC_USDT");
  ok("provider listed in Data sources & thanks", PROVIDERS.some((p) => p.id === "gate" && p.apiDocs.startsWith("https://") && p.terms.startsWith("https://")));
  ok("pacing constants: 10 requests/s, 4 series at once, 1,000 points per request", GATE_REQUESTS_PER_S === 10 && GATE_CONCURRENCY === 4 && GATE_MAX_POINTS === 1000);
}

console.log("intervals");
{
  for (const tf of ["1m", "5m", "15m", "1h", "4h", "8h", "1d"]) ok(`${tf} is native`, gateInterval(tf)?.upstream === tf && !gateInterval(tf).aggregate && deltaSupported("gate", tf));
  ok("6h = 6 x 1h, 12h = 3 x 4h", gateInterval("6h")?.upstream === "1h" && gateInterval("6h").aggregate === 6 && gateInterval("12h")?.upstream === "4h" && gateInterval("12h").aggregate === 3);
  ok("1w and 1M built from 1d (Gate's 7d/30d are not Monday weeks or calendar months)", gateInterval("1w")?.upstream === "1d" && gateInterval("1M")?.upstream === "1d" && !deltaSupported("gate", "1w"));
  ok("2d/4d synthetic days from 1d", gateInterval("2d")?.upstream === "1d" && gateInterval("4d")?.aggregate === 4);
  ok("weeks start on Monday", new Date(gateBucketStart("1w", Date.UTC(2026, 10, 28, 12))).getUTCDay() === 1);
}

console.log("parsing");
{
  const t = 1794729600; // 2026-11-15 04:00 UTC, a 4h edge
  const { k, open } = parseGateCandles([
    [String(t + 14400), "1", "11", "12", "9", "10", "0.5", "false"],
    [String(t), "29909626", "88236", "89825", "88000", "89441", "336.95", "true"],
    [String(t + 60), "1", "1", "1", "1", "1", "1", "true"],
    ["", "1", "1", "1", "1", "1", "1", "true"],
  ], INTERVAL_MS["4h"]);
  ok("row mapping: open = r[5], high = r[3], low = r[4], close = r[2], volume = base r[6], time in ms", k[0].time === t * 1000 && k[0].open === 89441 && k[0].high === 89825 && k[0].low === 88000 && k[0].close === 88236 && k[0].volume === 336.95, JSON.stringify(k[0]));
  ok("ascending; window_closed false flags the open bar", k.length === 2 && open.join() === "false,true");
  ok("rows off the bucket edge and empty fields are skipped", k.every((b) => b.time % INTERVAL_MS["4h"] === 0));
  const six = parseGateCandles([[String(t), "200", "10", "11", "9", "10"]]);
  ok("a 6-field row takes volume = quote volume / close", six.k[0]?.volume === 20);
  let threw = null;
  try { parseGateCandles({ label: "INVALID_CURRENCY", message: "x" }); } catch (e) { threw = e; }
  ok("an error envelope throws", threw instanceof Error);
}

console.log("klines");
{
  fresh();
  const now = Date.now();
  const k = await fetchGateKlines("BTCUSDT", "1h", undefined, 1000);
  const c = calls.filter((u) => u.pathname.endsWith("/candlesticks"));
  const forming = Math.floor(now / H1) * H1;
  ok("1,000 closed 1h bars, contiguous, the last one closed", k.length === 1000 && k.every((b, i) => i === 0 || b.time - k[i - 1].time === H1) && k.at(-1).time === forming - H1, `${k.length} ${k.at(-1)?.time} ${forming - H1}`);
  ok("one window of 1,000 points (from/to in seconds, `to` one second before the forming bar, currency_pair BTC_USDT)", c.length === 1 && c[0].searchParams.get("currency_pair") === "BTC_USDT" && Number(c[0].searchParams.get("to")) === forming / 1000 - 1, c.map((u) => u.search).join(" | "));
  ok("Node goes to api.gateio.ws directly (relay direct transport)", c[0].origin === "https://api.gateio.ws");

  fresh();
  route = (u) => (u.pathname.endsWith("/candlesticks") ? candleServer({ exclusiveTo: true })(u) : universeRoute(u));
  const daily = await fetchGateKlines("BTCUSDT", "1w", undefined, 200);
  const dc = calls.filter((u) => u.pathname.endsWith("/candlesticks"));
  ok("1w: 200 Monday weeks from 1d, even with an exclusive `to` (windows overlap one bar)", daily.length === 200 && daily.every((b) => new Date(b.time).getUTCDay() === 1) && daily.every((b, i) => i === 0 || b.time - daily[i - 1].time === W1), `${daily.length}`);
  ok("1w asks for 1d candles in 2 windows", dc.length === 2 && dc.every((u) => u.searchParams.get("interval") === "1d"), dc.map((u) => u.searchParams.get("interval")).join());

  // v2.10 (WP43 review I-2): a recorder 1w refresh (1,000 weeks wanted, no delta) downloads the daily history in windows of
  // 1,000 days until an empty window: about 5 requests for a pair listed on 1 Jan 2017, at most 8 (docs/recorder.md).
  for (const [listed, label] of [[Date.UTC(2017, 0, 1), "2017"], [Date.UTC(2008, 0, 1), "2008"]]) {
    fresh();
    route = (u) => (u.pathname.endsWith("/candlesticks") ? candleServer({ listedAt: listed })(u) : universeRoute(u));
    await fetchGateKlines("BTCUSDT", "1w", undefined, 1000);
    const n = calls.filter((u) => u.pathname.endsWith("/candlesticks")).length;
    const days = Math.floor((Date.now() - listed) / D1);
    const expected = Math.min(8, 1 + Math.ceil(Math.max(0, days - 1000) / 999) + 1); // data windows + the empty one, capped by ~7,000 days wanted
    ok(`1w full refresh, pair listed ${label}: ${expected} daily windows (${n})`, n === expected && n <= 8, `${n} requests for ${days} days`);
  }

  fresh();
  route = (u) => (u.pathname.endsWith("/candlesticks") ? candleServer({ listedAt: Math.floor(Date.now() / D1) * D1 - 150 * D1 })(u) : universeRoute(u));
  const young = await fetchGateKlines("NEWUSDT", "1d", undefined, 1000);
  ok("a young pair returns what exists (150 bars, scored cold), never padded", young.length === 150, String(young.length));

  const hist = await (async () => { fresh(); return fetchHistory("gate", "BTCUSDT", "4h", 1500); })();
  const hb = hist.klines ?? hist;
  ok("history backfill: 1,500 contiguous closed 4h bars", Array.isArray(hb) && hb.length === 1500 && hb.every((b, i) => i === 0 || b.time - hb[i - 1].time === INTERVAL_MS["4h"]), `${hb?.length}`);
}

console.log("universe");
{
  fresh();
  const set = await fetchGateTickers([], 100, undefined, "crypto", "USDT", 0);
  const syms = set.tickers.map((t) => t.symbol);
  ok("USDT scan: tradable USDT pairs only, by volume (no untradable, no ETH-quoted, no odd id, no stablecoin pair)", syms.join() === "BTCUSDT,ETHUSDT", syms.join());
  ok("24 h change from change_percentage", set.tickers.find((t) => t.symbol === "BTCUSDT")?.priceChangePercent === "1.2500");
  ok("USD volume = quote volume", set.tickers.find((t) => t.symbol === "BTCUSDT")?.quoteVolume === "91000000");
  ok("quote counts list USDT and USDC", set.quoteCounts?.USDT >= 2 && set.quoteCounts?.USDC === 1, JSON.stringify(set.quoteCounts));
  fresh();
  const usdc = await fetchGateTickers([], 100, undefined, "crypto", "USDC", 0);
  const sol = usdc.tickers.find((t) => t.symbol === "SOLUSDC");
  ok("USDC scan: SOLUSDC valued in USD at the venue's USDC_USDT price", !!sol && Math.abs(Number(sol.quoteVolume) - 1400000 * 0.9995) < 1, sol?.quoteVolume);
  const book = await fetchGateOrderBook("BTCUSDT");
  ok("order book levels (zero prices dropped)", book.bids.length === 1 && book.bids[0][0] === 90990 && book.asks[0][1] === 2);
}

console.log("scan dispatch");
{
  fresh();
  const res = await fetchDirectMarketData("4h", "gate", [], 5);
  ok("scan via market-client: rows and closed candles", res.tickers.length >= 2 && Object.values(res.klines).every((k) => k.length > 0 && k.at(-1).time + INTERVAL_MS["4h"] <= Date.now()), `${res.tickers.length}`);
  ok("prices in USD", res.priceCurrency === "USD");
}

console.log("errors and rate limits");
{
  fresh();
  route = () => json({ label: "TOO_MANY_REQUESTS", message: "slow down" }, 429);
  let threw = null;
  try { await fetchGateKlines("BTCUSDT", "1h", undefined, 200); } catch (e) { threw = e; }
  ok("429 → RateLimitError and the Gate.io cooldown", threw instanceof RateLimitError && rateLimitCooldown("gate") > 0 && rateLimitCooldown("binance") === 0, String(threw));
  const before = calls.length;
  let again = null;
  try { await fetchGateKlines("ETHUSDT", "1h", undefined, 200); } catch (e) { again = e; }
  ok("while cooling down, no request is made", again instanceof RateLimitError && calls.length === before);

  fresh();
  route = () => json({ label: "TOO_MANY_REQUESTS", message: "x" }, 400);
  threw = null;
  try { await fetchGateTickers([], 10); } catch (e) { threw = e; }
  ok("a TOO_MANY_REQUESTS label on another status is a rate limit too", threw instanceof RateLimitError, String(threw));

  fresh();
  route = () => json({ label: "INVALID_CURRENCY_PAIR", message: "x" }, 400);
  threw = null;
  try { await fetchGateKlines("BTCUSDT", "1h", undefined, 200); } catch (e) { threw = e; }
  ok("another 4xx is a feed error naming Gate's label", threw instanceof GateFeedError && /INVALID_CURRENCY_PAIR/.test(threw.message), String(threw));
  ok("a feed error shows as blocked, not as an app crash", healthFromError(threw, false)?.state === "blocked");

  fresh();
  route = () => json({ label: "NOT_FOUND" }, 404);
  threw = null;
  try { await fetchGateTickers([], 10); } catch (e) { threw = e; }
  ok("404 (missing rewrite) is a feed error", threw instanceof GateFeedError && threw.kind === "HTTP_404");
}

console.log("pacing");
{
  function virtualClock(start = Date.now()) {
    let t = start;
    const timers = [];
    return {
      now: () => t,
      sleep(ms, signal) { return new Promise((resolve) => { if (signal?.aborted) return resolve(); timers.push({ at: t + Math.max(0, ms), resolve }); }); },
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
  const clock = virtualClock();
  resetRateLimitForTests(); setGateClockForTests(clock); resetGateForTests(); forgetPairsForTests(); calls = [];
  const times = [];
  route = (u) => { times.push(clock.now()); return universeRoute(u); };
  await clock.run(Promise.all([
    ...Array.from({ length: 30 }, (_, i) => fetchGateKlines(`P${i}USDT`, "1h", undefined, 200)),
    ...Array.from({ length: 5 }, () => fetchGateTickers([], 50)),
  ]));
  ok(`never more than ${GATE_REQUESTS_PER_S} Gate requests in any 1-s window`, maxPerSecond(times) === GATE_REQUESTS_PER_S && times.length === 40, `${maxPerSecond(times)} ${times.length}`);
  setGateClockForTests(null); resetGateForTests();
}

console.log(`\nGate.io suite: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
