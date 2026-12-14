/**
 * exchange-mock.cjs — the deterministic exchange mock of the acceptance run (Binance, Bybit and Bitget public candles,
 * 24 h tickers and depth), shared since v2.10 (WP37) with tools/video/how-scoring-works.mjs so the video is recorded on the
 * same mocked market, offline. Moved unchanged from tools/e2e/acceptance.cjs.
 */
const H15 = 15 * 60e3;
// v2.10 (WP41): weekly bars open on Monday 00:00 UTC (the venues' week edge; F3 drops weekly candles off that edge).
const W1 = 7 * 864e5, MONDAY0 = 4 * 864e5;
// Bar length from the request (Binance "1h", Bybit "60", Bitget "1h"/"15min").
function stepOf(u) {
  const v = u.searchParams.get("interval") || u.searchParams.get("granularity") || "15m";
  const map = { "1m": 60e3, "5m": 3e5, "15m": H15, "1h": 36e5, "4h": 144e5, "1d": 864e5, "1w": W1, "60": 36e5, "240": 144e5, "15": H15, D: 864e5, W: W1, "15min": H15, "1day": 864e5, "1week": W1, "1Dutc": 864e5, "1Wutc": W1, "4H": 144e5, "1H": 36e5 };
  return map[v] ?? H15;
}
/** Open time of the bar of length `step` that contains `now` (epoch-aligned; weeks from Monday 00:00 UTC). */
function barStart(now, step) {
  const a = step === W1 ? MONDAY0 : 0;
  return Math.floor((now - a) / step) * step + a;
}
function klines(sym, n = 200, step = H15, now = Date.now()) {
  const start = barStart(now, step) - n * step;
  let px = 100, s = [...sym].reduce((a, c) => a + c.charCodeAt(0), 7);
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const drift = sym.startsWith("BTC") ? 0.004 : sym.startsWith("ETH") ? -0.004 : 0;
  const out = [];
  for (let i = 0; i <= n; i++) { const o = px; px *= Math.exp(drift + r() * 0.01); out.push([start + i * step, String(o), String(Math.max(o, px) * 1.002), String(Math.min(o, px) * 0.998), String(px), String(1000 + i), start + (i + 1) * step - 1]); }
  return out;
}
async function mockExchanges(ctx, seen, opts = {}) {
  let klineCalls = 0;
  await ctx.route(/^https:\/\/(data-api\.binance\.vision|api\.bybit\.com|api\.bitget\.com)\//, async (route) => {
    const u = new URL(route.request().url());
    seen && seen.push(u.host + u.pathname + (u.searchParams.get("limit") ? `?limit=${u.searchParams.get("limit")}` : ""));
    const headers = { "access-control-allow-origin": "*", "content-type": "application/json" };
    if (u.pathname.endsWith("/ticker/24hr")) {
      if (opts.tickers) return route.fulfill({ status: 200, headers, body: JSON.stringify(opts.tickers) });
      // v2.2: tokenised stock, gold and an FX stablecoin pair alongside crypto; USDC is excluded.
      const t = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "USDCUSDT", "PAXGUSDT", "TSLABUSDT", "EURUSDT"].map((sym, i) => ({ symbol: sym, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i) }));
      return route.fulfill({ status: 200, headers, body: JSON.stringify(t) });
    }
    if (u.pathname.endsWith("/depth")) {
      // v2.3: public order book for the measured-slippage sample.
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ bids: [["100.9", "50"], ["100.8", "100"]], asks: [["101.1", "50"], ["101.2", "100"]] }) });
    }
    klineCalls++;
    // v2.10 (WP37 review I-1): `holdKlines` (a promise) holds every candle request until the caller resolves it — a check
    // can then observe the app before any candle has arrived, with no timing; `onHold` counts the requests held.
    if (opts.holdKlines) { if (opts.onHold) opts.onHold(); await opts.holdKlines; }
    // v2.8 (WP27): a throttled network (PG-1) answers candle requests late.
    if (opts.klineDelayMs) await new Promise((ok) => setTimeout(ok, opts.klineDelayMs));
    if (opts.failSymbol && u.searchParams.get("symbol") === opts.failSymbol) {
      return route.fulfill({ status: 500, headers, body: JSON.stringify({ code: -1, msg: "upstream error" }) });
    }
    if (opts.rateLimitAt && klineCalls >= opts.rateLimitAt) {
      return route.fulfill({ status: 429, headers: { ...headers, "retry-after": "45" }, body: JSON.stringify({ code: -1003, msg: "Too many requests" }) });
    }
    // v2.10 (WP37 review I-3): `shortSymbols` ({ SYMBOL: n }) gives a pair only n candles (a young pair, scored NO DATA).
    const sym = u.searchParams.get("symbol") || "X";
    const limit = Math.min(1000, Number(u.searchParams.get("limit") || 200), opts.shortSymbols?.[sym] ?? Infinity);
    return route.fulfill({ status: 200, headers, body: JSON.stringify(klines(u.searchParams.get("symbol") || "X", limit, stepOf(u), typeof opts.now === "function" ? opts.now(stepOf(u)) : opts.now)) });
  });
}

module.exports = { H15, W1, MONDAY0, stepOf, barStart, klines, mockExchanges };
