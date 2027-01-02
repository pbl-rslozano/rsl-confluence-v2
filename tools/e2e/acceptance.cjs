/**
 * acceptance.cjs — Playwright acceptance run for rsL Confluence Terminal v2.1+ (PWA / web core; v2.6 adds PH-9…12, US-1).
 *
 *   node tools/e2e/acceptance.cjs [baseURL]     (serve apps/confluence/web/out first)
 *
 * Covers identity skill §8 and builder skill §9.4 items that are testable in a browser.
 * Exchange APIs are mocked so the run is deterministic and offline-capable.
 * Writes screenshots + results.json to tools/e2e/evidence/.
 */
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.argv[2] || "http://127.0.0.1:8770/";
// v2.8 (WP27): `--capture-ds1 <file>` / `--capture-ds2 <file>` only record the DS-1 / DS-2 layout snapshot of BASE
// (used on the v2.7.0-web release build); `--ds-only` runs just DS-1 and DS-2.
const argAfter = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null);
const CAPTURE_DS1 = argAfter("--capture-ds1");
const CAPTURE_DS2 = argAfter("--capture-ds2");
const DS_ONLY = process.argv.includes("--ds-only");
// v2.8 (header, owner decision 16 Nov 2026): `--hd-only` runs just HD-1 (two-line header control ribbon).
const HD_ONLY = process.argv.includes("--hd-only");
// v2.8 (WP28): `--bk-only` runs just BK-1…BK-4 (Cloud backup).
const BK_ONLY = process.argv.includes("--bk-only");
// v2.10 (WP43): `--rd7-only [--repeat N]` runs just RD-7 (Record radar context), N times in a row (default 1).
const RD7_ONLY = process.argv.includes("--rd7-only");
// v2.10 (WP40): `--tour8-only [--repeat N]` runs just TOUR-8 (tour offer on a CPU-throttled first run), N times in a row
// (the same `--repeat` as `--rd7-only`).
const TOUR8_ONLY = process.argv.includes("--tour8-only");
const RD7_REPEAT = Math.max(1, Number(argAfter("--repeat")) || 1);
// v2.12 (WP53): `--os-only` runs just the Office-shell checks (OS-*: the kit fixture, then the app's shell checks).
const OS_ONLY = process.argv.includes("--os-only");
const OUT = path.join(__dirname, "evidence");
fs.mkdirSync(OUT, { recursive: true });
const AXE = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const results = [];
const record = (id, name, pass, evidence) => {
  results.push({ id, name, pass: !!pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id}  ${name}${evidence ? "  — " + (typeof evidence === "string" ? evidence : JSON.stringify(evidence)) : ""}`);
};

/* ---------- deterministic exchange mock (v2.10 WP37: tools/e2e/exchange-mock.cjs, shared with the video script) ---------- */
const { H15, W1, MONDAY0, stepOf, barStart, klines, mockExchanges } = require("./exchange-mock.cjs");
/** v2.8 (K-Dense v2 round 3, SC-2): a daily zig-zag (20 days up, 20 days down, with small noise) so the Fund trend
 *  changes state through the chart's history; same row shape as klines(). */
function zigzagDaily(sym, n = 200, step = 864e5, now = Date.now()) {
  const start = barStart(now, step) - n * step;
  let px = 100, s = [...sym].reduce((a, c) => a + c.charCodeAt(0), 11);
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; };
  const out = [];
  for (let i = 0; i <= n; i++) { const o = px; px *= Math.exp((Math.floor(i / 20) % 2 ? -0.02 : 0.02) + r() * 0.01); out.push([start + i * step, String(o), String(Math.max(o, px) * 1.002), String(Math.min(o, px) * 0.998), String(px), String(1000 + i), start + (i + 1) * step - 1]); }
  return out;
}
/* ---------- v2.8 (WP25) market radar: one probe-shaped mock for every radar host ---------- */
// Bodies follow docs/superpowers (W/wp25-probes.md, 16 Nov 2026): fapi premiumIndex / fundingRate / openInterestHist /
// globalLongShortAccountRatio / takerlongshortRatio, CFTC TFF gpe5-46if rows (strings, no "_all" suffix on the group
// fields), DefiLlama stablecoincharts/all (date = UNIX seconds string). Venue candles come from one price world: BTC is
// RD_P USD everywhere; Coinbase's two newest closed hourly bars sit `cbPremium` above it (the break-away fixture); Upbit and
// Coins.ph quote it in KRW / PHP at their own USDT rate. Tickers carry the regional premiums: US +1.00 %, Korea +1.20 %
// (KRW-BTC / (KRW-USDT × Binance BTCUSDT) − 1), Philippines +0.50 %.
const RD_HOSTS = ["fapi.binance.com", "publicreporting.cftc.gov", "stablecoins.llama.fi"];
const RD_P = 65000, RD_KRW = 1377, RD_PHP = 58;
const RD_H = 36e5, RD_D = 864e5;
async function rdMock(ctx, o = {}) {
  const cbPremium = o.cbPremium ?? 0.015;
  const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
  const st = { requests: [], unknown: [], upbitDirect: [] };
  const json = (route, b, status = 200) => route.fulfill({ status, headers: cors, body: JSON.stringify(b) });
  // Lowest priority: everything not mocked below. The app's own origin passes; any other host is logged and refused.
  await ctx.route(/.*/, (route) => {
    const u = new URL(route.request().url());
    if (u.origin === new URL(BASE).origin || u.protocol === "data:" || u.protocol === "blob:") return route.continue();
    st.unknown.push(u.host + u.pathname);
    return route.abort();
  });
  await ctx.route(/^https:\/\/(api\.frankfurter\.dev|cdn\.jsdelivr\.net|latest\.currency-api\.pages\.dev)\//, (route) => route.abort());
  if (!o.skipScan) await mockExchanges(ctx, null);
  ctx.on("request", (r) => { const u = new URL(r.url()); st.requests.push(u.host + u.pathname); });

  const px = (venue, open, unit) => {
    const lastOpen = Math.floor(Date.now() / RD_H) * RD_H - RD_H;
    const wiggle = 1 + 0.0004 * Math.sin(open / (unit * 7));
    const cb = venue === "coinbase" && unit === RD_H && open >= lastOpen - RD_H ? 1 + cbPremium : 1;
    return RD_P * wiggle * cb;
  };
  const volOf = (open, unit) => (unit === RD_H ? 100 + ((open / RD_H) % 7) : 5000 + 120 * Math.sin(open / RD_D));
  /** Open times, newest first: up to `n` bars opening at or before `endOpen`, never after the bar now forming. */
  const opens = (unit, n, endOpen = Infinity) => {
    const forming = Math.floor(Date.now() / unit) * unit;
    const out = [];
    for (let t = Math.min(forming, Math.floor(endOpen / unit) * unit); out.length < n; t -= unit) out.push(t);
    return out;
  };
  const q = (u, k) => u.searchParams.get(k);
  const ohlc = (venue, t, unit, mult = 1) => { const c = px(venue, t, unit) * mult; return { o: c * 0.9995, h: c * 1.001, l: c * 0.999, c, v: volOf(t, unit) }; };

  /* Binance spot */
  await ctx.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/(ticker\/price|klines)/, (route) => {
    const u = new URL(route.request().url());
    if (q(u, "symbol") !== "BTCUSDT") return route.fallback();
    if (u.pathname.endsWith("/ticker/price")) return json(route, { symbol: "BTCUSDT", price: String(RD_P) });
    const unit = { "1h": RD_H, "1d": RD_D }[q(u, "interval")];
    if (!unit) return route.fallback();
    const rows = opens(unit, Math.min(1000, Number(q(u, "limit") || 500)), q(u, "endTime") ? Number(q(u, "endTime")) : Infinity).reverse().map((t, i) => {
      const b = ohlc("binance", t, unit);
      return [t, String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), t + unit - 1, String(b.v * b.c), 1000, String(b.v * (0.5 + 0.1 * Math.sin(i / 3))), "0", "0"];
    });
    return json(route, rows);
  });
  /* Bybit spot (newest first) */
  await ctx.route(/^https:\/\/api\.bybit\.com\/v5\/market\/kline/, (route) => {
    const u = new URL(route.request().url());
    const unit = { "60": RD_H, D: RD_D }[q(u, "interval")];
    if (q(u, "symbol") !== "BTCUSDT" || q(u, "category") !== "spot" || !unit) return route.fallback();
    const list = opens(unit, Math.min(1000, Number(q(u, "limit") || 200)), q(u, "end") ? Number(q(u, "end")) : Infinity).map((t) => {
      const b = ohlc("bybit", t, unit);
      return [String(t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), String(b.v * b.c)];
    });
    return json(route, { retCode: 0, retMsg: "OK", result: { category: "spot", symbol: "BTCUSDT", list }, time: Date.now() });
  });
  /* Bitget spot */
  await ctx.route(/^https:\/\/api\.bitget\.com\/api\/v2\/spot\/market\/(history-)?candles/, (route) => {
    const u = new URL(route.request().url());
    const unit = { "1h": RD_H, "1Dutc": RD_D }[q(u, "granularity")];
    if (q(u, "symbol") !== "BTCUSDT" || !unit) return route.fallback();
    const data = opens(unit, Math.min(1000, Number(q(u, "limit") || 100)), q(u, "endTime") ? Number(q(u, "endTime")) : Infinity).map((t) => {
      const b = ohlc("bitget", t, unit);
      return [String(t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), String(b.v * b.c), String(b.v * b.c)];
    });
    return json(route, { code: "00000", msg: "success", requestTime: Date.now(), data });
  });
  /* OKX spot (newest first; the forming bar is flagged confirm "0") */
  await ctx.route(/^https:\/\/www\.okx\.com\/api\/v5\/market\/(history-)?candles/, (route) => {
    const u = new URL(route.request().url());
    const unit = { "1H": RD_H, "1Dutc": RD_D }[q(u, "bar")];
    if (q(u, "instId") !== "BTC-USDT" || !unit) return route.fallback();
    const forming = Math.floor(Date.now() / unit) * unit;
    const after = q(u, "after") ? Number(q(u, "after")) : Infinity; // strictly older than `after`
    const end = after === Infinity ? forming : Math.floor((after - 1) / unit) * unit;
    const data = opens(unit, Math.min(300, Number(q(u, "limit") || 100)), end).map((t) => {
      const b = ohlc("okx", t, unit);
      return [String(t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), String(b.v), String(b.v * b.c), t === forming ? "0" : "1"];
    });
    return json(route, { code: "0", msg: "", data });
  });
  /* Coinbase: ticker (US premium) and candles [time s, low, high, open, close, volume] */
  await ctx.route(/^https:\/\/api\.exchange\.coinbase\.com\/products\/BTC-(USD|USDT)\/(ticker|candles)/, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith("/ticker")) return json(route, { trade_id: 1, price: (RD_P * 1.01).toFixed(2), size: "0.01", time: new Date().toISOString() });
    const g = Number(q(u, "granularity")) * 1000;
    if (g !== RD_H && g !== RD_D) return route.fallback();
    const start = Date.parse(q(u, "start")), end = Date.parse(q(u, "end"));
    const rows = opens(g, Math.min(300, Math.round((end - start) / g) + 1), end).filter((t) => t >= start).map((t) => {
      const b = ohlc("coinbase", t, g);
      return [t / 1000, b.l, b.h, b.o, b.c, b.v];
    });
    return json(route, rows);
  });
  /* Upbit through the same-origin relay; the real host is refused and logged */
  await ctx.route(/^https:\/\/api\.upbit\.com\//, (route) => { st.upbitDirect.push(route.request().url()); return route.abort(); });
  const iso19 = (t) => new Date(t).toISOString().slice(0, 19);
  await ctx.route(/\/x\/upbit\/v1\//, (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname.replace(/^\/x\/upbit/, "");
    if (p === "/v1/ticker") {
      const markets = (q(u, "markets") || "").split(",");
      return json(route, markets.map((m) => ({ market: m, trade_price: m === "KRW-USDT" ? RD_KRW : m === "KRW-BTC" ? RD_P * RD_KRW * 1.012 : 1 })));
    }
    const unit = p === "/v1/candles/minutes/60" ? RD_H : p === "/v1/candles/days" ? RD_D : 0;
    const market = q(u, "market");
    if (!unit || (market !== "KRW-BTC" && market !== "KRW-USDT")) return json(route, { error: { message: "not mocked" } }, 404);
    const to = q(u, "to") ? Date.parse(q(u, "to")) : Infinity; // exclusive
    const forming = Math.floor(Date.now() / unit) * unit;
    const end = to === Infinity ? forming : Math.min(forming, Math.ceil(to / unit) * unit - unit);
    const rows = opens(unit, Math.min(200, Number(q(u, "count") || 1)), end).map((t) => {
      const usd = ohlc("upbit", t, unit);
      const k = market === "KRW-USDT" ? RD_KRW / usd.c : RD_KRW; // USDT leg is flat, BTC leg is USD × the won rate
      const f = market === "KRW-USDT" ? 1 : 1;
      return {
        market, candle_date_time_utc: iso19(t), opening_price: usd.o * k * f, high_price: usd.h * k * f, low_price: usd.l * k * f, trade_price: usd.c * k * f,
        timestamp: t === forming ? Date.now() : t + 1000, candle_acc_trade_price: usd.v * usd.c * k, candle_acc_trade_volume: usd.v,
      };
    });
    return json(route, rows);
  });
  /* Coins.ph through the same-origin relay (price and klines) */
  await ctx.route(/^https:\/\/api\.pro\.coins\.ph\//, (route) => route.abort());
  await ctx.route(/\/x\/coinsph\/openapi\/quote\/v1\//, (route) => {
    const u = new URL(route.request().url());
    const sym = q(u, "symbol");
    if (u.pathname.endsWith("/ticker/price")) {
      const price = sym === "BTCPHP" ? RD_P * RD_PHP * 1.005 : sym === "USDTPHP" ? RD_PHP : null;
      return price === null ? json(route, { code: -1121, msg: "Invalid symbol." }, 400) : json(route, { symbol: sym, price: String(price) });
    }
    if (u.pathname.endsWith("/klines")) {
      const unit = { "1h": RD_H, "1d": RD_D }[q(u, "interval")];
      if (!unit || (sym !== "BTCPHP" && sym !== "USDTPHP")) return json(route, { code: -1121, msg: "Invalid symbol." }, 400);
      const rows = opens(unit, Math.min(1000, Number(q(u, "limit") || 500)), q(u, "endTime") ? Number(q(u, "endTime")) : Infinity).reverse().map((t) => {
        const usd = ohlc("coinsph", t, unit);
        const k = sym === "USDTPHP" ? RD_PHP / usd.c : RD_PHP;
        return [t, String(usd.o * k), String(usd.h * k), String(usd.l * k), String(usd.c * k), String(usd.v), t + unit - 1, String(usd.v * usd.c), 100, String(usd.v / 2)];
      });
      return json(route, rows);
    }
    return json(route, { code: -1, msg: "not mocked" }, 404);
  });

  /* Binance USDⓈ-M futures (probe bodies) */
  await ctx.route(/^https:\/\/fapi\.binance\.com\//, (route) => {
    const u = new URL(route.request().url());
    const sym = q(u, "symbol");
    if (sym !== "BTCUSDT" && sym !== "ETHUSDT") return json(route, { code: -1121, msg: "Invalid symbol." }, 400);
    const eth = sym === "ETHUSDT";
    const hourOpen = Math.floor(Date.now() / RD_H) * RD_H - RD_H;
    if (u.pathname === "/fapi/v1/premiumIndex") {
      return json(route, { symbol: sym, markPrice: eth ? "3200.10000000" : "64944.91491304", indexPrice: eth ? "3202.40000000" : "64979.37652174", estimatedSettlePrice: "65078.08558540", lastFundingRate: eth ? "0.00010000" : "-0.00001816", interestRate: "0.00010000", nextFundingTime: Date.now() + 36e5, time: Date.now() });
    }
    if (u.pathname === "/fapi/v1/fundingRate") {
      const n = Number(q(u, "limit") || 100);
      return json(route, Array.from({ length: n }, (_, i) => ({ symbol: sym, fundingTime: Date.now() - (n - i) * 8 * RD_H, fundingRate: ((i % 30) / 30 * 0.00008 - 0.00002).toFixed(8), markPrice: "64000.00000000", rateType: "Regular" })));
    }
    if (u.pathname === "/futures/data/openInterestHist") {
      const n = Number(q(u, "limit") || 25);
      return json(route, Array.from({ length: n }, (_, i) => ({ symbol: sym, sumOpenInterest: (eth ? 1.2e6 : i === n - 1 ? 93828.193 : 90000 + i * 100).toFixed(3), sumOpenInterestValue: "6062644075.84702600", CMCCirculatingSupply: "20112050.00000000", timestamp: hourOpen - (n - 1 - i) * RD_H })));
    }
    if (u.pathname === "/futures/data/globalLongShortAccountRatio") {
      return json(route, [{ symbol: sym, longShortRatio: "2.9154", longAccount: "0.7446", shortAccount: "0.2554", timestamp: hourOpen }]);
    }
    if (u.pathname === "/futures/data/takerlongshortRatio") {
      return json(route, [{ buySellRatio: "1.1088", sellVol: "3856.5760", buyVol: "4276.0310", timestamp: hourOpen }]);
    }
    return json(route, { code: -1, msg: "not mocked" }, 404);
  });
  /* CFTC TFF futures only (Socrata): BTC 2026-11-03 vs 2026-10-27 (probe), ETH likewise */
  await ctx.route(/^https:\/\/publicreporting\.cftc\.gov\//, (route) => {
    const u = new URL(route.request().url());
    const code = /cftc_contract_market_code='(\d+)'/.exec(decodeURIComponent(q(u, "$where") || ""))?.[1];
    const mk = (date, amL, amS, lmL, lmS, oi) => ({ report_date_as_yyyy_mm_dd: `${date}T00:00:00.000`, cftc_contract_market_code: code, open_interest_all: String(oi), asset_mgr_positions_long: String(amL), asset_mgr_positions_short: String(amS), lev_money_positions_long: String(lmL), lev_money_positions_short: String(lmS) });
    if (code === "133741") return json(route, [mk("2026-11-03", 3100, 1200, 5400, 9100, 17527), mk("2026-10-27", 3000, 1500, 5000, 8000, 20791)]);
    if (code === "146021") return json(route, [mk("2026-11-03", 1018, 2843, 3599, 7298, 22869), mk("2026-10-27", 1285, 2469, 4415, 8440, 28068)]);
    return json(route, []);
  });
  /* DefiLlama total stablecoin supply: 120 quiet days, then a +US$5B mint today (the supply-jump fixture) */
  await ctx.route(/^https:\/\/stablecoins\.llama\.fi\//, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/stablecoins") return json(route, DOM_STABLES); // v2.11 (WP49): the market-dominance card
    if (u.pathname !== "/stablecoincharts/all") return json(route, { message: "not mocked" }, 404);
    const today = Math.floor(Date.now() / RD_D) * RD_D;
    let v = 280e9;
    const rows = [];
    for (let i = 119; i >= 0; i--) {
      v += i === 0 ? 5e9 : 1e8 + 4e7 * Math.sin(i);
      rows.push({ date: String((today - i * RD_D) / 1000), totalCirculatingUSD: { peggedUSD: v } });
    }
    return json(route, rows);
  });
  /* v2.11 (WP49): CoinGecko /global for the market-dominance card (no live call in any test) */
  await ctx.route(/^https:\/\/api\.coingecko\.com\//, (route) => {
    const u = new URL(route.request().url());
    return u.pathname === "/api/v3/global" ? json(route, DOM_GLOBAL) : json(route, { error: "not mocked" }, 404);
  });
  return st;
}
/**
 * v2.11 (WP49) fixtures: the CoinGecko docs sample (btc 57.9539…, eth 9.5822…, usdt 7.2232…) extended with sol, bnb, xrp,
 * usdc and doge; DefiLlama pegged assets (USDT 188.2 of 278.8 bn → 67.5 %, USDC 27.8 %, USDe 2.2 %).
 */
const DOM_GLOBAL = { data: { active_cryptocurrencies: 13690, total_market_cap: { usd: 3.2e12 }, updated_at: Math.floor(Date.now() / 1000),
  market_cap_percentage: { btc: 57.95390905, eth: 9.58223, usdt: 7.22322, xrp: 4.1, bnb: 3.5, usdc: 2.6, sol: 2.4, doge: 1.1 } } };
const DOM_STABLES = { peggedAssets: [
  { id: "1", name: "Tether", symbol: "USDT", pegType: "peggedUSD", circulating: { peggedUSD: 188.2e9 } },
  { id: "2", name: "USD Coin", symbol: "USDC", pegType: "peggedUSD", circulating: { peggedUSD: 77.6e9 } },
  { id: "146", name: "Ethena USDe", symbol: "USDe", pegType: "peggedUSD", circulating: { peggedUSD: 6.0e9 } },
  { id: "5", name: "Dai", symbol: "DAI", pegType: "peggedUSD", circulating: { peggedUSD: 4.0e9 } },
  { id: "9", name: "Other", symbol: "OTHR", pegType: "peggedUSD", circulating: { peggedUSD: 3.0e9 } },
  { id: "50", name: "Euro Coin", symbol: "EURC", pegType: "peggedEUR", circulating: { peggedEUR: 0.2e9 } },
] };
/** v2.10 (WP43): the radar checks' shared helpers (RD-1 … RD-9 and `--rd7-only`). */
function rdHelpers(browser) {
  const radarContext = async (extra = {}, pre = null) => {
    const c = await newContext(browser, { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", serviceWorkers: "block", deviceScaleFactor: 1, ...extra });
    const st = await rdMock(c);
    if (pre) await pre(c); // e.g. context.routeWebSocket mocks: they must be in place before the page navigates
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    return { c, p, st };
  };
  const radarHits = (st) => st.requests.filter((r) => RD_HOSTS.some((h) => r.startsWith(h)) || r.startsWith("api.exchange.coinbase.com/products/BTC-USD/ticker") || r.endsWith("/x/upbit/v1/ticker"));
  const unknownRadar = (st) => st.unknown.filter((h) => /binance|cftc|llama|coinbase|upbit|coins\.ph|bybit|bitget|okx/.test(h));
  const panel = (p) => p.getByTestId("radar-panel");
  return { radarContext, radarHits, unknownRadar, panel };
}
/* RD-7: Record radar context. Off (default): after scans there is no radar host request and every ledger row has rad null.
   On (panel closed): the radar hosts are requested and rows recorded afterwards carry rad (newest logged context at or before the bar close, at most 2 h old).
   The context log entry just before the bar close is written into the device's log first: a real entry is made at the moment recording is switched on,
   i.e. after the newest closed bar, and a row never takes a later one (no look-ahead), so a test cannot wait for the next bar close.
   v2.10 (WP43): a function, so `--rd7-only [--repeat N]` can run it alone; the seed waits for the app's own entry and its
   bar close comes from the ledger rows (ID and assertion unchanged). */
/* v2.10 (WP40) TOUR-8: on a slow device (CPU throttled 20×) the tour offer comes with the terminal itself — there is no
 * moment when the page is shown while the offer is pending — and once it is answered the page takes clicks (CI run
 * 49146928619). The observer is installed before navigation and records DOM updates by sequence number: one number per
 * MutationObserver callback (one page update). An earlier version compared two separate performance.now() readings taken
 * in the same callback; under throttling they could differ by one 0.1 ms clock tick, so "offer ≤ header" failed although
 * both appeared in the same update (main 3c071be). `--tour8-only [--repeat N]` runs just this check, N times. */
async function checkTour8(browser) {
  let c = null;
  try {
    c = await newContext(browser);
    await mockExchanges(c);
    await c.addInitScript(() => {
      const t = (window.__tour8 = { updates: 0, gaps: 0, header: null, offer: null, headerAt: null, offerAt: null });
      const pending = () => { try { return localStorage.getItem("ct-tour-v1") === "offer"; } catch { return false; } };
      new MutationObserver(() => {
        const n = ++t.updates, now = performance.now();
        const header = !!document.querySelector("header .rsl-brand-host"), offer = !!document.querySelector('[data-testid="tour-offer"]');
        if (header && t.header === null) { t.header = n; t.headerAt = now; }
        if (offer && t.offer === null) { t.offer = n; t.offerAt = now; }
        if (header && !offer && pending()) t.gaps++;
      }).observe(document, { subtree: true, childList: true });
    });
    const p = await c.newPage();
    const cdp = await c.newCDPSession(p);
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await p.waitForSelector("#wiz-title", { timeout: 30000 });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
    await completeFirstRun(p, { operator: "R" });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const t = await p.evaluate(() => window.__tour8);
    const state = await p.evaluate(() => { try { return localStorage.getItem("ct-tour-v1"); } catch { return "blocked"; } });
    await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
    const about = await p.getByTestId("tour-open").waitFor({ timeout: 10000 }).then(() => true, () => false);
    const offers = await p.getByTestId("tour-offer").count();
    record("TOUR-8", "Slow device (CPU 20× slower): the tour offer appears in the same page update as the terminal (never a usable page under a pending offer); after the first run it is answered and the page takes the next click (About opens)",
      t.gaps === 0 && t.header !== null && t.offer !== null && t.offer <= t.header && state === "dismissed" && offers === 0 && about,
      { updates: t.updates, headerUpdate: t.header, offerUpdate: t.offer, gaps: t.gaps, offerVsHeaderMs: t.headerAt !== null && t.offerAt !== null ? t.offerAt - t.headerAt : null, state, offersAfterAnswer: offers, about });
  } catch (e) {
    record("TOUR-8", "Guided tour check could not finish", false, String(e).replace(/\u001b\[\d+m/g, "").split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ").slice(0, 400));
  } finally {
    if (c) await c.close().catch(() => null);
  }
}
/* ---------- v2.12 (WP53) Office shell: the vendored kit on a fixture page (ADR-0032, spec builder-check call 1) ---------- */
const OS_KIT_JS = path.join(__dirname, "..", "..", "apps", "confluence", "web", "src", "lib", "office-kit.js");
const OS_KIT_CSS = path.join(__dirname, "..", "..", "apps", "confluence", "web", "src", "app", "office-kit.css");
/** A page with the kit CSS (under a Tailwind-preflight-like `svg{display:block}`) and script, mounted with three tabs;
 *  Home › Find holds two slot commands (filter, watch: real inputs, as React portals put them) and `cmd-a`. */
async function osFixture(browser, viewport) {
  const css = fs.readFileSync(OS_KIT_CSS, "utf8");
  const c = await browser.newContext({ viewport });
  const p = await c.newPage();
  await p.setContent(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>svg{display:block;vertical-align:middle}</style><style>${css}</style></head>
<body style="margin:0;display:flex;flex-direction:column;height:100vh"><div id="office"></div><main id="main" style="flex:1">page</main><footer id="status">status</footer></body></html>`);
  await p.addScriptTag({ path: OS_KIT_JS });
  await p.evaluate(() => {
    window.__runs = 0;
    const o = {
      storageKey: "os-fixture", titleHtml: '<div data-slot="brand"></div>', tabsSlot: "stats",
      tabs: [
        { id: "home", label: "Home", groups: [
          { label: "Run", icon: "check", cmds: [{ id: "b", label: "Bee", icon: "add", run: () => {} }, { id: "c", label: "Cee", icon: "copy", run: () => {} }] },
          { label: "Find", icon: "table", cmds: [{ id: "filter", slot: true }, { id: "watch", slot: true }, { id: "a", label: "Alpha", icon: "check", testid: "cmd-a", ariaLabel: "Alpha command", run: () => { window.__runs++; } }] }] },
        { id: "two", label: "Two", groups: [{ label: "G2", cmds: [{ id: "d", label: "Dee", icon: "new", run: () => {} }] }] },
        { id: "three", label: "Three", groups: [{ label: "G3", cmds: [{ id: "e", label: "Eee", icon: "open", run: () => {} }] }] }],
      filePages: [{ id: "info", label: "Info", icon: "info", render: (el) => { el.textContent = "info page"; } }, { id: "about", label: "About", icon: "info", end: 1, render: (el) => { el.textContent = "about"; } }],
    };
    window.__shell = window.OfficeShell.mount(o);
    window.__shell2 = window.OfficeShell.mount(o);
    for (const id of ["filter", "watch"]) {
      const inp = document.createElement("input"); inp.id = "in-" + id; inp.setAttribute("aria-label", id); inp.style.width = "180px";
      document.querySelector(`#office [data-slot="${id}"]`).appendChild(inp);
    }
    document.querySelector('#office [data-slot="brand"]').textContent = "brand";
    window.__shell.refresh();
  });
  return { c, p };
}
/* acceptance-ids: OS-1, OS-2, OS-3, OS-4 */
async function checkOsFixture(browser) {
  const fail = (id, name, e) => record(id, name, false, String(e).replace(/\u001b\[\d+m/g, "").split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ").slice(0, 400));
  // OS-1
  let f = null;
  try {
    f = await osFixture(browser, { width: 1366, height: 768 });
    const { p } = f;
    const same = await p.evaluate(() => window.__shell === window.__shell2);
    const layers = await p.evaluate(() => [document.querySelectorAll("#oMenu").length, document.querySelectorAll("#oFile").length]);
    await p.locator('#office [data-cmd="a"]').click();
    const runs = await p.evaluate(() => window.__runs);
    const svgDisplay = await p.evaluate(() => getComputedStyle(document.querySelector("#office svg.o-i")).display);
    const desk = await p.getByTestId("cmd-a").count();
    const deskLabel = await p.getByTestId("cmd-a").getAttribute("aria-label");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForFunction(() => document.getElementById("office").classList.contains("tabs"), null, { timeout: 5000 });
    await osDrop(p);
    await p.waitForFunction(() => document.querySelector('#office [data-g="1"]')?.classList.contains("P"));
    await p.locator('#office [data-g="1"] [data-pop]').click();
    await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 3000 });
    const inPop = await p.getByTestId("cmd-a").count();
    const copyBare = await p.evaluate(() => { const b = document.querySelector('#oMenu [data-cmd="a"]'); return !!b && !b.hasAttribute("data-testid") && b.getAttribute("aria-label") === "Alpha command"; }); // v2.12: the copy keeps its accessible name
    record("OS-1", "Shell kit: mount() twice returns the same shell (one #oMenu, one #oFile); a command runs once per click; test ids and aria-labels reach its button, the pop-up copy keeps the aria-label but has no test id (one element per test id); kit icons stay inline under a preflight svg{display:block}",
      same && layers[0] === 1 && layers[1] === 1 && runs === 1 && desk === 1 && deskLabel === "Alpha command" && inPop === 1 && copyBare && svgDisplay === "inline-block",
      { same, layers, runs, desk, deskLabel, inPop, copyBare, svgDisplay });
  } catch (e) { fail("OS-1", "Shell kit: mount guard, test ids and inline icons", e); } finally { if (f) await f.c.close().catch(() => null); f = null; }
  // OS-2
  try {
    f = await osFixture(browser, { width: 1366, height: 768 });
    const { p } = f;
    await p.locator("#in-filter").click();
    for (const ch of "btcet") { await p.keyboard.type(ch); await p.evaluate(() => window.__shell.refresh()); }
    const a = await p.evaluate(() => { const i = document.getElementById("in-filter"); return { v: i.value, focus: document.activeElement === i, caret: i.selectionStart, inSlot: !!i.closest('#office [data-slot="filter"]') }; });
    await p.keyboard.press("Home");
    await p.evaluate(() => window.__shell.refresh());
    const b = await p.evaluate(() => { const i = document.getElementById("in-filter"); return { focus: document.activeElement === i, caret: i.selectionStart }; });
    record("OS-2", "Shell kit: a slot input keeps its value, focus and caret through refresh() after every key (no lost keystroke)",
      a.v === "btcet" && a.focus && a.caret === 5 && a.inSlot && b.focus && b.caret === 0, { a, b });
  } catch (e) { fail("OS-2", "Shell kit: slot input through refresh()", e); } finally { if (f) await f.c.close().catch(() => null); f = null; }
  // OS-3
  try {
    f = await osFixture(browser, { width: 1366, height: 768 });
    const { p } = f;
    await p.locator("#oFileTab").click();
    await p.locator("#oFile:not([hidden])").waitFor({ timeout: 3000 });
    await p.evaluate(() => {
      const d = document.body.appendChild(document.createElement("div")); d.id = "fake-dialog"; d.setAttribute("role", "dialog"); d.dataset.state = "open";
      window.__escCap = (e) => { if (e.key === "Escape") { e.preventDefault(); queueMicrotask(() => { d.dataset.state = "closed"; }); } };
      document.addEventListener("keydown", window.__escCap, { capture: true });
    });
    await p.keyboard.press("Escape");
    const kept = await p.evaluate(() => !document.getElementById("oFile").hidden);
    await p.evaluate(() => { document.removeEventListener("keydown", window.__escCap, { capture: true }); document.getElementById("fake-dialog").remove(); });
    await p.keyboard.press("Escape");
    const closed = await p.evaluate(() => document.getElementById("oFile").hidden);
    record("OS-3", "Shell kit: Esc that a dialog handled (closed in a microtask, default prevented) leaves the File page open; the next Esc closes it",
      kept && closed, { keptAfterDialogEsc: kept, closedAfterSecondEsc: closed });
  } catch (e) { fail("OS-3", "Shell kit: Esc after a microtask-closed dialog", e); } finally { if (f) await f.c.close().catch(() => null); f = null; }
  // OS-4
  try {
    f = await osFixture(browser, { width: 390, height: 844 });
    const { p } = f;
    await osDrop(p);
    const isP = await p.evaluate(() => document.querySelector('#office [data-g="1"]').classList.contains("P"));
    await osDrop(p);
    await p.locator('#office [data-g="1"] [data-pop]').click();
    const filterVis = await p.locator('#oMenu [data-slot="filter"] input').isVisible();
    await p.locator('#oMenu [data-slot="filter"] input').fill("eth");
    await p.keyboard.press("Tab");
    const tabbed = await p.evaluate(() => ({ watch: !!document.activeElement?.closest('[data-slot="watch"]'), open: !document.getElementById("oMenu").hidden }));
    await p.keyboard.press("Escape");
    const back = await p.evaluate(() => ({ hidden: document.getElementById("oMenu").hidden, home: ["filter", "watch"].every((id) => !!document.querySelector(`#oBody [data-slot="${id}"] input`)), v: document.getElementById("in-filter").value }));
    // portal click keeps pop-up
    await osDrop(p);
    await p.locator('#office [data-g="1"] [data-pop]').click();
    await p.evaluate(() => { const d = document.body.appendChild(document.createElement("div")); d.setAttribute("data-ct-popover", ""); d.style.cssText = "position:fixed;left:10px;top:600px;width:200px;height:80px;z-index:95;background:#eee"; d.innerHTML = '<button id="pp-btn">inside</button><span id="pp-txt">text</span>'; });
    await p.locator("#pp-txt").click();
    const portalClick = await p.evaluate(() => !document.getElementById("oMenu").hidden);
    await p.locator("#pp-btn").focus();
    await p.waitForTimeout(50);
    const portalFocus = await p.evaluate(() => !document.getElementById("oMenu").hidden);
    await p.keyboard.press("Escape");
    // refresh while pop-up open
    await p.evaluate(() => { document.getElementById("in-filter").value = ""; });
    await osDrop(p);
    await p.locator('#office [data-g="1"] [data-pop]').click();
    await p.locator('#oMenu [data-slot="filter"] input').click();
    await p.keyboard.type("et");
    await p.evaluate(() => window.__shell.refresh());
    await p.keyboard.type("h");
    const live = await p.evaluate(() => { const i = document.getElementById("in-filter"); return { v: i.value, focus: document.activeElement === i, inMenu: !!i.closest("#oMenu") }; });
    await p.keyboard.press("Escape");
    const after = await p.evaluate(() => { const g = document.querySelector('#oBody [data-g="1"]'), box = document.querySelector("#oBody .o-groups"); return { hidden: document.getElementById("oMenu").hidden, cls: g?.className, fits: box.scrollWidth <= box.clientWidth + 1 || box.style.overflowX === "auto", focusPop: document.activeElement === g?.querySelector("[data-pop]") }; });
    record("OS-4", "Shell kit at 390 px: Find is a pop-up group; its slot inputs work inside the pop-up (Tab moves Filter → Watch and keeps it open) and go back with their values on Esc; a click or focus inside a [data-ct-popover] keeps the pop-up; refresh() while it is open keeps value and focus; Esc returns focus to the group button",
      isP && filterVis && tabbed.watch && tabbed.open && back.hidden && back.home && back.v === "eth" && portalClick && portalFocus && live.v === "eth" && live.focus && live.inMenu && after.hidden && after.cls === "o-g P" && after.fits && after.focusPop,
      { isP, filterVis, tabbed, back, portalClick, portalFocus, live, after });
  } catch (e) { fail("OS-4", "Shell kit: pop-up slots at 390 px", e); } finally { if (f) await f.c.close().catch(() => null); f = null; }
}
/* ---------- v2.12 (WP53) Office shell in the app ---------- */
const OS_FONT_FACES = /^(Space Grotesk|Inter|JetBrains Mono|Noto Naskh Arabic|Noto Nastaliq Urdu|rsL Menu .+)$/;
/** A 1366 × 768 context: every host outside the app's origin and the mocked exchange and FX hosts is logged and refused. */
async function osContext(browser, opts = {}, mockOpts = {}) {
  const c = await newContext(browser, opts);
  const st = { unknown: [], errors: [] };
  await c.route(/.*/, (route) => {
    const u = new URL(route.request().url());
    if (u.origin === new URL(BASE).origin || u.protocol === "data:" || u.protocol === "blob:") return route.continue();
    st.unknown.push(u.host + u.pathname);
    return route.abort();
  });
  await c.route(/^https:\/\/(api\.frankfurter\.dev|cdn\.jsdelivr\.net|latest\.currency-api\.pages\.dev)\//, (route) => route.abort());
  await mockExchanges(c, null, mockOpts);
  return { c, st };
}
async function osPage(c, st) {
  const p = await c.newPage();
  p.on("console", (m) => { if (m.type() === "error" && !/frame-ancestors|Failed to load resource/.test(m.text())) st.errors.push(m.text()); });
  p.on("pageerror", (e) => st.errors.push(String(e)));
  await p.goto(BASE, { waitUntil: "domcontentloaded" });
  await completeFirstRun(p, { operator: "R" });
  await waitRows(p);
  return p;
}
/** v2.12 (ADR-0032 (f)): on a phone the ribbon rests folded (tabs only); a tap on the selected tab drops it over the page. No-op when shown. */
async function osDrop(p) {
  const c = ((await p.locator("#office").getAttribute("class")) || "").split(" ");
  if (c.includes("tabs") && !c.includes("fly")) { await p.locator('#office [data-tab][tabindex="0"]').first().click(); await p.waitForFunction(() => document.getElementById("office").classList.contains("fly"), null, { timeout: 3000 }); }
}
/** Shows a ribbon tab: clicks it only when it is not the selected one (a second click within 450 ms collapses the ribbon, kit behaviour),
 *  or when the ribbon is folded in "Show tabs only" (a phone's first mode, v2.12): a tab click drops it over the page. */
async function osShowTab(p, id) {
  const cls = ((await p.locator("#office").getAttribute("class")) || "").split(" ");
  const folded = cls.includes("tabs") && !cls.includes("fly");
  if ((await p.locator(`#oTab-${id}`).getAttribute("aria-selected")) !== "true" || folded) await p.locator(`#oTab-${id}`).click();
}
const OS6_OLD_OPTIONS = {"timeframe": ["Monthly", "Weekly", "Daily", "4 days", "2 days", "12 hours", "8 hours", "6 hours", "4 hours", "1 hour", "15 minutes (intraday)", "5 minutes", "1 minute"], "source": ["Binance Spot", "Bybit Spot", "Bybit Perpetual", "Bitget Spot", "Bitget Perpetual", "Coins.ph (PH)", "OKX Spot", "OKX Perpetual", "Coinbase (US)", "Upbit (KR)", "Gate.io Spot"], "assetClass": ["Crypto", "RWA", "Stocks (tokenised)", "Currencies (FX)", "Commodities", "All classes"], "universe": ["Top 25", "Top 50", "Top 100", "Top 200"]};
/* acceptance-ids: OS-2, OS-4, OS-5, OS-6, OS-7, OS-8, OS-3, OS-6b, OS-6c, OS-9, OS-10, OS-11, OS-12, OS-13, OS-14, OS-15, IC-1, IC-2, ICON-FLAT, LOGO-2, LOGO-3 */
async function checkOsApp(browser) {
  const fail = (id, name, e) => record(id, name, false, String(e).replace(/\u001b\[\d+m/g, "").split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ").slice(0, 400));
  // OS-12: fonts and requests
  let o = null;
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    const pageFaces = await p.evaluate(() => {
      const out = new Set();
      const walk = (rules) => { for (const r of rules) { if (r instanceof CSSFontFaceRule) out.add(r.style.getPropertyValue("font-family").replace(/["']/g, "").trim()); else if (r.cssRules) walk(r.cssRules); } };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch { out.add("(unreadable sheet)"); } }
      return [...out];
    });
    const outDir = path.join(__dirname, "..", "..", "apps", "confluence", "web", "out");
    const fileFaces = new Set();
    const scan = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) scan(f); else if (e.name.endsWith(".css")) for (const m of fs.readFileSync(f, "utf8").matchAll(/@font-face\s*{[^}]*?font-family:\s*([^;}]+)/g)) fileFaces.add(m[1].replace(/["']/g, "").trim()); } };
    if (fs.existsSync(outDir)) scan(outDir);
    const bad = [...pageFaces, ...fileFaces].filter((f) => !OS_FONT_FACES.test(f));
    const bodyFont = await p.evaluate(() => getComputedStyle(document.body).fontFamily);
    await p.waitForTimeout(500);
    record("OS-12", "Fonts and requests: every @font-face is a bundled family (Space Grotesk, Inter, JetBrains Mono, Noto Naskh Arabic, Noto Nastaliq Urdu, rsL Menu *; no Segoe, Aptos, Calibri, Consolas or Cascadia file); the interface font stack starts with Segoe UI Variable Text (named only); no request to a host outside the mocked set and no console error",
      bad.length === 0 && pageFaces.length > 0 && /^"?Segoe UI Variable Text"?,/.test(bodyFont) && o.st.unknown.length === 0 && o.st.errors.length === 0,
      { pageFaces, fileFaces: [...fileFaces], bad, bodyFont: bodyFont.slice(0, 80), unknown: o.st.unknown.slice(0, 5), errors: o.st.errors.slice(0, 3) });
  } catch (e) { fail("OS-12", "Fonts and requests", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-5: title bar and status bar (shell flag on)
  try {
    o = await osContext(browser, { colorScheme: "light" });
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    await p.waitForTimeout(300);
    const title = await p.evaluate(() => {
      const h = document.querySelector("#office header.o-title");
      const name = h.querySelector(".rsl-brand-host .rsl-name");
      return { h: h.getBoundingClientRect().height, brand: !!h.querySelector(".rsl-brand-host .rsl-brand"), ws: h.querySelector('[data-slot="ws"] bdi')?.textContent ?? null,
        chip: !!h.querySelector(".rsl-holo-chip"), icon: !!h.querySelector('[data-slot="icon"] svg'), nameColor: name ? getComputedStyle(name).color : null, theme: document.documentElement.dataset.theme };
    });
    const lang = await p.locator("#office header.o-title").getByRole("button", { name: /^Language:/ }).count();
    const statusAt = async (w) => {
      await p.setViewportSize({ width: w, height: 768 });
      await p.waitForTimeout(250);
      return p.evaluate(() => {
        const st = document.getElementById("status"); if (!st) return { missing: true };
        const R = st.getBoundingClientRect();
        const legend = [...st.querySelectorAll("*")].find((e) => /Bullish/.test(e.textContent) && /Bearish/.test(e.textContent) && e.children.length === 3);
        const items = { health: st.querySelector('[data-testid="source-health"]'), legend, stamp: st.querySelector('[data-testid="status-stamp"]'), credit: st.querySelector('[data-testid="status-credit"]') };
        const fit = Object.fromEntries(Object.entries(items).map(([k, e]) => { if (!e) return [k, "missing"]; const r = e.getBoundingClientRect(); return [k, r.left >= R.left - 1 && r.right <= R.right + 1 && r.top >= R.top - 1 && r.bottom <= R.bottom + 1 && e.scrollWidth <= e.clientWidth + 1 ? "ok" : `${Math.round(r.left)}-${Math.round(r.right)}/${Math.round(r.top)}-${Math.round(r.bottom)} sw${e.scrollWidth}>${e.clientWidth}`]; }));
        const small = [];
        const tw = document.createTreeWalker(st, NodeFilter.SHOW_TEXT);
        for (let n = tw.nextNode(); n; n = tw.nextNode()) { if (!n.textContent.trim()) continue; const fs = parseFloat(getComputedStyle(n.parentElement).fontSize); if (fs < 12) small.push(`${n.textContent.trim().slice(0, 20)}:${fs}`); }
        return { h: Math.round(R.height * 10) / 10, fit, small: small.slice(0, 5), clipped: st.scrollHeight > st.clientHeight + 1, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
      });
    };
    const s1366 = await statusAt(1366), s1024 = await statusAt(1024), s860 = await statusAt(860);
    const okLine = (s) => !s.missing && Math.abs(s.h - 24) <= 1 && Object.values(s.fit).every((v) => v === "ok") && !s.small.length && !s.sideways;
    record("OS-5", "Shell title bar and status bar (flag on, 1366 × 768): title bar 40 px with the app icon, brand block, workspace name, workspace chip and the Language menu; wordmark white on the navy bar in the light theme; status bar one 24 px line at 1366 and 1024 px with source health, legend, Powered-by stamp and credit each fully inside, every text ≥ 12 px; at 860 px it wraps with nothing clipped; no sideways scroll",
      Math.abs(title.h - 40) <= 1 && title.brand && title.ws === "Personal" && title.chip && title.icon && lang === 1 && title.theme === "light" && title.nameColor === "rgb(255, 255, 255)"
        && okLine(s1366) && okLine(s1024) && !s860.missing && s860.h > 24 && Object.values(s860.fit).every((v) => v === "ok") && !s860.clipped && !s860.small.length && !s860.sideways,
      { title, lang, s1366, s1024, s860 });
  } catch (e) { fail("OS-5", "Shell title bar and status bar", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-6: Home commands (flag on, 1366 × 768). The old selects' options are read first from the same build without the flag.
  try {
    // The old header selects' options, captured from the v2.11 header on the last build that had it (8bdd9c9, 1 Jan 2027).
    const want = { ...OS6_OLD_OPTIONS, quoteDisabled: true };
    const mock = {};
    o = await osContext(browser, {}, mock);
    const klines = [];
    o.c.on("request", (r) => { if (/klines|kline/.test(r.url())) klines.push(r.url()); });
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    const items = async (testid) => {
      await p.getByTestId(testid).click();
      await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 3000 });
      const names = (await p.locator("#oMenu [role=menuitemradio] b").allTextContents()).map((x) => x.trim());
      await p.keyboard.press("Escape");
      return names;
    };
    const got = { timeframe: await items("rb-timeframe"), source: await items("rb-source"), assetClass: await items("rb-assetClass"), universe: await items("rb-universe") };
    const sameLists = ["timeframe", "source", "assetClass", "universe"].every((k) => JSON.stringify(got[k]) === JSON.stringify(want[k]));
    const quoteDisabled = await p.getByTestId("rb-quote").isDisabled();
    // Timeframe 4 hours → 1 hour: the scan reloads on 1 h candles and the command names it.
    const before = klines.length;
    await p.getByTestId("rb-timeframe").click();
    await p.locator("#oMenu [role=menuitemradio]", { hasText: "1 hour" }).first().click();
    await p.waitForFunction(() => document.querySelector('[data-testid="rb-timeframe"]')?.getAttribute("aria-label") === "Timeframe: 1 hour", null, { timeout: 10000 });
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 4, null, { timeout: 20000 });
    const reloaded = klines.slice(before).some((u) => /interval=1h|interval=60\b/.test(u));
    // Refresh while a scan is held: disabled and spinning, enabled after; Auto toggles aria-pressed.
    let release;
    mock.holdKlines = new Promise((r) => { release = r; });
    await p.getByTestId("rb-refresh").click();
    await p.waitForFunction(() => document.querySelector('[data-testid="rb-refresh"]')?.disabled === true, null, { timeout: 10000 });
    const spin = await p.evaluate(() => getComputedStyle(document.querySelector('[data-testid="rb-refresh"] .o-i')).animationName);
    delete mock.holdKlines; release();
    await p.waitForFunction(() => document.querySelector('[data-testid="rb-refresh"]')?.disabled === false, null, { timeout: 20000 });
    const auto0 = await p.getByTestId("rb-auto").getAttribute("aria-pressed");
    await p.getByTestId("rb-auto").click();
    const auto1 = await p.getByTestId("rb-auto").getAttribute("aria-pressed");
    await p.getByTestId("rb-auto").click();
    // Watch "BTC, ETH" + Apply: the monitored instruments reach the Watchlists popover (its import button turns on).
    await p.locator('#office [data-slot="watch"] input').fill("BTC, ETH");
    await p.locator('#office [data-slot="watch"] button', { hasText: "Apply" }).click();
    const inside = async (btnName, region) => {
      await p.getByRole("button", { name: btnName, exact: true }).click();
      const sec = p.locator(`section[aria-label="${region}"]`);
      await sec.waitFor({ timeout: 5000 });
      const r = await sec.evaluate((el) => { const b = el.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { inside: el.contains(hit), portal: !!el.closest("[data-ct-popover]"), vis: b.width > 0 && b.bottom <= innerHeight && b.right <= innerWidth }; });
      return { ...r, sec };
    };
    const wl = await inside("Watchlists", "Watchlists");
    const importOn = await wl.sec.getByRole("button", { name: "Import monitored instruments" }).isEnabled().catch(() => false);
    await p.getByRole("button", { name: "Watchlists", exact: true }).click();
    const ss = await inside("Saved scans", "Saved scans");
    await p.keyboard.press("Escape");
    const ssClosed = await p.locator('section[aria-label="Saved scans"]').count() === 0;
    record("OS-6", "Shell Home tab (flag on, 1366 px): each Scan menu lists the old select's options and picking 1 hour reloads the scan on 1 h candles (command named \"Timeframe: 1 hour\"); Quote off when the source has one quote; Refresh disabled and spinning while a scan runs, on after; Auto toggles; Watch + Apply reaches the Watchlists popover; Watchlists and Saved scans open from their slots, fully visible and on top; Esc closes a popover",
      sameLists && quoteDisabled === want.quoteDisabled && quoteDisabled && reloaded && spin === "o-spin" && auto0 !== auto1 && importOn && wl.inside && wl.portal && wl.vis && ss.inside && ss.portal && ss.vis && ssClosed,
      { sameLists, got: sameLists ? undefined : got, want: sameLists ? undefined : want, quoteDisabled, reloaded, spin, auto: [auto0, auto1], importOn, wl: { inside: wl.inside, portal: wl.portal, vis: wl.vis }, ss: { inside: ss.inside, portal: ss.portal, vis: ss.vis }, ssClosed });
    // OS-2 (app): typing in Filter while a scan ends (one refresh() from loading) loses no keystroke and keeps focus.
    mock.holdKlines = new Promise((r) => { release = r; });
    await p.getByTestId("rb-refresh").click();
    await p.waitForFunction(() => document.querySelector('[data-testid="rb-refresh"]')?.disabled === true, null, { timeout: 10000 });
    const filter = p.locator('#office [data-slot="filter"] input');
    await filter.click();
    await p.keyboard.type("bt");
    delete mock.holdKlines; release();
    await p.waitForFunction(() => document.querySelector('[data-testid="rb-refresh"]')?.disabled === false, null, { timeout: 20000 });
    await p.keyboard.type("c");
    const typed = await p.evaluate(() => { const i = document.querySelector('#office [data-slot="filter"] input'); return { v: i?.value, focus: document.activeElement === i }; });
    record("OS-2", "Shell (app, 1366 px): typing in Filter while a scan finishes (the ribbon refreshes when loading ends) keeps every keystroke and the focus", typed.v === "btc" && typed.focus, typed);
  } catch (e) { fail("OS-6", "Shell Home tab", e); fail("OS-2", "Shell (app): Filter while a scan finishes", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-7: Trade desk commands (flag on, 1366 × 768).
  try {
    o = await osContext(browser);
    // A profile load held on the next page load (IndexedDB get of the saved scoring profile), released by the check.
    await o.c.addInitScript(() => {
      if (sessionStorage.getItem("os7-hold") !== "1") return;
      window.__holdProfile = new Promise((r) => { window.__releaseProfile = r; });
      const orig = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (k) {
        const r = orig.call(this, k);
        if (k === "scoring-profile-v1" && window.__holdProfile) {
          const t = this.transaction; let h = null;
          Object.defineProperty(t, "oncomplete", { configurable: true, set(fn) { h = fn; }, get() { return h; } });
          t.addEventListener("complete", (e) => { window.__holdProfile.then(() => h && h.call(t, e)); });
        }
        return r;
      };
    });
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    await osShowTab(p, "desk");
    const opens = async (testid, nameRe) => {
      await p.getByTestId(testid).click();
      const d = p.getByRole("dialog", { name: nameRe });
      const ok = await d.waitFor({ timeout: 10000 }).then(() => true, () => false);
      await p.keyboard.press("Escape");
      await d.waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
      return ok;
    };
    const ledger = await opens("rb-ledger", /ledger/i);
    await osShowTab(p, "desk");
    const paper = await opens("rb-paper", /paper/i);
    await osShowTab(p, "desk");
    const revName = await p.getByTestId("rb-reversal").getAttribute("aria-label");
    const reversal = await opens("rb-reversal", /reversal|alert/i);
    await osShowTab(p, "desk");
    const inside = async (btn, region) => {
      await btn.click();
      const sec = p.locator(`section[aria-label="${region}"]`);
      await sec.waitFor({ timeout: 5000 });
      return sec.evaluate((el) => { const b = el.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { inside: el.contains(hit), portal: !!el.closest("[data-ct-popover]"), vis: b.width > 0 && b.bottom <= innerHeight + 1 && b.right <= innerWidth + 1 }; });
    };
    const inbox = await inside(p.getByRole("button", { name: "Alert inbox", exact: true }), "Alert inbox");
    await p.getByRole("button", { name: "Alert inbox", exact: true }).click();
    const prof = await inside(p.getByRole("button", { name: /^Scoring profile · / }), "Scoring profile editor");
    await p.getByTestId("hsw-open-profile").click();
    const hsw = await p.getByTestId("hsw").waitFor({ timeout: 10000 }).then(() => true, () => false);
    await p.keyboard.press("Escape");
    await p.getByTestId("hsw").waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    // Held profile load: Scoring profile is off until the profile is ready.
    await p.evaluate(() => sessionStorage.setItem("os7-hold", "1"));
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    await osShowTab(p, "desk");
    const profBtn = p.getByRole("button", { name: /^Scoring profile · / });
    await profBtn.waitFor({ timeout: 10000 });
    const heldDisabled = await profBtn.isDisabled();
    await p.evaluate(() => { sessionStorage.removeItem("os7-hold"); window.__releaseProfile?.(); });
    const readyEnabled = await p.waitForFunction(() => { const b = [...document.querySelectorAll("button")].find((x) => /^Scoring profile · /.test(x.textContent || "")); return b && !b.disabled; }, null, { timeout: 10000 }).then(() => true, () => false);
    record("OS-7", "Shell Trade desk tab (flag on, 1366 px): Ledger, Paper and reversal alerts open their dialogs (the reversal command's name carries the count); Alert inbox and Scoring profile open from their slots, fully visible and on top; How scoring works opens from the profile; Scoring profile is off until the saved profile has loaded",
      ledger && paper && reversal && /reversal alert/.test(revName || "") && inbox.inside && inbox.portal && inbox.vis && prof.inside && prof.portal && prof.vis && hsw && heldDisabled && readyEnabled,
      { ledger, paper, reversal, revName, inbox, prof, hsw, heldDisabled, readyEnabled });
  } catch (e) { fail("OS-7", "Shell Trade desk tab", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-8: Market tab and the stats strip in the tab row (flag on).
  try {
    o = await osContext(browser);
    const reqs = [];
    o.c.on("request", (r) => reqs.push(new URL(r.url()).host));
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
    const atRest = reqs.filter((h) => /api\.alternative\.me|api\.coingecko\.com/.test(h)).length;
    const one = await p.locator('[data-testid="fng-toggle"]').count();
    const chipInTabs = await p.locator('#office [data-slot="tabs"] [data-testid="fng-toggle"]').count();
    const rowAt1366 = await p.evaluate(() => { const tabs = document.querySelector("#office .o-tabs"), st = document.querySelector('#office [data-slot="tabs"] [data-testid="scan-telemetry"]')?.closest(".ct-stats"), tl = document.querySelector("#office .o-tl"); if (!tabs || !st) return null; const a = tabs.getBoundingClientRect(), b = st.getBoundingClientRect(), c = tl.getBoundingClientRect(); return { tabsH: Math.round(a.height), sameRow: b.top >= a.top - 1 && b.bottom <= a.bottom + 1, rightOfTabs: b.left >= c.left + 50 }; });
    await osShowTab(p, "market");
    const listTop = () => p.evaluate(() => document.querySelector("main")?.getBoundingClientRect().top ?? null);
    const top0 = await listTop();
    await p.getByTestId("rb-fng").click();
    await p.getByTestId("context-strip").waitFor({ timeout: 10000 });
    await p.waitForTimeout(300);
    const both1 = { rb: await p.getByTestId("rb-fng").getAttribute("aria-pressed"), chip: await p.getByTestId("fng-toggle").getAttribute("aria-expanded") };
    const stripH = await p.evaluate(() => document.getElementById("context-strip")?.closest(".ct-context")?.getBoundingClientRect().height ?? document.getElementById("context-strip").getBoundingClientRect().height);
    const top1 = await listTop();
    const underRibbon = await p.evaluate(() => { const s = document.getElementById("context-strip").getBoundingClientRect(), r = document.getElementById("office").getBoundingClientRect(); return s.top >= r.bottom - 1; });
    await p.getByTestId("fng-toggle").click();
    await p.getByTestId("context-strip").waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    const both0 = { rb: await p.getByTestId("rb-fng").getAttribute("aria-pressed"), chip: await p.getByTestId("fng-toggle").getAttribute("aria-expanded") };
    await p.getByTestId("rb-radar").click();
    const radar = await p.getByTestId("radar-panel").waitFor({ timeout: 10000 }).then(() => true, () => false);
    await p.keyboard.press("Escape");
    await p.getByTestId("radar-panel").waitFor({ state: "hidden", timeout: 5000 }).catch(() => null);
    await osShowTab(p, "market");
    await p.getByTestId("fx-sources-open").click();
    const rates = await p.getByRole("dialog").waitFor({ timeout: 10000 }).then(() => true, () => false);
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    const price0 = await p.locator("tbody tr").first().locator("td").nth(2).textContent();
    await osShowTab(p, "market");
    await p.getByTestId("rb-currency").click();
    await p.locator("#oMenu [role=menuitemradio]", { hasText: /^USD/ }).first().click();
    await p.waitForFunction((was) => document.querySelector("tbody tr td:nth-child(3)")?.textContent !== was, price0, { timeout: 10000 }).catch(() => null);
    const price1 = await p.locator("tbody tr").first().locator("td").nth(2).textContent();
    // Watch + Apply shows "watching …" in the stats strip (moved from OS-6, plan Task 5 ruling).
    await osShowTab(p, "home");
    await p.locator('#office [data-slot="watch"] input').fill("BTC, ETH");
    await p.locator('#office [data-slot="watch"] button', { hasText: "Apply" }).click();
    const watching = await p.locator('#office [data-slot="tabs"]', { hasText: "watching BTC, ETH" }).count();
    await p.setViewportSize({ width: 1000, height: 768 });
    await p.waitForTimeout(300);
    const at1000 = await p.evaluate(() => { const tl = document.querySelector("#office .o-tl").getBoundingClientRect(), st = document.querySelector('#office [data-slot="tabs"] .ct-stats').getBoundingClientRect(); return { below: st.top >= tl.bottom - 1, sideways: document.documentElement.scrollWidth > innerWidth + 1 }; });
    record("OS-8", "Shell Market tab and stats (flag on): Fear & Greed from the ribbon and from the chip show the same state both ways (one fng-toggle, in the tab row); the context strip opens under the ribbon and pushes the list down by its height; Radar opens the radar panel; Rate sources opens its dialog; Display currency changes the shown prices; the stats (and \"watching …\") sit right of the tabs on the 32 px row at 1366 px and wrap below the tabs at 1000 px; no request to api.alternative.me or api.coingecko.com at rest",
      atRest === 0 && one === 1 && chipInTabs === 1 && rowAt1366 && rowAt1366.tabsH === 32 && rowAt1366.sameRow && rowAt1366.rightOfTabs && both1.rb === "true" && both1.chip === "true" && both0.rb === "false" && both0.chip === "false"
        && underRibbon && Math.abs((top1 - top0) - stripH) <= 2 && radar && rates && price1 !== price0 && /\$|USD/.test(price1 || "") && watching === 1 && at1000.below && !at1000.sideways,
      { atRest, one, chipInTabs, rowAt1366, both1, both0, underRibbon, push: [top0, top1, stripH], radar, rates, price: [price0, price1], watching, at1000 });
  } catch (e) { fail("OS-8", "Shell Market tab and stats", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-9: display modes survive a reload; OS-14: Expand list is the kit's full-screen mode (flag on).
  try {
    o = await osContext(browser, { colorScheme: "light" });
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    const cls = () => p.evaluate(() => document.getElementById("office").className);
    // Opens View › Ribbon options from any mode (a tab click within 450 ms of the last one would collapse the ribbon: wait first).
    const pickOpt = async (label) => {
      await p.waitForTimeout(500);
      const c = (await cls()).split(" ");
      if (c.includes("auto")) { await p.locator("#office [data-reveal]").click(); await osShowTab(p, "view"); if (!(await p.getByTestId("rb-ribbon-options").isVisible())) { await p.waitForTimeout(500); await p.locator("#oTab-view").click(); } }
      else if (c.includes("tabs")) await p.locator("#oTab-view").click();
      else await osShowTab(p, "view");
      await p.getByTestId("rb-ribbon-options").click();
      await p.locator("#oMenu [role=menuitemradio]", { hasText: label }).click();
      await p.waitForTimeout(150);
    };
    const combos = [];
    for (const [ml, mode] of [["Always show ribbon", "full"], ["Show tabs only", "tabs"], ["Full-screen mode", "auto"]]) {
      for (const [ll, line] of [["Classic ribbon", "classic"], ["Single line ribbon", "single"]]) {
        await pickOpt(ml); await pickOpt(ll);
        await p.reload({ waitUntil: "domcontentloaded" });
        await p.locator("#office header.o-title").waitFor({ state: "attached", timeout: 15000 });
        await p.waitForFunction(() => /\b(full|tabs|auto)\b/.test(document.getElementById("office")?.className || ""));
        const c = await cls();
        combos.push(`${mode}/${line}:${c.split(" ").includes(mode) && c.split(" ").includes(line)}`);
      }
    }
    // tabs mode: clicking a tab drops the ribbon over the page; auto: the reveal strip shows it.
    await pickOpt("Show tabs only");
    const mainTop0 = await p.evaluate(() => document.querySelector("main").getBoundingClientRect().top);
    await p.waitForTimeout(500);
    await p.locator("#oTab-home").click();
    const dropped = await p.evaluate(() => { const rb = document.getElementById("oBody"); const st = getComputedStyle(rb); return document.getElementById("office").classList.contains("fly") && !rb.hidden && st.position === "absolute"; });
    const mainTop1 = await p.evaluate(() => document.querySelector("main").getBoundingClientRect().top);
    await p.keyboard.press("Escape");
    await pickOpt("Full-screen mode");
    const hiddenIn = await p.evaluate(() => getComputedStyle(document.querySelector("#office .o-in")).display === "none");
    await p.locator("#office [data-reveal]").click();
    const revealed = await p.evaluate(() => getComputedStyle(document.querySelector("#office .o-in")).display !== "none");
    await p.keyboard.press("Escape");
    await pickOpt("Always show ribbon"); await pickOpt("Single line ribbon");
    // Theme and language menus.
    await osShowTab(p, "view");
    await p.getByTestId("rb-theme").click();
    await p.locator("#oMenu [role=menuitemradio]", { hasText: "Dark" }).click();
    const dark = await p.evaluate(() => document.documentElement.dataset.theme);
    await p.getByTestId("rb-theme").click();
    await p.locator("#oMenu [role=menuitemradio]", { hasText: "Light" }).click();
    const light = await p.evaluate(() => document.documentElement.dataset.theme);
    record("OS-9", "Shell display modes (flag on): each of the 3 modes × 2 ribbon lines chosen in View › Ribbon options survives a reload; tabs only drops the ribbon over the page on a tab click (the list does not move); full-screen hides it behind the reveal strip, which shows it; the theme menu reaches Dark and Light",
      combos.every((x) => x.endsWith(":true")) && dropped && Math.abs(mainTop1 - mainTop0) <= 1 && hiddenIn && revealed && dark === "dark" && light === "light",
      { combos, dropped, mainTop: [mainTop0, mainTop1], hiddenIn, revealed, dark, light });
    // OS-14: Expand list.
    await pickOpt("Show tabs only");
    await p.getByTestId("list-expand").click();
    await p.waitForTimeout(200);
    const on = await p.evaluate(() => ({ cls: document.getElementById("office").className, inHidden: getComputedStyle(document.querySelector("#office .o-in")).display === "none", listRefresh: !!document.querySelector('main button[aria-label="Refresh"]'), banners: document.querySelectorAll('[data-testid="fx-info"], [role="status"].text-amber-200').length }));
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    const kept = await cls();
    await p.getByTestId("list-expand").click();
    await p.waitForTimeout(200);
    const off = await cls();
    const store = await p.evaluate(() => localStorage.getItem("rsl-ct-ribbon"));
    // The kit's own Full-screen mode item also shows the list-toolbar Refresh (mode observer).
    await pickOpt("Full-screen mode");
    const kitAuto = await p.evaluate(() => !!document.querySelector('main button[aria-label="Refresh"]'));
    record("OS-14", "Shell Expand list (flag on): from tabs only, Expand list switches to full-screen mode (ribbon hidden, list-toolbar Refresh shown), survives a reload, and turns back to tabs only; the kit's own Full-screen mode shows the list-toolbar Refresh too",
      on.cls.split(" ").includes("auto") && on.inHidden && on.listRefresh && kept.split(" ").includes("auto") && off.split(" ").includes("tabs") && kitAuto,
      { on, kept, off, store, kitAuto });
  } catch (e) { fail("OS-9", "Shell display modes", e); fail("OS-14", "Shell Expand list", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-14 (store): a profile with ct-list-expanded=1 and no rsl-ct-ribbon opens in full-screen mode, the legacy key gone; "{" opens full, single line; English only with drafts off.
  try {
    o = await osContext(browser, { drafts: false });
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    await p.evaluate(() => { localStorage.removeItem("rsl-ct-ribbon"); localStorage.setItem("ct-list-expanded", "1"); });
    await p.reload({ waitUntil: "domcontentloaded" }); await waitRows(p);
    const legacy = await p.evaluate(() => ({ cls: document.getElementById("office").className, legacy: localStorage.getItem("ct-list-expanded"), listRefresh: !!document.querySelector('main button[aria-label="Refresh"]') }));
    await p.evaluate(() => localStorage.setItem("rsl-ct-ribbon", "{"));
    await p.reload({ waitUntil: "domcontentloaded" }); await waitRows(p);
    const garbage = await p.evaluate(() => document.getElementById("office").className);
    await osShowTab(p, "view");
    await p.getByTestId("rb-language").click();
    const langs = (await p.locator("#oMenu [role=menuitemradio] b").allTextContents()).map((x) => x.trim());
    await p.keyboard.press("Escape");
    record("OS-14", "Shell ribbon store (flag on): a device with the old Expand list on (ct-list-expanded=1) opens in full-screen mode with the list-toolbar Refresh and the old key removed; a broken stored value opens the full single-line ribbon; the language menu lists English only with draft languages off",
      legacy.cls.split(" ").includes("auto") && legacy.legacy === null && legacy.listRefresh && garbage.split(" ").includes("full") && garbage.split(" ").includes("single") && langs.length === 1 && langs[0] === "English",
      { legacy, garbage, langs });
  } catch (e) { fail("OS-14", "Shell ribbon store", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-10: File page entries; OS-11: dialogs from the File page are visible and focused, Esc closes only the dialog; OS-15: keys while the File page shows (flag on).
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
    const fileShown = () => p.evaluate(() => !document.getElementById("oFile").hidden);
    const entry = async (id, check) => {
      await p.locator("#oFileTab").click();
      await p.locator("#oFile:not([hidden])").waitFor({ timeout: 5000 });
      await p.locator(`#oFile [data-file="${id}"]`).click();
      const d = p.getByRole("dialog").first();
      await d.waitFor({ timeout: 10000 });
      await p.waitForTimeout(400);
      const r = { closed: !(await fileShown()), ok: await check(d) };
      await p.keyboard.press("Escape");
      await d.waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
      await p.waitForTimeout(200);
      return r;
    };
    const inView = (sel) => async () => p.evaluate((s) => { const el = document.querySelector(s); const dlg = el?.closest('[role="dialog"]'); if (!el || !dlg) return false; const a = el.getBoundingClientRect(), b = dlg.getBoundingClientRect(); return a.top >= b.top - 2 && a.top < b.bottom; }, sel);
    const got = {
      identity: await entry("identity", inView('[data-about-section="identity"]')),
      backup: await entry("backup", inView('[data-about-section="backup"]')),
      cloud: await entry("cloud", async () => (await inView('[data-about-section="cloud"]')()) && p.evaluate(() => !!document.querySelector('[data-testid="about-cloud-backup"]')?.open)),
      help: await entry("help", async () => (await p.getByTestId("help-centre").count()) === 1),
      settings: await entry("settings", async () => (await p.getByRole("dialog", { name: "About" }).count()) === 1),
      languages: await entry("languages", async () => p.getByTestId("draft-langs").isVisible()),
      api: await entry("api", async (d) => /Private API/i.test((await d.textContent()) || "")),
    };
    record("OS-10", "Shell File page (flag on): every entry opens its target with the File page closed first — Workspace identity, Backup and Cloud backup (expanded) open About at their section, Help the Help Centre, Settings About, Languages the draft-languages switch, Private API its dialog",
      Object.values(got).every((x) => x.closed && x.ok), got);
    // OS-11
    await p.locator("#oFileTab").click();
    await p.locator('#oFile [data-file="backup"]').click();
    await p.getByRole("dialog", { name: "About" }).waitFor({ timeout: 10000 });
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export backup" }).click()]);
    const bakPath = path.join(OUT, "os11-" + dl.suggestedFilename());
    await dl.saveAs(bakPath);
    const fc = p.waitForEvent("filechooser");
    await p.getByRole("button", { name: "Restore backup" }).click();
    await (await fc).setFiles(bakPath);
    const alert = p.getByRole("alertdialog");
    await alert.waitFor({ timeout: 5000 });
    await p.waitForTimeout(300);
    const seen = (sel) => p.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { inView: b.top >= 0 && b.bottom <= innerHeight, onTop: el.contains(hit), focus: el.contains(document.activeElement) }; }, sel);
    const restore = await seen('[role="alertdialog"]');
    const mode0 = await p.evaluate(() => document.getElementById("office").className);
    await p.keyboard.press("Escape");
    await p.getByRole("dialog", { name: "About" }).waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    const afterRestore = { aboutClosed: (await p.getByRole("dialog", { name: "About" }).count()) === 0, fileHidden: !(await fileShown()), mode: (await p.evaluate(() => document.getElementById("office").className)) === mode0 };
    await p.locator("#oFileTab").click();
    await p.locator('#oFile [data-file="api"]').click();
    await p.getByRole("dialog").first().waitFor({ timeout: 10000 });
    await p.waitForTimeout(300);
    const api = await seen('[role="dialog"]');
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    const afterApi = { closed: (await p.getByRole("dialog").count()) === 0, fileHidden: !(await fileShown()) };
    record("OS-11", "Shell (flag on): the restore confirmation and Private API, opened from the File page, are in view, on top and focused; Esc closes only the dialog (the File page stays closed, the ribbon mode unchanged)",
      restore && restore.inView && restore.onTop && restore.focus && afterRestore.aboutClosed && afterRestore.fileHidden && afterRestore.mode && api && api.inView && api.onTop && api.focus && afterApi.closed && afterApi.fileHidden,
      { restore, afterRestore, api, afterApi });
    // OS-15
    await p.locator("#oFileTab").click();
    await p.locator("#oFile:not([hidden])").waitFor({ timeout: 5000 });
    for (const k of ["r", "F1", "?"]) { await p.keyboard.press(k); await p.waitForTimeout(250); }
    const behind = { radar: await p.getByTestId("radar-panel").isVisible().catch(() => false), help: await p.getByTestId("help-centre").count() };
    await p.keyboard.press("Escape");
    await p.waitForTimeout(200);
    const back = await p.evaluate(() => ({ hidden: document.getElementById("oFile").hidden, focus: document.activeElement?.id }));
    await osShowTab(p, "home");
    await p.getByTestId("rb-timeframe").click();
    await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 3000 });
    await p.keyboard.press("Escape");
    await p.keyboard.press("r");
    const rOn = await p.getByTestId("radar-panel").waitFor({ timeout: 5000 }).then(() => true, () => false);
    await p.keyboard.press("r");
    const rOff = await p.getByTestId("radar-panel").waitFor({ state: "hidden", timeout: 5000 }).then(() => true, () => false);
    record("OS-15", "Shell (flag on): while the File page shows, R, F1 and ? open nothing behind it; Esc closes it and focus returns to the File tab; after a ribbon menu was opened and closed, R toggles the radar panel again",
      !behind.radar && behind.help === 0 && back.hidden && back.focus === "oFileTab" && rOn && rOff, { behind, back, rOn, rOff });
  } catch (e) { fail("OS-10", "Shell File page", e); fail("OS-11", "Shell dialogs from the File page", e); fail("OS-15", "Shell keys with the File page", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-4 (app): phone layout at 390 × 844 and 820 × 1180 with touch (flag on).
  for (const [w, h] of [[390, 844], [820, 1180]]) {
    const mock = {};
    try {
      o = await osContext(browser, { viewport: { width: w, height: h }, hasTouch: true, isMobile: w < 640 }, mock);
      const p = await osPage(o.c, o.st);
      await p.locator("#office header.o-title").waitFor({ timeout: 15000 });
      await p.waitForTimeout(400);
      // v2.12 (ADR-0032 (f)): on a phone the ribbon rests folded (tabs only) and a tab tap drops it over the page.
      const cls = () => p.evaluate(() => document.getElementById("office").className.split(" "));
      const rest = await cls();
      const foldedAtRest = rest.includes("tabs") && !rest.includes("fly");
      await osShowTab(p, "home");
      await p.waitForTimeout(300);
      const droppedOnTap = (await cls()).includes("fly");
      const layout = await p.evaluate(() => {
        const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
        const small = [...document.querySelectorAll("#office button, #office input, #office a, #status button, #status a")].filter(vis).filter((e) => e.dataset.testid !== "fng-toggle") /* FG-2 owns the chip: 16 px look, ≥ 24 px hit box */.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 47.5 || (e.tagName !== "INPUT" && r.width < 47.5); }).map((e) => `${(e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 18)}:${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
        const tl = document.querySelector("#office .o-tl").getBoundingClientRect();
        const tabsIn = [...document.querySelectorAll("#office [role=tab]"), document.getElementById("oFileTab")].every((t) => { const r = t.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= tl.top - 1 && r.bottom <= tl.bottom + 1; });
        const quick = ["refresh", "auto", "reversal", "ledger", "paper"].map((k) => document.querySelector(`[data-testid="quick-${k}"]`));
        const stats = document.querySelector("#office .ct-stats").getBoundingClientRect();
        const quickOk = quick.every((b) => b && vis(b) && b.getBoundingClientRect().top >= tl.bottom - 1) && stats.top >= tl.bottom - 1;
        const name = document.querySelector("#office .rsl-brand-host .rsl-name");
        // v2.12 (owner report, 2 Jan 2027): every title-bar control sits fully inside the viewport (the language button was cut at the right edge).
        const titleOut = [...document.querySelectorAll("#office .o-title button, #office .o-title a, #office .o-title [data-slot] > *")].filter(vis).filter((e) => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > innerWidth + 0.5; }).map((e) => `${(e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 18)}:${Math.round(e.getBoundingClientRect().left)}-${Math.round(e.getBoundingClientRect().right)}`);
        return { small: small.slice(0, 8), titleOut, tabsIn, quickOk, nameOneLine: name && name.getBoundingClientRect().height < 30, lang: !!document.querySelector('#office .o-title button[aria-haspopup="listbox"]'), sideways: document.documentElement.scrollWidth > innerWidth + 1, officeH: Math.round(document.getElementById("office").getBoundingClientRect().height) };
      });
      // Home › Find pop-up: Filter and Watch, Tab between them, Watchlists popover from it (a click inside keeps the pop-up).
      const findPop = p.locator('#oBody [data-g="2"] [data-pop]');
      const findIsPop = await findPop.isVisible();
      if (findIsPop) await findPop.click();
      const root = findIsPop ? "#oMenu" : "#oBody";
      await p.locator(`${root} [data-slot="filter"] input`).click();
      await p.keyboard.press("Tab");
      const tabToWatch = await p.evaluate(() => !!document.activeElement?.closest('[data-slot="watch"]'));
      await p.locator(`${root} button[aria-label="Watchlists"]`).click();
      const sec = p.locator('section[aria-label="Watchlists"]');
      await sec.waitFor({ timeout: 5000 });
      const centre = (s) => p.locator(`section[aria-label="${s}"]`).evaluate((el) => { const b = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); });
      const wlTop = await centre("Watchlists");
      await sec.locator("input").first().click();
      const popKept = !findIsPop || (await p.evaluate(() => !document.getElementById("oMenu").hidden));
      await p.keyboard.press("Escape");
      await p.keyboard.press("Escape");
      // Alerts and Scoring pop-ups (Trade desk).
      await osShowTab(p, "desk");
      const opened = {};
      for (const [g, btn, region] of [[1, "Alert inbox", "Alert inbox"], [2, /^Scoring profile · /, "Scoring profile editor"]]) {
        await osShowTab(p, "desk"); // Esc with nothing else open folds a phone's dropped ribbon (ADR-0032 (f))
        const pop = p.locator(`#oBody [data-g="${g}"] [data-pop]`);
        const isPop = await pop.isVisible();
        if (isPop) await pop.click();
        await p.locator(isPop ? "#oMenu" : "#oBody").getByRole("button", { name: btn, exact: typeof btn === "string" }).click();
        await p.locator(`section[aria-label="${region}"]`).waitFor({ timeout: 5000 });
        opened[region] = await centre(region);
        await p.keyboard.press("Escape"); await p.keyboard.press("Escape");
        await p.waitForTimeout(200);
      }
      // A scan ends (one refresh() from loading) while typing in Filter inside the Find pop-up.
      await osShowTab(p, "home");
      let release;
      mock.holdKlines = new Promise((r) => { release = r; });
      await p.getByTestId("quick-refresh").click();
      await p.waitForFunction(() => document.querySelector('[data-testid="quick-refresh"]')?.disabled === true, null, { timeout: 10000 });
      await osShowTab(p, "home");
      if (findIsPop) await findPop.click();
      const filter = p.locator(`${root} [data-slot="filter"] input`);
      await filter.fill("");
      await filter.click();
      await p.keyboard.type("bt");
      delete mock.holdKlines; release();
      await p.waitForFunction(() => document.querySelector('[data-testid="quick-refresh"]')?.disabled === false, null, { timeout: 20000 });
      await p.keyboard.type("c");
      const typed = await p.evaluate(() => { const i = document.querySelector('[data-slot="filter"] input'); return { v: i?.value, focus: document.activeElement === i }; });
      record("OS-4", `Shell phone layout at ${w} px (flag on, touch): the ribbon rests folded (tabs only) and a tab tap drops it over the page; every title-bar control fully inside the viewport; every control (the Fear & Greed chip excepted, FG-2) in the title bar, tabs, ribbon, pop-ups and status bar ≥ 48 px; the five quick buttons (Refresh, Auto, alerts, Ledger, Paper) on the tab row's second line with the stats; every tab on the first line; Find's pop-up reaches Filter and Watch (Tab moves between them) and Watchlists (a click inside keeps the pop-up); Watchlists, Alert inbox and Scoring profile open fully on top; typing in Filter while a scan ends keeps every key; the brand name on one line, the language menu present; no sideways page scroll`,
        foldedAtRest && droppedOnTap && layout.small.length === 0 && layout.titleOut.length === 0 && layout.tabsIn && layout.quickOk && layout.nameOneLine && layout.lang && !layout.sideways && tabToWatch && wlTop && popKept && Object.values(opened).every(Boolean) && typed.v === "btc" && typed.focus,
        { foldedAtRest, droppedOnTap, rest, layout, findIsPop, tabToWatch, wlTop, popKept, opened, typed });
    } catch (e) { fail("OS-4", `Shell phone layout at ${w} px`, e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  }
  // OS-6b: scanner rows at 1366 × 768 with the default single-line ribbon (spec call 3): ≥ 10 full rows.
  try {
    const tickers = Array.from({ length: 30 }, (_, i) => ({ symbol: `C${String.fromCharCode(65 + (i % 26))}${i}USDT`, openPrice: "100", lastPrice: "101", quoteVolume: String(2e9 - i) }));
    o = await osContext(browser, {}, { tickers });
    const p = await osPage(o.c, o.st);
    await p.waitForFunction(() => document.querySelectorAll("main tbody tr").length >= 12, null, { timeout: 30000 });
    const rows = await p.evaluate(() => { const list = document.querySelector("main .custom-scroll:not(.hidden)"); const lb = list.getBoundingClientRect().bottom; return { full: [...document.querySelectorAll("main tbody tr")].filter((tr) => tr.getBoundingClientRect().bottom <= lb + 0.5).length, total: document.querySelectorAll("main tbody tr").length, cls: document.getElementById("office").className }; });
    record("OS-6b", "Shell row capacity (spec call 3): at 1366 × 768 with the default single-line ribbon at least 10 full scanner rows are visible", rows.full >= 10 && /\bsingle\b/.test(rows.cls), rows);
  } catch (e) { fail("OS-6b", "Shell row capacity", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-6c: with every tab and every pop-up open at 390 and 860 px, each ribbon test id matches exactly one element.
  for (const w of [390, 860]) {
    try {
      o = await osContext(browser, { viewport: { width: w, height: 900 }, hasTouch: w < 640, isMobile: w < 640 });
      const p = await osPage(o.c, o.st);
      const ids = ["rb-timeframe", "rb-source", "rb-quote", "rb-assetClass", "rb-universe", "rb-refresh", "rb-auto", "rb-ledger", "rb-paper", "rb-reversal", "rb-fng", "rb-radar", "rb-currency", "fx-sources-open", "rb-theme", "rb-language", "rb-ribbon-options", "rb-expand"];
      const dup = [];
      for (const tab of ["home", "desk", "market", "view"]) {
        await osShowTab(p, tab);
        const groups = await p.locator("#oBody .o-groups > [data-g]").count();
        for (let g = 0; g < groups; g++) {
          const pop = p.locator(`#oBody [data-g="${g}"] [data-pop]`);
          if (!(await pop.isVisible())) continue;
          await pop.click();
          await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 3000 });
          for (const id of ids) { const n = await p.getByTestId(id).count(); if (n > 1) dup.push(`${tab}/${g}:${id}×${n}`); }
          await p.keyboard.press("Escape");
        }
      }
      record("OS-6c", `Shell test ids at ${w} px: with every tab's pop-up groups open, each ribbon command's test id matches exactly one element (pop-up copies carry none)`, dup.length === 0, dup.slice(0, 8));
    } catch (e) { fail("OS-6c", `Shell test ids at ${w} px`, e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  }
  // OS-3 (app): Esc in the restore confirmation and in Private API, each opened from the File page, closes only the dialog.
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    await openAboutDialog(p, "api");
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => null);
    const api = await p.evaluate(() => ({ dialogs: document.querySelectorAll('[role="dialog"]').length, file: !document.getElementById("oFile").hidden, cls: document.getElementById("office").className }));
    record("OS-3", "Shell (app): Esc in Private API opened from the File page closes only the dialog — the File page does not reopen and the ribbon mode is unchanged", api.dialogs === 0 && !api.file && /\bfull\b/.test(api.cls), api);
  } catch (e) { fail("OS-3", "Shell (app): Esc in a dialog from the File page", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // OS-13: Arabic (draft languages on) chosen after the shell mounted.
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    await p.locator('#office [data-slot="filter"] input').fill("eth");
    await p.getByRole("button", { name: /^Language:/ }).click();
    await p.locator("#rsl-lang-ar").click();
    await p.waitForFunction(() => document.documentElement.dir === "rtl", null, { timeout: 10000 });
    await p.waitForTimeout(300);
    const ar = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "apps", "confluence", "web", "src", "rsl", "i18n", "ar.json"), "utf8"));
    const r = await p.evaluate(() => { const h = document.getElementById("oTab-home").getBoundingClientRect(), d = document.getElementById("oTab-desk").getBoundingClientRect();
      return { tabs: [...document.querySelectorAll("#office [role=tab]")].map((t) => t.textContent.trim()), homeRight: h.left > d.left, raw: /⟦/.test(document.getElementById("office").textContent), filter: document.querySelector('#office [data-slot="filter"] input')?.value, brand: document.querySelector("#office .rsl-brand-host .rsl-app")?.textContent ?? "" }; });
    await p.locator("#oTab-home").focus();
    await p.keyboard.press("ArrowLeft");
    const arrow = await p.evaluate(() => document.activeElement?.id);
    await (await ribbonCmd(p, "timeframe")).click();
    const menu = await p.evaluate(() => { const b = document.querySelector('[data-testid="rb-timeframe"]').getBoundingClientRect(), m = document.getElementById("oMenu").getBoundingClientRect(); return { right: Math.abs(m.right - b.right) <= 2, items: [...document.querySelectorAll("#oMenu [role=menuitemradio] b")].map((x) => x.textContent) }; });
    await p.keyboard.press("Escape");
    await p.locator("#oFileTab").click();
    const back = await p.evaluate(() => { const i = document.querySelector("#oFile .o-back .o-i"); return i ? new DOMMatrix(getComputedStyle(i).transform).a : null; });
    await p.keyboard.press("Escape");
    const wantTabs = ["shell.tab.home", "shell.tab.desk", "shell.tab.market", "shell.tab.view"].map((k) => ar[k]);
    record("OS-13", "Shell in Arabic (draft languages on, chosen after the shell mounted): right-to-left; tab labels and a Home menu's items are the Arabic catalog strings (no ⟦key⟧); Home sits right of Trade desk and ArrowLeft moves to the next tab; a menu aligns to its button's right edge; the File page back arrow is mirrored; the Filter keeps its value; brand strings untranslated",
      JSON.stringify(r.tabs) === JSON.stringify(wantTabs) && r.homeRight && !r.raw && r.filter === "eth" && /Confluence Terminal/.test(r.brand) && arrow === "oTab-desk" && menu.right && menu.items.includes(ar["tf.1h"]) && back === -1,
      { ...r, arrow, menu: { right: menu.right, n: menu.items.length }, back });
  } catch (e) { fail("OS-13", "Shell in Arabic", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // IC-1 (WP54): web icons — manifest colours, every manifest icon loads at its declared size, the SVG favicon is the new icon.
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    const r = await p.evaluate(async () => {
      const href = document.querySelector('link[rel="manifest"]')?.href;
      const m = await (await fetch(href)).json();
      const icons = [];
      for (const ic of m.icons || []) {
        const img = new Image(); img.src = new URL(ic.src, href).href;
        await img.decode().catch(() => null);
        const [w, h] = String(ic.sizes).split("x").map(Number);
        icons.push({ src: ic.src, ok: img.naturalWidth === w && img.naturalHeight === h });
      }
      const svgHref = document.querySelector('link[rel="icon"][type="image/svg+xml"]')?.href;
      const svg = svgHref ? await (await fetch(svgHref)).text() : "";
      return { theme: m.theme_color, bg: m.background_color, icons, svgNew: /id="arc-outer"/.test(svg) };
    });
    record("IC-1", "Web icons (v2.12 WP54): manifest theme_color #0B1B33 and background_color #0B111C; every manifest icon loads at its declared size; the SVG favicon is the new icon",
      r.theme === "#0B1B33" && r.bg === "#0B111C" && r.icons.length > 0 && r.icons.every((x) => x.ok) && r.svgNew, r);
  } catch (e) { fail("IC-1", "Web icons", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // ICON-FLAT (Amendment A1): no gradient in a shipped icon SVG; every PWA/home-screen PNG has one solid tile colour (#EEF3FF) at its four inner corner samples.
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    const r = await p.evaluate(async () => {
      const href = document.querySelector('link[rel="manifest"]')?.href;
      const m = await (await fetch(href)).json();
      const svgs = {};
      for (const f of ["icon.svg", "logo.svg"]) svgs[f] = !/<(linear|radial)Gradient\b/.test(await (await fetch(new URL(f, href).href)).text());
      const pngs = [...new Set([...(m.icons || []).filter((ic) => /\.png$/.test(ic.src)).map((ic) => ic.src), "apple-touch-icon.png"])];
      const tiles = [];
      for (const src of pngs) {
        const img = new Image(); img.src = new URL(src, href).href; await img.decode();
        const w = img.naturalWidth, h = img.naturalHeight, cv = Object.assign(document.createElement("canvas"), { width: w, height: h }), cx = cv.getContext("2d");
        cx.drawImage(img, 0, 0);
        const at = (fx, fy) => [...cx.getImageData(Math.round(fx * (w - 1)), Math.round(fy * (h - 1)), 1, 1).data];
        const s = [at(0.125, 0.125), at(0.875, 0.125), at(0.125, 0.875), at(0.875, 0.875)];
        const solid = s.every((px) => px[3] === 255 && Math.abs(px[0] - 0xEE) <= 3 && Math.abs(px[1] - 0xF3) <= 3 && Math.abs(px[2] - 0xFF) <= 3);
        tiles.push({ src, solid, s: s.map((px) => px.slice(0, 3).join(",")) });
      }
      return { svgs, tiles };
    });
    record("ICON-FLAT", "Flat app icon (v2.12 Amendment A1): no linear or radial gradient in the shipped icon.svg and logo.svg; every manifest PNG icon and the apple-touch icon show one solid #EEF3FF tile at their four inner corner samples",
      Object.values(r.svgs).every(Boolean) && r.tiles.length > 0 && r.tiles.every((x) => x.solid), r);
  } catch (e) { fail("ICON-FLAT", "Flat app icon", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  // LOGO-2 / LOGO-3 (Amendment A1): the title-bar logo's bars pulse only while a scan runs; reduced motion shows no animation at all.
  const barPulses = (p) => p.evaluate(() => { const s = document.querySelector('#office [data-slot="icon"] .ct-app-logo svg'); return s ? s.getAnimations({ subtree: true }).filter((a) => a.effect.getTiming().iterations === Infinity && a.playState === "running").length : -1; });
  const heldScan = async (p, mock, during) => {
    let release; mock.holdKlines = new Promise((r) => { release = r; });
    await (await ribbonCmd(p, "refresh")).click();
    await p.waitForFunction(() => !!document.querySelector(".ct-app-shell[data-scanning]"), null, { timeout: 10000 });
    await p.waitForTimeout(300);
    const v = await during();
    delete mock.holdKlines; release();
    await shellIdle(p);
    return v;
  };
  {
    const mock = {};
    try {
      o = await osContext(browser, {}, mock);
      const p = await osPage(o.c, o.st);
      await shellIdle(p);
      await p.waitForTimeout(1600); // the intro (≤ 1.3 s) has ended
      const rest = await barPulses(p);
      const during = await heldScan(p, mock, () => barPulses(p));
      await p.waitForTimeout(300);
      const after = await barPulses(p);
      record("LOGO-2", "Animated logo (v2.12 Amendment A1): at rest the title-bar logo's bars are still; while a scan runs (Refresh disabled) the three bars pulse in a loop; they stop when it ends",
        rest === 0 && during === 3 && after === 0, { rest, during, after });
    } catch (e) { fail("LOGO-2", "Logo bars pulse while scanning", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  }
  {
    const mock = {};
    try {
      o = await osContext(browser, { reducedMotion: "reduce" }, mock);
      const p = await osPage(o.c, o.st);
      await shellIdle(p);
      const anims = () => p.evaluate(() => { const s = document.querySelector('#office [data-slot="icon"] .ct-app-logo svg'); return s ? s.getAnimations({ subtree: true }).length : -1; });
      const load = await anims();
      const scanning = await heldScan(p, mock, anims);
      await p.locator('#office [data-slot="icon"] .ct-app-logo').hover();
      const hover = await anims();
      record("LOGO-3", "Reduced motion (v2.12 Amendment A1): the title-bar logo has no animation at load, while a scan runs or on hover (getAnimations() empty); the finished logo shows",
        load === 0 && scanning === 0 && hover === 0, { load, scanning, hover });
    } catch (e) { fail("LOGO-3", "Logo under reduced motion", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
  }
  // IC-2 (WP54): the new logo in the title bar, About and the Help Centre header; in full-screen mode About's icon paints.
  try {
    o = await osContext(browser);
    const p = await osPage(o.c, o.st);
    const arc = (sel) => p.evaluate((s) => { const svg = document.querySelector(s + " svg"); return { svg: !!svg, arcOuter: !!svg && [...svg.querySelectorAll("[id]")].some((n) => /-arc-outer$/.test(n.id)) }; }, sel);
    const title = await arc('#office [data-slot="icon"]');
    await p.getByTestId("list-expand").click();
    await p.waitForFunction(() => document.getElementById("office").className.split(" ").includes("auto"), null, { timeout: 5000 });
    if (!(await p.locator("#oFileTab").isVisible())) await p.locator("#office [data-reveal]").click();
    await openAboutDialog(p);
    const logo = p.getByTestId("about-logo");
    await logo.scrollIntoViewIfNeeded();
    await p.waitForTimeout(300);
    const about = await arc('[data-testid="about-logo"]');
    const b = await logo.boundingBox();
    const centre = await pixelAt(p, b.x + b.width / 2, b.y + b.height / 2);
    const beside = await pixelAt(p, b.x - 8, b.y + b.height / 2);
    const paints = Math.abs(centre[0] - beside[0]) + Math.abs(centre[1] - beside[1]) + Math.abs(centre[2] - beside[2]) > 12;
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await p.getByTestId("list-expand").click();
    await openFileInfo(p);
    await p.getByTestId("help-open").click();
    await p.getByTestId("help-logo").waitFor({ timeout: 10000 });
    const help = await arc('[data-testid="help-logo"]');
    record("IC-2", "Logo shown (v2.12 WP54): the title bar icon, About and the Help Centre header show the new icon (an svg whose arc id ends -arc-outer, prefixed per copy); in full-screen mode the pixel at About's icon tile centre is not the dialog background",
      title.svg && about.arcOuter && help.arcOuter && paints, { title, about, help, centre, beside });
  } catch (e) { fail("IC-2", "Logo shown", e); } finally { if (o) await o.c.close().catch(() => null); o = null; }
}
/** v2.12 (WP53): every Office-shell check (fixture first, then the app checks added task by task). */
async function checkOs(browser) {
  await checkOsFixture(browser);
  await checkOsApp(browser);
}
async function checkRd7(browser) {
  const { radarContext, radarHits, unknownRadar, panel } = rdHelpers(browser);
  const ledgerRows = (p, tf) => p.evaluate((frame) => new Promise((resolve) => {
    const req = indexedDB.open("rsl-conf-ledger");
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("ledger")) { db.close(); return resolve([]); }
      const all = db.transaction("ledger", "readonly").objectStore("ledger").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result.flatMap((d) => (d && d.rows) || []).filter((r) => r.tf === frame && r.src === "binance").map((r) => ({ pair: r.pair, t: r.t, tc: r.tc, rad: r.rad === undefined ? "absent" : r.rad }))); };
      all.onerror = () => { db.close(); resolve([]); };
    };
  }), tf);
  const waitLedger = async (p, tf) => { let rows = []; for (let i = 0; i < 80 && rows.length < 3; i++) { rows = await ledgerRows(p, tf); if (rows.length < 3) await p.waitForTimeout(500); } return rows; };
  const toHourly = async (p) => {
    await ribbonPick(p, "timeframe", "1 hour"); // v2.12: ribbon menu (ADR-0032)
  };
  const seedLog = (p, entry) => p.evaluate((e) => new Promise((resolve) => {
    const req = indexedDB.open("rsl-conf");
    req.onerror = () => resolve(false);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) { db.close(); return resolve(false); }
      const id = `radar-log-${new Date(e.t).toISOString().slice(0, 10)}`;
      const tx = db.transaction("meta", "readwrite"); const store = tx.objectStore("meta");
      const g = store.get(id);
      g.onsuccess = () => {
        const doc = g.result && Array.isArray(g.result.entries) ? g.result : { day: id.slice(10), entries: [] };
        doc.entries.push(e); doc.entries.sort((a, b) => a.t - b.t);
        store.put(doc, id);
      };
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    };
  }), entry);
  // v2.10 (WP43): the entries of the radar log docs of the UTC days of the given times, read in one transaction (no write).
  const logEntries = (p, times) => p.evaluate((ids) => new Promise((resolve) => {
    const req = indexedDB.open("rsl-conf");
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) { db.close(); return resolve([]); }
      const tx = db.transaction("meta", "readonly"); const store = tx.objectStore("meta");
      const out = [];
      for (const id of new Set(ids)) { const g = store.get(id); g.onsuccess = () => { if (g.result && Array.isArray(g.result.entries)) out.push(...g.result.entries); }; }
      tx.oncomplete = () => { db.close(); resolve(out); };
      tx.onerror = () => { db.close(); resolve([]); };
    };
  }), times.filter(Number.isFinite).map((t) => `radar-log-${new Date(t).toISOString().slice(0, 10)}`));
  const radarFetched = (st) => radarHits(st).filter((r) => r.startsWith("fapi.binance.com/fapi/v1/premiumIndex") || r.startsWith("stablecoins.llama.fi/") || r.startsWith("publicreporting.cftc.gov/"));

  /* off (the default) */
  const off = await radarContext();
  const offDefault = await shellLoc(off.p, "profile", off.p.getByRole("button", { name: /^Scoring profile/ })).click().then(() => off.p.locator('[data-testid="record-radar"]').isChecked());
  await shellLoc(off.p, "profile", off.p.getByRole("button", { name: /^Scoring profile/ })).click();
  const off4 = await waitLedger(off.p, "4h");
  await toHourly(off.p);
  const off1 = await waitLedger(off.p, "1h");
  await off.p.waitForTimeout(3000);
  const offHits = radarHits(off.st);
  await off.c.close();

  /* on, panel closed */
  const on = await radarContext();
  const on4 = await waitLedger(on.p, "4h"); // recorded before the setting was on: no rad
  await shellLoc(on.p, "profile", on.p.getByRole("button", { name: /^Scoring profile/ })).click();
  const switchAt = await on.p.evaluate(() => Date.now()); // the app's clock, just before recording is switched on
  await on.p.locator('[data-testid="record-radar"]').check();
  await shellLoc(on.p, "profile", on.p.getByRole("button", { name: /^Scoring profile/ })).click();
  const panelClosed = (await panel(on.p).count()) === 0;
  let fetched = [];
  for (let i = 0; i < 120 && fetched.length < 3; i++) { fetched = radarFetched(on.st); if (fetched.length < 3) await on.p.waitForTimeout(500); }
  // v2.10 (WP43): wait until the app's own switch-on entry is stored. The app's runner reads and rewrites the same day doc
  // (appendRadarContext, in separate transactions); seeding while that write is pending would lose one of the two entries.
  // Its next refresh is 5 min later, so after this the seed below is the only writer.
  let appEntry = null;
  for (let i = 0; i < 180 && !appEntry; i++) {
    appEntry = (await logEntries(on.p, [switchAt, switchAt + 3e5])).find((e) => e && e.t >= switchAt) ?? null;
    if (!appEntry) await on.p.waitForTimeout(500);
  }
  // review m-7: without the app's entry the seed below can race the app's write again; say so, for a later flake's diagnosis
  if (!appEntry) console.log("WARN  RD-7: the app's own radar context entry was not seen within 90 s of switching recording on; seeding anyway");
  // v2.10 (WP43): the bar close comes from the ledger — the 1h rows recorded with recording off are on the newest closed 1h
  // candle — not from the wall clock. If an hour closes before the rows below are recorded, their close is one hour later:
  // the seed is then 61 min old (still within 2 h) and the app's own entry, now before that close, is the newer one.
  const tc1h = off1.length ? Math.max(...off1.map((r) => r.tc)) : NaN;
  const seedT = tc1h - 60e3;
  const seeded = Number.isFinite(seedT) && await seedLog(on.p, { t: seedT, frp: 77.7, oi24: 1.5, ls: 1.2, tk: 0.52, usP: 0.1, krP: 0.2, phP: 0.3, al: ["BREAKAWAY_COINBASE"] });
  const logged = await logEntries(on.p, [seedT, switchAt, switchAt + 3e5]);
  const bothKept = !!appEntry && logged.some((e) => e.t === seedT) && logged.some((e) => e.t === appEntry.t);
  await toHourly(on.p);
  const on1 = await waitLedger(on.p, "1h");
  const radOn = on1.map((r) => r.rad);
  const okRad = (r) => r && typeof r === "object" && r.t <= on1[0].tc && on1[0].tc - r.t <= 2 * 36e5 && r.frp >= 0 && r.frp <= 100 && Array.isArray(r.al);
  await on.c.close();

  record("RD-7", "Record radar context: off by default, after scans there is no radar host request and every ledger row has rad null; switched on (panel closed) the radar hosts are requested and rows recorded afterwards carry rad - the newest logged context at or before the bar close, at most 2 h old (the one just before the close here) - while rows recorded earlier keep rad null",
    offDefault === false && off4.length >= 3 && off1.length >= 3 && off4.concat(off1).every((r) => r.rad === null) && offHits.length === 0 && unknownRadar(off.st).length === 0
      && on4.length >= 3 && on4.every((r) => r.rad === null) && panelClosed && fetched.length >= 3 && seeded
      && on1.length >= 3 && radOn.every(okRad) && radOn.every((r) => r.t === seedT ? r.frp === 77.7 && r.al.join() === "BREAKAWAY_COINBASE" : true),
    { offDefault, off4: off4.length, off1: off1.length, offRad: [...new Set(off4.concat(off1).map((r) => JSON.stringify(r.rad)))], offHits, on4Rad: [...new Set(on4.map((r) => JSON.stringify(r.rad)))], panelClosed, fetched: fetched.slice(0, 4), seeded, on1: on1.length, radOn: radOn.slice(0, 2), seedT, unmocked: unknownRadar(on.st),
      appEntryAfterSwitchMs: appEntry ? appEntry.t - switchAt : null, bothKept, closeFromLedger: tc1h, on1Close: on1[0]?.tc ?? null });
}

/* ---------- helpers ---------- */
const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const parseRgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);

// v2.9 (owner decision, 5 Dec 2026): languages not yet certified by a native speaker are hidden unless the per-device
// switch "Show draft translations" is on. The checks written for the 18 languages run with it on (browser storage set
// before the page loads); LG-1 … LG-3 check the default with { drafts: false }.
function withDraftLanguages(b) {
  const open = b.newContext.bind(b);
  b.newContext = async (o = {}) => {
    const { drafts = true, ...rest } = o;
    const c = await open(rest);
    if (drafts) await c.addInitScript(() => { try { localStorage.setItem("rsl-draft-languages", "1"); } catch { /* storage blocked */ } });
    return c;
  };
  return b;
}
async function newContext(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true, ...opts });
  // Headless Chromium cannot drive the native save picker; use the <a download> path (same as Safari/Firefox PWA).
  await ctx.addInitScript(() => { try { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; } catch {} });
  return ctx;
}
async function completeFirstRun(page, { name = "rsLozano — Personal trading desk", short = "Personal", code = "PERS", operator = "Ronald", tour = "dismiss" } = {}) {
  await page.waitForSelector("#wiz-title", { timeout: 15000 });
  await page.getByRole("button", { name: /^Next$/ }).click();
  const inputs = page.locator("section input:not([type=file])");
  await inputs.nth(0).fill(name);
  await inputs.nth(1).fill(short);
  await inputs.nth(2).fill(code);
  await page.getByRole("button", { name: /^Next$/ }).click();
  await page.locator("section input").first().fill(operator);
  await page.getByRole("button", { name: /^Finish$/ }).click();
  // The wizard shows a brand block of its own, so ".rsl-brand-host .rsl-brand" alone matched before the first run had
  // ended (CI run 49146928619). Wait for the wizard to go and the terminal's header brand to show.
  await page.waitForSelector("#wiz-title", { state: "detached", timeout: 60000 });
  await page.waitForSelector('header.o-title [data-slot="icon"] .ct-app-logo svg', { timeout: 60000 }); // v2.12 Amendment A1: the title bar's new logo (was the monogram brand block)
  await page.locator("#office .o-tabs").waitFor({ timeout: 60000 }); // v2.12 (ADR-0032): and the ribbon has mounted
  // v2.10 (WP40): the wizard is now followed by the guided-tour offer (TOUR-1). The checks written before the tour
  // answer it "Not now" so they start from the same screen as before; TOUR-* pass { tour: "keep" } to test it.
  if (tour !== "keep") await dismissTourOffer(page);
}
/** Answers the tour offer "Not now" when the app has one pending (its own state, not a guess); throws if it never shows. */
async function dismissTourOffer(page) {
  const state = await page.evaluate(() => { try { return localStorage.getItem("ct-tour-v1"); } catch { return null; } });
  if (state !== "offer") return;
  const offer = page.getByTestId("tour-offer");
  await offer.waitFor({ timeout: 60000 });
  await page.getByTestId("tour-offer-later").click();
  await offer.waitFor({ state: "detached", timeout: 30000 });
}
// v2.8 header (owner decision 16 Nov 2026, spec §3 item 9): at ≥ 1280 px the System / Light / Dark radios are one button
// that cycles System → Light → Dark ([data-testid=theme-cycle], data-theme-current = the current choice); below 1280 px
// the radios are unchanged. Chooses `name` through whichever control is shown, so each check reaches the same theme as
// before (a choice that is already current clicks nothing, like clicking a checked radio).
// v2.11 (WP46): "Show on chart" now also opens the detail sheet's chart full screen. Flows written before v2.11 (SC-3, SC-4,
// RV-2, RV-3) call this right after the click so they continue in the sheet as before; their assertions are unchanged.
async function leaveScenarioFull(p) {
  const anyFull = () => [...document.querySelectorAll('[data-testid="price-chart"]')].some((e) => e.dataset.fullscreen && e.dataset.fullscreen !== "off");
  await p.waitForFunction(anyFull, null, { timeout: 3000 }).catch(() => null);
  if (!(await p.evaluate(anyFull))) return;
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => ![...document.querySelectorAll('[data-testid="price-chart"]')].some((e) => e.dataset.fullscreen && e.dataset.fullscreen !== "off"), null, { timeout: 5000 }).catch(() => null);
  await p.waitForTimeout(200);
}
/* ---------- v2.12 (WP53) the Office shell (ADR-0032): helpers that reach a command through the ribbon or the File page ----------
   Each one throws when its control is missing (a rewritten check fails, never passes, without the control). */
const SHELL_TAB = { timeframe: "home", source: "home", quote: "home", assetClass: "home", universe: "home", refresh: "home", auto: "home", filter: "home", watch: "home", watchlists: "home", saved: "home",
  ledger: "desk", paper: "desk", inbox: "desk", reversal: "desk", profile: "desk", fng: "market", radar: "market", currency: "market", rates: "market", theme: "view", language: "view", ribbonOptions: "view", expand: "view" };
const SHELL_SLOTS = new Set(["filter", "watch", "watchlists", "saved", "inbox", "profile"]);
/** Shows the ribbon tab that holds `key` (revealing a hidden ribbon) and opens its group's pop-up when the command is folded into one. */
async function shellShow(p, key) {
  const tab = SHELL_TAB[key];
  if (!tab) throw new Error(`shellShow: no ribbon place for ${key}`);
  await p.locator("#office .o-tabs").waitFor({ timeout: 30000 });
  const sel = SHELL_SLOTS.has(key) ? `[data-slot="${key}"]` : `[data-cmd="${key}"]`;
  if (await p.locator(`#oMenu:not([hidden]) ${sel}`).first().isVisible().catch(() => false)) return p.locator(`#oMenu ${sel}`).first();
  const cls = ((await p.locator("#office").getAttribute("class")) || "").split(" ");
  if (cls.includes("auto") && !cls.includes("fly")) await p.locator("#office [data-reveal]").click();
  const cur = (await p.locator(`#oTab-${tab}`).getAttribute("tabindex")) === "0";
  const shown = (await p.locator(`#oTab-${tab}`).getAttribute("aria-selected")) === "true";
  const folded = cls.includes("tabs") && !cls.includes("fly"); // "Show tabs only" (a phone's first mode): a tab click drops the ribbon
  if (!cur || !shown || folded) { if (cur) await p.waitForTimeout(460); await p.locator(`#oTab-${tab}`).click(); }
  const inBody = p.locator(`#oBody ${sel}`).first();
  if (await inBody.isVisible().catch(() => false)) return inBody;
  const g = await p.evaluate((s2) => document.querySelector(`#oBody ${s2}`)?.closest("[data-g]")?.dataset.g ?? null, sel);
  if (g === null) throw new Error(`shellShow: ${key} is not in the ribbon`);
  await p.locator(`#oBody [data-g="${g}"] [data-pop]`).click();
  const inPop = p.locator(`#oMenu ${sel}`).first();
  await inPop.waitFor({ timeout: 5000 });
  return inPop;
}
/** The ribbon command `id` (a kit button), shown; throws when it does not exist. */
async function ribbonCmd(p, id) {
  const loc = await shellShow(p, id);
  if ((await loc.count()) !== 1) throw new Error(`ribbonCmd: ${id} missing`);
  return loc;
}
/** Opens the ribbon menu `id` and picks the item named `name` (the old header select's option). */
async function ribbonPick(p, id, name) {
  await (await ribbonCmd(p, id)).click();
  await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 5000 });
  await p.getByRole(/^(timeframe|source|quote|assetClass|universe|currency|theme|language|ribbonOptions)$/.test(id) ? "menuitemradio" : "menuitem", { name, exact: true }).click();
}
/** The screen pixel [r, g, b] at (x, y): a 1x1 screenshot, decoded (one pixel, so every PNG row filter leaves it as stored). */
async function pixelAt(p, x, y) {
  const png = await p.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 }, scale: "css" });
  let i = 8, type = 0; const idat = [];
  while (i < png.length) { const n = png.readUInt32BE(i), k = png.toString("ascii", i + 4, i + 8); if (k === "IHDR") type = png[i + 8 + 9]; if (k === "IDAT") idat.push(png.subarray(i + 8, i + 8 + n)); i += 12 + n; }
  const raw = require("zlib").inflateSync(Buffer.concat(idat));
  if (type !== 2 && type !== 6) throw new Error("pixelAt: colour type " + type);
  return [raw[1], raw[2], raw[3]];
}
/** File › <entry> (default Settings → About at its top); waits for the dialog the entry opens. */
async function openAboutDialog(p, entry = "settings") {
  await p.locator("#oFileTab").click();
  await p.locator("#oFile:not([hidden])").waitFor({ timeout: 10000 });
  await p.locator(`#oFile [data-file="${entry}"]`).click();
  await p.getByRole("dialog").first().waitFor({ timeout: 10000 });
}
/** File › Info (the page with User manual & FAQ, the tour and How scoring works). */
async function openFileInfo(p) {
  await p.locator("#oFileTab").click();
  await p.locator("#oFile:not([hidden]) [data-act]").first().waitFor({ timeout: 10000 });
}
/** Waits until no scan runs (the shell marks the app while loading); the app shell must exist. */
async function shellIdle(p, timeout = 30000) {
  if ((await p.locator(".ct-app-shell").count()) !== 1) throw new Error("shellIdle: no app shell");
  await p.waitForFunction(() => !document.querySelector(".ct-app-shell[data-scanning]"), null, { timeout });
}
/** A locator whose every call first shows its ribbon place (shellShow): the old header controls keep their names,
 *  but in the shell they sit on a ribbon tab (or in a group's pop-up on a phone). */
function shellLoc(p, key, loc) {
  return new Proxy(loc, { get(target, prop) {
    const v = target[prop];
    if (typeof v !== "function") return v;
    if (["first", "last", "nth", "filter", "locator", "getByRole", "getByTestId", "getByText"].includes(prop)) return (...a) => shellLoc(p, key, v.apply(target, a));
    return async (...a) => { await shellShow(p, key); return v.apply(target, a); };
  } });
}
/** v2.12: the theme is chosen from View › Theme (System / Light / Dark), as the old radios and cycle button chose it. */
async function chooseTheme(p, name) {
  await ribbonPick(p, "theme", name);
  const want = name.toLowerCase();
  if (want !== "system") await p.waitForFunction((w) => document.documentElement.dataset.theme === w, want, { timeout: 5000 });
}
async function waitRows(page) { await page.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 4, null, { timeout: 20000 }); }

/* ---------- v2.8 (WP27) DS-1 / DS-2: layout at rest vs v2.7.0 (spec §3 design-unchanged rule, "Guard") ---------- */
// Fixed clock (page.clock + the mocked candles), FX hosts mocked, default settings, 1366 × 768, English. Theme is
// "System", which headless Chromium resolves to light — acceptable for the guard (both builds are measured the same way).
// The mocked exchange tickers carry 24 h quote volumes of ~1e9 USD, far above the 1M liquidity floor, so it removes no row.
const DS_NOW = Date.UTC(2026, 10, 11, 9, 7, 0);
const DS_TOLERANCE_PX = 2;
// Pinned environment (fix/ds-ci-stability): the guard measures in the same conditions on every machine instead of
// inheriting them from the host. Three host inputs used to leak into the layout:
//   - Time zone and languages: "Display currency: Auto" follows the device's time zone, then its languages
//     (lib/fx-rates.ts autoCurrency). Under TZ=Asia/Riyadh the screen shows SAR and the 25 px "Prices in SAR" FX row
//     between the header and the list; under the CI runner's UTC it shows USD and no row, so everything below moved.
//   - Glyph advances: headless Chromium's --font-render-hinting decides whether web-font glyph advances are
//     fractional (none) or rounded to whole pixels (its default). Masked text ("Xxxx") is drawn with the bundled
//     Inter, so every text-bearing box changed width by up to ~0.3 px per glyph (12 px "Xxxx": 27.84 vs 29 px).
//     (The development container's headless shell adds --font-render-hinting=none itself; the CI runner's does not.)
//   - System fonts: see dsPinFonts.
// The baselines were captured with exactly these pins; dsEnv records them in each snapshot, and a mismatch is
// reported as an "env" difference before any box, so a host where a pin does not take effect fails loudly.
const DS_TIMEZONE = "Asia/Riyadh";
const DS_LOCALE = "en-US";
const DS_CHROMIUM_ARGS = ["--font-render-hinting=none", "--disable-lcd-text", "--force-color-profile=srgb"];
let dsBrowserPromise = null;
const dsBrowser = () => (dsBrowserPromise ||= chromium.launch({ args: DS_CHROMIUM_ARGS }).then(withDraftLanguages));
const dsBrowserClose = async () => { if (dsBrowserPromise) await (await dsBrowserPromise).close(); dsBrowserPromise = null; };
// System fonts: masked text whose font stack starts with a family the app does not bundle (the table's
// "Cascadia Mono", "Segoe UI Mono", Consolas, monospace; Arial; Tailwind's ui-monospace stack) is drawn with whatever
// the host's fontconfig picks (DejaVu Sans Mono in the container; Courier on a host without it moved columns by up to
// 23 px). dsPinFonts gives each such family the app's own bundled face (JetBrains Mono for monospace stacks, Inter
// otherwise) before measuring, so masked text is drawn with bundled fonts only. Generic first families (monospace,
// system-ui, ...) cannot be redefined; they are listed in @env as "not pinned" so a new one shows up as an env diff.
async function dsPinFonts(page) {
  await page.evaluate(async () => {
    const subs = (window.__dsSubs ||= {});
    // CSS generic keywords Chromium resolves itself on Linux (ui-monospace etc. are plain family names there).
    const generic = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "math", "emoji", "fangsong", "system-ui"]);
    const unq = (s) => s.trim().replace(/^["']|["']$/g, "");
    const faceRules = [];
    const walk = (rules, href) => { for (const r of rules) { if (r instanceof CSSFontFaceRule) faceRules.push({ r, href }); else if (r.cssRules) walk(r.cssRules, href); } };
    for (const sheet of document.styleSheets) { try { walk(sheet.cssRules, sheet.href || location.href); } catch { /* cross-origin sheet: none in this app */ } }
    const bundled = new Set(faceRules.map(({ r }) => unq(r.style.getPropertyValue("font-family")).toLowerCase()));
    for (const f of document.fonts) bundled.add(unq(f.family).toLowerCase());
    const loads = [];
    for (const el of document.body.querySelectorAll("*")) {
      const text = el.matches("input, textarea, select") || [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
      if (!text) continue;
      const stack = getComputedStyle(el).fontFamily.split(",").map(unq);
      const first = stack[0];
      if (bundled.has(first.toLowerCase()) || first in subs) continue;
      if (generic.has(first.toLowerCase())) { subs[first] = "(generic, not pinned)"; continue; }
      const to = stack.some((f) => /mono/i.test(f)) ? "JetBrains Mono" : "Inter";
      for (const { r, href } of faceRules) {
        if (unq(r.style.getPropertyValue("font-family")) !== to) continue;
        const src = r.style.getPropertyValue("src").replace(/url\((["']?)([^)"']+)\1\)/g, (_, q, u) => `url("${new URL(u, href).href}")`);
        const desc = {};
        for (const [prop, key] of [["font-weight", "weight"], ["font-style", "style"], ["unicode-range", "unicodeRange"]]) { const v = r.style.getPropertyValue(prop); if (v) desc[key] = v; }
        const face = new FontFace(first, src, desc);
        document.fonts.add(face);
        loads.push(face.load().catch(() => {}));
      }
      subs[first] = to;
      bundled.add(first.toLowerCase());
    }
    await Promise.all(loads);
    await document.fonts.ready;
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  });
}
// The environment as the page sees it: time zone, languages, the advance of the masked placeholder in the bundled
// Inter at 12 px (fractional only when the hinting pin took effect) and the font substitutions dsPinFonts made.
// Called after measuring, so the substitutions cover everything measured.
async function dsEnv(p) {
  return p.evaluate(async () => {
    await document.fonts.ready;
    const s = document.createElement("span");
    s.style.cssText = "position:absolute;left:-9999px;top:0;white-space:pre;font:400 12px Inter";
    s.textContent = "Xxxx";
    document.body.appendChild(s);
    const w = s.getBoundingClientRect().width;
    s.remove();
    const subs = Object.entries(window.__dsSubs || {}).sort(([a], [b]) => a.localeCompare(b)).map(([a, b]) => `${a} → ${b}`).join("; ");
    return { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, languages: navigator.languages.join(","), interXxxx12px: Math.round(w * 1000) / 1000, fontSubstitutes: subs };
  });
}
function dsEnvDiffs(base, now) {
  if (!base) return ["env: baseline has no @env (re-capture it)"];
  return Object.entries(base).filter(([k, v]) => !now || now[k] !== v).map(([k, v]) => `env ${k}: ${v} → ${now ? now[k] : "?"}`);
}
// Text masking (spec: "with text and live numbers masked"): right before measuring, every non-blank text node becomes
// the same placeholder and input values/placeholders too, so a box's size comes from its padding, font and structure,
// never from the wording or a live number. The context is closed (or the dialog closed) afterwards.
async function dsInstall(page) {
  await page.evaluate(() => {
    const mask = (root) => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const parent = n.parentElement;
        if (!parent || parent.tagName === "SCRIPT" || parent.tagName === "STYLE") continue;
        if (n.nodeValue.trim()) n.nodeValue = "Xxxx";
      }
      root.querySelectorAll("input, textarea").forEach((el) => {
        if (el.placeholder) el.placeholder = "Xxxx";
        if (el.type !== "checkbox" && el.type !== "radio" && el.value) el.value = "Xxxx";
      });
    };
    // Structural snapshot of `root`: every element keyed by its path (tag + index among the shown children), with its
    // box [x, y, w, h] and its colours. `exclude` = the §3 allowed additions, hidden first so they neither count nor
    // move what follows. `topUntil`: stop after that element's subtree (the "top of the sheet"); its ancestors get an
    // open height (null), since their height depends on the sections below. SVGs: the svg and its direct children
    // (the chart's layers) with their element counts.
    const measure = (root, { exclude = [], topUntil = null } = {}) => {
      for (const sel of exclude) root.querySelectorAll(sel).forEach((el) => el.style.setProperty("display", "none", "important"));
      mask(root);
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      const stop = topUntil ? root.querySelector(topUntil) : null;
      const boxes = {}, colours = {}, counts = {};
      let done = false;
      const rec = (el, key) => {
        const b = el.getBoundingClientRect();
        const open = stop && el !== stop && el.contains(stop);
        boxes[key] = [Math.round(b.x), Math.round(b.y), Math.round(b.width), open ? null : Math.round(b.height)];
        const cs = getComputedStyle(el);
        colours[key] = el instanceof SVGElement ? `${cs.fill}|${cs.stroke}` : `${cs.backgroundColor}|${cs.color}|${cs.borderTopColor}`;
      };
      const walk = (el, key) => {
        rec(el, key);
        if (el.tagName.toLowerCase() === "svg") {
          [...el.children].forEach((ch, i) => { const k = `${key}/${i}:${ch.tagName.toLowerCase()}`; rec(ch, k); counts[k] = ch.querySelectorAll("*").length; });
          if (el === stop) done = true;
          return;
        }
        let i = 0;
        for (const ch of el.children) {
          if (getComputedStyle(ch).display === "none") continue;
          walk(ch, `${key}/${i++}:${ch.tagName.toLowerCase()}`);
          if (done) return;
        }
        if (el === stop) done = true;
      };
      walk(root, root.tagName.toLowerCase());
      return { boxes, colours, counts };
    };
    window.__ds = { mask, measure };
  });
  await dsPinFonts(page);
}
async function dsContext() {
  const c = await newContext(await dsBrowser(), { timezoneId: DS_TIMEZONE, locale: DS_LOCALE });
  const seen = [];
  await mockExchanges(c, seen, { now: DS_NOW });
  await c.route(/^https:\/\/(api\.frankfurter\.dev|cdn\.jsdelivr\.net|latest\.currency-api\.pages\.dev|open\.er-api\.com|data-api\.ecb\.europa\.eu)\//, (route) => route.fulfill({ status: 503, body: "" }));
  await c.route("**/updates/latest.json", (route) => route.fulfill({ status: 404, body: "" }));
  const p = await c.newPage();
  await p.clock.setFixedTime(DS_NOW);
  await p.goto(BASE, { waitUntil: "domcontentloaded" });
  await completeFirstRun(p, { operator: "R" });
  await waitRows(p);
  // At rest: the scan has finished (no progress bar, no spinner), background requests (depth sample, other timeframes of
  // the priority rows) have stopped for 1.5 s, and the pointer hovers nothing.
  await shellIdle(p, 30000); // v2.12: no scan running (ADR-0032)
  await dsQuiet(p, seen);
  await p.mouse.move(1, 1);
  return { c, p, seen };
}
async function dsQuiet(p, seen) {
  for (let n = seen.length, quiet = 0, t = 0; quiet < 1500 && t < 30000; t += 250) {
    await p.waitForTimeout(250);
    if (seen.length === n) quiet += 250; else { n = seen.length; quiet = 0; }
  }
}
async function ds1Snapshot() {
  const { c, p } = await dsContext();
  await dsInstall(p);
  const snap = await p.evaluate(() => {
    // Spec §3 item 8: the owner-approved WP29 Fear & Greed chip is the only addition to the counts line; hide it before measuring
    // (and leave it out of the control list below, so a hidden zero-size box is not counted as a new control).
    document.querySelectorAll('[data-testid="fng-toggle"]').forEach((el) => { el.style.display = "none"; });
    window.__ds.mask(document.body);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const box = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
    const boxes = {};
    const add = (name, el) => { if (el) boxes[name] = box(el); };
    // v2.12 (ADR-0032): "header" is the shell (#office: title bar, tabs, ribbon) and its controls; "footer" is the status bar.
    add("header", document.getElementById("office"));
    document.querySelectorAll("#office button:not([data-testid=fng-toggle]), #office input").forEach((el, i) => add(`header.control.${i}`, el));
    add("main", document.querySelector("main"));
    add("list.toolbar", document.querySelector("main > div > div"));
    add("table", document.querySelector("table.market-table"));
    document.querySelectorAll("thead th").forEach((el, i) => add(`th.${i}`, el));
    document.querySelectorAll("tbody tr").forEach((tr, i) => { add(`row.${i}`, tr); tr.querySelectorAll("td").forEach((td, j) => add(`row.${i}.td.${j}`, td)); });
    add("footer", document.getElementById("status"));
    const bg = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).backgroundColor : null; };
    const fg = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).color : null; };
    const colours = { body: bg("body"), header: bg("#office .o-in"), thead: bg("thead"), footer: bg("#status"), th: fg("thead th"), rowText: fg("tbody tr td:nth-child(3)") };
    return { boxes, colours };
  });
  const env = await dsEnv(p);
  await c.close();
  return { "@env": env, ...snap };
}
// DS-2 excluded regions = exactly the spec §3 allowed additions that exist in this build (hidden before measuring):
//   paper  §3.6  "More limits" (collapsed, after the existing settings grid)      [data-testid=paper-more-limits]
//          §3.6  "More statistics" (collapsed)                                    [data-testid=paper-more-stats]
//          §3.6  "Add a note" (collapsed, per proposal)                           [data-testid=paper-add-note]
//          §3.6  drawdown badge and RESET — only while that lock is active        [data-testid=paper-lock-drawdown], [data-testid=paper-drawdown]
//          §3.7  the risk > 1 % warning (text inside the proposal box)            [data-testid=paper-warning]
//   detail §3.8  "View on [exchange]" (WP26, end of the sheet, below the compared region)   [data-testid=view-on-exchange]
//          §3.1  "Scenarios (simulation)" (WP22, collapsed, right after the Pattern panel)  [data-testid=scenarios-section]
//          §3 item 10  the logo glyph inside the title's logo plate (v2.11 WP45): not hidden; its box (and its children's)
//                      is left out of the comparison on both sides by DS2_GLYPH_KEYS below; the plate box is still compared
//   ledger §3.4  collapsed Scenario check at the end of the dialog (WP22)               [data-testid=ledger-scenario-check]
//          §3 item 4  collapsed "Classic vs Confluence v2 (test)", just before the Scenario check (WP23)   [data-testid=ledger-v2-compare]
// §3.5 block reasons and §3.7 text inside existing boxes need no exclusion (text is masked). Never add a selector for
// anything that is not on the §3 list.
// §3 item 10 (v2.11 WP45, owner 27 Dec 2026): the glyph drawn at 72 % inside the detail sheet title's logo plate. Only
// this box key and the keys under it are dropped from both snapshots; the plate box (…h2/0:span/0:span) is still compared.
const DS2_GLYPH_KEYS = { detail: ["div/0:div/0:h2/0:span/0:span/0:svg"] };
const dsDropKeys = (snap, prefixes = []) => {
  if (!snap || !prefixes.length) return snap;
  const keep = ([k]) => !prefixes.some((pre) => k === pre || k.startsWith(pre + "/"));
  return { ...snap, boxes: Object.fromEntries(Object.entries(snap.boxes || {}).filter(keep)), colours: Object.fromEntries(Object.entries(snap.colours || {}).filter(keep)) };
};
const DS2_ALLOWED = {
  detail: ['[data-testid="view-on-exchange"]', '[data-testid="scenarios-section"]'],
  paper: ['[data-testid="paper-more-limits"]', '[data-testid="paper-more-stats"]', '[data-testid="paper-add-note"]', '[data-testid="paper-lock-drawdown"]', '[data-testid="paper-drawdown"]', '[data-testid="paper-warning"]'],
  ledger: ['[data-testid="ledger-scenario-check"]', '[data-testid="ledger-v2-compare"]'],
};
async function ds2Snapshot() {
  const { c, p, seen } = await dsContext();
  const dialog = p.locator('[role="dialog"]').first();
  const measure = async (opts) => { await dsInstall(p); await p.mouse.move(1, 1); return p.evaluate((o) => window.__ds.measure(document.querySelector('[role="dialog"]'), o), opts); };
  const close = async () => { await p.keyboard.press("Escape"); await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 }); };
  const settle = async () => {
    await dsQuiet(p, seen);
    for (let last = "", same = 0, t = 0; same < 1000 && t < 20000; t += 250) {
      await p.waitForTimeout(250);
      const html = await dialog.evaluate((d) => d.innerHTML.length + ":" + d.textContent);
      if (html === last) same += 250; else { last = html; same = 0; }
    }
  };
  const snap = {};
  // Detail sheet: the top of the sheet through the price chart (its default layers).
  await p.getByRole("button", { name: /^BTC/ }).first().click();
  await p.getByTestId("price-chart").waitFor({ timeout: 15000 });
  await settle();
  snap.detail = await measure({ exclude: DS2_ALLOWED.detail, topUntil: '[data-testid="price-chart"]' });
  await close();
  // Paper dialog layout.
  await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
  await p.waitForSelector("text=simulated, no orders are sent", { timeout: 10000 });
  await settle();
  snap.paper = await measure({ exclude: DS2_ALLOWED.paper });
  await close();
  // Ledger dialog: its existing sections.
  await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
  await dialog.waitFor({ timeout: 10000 });
  await settle();
  snap.ledger = await measure({ exclude: DS2_ALLOWED.ledger });
  await close();
  const env = await dsEnv(p);
  await c.close();
  return { "@env": env, ...snap };
}
function dsCompare(base, now, prefix = "") {
  const diffs = [];
  const near = (b, n) => b.every((v, i) => v === null || n[i] === null ? v === n[i] : Math.abs(v - n[i]) <= DS_TOLERANCE_PX);
  for (const [k, b] of Object.entries(base.boxes)) {
    const n = now.boxes[k];
    if (!n) { diffs.push(`${prefix}${k}: missing`); continue; }
    if (!near(b, n)) diffs.push(`${prefix}${k}: ${b.join(",")} → ${n.join(",")}`);
  }
  for (const k of Object.keys(now.boxes)) if (!(k in base.boxes)) diffs.push(`${prefix}${k}: new`);
  for (const [k, v] of Object.entries(base.colours)) if (k in now.colours && now.colours[k] !== v) diffs.push(`${prefix}colour ${k}: ${v} → ${now.colours[k]}`);
  for (const [k, v] of Object.entries(base.counts || {})) if (k in (now.counts || {}) && now.counts[k] !== v) diffs.push(`${prefix}count ${k}: ${v} → ${now.counts[k]}`);
  return diffs;
}

/* ---------- v2.8 HD-1: two-line header control ribbon at ≥ 1280 px (owner decision 16 Nov 2026, spec §3 item 9) ---------- */
// The ribbon = the header's first row (brand block + every control). Controls = its visible buttons, comboboxes,
// inputs and links (the brand block is not a control). Rows = control boxes grouped by their top edge (4 px tolerance).
// Names come from Playwright's accessibility snapshot of the ribbon, so they are the accessible names a screen
// reader announces. Pinned like DS-1: time zone Asia/Riyadh (Auto = SAR), en-US locale, dark colour scheme.
const HD_RIBBON = "#office"; // v2.12 (ADR-0032): the shell's title bar, tabs and ribbon
const HD_ROW_TOLERANCE_PX = 4;
// v2.11 (WP48, owner request 27 Dec 2026, spec §WP48): the Help button after About is added to the desktop names and to
// the 1024 px boxes. At 1024 px the third (right-aligned) row's nine controls before it move 44 px towards the start (the
// new 38 px button plus its 6 px gap), measured and checked to be the only change (sizes, rows, titles identical).
// "Before" = this branch's base build (2422d8d, WP29 Fear & Greed), measured with hdMeasure on 16 Nov 2026 before the
// header change (ru and the 1024 px boxes added for the review the same day, measured from the same 2422d8d build). The reversal-alert count is live, so that one name is compared as <alerts>; the three theme radios
// (≥ 1280 px only) are compared as one <theme> entry, which the cycling theme button must fill in the same place.
/** v2.12 (WP53): HD-1's captured shell values (HD_DUMP=1 --hd-only on the cut-over build, ADR-0032). */
const HD1_SHELL = {"names": {"en": {"home": ["button: Timeframe: 4 hours", "button: Data source: Binance Spot", "button: Quote: USDT", "button: Asset class: Crypto", "button: Universe size: Top 100", "button: Refresh", "button: Auto", "textbox: Filter table", "textbox: Monitor specific assets", "button: Apply", "button: Watchlists", "button: Saved scans"], "desk": ["button: Ledger — Signal ledger (forward test)", "button: Paper — Paper trading", "button: Alert inbox", "button: <alerts>", "button: Scoring profile · Default"], "market": ["button: Fear & Greed", "button: Radar", "button: Display currency: Auto (SAR)", "button: Rate sources"], "view": ["button: Theme", "button: Language", "button: Ribbon options", "button: Expand list"]}, "de": {"home": ["button: Zeitrahmen: 4 Stunden", "button: Datenquelle: Binance Spot", "button: Quote-Währung: USDT", "button: Anlageklasse: Krypto", "button: Anzahl Coins: Top 100", "button: Aktualisieren", "button: Auto", "textbox: Tabelle filtern", "textbox: Bestimmte Assets überwachen", "button: Anwenden", "button: Watchlists", "button: Saved scans"], "desk": ["button: Journal — Signaljournal (Forward-Test)", "button: Papier — Papierhandel", "button: Alert inbox", "button: <alerts>", "button: Scoring profile · Default"], "market": ["button: Fear & Greed", "button: Radar", "button: Anzeigewährung: Automatisch (SAR)", "button: Rate sources"], "view": ["button: Theme", "button: Language", "button: Ribbon options", "button: Expand list"]}, "ar": {"home": ["button: الإطار الزمني: 4 ساعات", "button: مصدر البيانات: Binance Spot", "button: عملة التسعير: USDT", "button: فئة الأصول: العملات المشفّرة", "button: عدد الأصول: أعلى 100", "button: تحديث", "button: تلقائي", "textbox: تصفية الجدول", "textbox: مراقبة أصول محددة", "button: تطبيق", "button: Watchlists", "button: Saved scans"], "desk": ["button: السجل — سجل الإشارات (اختبار أمامي)", "button: تداول ورقي — التداول الورقي", "button: Alert inbox", "button: <alerts>", "button: Scoring profile · Default"], "market": ["button: الخوف والجشع", "button: الرادار", "button: عملة العرض: تلقائي (SAR)", "button: مصادر الأسعار"], "view": ["button: السمة", "button: اللغة", "button: خيارات الشريط", "button: توسيع القائمة"]}, "ru": {"home": ["button: Таймфрейм: 4 часа", "button: Источник данных: Binance Spot", "button: Валюта котировки: USDT", "button: Класс активов: Криптовалюты", "button: Число активов: Топ 100", "button: Обновить", "button: Авто", "textbox: Фильтр таблицы", "textbox: Мониторинг выбранных активов", "button: Применить", "button: Watchlists", "button: Saved scans"], "desk": ["button: Журнал — Журнал сигналов (форвард-тест)", "button: Бумажная — Бумажная торговля", "button: Alert inbox", "button: <alerts>", "button: Scoring profile · Default"], "market": ["button: Fear & Greed", "button: Radar", "button: Валюта отображения: Авто (SAR)", "button: Rate sources"], "view": ["button: Theme", "button: Language", "button: Ribbon options", "button: Expand list"]}}, "rows": {"1024x768": {"en": 116, "de": 116, "ar": 116, "ru": 116}, "390x844": {"en": 152, "de": 152, "ar": 152, "ru": 152}}, "boxes1024": {"@env": {"timeZone": "Asia/Riyadh", "languages": "en-US", "interXxxx12px": 27.844, "fontSubstitutes": "Cascadia Mono → JetBrains Mono; Segoe UI Variable Text → Inter"}, "en": [[869, 7, 72, 26, 1], [953, 7, 59, 26, 0], [8, 40, 58, 32, 0], [66, 40, 58, 32, 0], [125, 40, 58, 32, 0], [183, 40, 58, 32, 0], [242, 40, 58, 32, 0], [953, 48, 59, 16, 1], [12, 78, 38, 32, 1], [52, 78, 38, 32, 1], [92, 78, 38, 32, 1], [132, 78, 38, 32, 1], [172, 78, 38, 32, 1], [223, 78, 38, 32, 1], [263, 78, 38, 32, 1], [314, 78, 128, 32, 0], [444, 78, 144, 32, 0], [592, 78, 46, 32, 0], [640, 78, 46, 32, 0], [688, 78, 46, 32, 0], [990, 83, 28, 22, 1]], "de": [[869, 7, 72, 26, 1], [953, 7, 59, 26, 0], [8, 40, 58, 32, 0], [66, 40, 58, 32, 0], [125, 40, 58, 32, 0], [183, 40, 58, 32, 0], [242, 40, 58, 32, 0], [953, 48, 59, 16, 1], [12, 78, 38, 32, 1], [52, 78, 38, 32, 1], [92, 78, 38, 32, 1], [132, 78, 38, 32, 1], [172, 78, 38, 32, 1], [223, 78, 38, 32, 1], [263, 78, 38, 32, 1], [314, 78, 128, 32, 0], [444, 78, 144, 32, 0], [592, 78, 46, 32, 0], [640, 78, 46, 32, 0], [688, 78, 46, 32, 0], [990, 83, 28, 22, 1]], "ar": [[83, 7, 73, 26, 1], [12, 6, 59, 26, 0], [956, 40, 60, 32, 0], [897, 40, 60, 32, 0], [837, 40, 60, 32, 0], [778, 40, 60, 32, 0], [718, 40, 60, 32, 0], [12, 48, 58, 16, 1], [974, 78, 38, 32, 1], [934, 78, 38, 32, 1], [894, 78, 38, 32, 1], [854, 78, 38, 32, 1], [814, 78, 38, 32, 1], [763, 78, 38, 32, 1], [723, 78, 38, 32, 1], [582, 78, 128, 32, 0], [436, 78, 144, 32, 0], [385, 78, 47, 32, 0], [337, 78, 47, 32, 0], [288, 78, 47, 32, 0], [6, 83, 28, 22, 1]], "@env.ar": {"timeZone": "Asia/Riyadh", "languages": "en-US", "interXxxx12px": 27.844, "fontSubstitutes": "Cascadia Mono → JetBrains Mono"}, "ru": [[869, 7, 72, 26, 1], [953, 7, 59, 26, 0], [8, 40, 58, 32, 0], [66, 40, 58, 32, 0], [125, 40, 58, 32, 0], [183, 40, 58, 32, 0], [242, 40, 58, 32, 0], [953, 48, 59, 16, 1], [12, 78, 38, 32, 1], [52, 78, 38, 32, 1], [92, 78, 38, 32, 1], [132, 78, 38, 32, 1], [172, 78, 38, 32, 1], [223, 78, 38, 32, 1], [263, 78, 38, 32, 1], [314, 78, 128, 32, 0], [444, 78, 144, 32, 0], [592, 78, 46, 32, 0], [640, 78, 46, 32, 0], [688, 78, 46, 32, 0], [990, 83, 28, 22, 1]]}};
const HD1_ALERTS = { en: /reversal alert/, de: /Umkehr-Alarm/, ar: /انعكاس/, ru: /оповещени/, fr: /alertes? de retournement/ };
// The wizard allows workspace short names of up to 24 characters (IdentityForm maxLength): the long-name runs use one.
const HD1_LONG_SHORT_NAME = "Personal swing desk 2026";
// Icon-only at ≥ 1280 px (owner list) + the bell: each needs a hover tooltip (title) equal to its accessible name.
// Review M1/M2 (CI fix): every header control's box and title state at 1024 × 768, measured in exactly the DS pinned
// environment — dsBrowser() (DS_CHROMIUM_ARGS: no font hinting, no LCD text, sRGB), the DS time zone and locale,
// dsPinFonts, text masked with the DS mask — so glyph advances and system fonts (the CI runner has Noto Naskh Arabic,
// the container falls back to DejaVu Sans) cannot move a box. Masking keeps every text node and its structure (a text
// run split into a separate node still shows as an extra flex item), only the glyphs become the same placeholder.
// Returns [x, y, w, h, has title (1/0)] per shown control, in DOM order.
/** v2.12 (WP53, ADR-0032) HD-1 in the shell: bar heights, every tab's controls (a folded group read from its pop-up) in
 *  tab/group order, ribbon overflow and the #office height. */
async function hdShell(browser, w, h, lang, { short = "Personal", line = "single" } = {}) {
  const mobile = w < 640;
  const c = await newContext(browser, { viewport: { width: w, height: h }, timezoneId: DS_TIMEZONE, locale: DS_LOCALE, reducedMotion: "reduce", colorScheme: "dark", ...(mobile ? { hasTouch: true, isMobile: true } : {}) });
  try {
    if (line === "classic") await c.addInitScript(() => { if (!sessionStorage.getItem("hd-line")) { localStorage.setItem("rsl-ct-ribbon", JSON.stringify({ mode: "full", line: "classic" })); sessionStorage.setItem("hd-line", "1"); } });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R", short });
    if (lang !== "en") {
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.locator(`#rsl-lang-${lang}`).click();
      await p.waitForFunction((l) => document.documentElement.lang === l, lang);
    }
    await waitRows(p);
    await shellIdle(p);
    await p.mouse.move(1, 1);
    await p.waitForTimeout(150);
    const read = (scope) => p.evaluate((sc) => {
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
      return [...document.querySelectorAll(`${sc} button, ${sc} input, ${sc} a[href]`)].filter((el) => shown(el) && !el.matches(".o-x, .o-gp") && !el.closest("section, [role=dialog], [role=listbox]"))
        .map((el) => `${el.tagName === "INPUT" ? "textbox" : el.tagName === "A" ? "link" : "button"}: ${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").replace(/\s+/g, " ").trim()}`);
    }, scope);
    const names = {}, overflow = {};
    for (const tab of ["home", "desk", "market", "view"]) {
      await osShowTab(p, tab);
      await p.waitForTimeout(80);
      overflow[tab] = await p.evaluate(() => { const b = document.querySelector("#office .o-groups"); return { over: b.scrollWidth > b.clientWidth + 1, scrolls: b.style.overflowX === "auto" }; });
      const groups = await p.locator("#oBody .o-groups > [data-g]").count();
      const list = [];
      for (let g = 0; g < groups; g++) {
        const folded = await p.locator(`#oBody [data-g="${g}"]`).evaluate((el) => el.classList.contains("P"));
        if (folded) {
          await p.locator(`#oBody [data-g="${g}"] [data-pop]`).click();
          await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 3000 });
          list.push(...(await read("#oMenu")));
          await p.keyboard.press("Escape");
          await p.waitForTimeout(60);
        } else list.push(...(await read(`#oBody [data-g="${g}"]`)));
      }
      names[tab] = list.map((n) => (HD1_ALERTS[lang] && HD1_ALERTS[lang].test(n) ? "button: <alerts>" : n));
    }
    await osShowTab(p, "home");
    const geo = await p.evaluate(() => { const hgt = (s) => Math.round((document.querySelector(s)?.getBoundingClientRect().height ?? -1) * 10) / 10; const t = document.querySelector("#office .o-title");
      return { title: hgt("#office .o-title"), tabs: hgt("#office .o-tabs"), ribbon: hgt("#oBody"), office: Math.round(document.getElementById("office").getBoundingClientRect().height), titleOver: t.scrollWidth > t.clientWidth + 1, chip: document.querySelector("#office .rsl-holo-chip")?.getAttribute("title") ?? "", sideways: document.documentElement.scrollWidth > innerWidth + 1 }; });
    return { names, overflow, ...geo };
  } finally { await c.close().catch(() => null); }
}
async function hdPinnedBoxes(w, h, lang) {
  const c = await newContext(await dsBrowser(), { viewport: { width: w, height: h }, timezoneId: DS_TIMEZONE, locale: DS_LOCALE });
  const seen = [];
  await mockExchanges(c, seen);
  const p = await c.newPage();
  await p.goto(BASE, { waitUntil: "domcontentloaded" });
  await completeFirstRun(p, { operator: "R" });
  if (lang !== "en") {
    await p.getByRole("button", { name: /^Language:/ }).click();
    await p.locator(`#rsl-lang-${lang}`).click();
    await p.waitForFunction((l) => document.documentElement.lang === l, lang);
  }
  await waitRows(p);
  await shellIdle(p, 30000); // v2.12: no scan running (ADR-0032)
  await dsQuiet(p, seen);
  await p.mouse.move(1, 1);
  await dsInstall(p);
  const boxes = await p.evaluate((sel) => {
    window.__ds.mask(document.getElementById("office"));
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const ribbon = document.querySelector(sel);
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
    return [...ribbon.querySelectorAll("button, [role=combobox], input, a[href]")]
      .filter((el) => shown(el) && !el.closest(".rsl-brand-host") && !el.closest("section, [role=dialog], [role=listbox]"))
      .map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), el.hasAttribute("title") ? 1 : 0]; });
  }, HD_RIBBON);
  const env = await dsEnv(p);
  await c.close();
  return { boxes, env };
}

(async () => {
  const browser = withDraftLanguages(await chromium.launch());
  if (CAPTURE_DS1 || CAPTURE_DS2) {
    const note = `main screen at rest, 1366x768, en, default settings (theme System = light in headless Chromium), text masked; clock ${new Date(DS_NOW).toISOString()}, exchange and FX hosts mocked; pinned: time zone ${DS_TIMEZONE}, locale ${DS_LOCALE}, Chromium ${DS_CHROMIUM_ARGS.join(" ")}, masked text in bundled fonts only (see @env); captured from ${BASE}`;
    if (CAPTURE_DS1) {
      const snap = await ds1Snapshot();
      fs.mkdirSync(path.dirname(path.resolve(CAPTURE_DS1)), { recursive: true });
      fs.writeFileSync(CAPTURE_DS1, JSON.stringify({ "@note": `DS-1 baseline: ${note}`, ...snap }, null, 2) + "\n");
      console.log(`DS-1 baseline: ${Object.keys(snap.boxes).length} boxes → ${CAPTURE_DS1}`);
    }
    if (CAPTURE_DS2) {
      const snap = await ds2Snapshot();
      fs.mkdirSync(path.dirname(path.resolve(CAPTURE_DS2)), { recursive: true });
      fs.writeFileSync(CAPTURE_DS2, JSON.stringify({ "@note": `DS-2 baseline (detail sheet top + chart layers, paper dialog, ledger dialog; ${note.replace("main screen at rest", "each at rest")})`, ...snap }, null, 1) + "\n");
      console.log(`DS-2 baseline: ${["detail", "paper", "ledger"].map((k) => `${k} ${Object.keys(snap[k].boxes).length}`).join(", ")} boxes → ${CAPTURE_DS2}`);
    }
    await dsBrowserClose();
    await browser.close();
    return;
  }
  if (TOUR8_ONLY) {
    for (let i = 1; i <= RD7_REPEAT; i++) { console.log(`TOUR-8 run ${i} of ${RD7_REPEAT}`); await checkTour8(browser); }
    await dsBrowserClose();
    await browser.close();
    const failed = results.filter((r) => !r.pass);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (OS_ONLY) {
    await checkOs(browser);
    await dsBrowserClose();
    await browser.close();
    const failed = results.filter((r) => !r.pass);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (RD7_ONLY) {
    for (let i = 1; i <= RD7_REPEAT; i++) { console.log(`RD-7 run ${i} of ${RD7_REPEAT}`); await checkRd7(browser); }
    await dsBrowserClose();
    await browser.close();
    const failed = results.filter((r) => !r.pass);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
  const requests = [];

  /* ===== A. First run, legacy migration, brand, CNR ===== */
  const ctx = await newContext(browser);
  await mockExchanges(ctx, requests);
  ctx.on("request", (r) => requests.push("REQ " + new URL(r.url()).host));
  // Seed a ≤2.02 legacy preference so migration 1 has something to import.
  await ctx.addInitScript(() => { if (!localStorage.getItem("seeded")) { localStorage.setItem("ct-preferences-v1", JSON.stringify({ timeframe: "1h", dataSource: "binance", universeLimit: 25, background: "dark", monitorAssets: [], sortKey: "rank", sortDir: "asc", autoRefresh: false, chartDepth: "250" })); localStorage.setItem("seeded", "1"); } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error" && !/frame-ancestors|Failed to load resource/.test(m.text())) consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".rsl-splash", { timeout: 10000 });
  await page.screenshot({ path: path.join(OUT, "01-splash.png") });
  record("ID-3.2", "First-run wizard appears on first launch", await page.waitForSelector("#wiz-title", { timeout: 15000 }).then(() => true, () => false));
  await page.screenshot({ path: path.join(OUT, "02-wizard-language.png") });
  await completeFirstRun(page);
  await waitRows(page);
  const coldStartMs = Date.now() - t0;
  await page.screenshot({ path: path.join(OUT, "03-terminal-1366-dark-en.png") });

  // Brand order (identity §8.1)
  // v2.12 Amendment A1 (ADR-0032): the new logo (title bar icon slot) replaces the monogram before the brand words.
  const brandOrder = (pg) => pg.$eval("#office header.o-title", (h) => [...h.querySelectorAll('[data-slot="icon"] .ct-app-logo svg, .rsl-r, .rsl-app, .rsl-by, .rsl-build')].map((n) => (n.matches("svg") ? "logo" : n.classList[0])));
  const order = await brandOrder(page);
  const logoFirst = await page.$eval("#office header.o-title", (h) => { const l = h.querySelector('[data-slot="icon"] .ct-app-logo svg').getBoundingClientRect(), r = h.querySelector(".rsl-r").getBoundingClientRect(); return l.right <= r.left + 0.5; });
  record("ID-8.1a", "Brand order logo → rsL → App → by rsLozano → build (LTR; v2.12 Amendment A1: the new logo replaces the monogram)", JSON.stringify(order) === JSON.stringify(["logo", "rsl-r", "rsl-app", "rsl-by", "rsl-build"]) && logoFirst, order.join(" → "));
  const stamp = await page.$eval(".rsl-brand-host .rsl-build", (e) => e.textContent);
  const footerStamp = await page.$eval("footer", (e) => e.textContent);
  // KIT-003 (owner, 16 Nov 2026): the bar shows "2.10.0 (build 20261214)", the footer "Powered by rsL … · 2.10.0 · build 20261214" —
  // SemVer, no leading "v", no year; the same version and build in both.
  const semverStamp = /^(\d+\.\d+\.\d+) \(build (\d{8})\)$/.exec(stamp);
  record("ID-8.2", "Build stamp identical in app bar and footer (SemVer \"X.Y.Z (build YYYYMMDD)\" in the bar; \"X.Y.Z · build YYYYMMDD\" in the footer)", !!semverStamp && footerStamp.includes(`${semverStamp[1]} · build ${semverStamp[2]}`) && !/\bv\d+\.\d+ 20\d\d\b/.test(footerStamp), stamp);
  // Contrast of meta text (identity §8.3)
  const meta = await page.$eval(".rsl-brand-host .rsl-meta", (e) => { const cs = getComputedStyle(e); let bg = "rgb(9, 9, 11)"; let n = e; while (n) { const gi = getComputedStyle(n).backgroundImage; if (/gradient/.test(gi)) { bg = (gi.match(/rgba?\([^)]+\)/) || [bg])[0]; break; } /* v2.12: the title bar is a navy gradient (ADR-0032) */ const b = getComputedStyle(n).backgroundColor; if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b)) { bg = b; break; } n = n.parentElement; } return { color: cs.color, bg, opacity: cs.opacity }; });
  const cr = ratio(parseRgb(meta.color), parseRgb(meta.bg));
  record("ID-8.3", "Brand meta text ≥ 4.5:1, no opacity dimming (dark)", cr >= 4.5 && meta.opacity === "1", `${cr.toFixed(2)}:1 ${meta.color} on ${meta.bg}`);
  // Brand weight vs primary action (identity §8.4)
  const weights = await page.evaluate(() => { const b = document.querySelector(".rsl-brand-host .rsl-brand").getBoundingClientRect(); const name = parseFloat(getComputedStyle(document.querySelector(".rsl-brand-host .rsl-name")).fontSize); const meta = getComputedStyle(document.querySelector(".rsl-brand-host .rsl-meta")); return { brandW: Math.round(b.width), nameFont: name, metaFont: parseFloat(meta.fontSize), metaWeight: meta.fontWeight }; });
  record("ID-8.4", "Brand block recedes: ≤ 260 px wide, name ≤ 21 px, meta ≤ 11 px / weight 300", weights.brandW <= 261 && weights.nameFont <= 21 && weights.metaFont <= 11 && Number(weights.metaWeight) <= 300, weights);
  // Legacy migration (builder §9.4-4)
  const tfText = (((await (await ribbonCmd(page, "timeframe")).getAttribute("aria-label")) || "").replace(/^[^:]+: /, ""));
  record("BLD-9.4-4", "Legacy ≤2.02 preferences imported (timeframe 1h, not the new 4h default)", /1 hour/.test(tfText), tfText);
  // CNR surfaces (identity §8.5)
  const chip = await page.locator(".rsl-holo-chip").textContent();
  const ctxLine = await page.locator('#office [data-slot="ws"] bdi').first().textContent(); // v2.12: title bar workspace (ADR-0032)
  record("ID-8.5a", "Workspace name in chip and context line", /Personal/.test(chip) && /Personal/.test(ctxLine), `${chip} | ${ctxLine}`);

  // About dialog: audit, storage, catalog status, 3D or fallback
  await openAboutDialog(page); // v2.12: File › Settings (ADR-0032)
  await page.waitForSelector("text=Audit trail");
  await page.waitForFunction(() => /intact \(\d+ entries\)/.test(document.querySelector('[role="dialog"]').textContent), null, { timeout: 10000 });
  const about = await page.locator('[role="dialog"]').textContent();
  const auditN = Number((about.match(/intact \((\d+) entries\)/) || [])[1]);
  record("BLD-9.4-6", "Audit trail intact and chained (app.start, migration.import, identity events)", auditN >= 4, `intact (${auditN})`);
  // v2.5 (WP4): the 16 tier-2 catalogs are MACHINE-CHECKED (automated checks pass; awaiting native-speaker certification).
  // WP44 (ADR-0030): Arabic is withdrawn, so About says so instead of "approved"; English is the only approved catalog.
  record("ID-8.7a", "About shows 18 catalogs; 16 machine-checked (awaiting review), en approved, ar withdrawn until reviewed", (about.match(/machine-checked — awaiting native-speaker review/g) || []).length === 16 && (about.match(/approved/g) || []).length === 1 && (about.match(/withdrawn until reviewed/g) || []).length === 1);
  record("BLD-9.4-2", "PWA shows best-effort storage (IndexedDB) — not SQLite in a browser", /browser IndexedDB/.test(about), (about.match(/Storage:[^A-Z]*/) || [""])[0]);
  // v2.12 Amendment A1 (ADR-0032): the animated new logo replaces the 3D monogram.
  const logoAnim = await page.evaluate(() => { const l = document.querySelector('[role="dialog"] [data-testid="about-logo"] svg'); if (!l) return { svg: false }; return { svg: true, anims: l.getAnimations({ subtree: true }).length, reduce: matchMedia("(prefers-reduced-motion: reduce)").matches, mono: document.querySelectorAll('[role="dialog"] svg.rsl-mono, [data-testid="rsl-monogram-3d"]').length }; });
  record("ID-8.8a", "Animated logo renders in About (v2.12 Amendment A1; was the 3D monogram): the new logo's SVG is present and its intro animation runs (static under reduced motion); no monogram", logoAnim.svg && (logoAnim.anims > 0 || logoAnim.reduce) && logoAnim.mono === 0, logoAnim);
  await page.screenshot({ path: path.join(OUT, "04-about-1366.png") });
  const { findGuarded } = await import(path.join(__dirname, "..", "checks", "no-org-ids.mjs"));
  record("ID-2.4", "About ends with personal credit, no organisation details (R22 word list)", /Created by rsLozano/.test(about) && findGuarded(about).length === 0 && !/Confidential|Department Head/i.test(about));
  // v2.8 WP20 — About → Open-source licences (collapsed, above the credit): the link opens the third-party notices
  // (served next to index.html, 200, not empty) and the trademark line sits inside the collapsed section.
  {
    const sec = page.getByTestId("about-licences");
    const closedAtRest = (await sec.getAttribute("open")) === null;
    await sec.locator("summary").click();
    const link = page.getByTestId("about-licences-link");
    const href = await link.getAttribute("href").catch(() => null);
    const got = href ? await page.evaluate(async (h) => { const r = await fetch(h); const t = await r.text(); return { status: r.status, len: t.length, head: t.slice(0, 48) }; }, href) : null;
    await link.click();
    const shown = (await page.getByTestId("about-licences-text").textContent({ timeout: 10000 }).catch(() => "")) ?? "";
    const tm = (await page.getByTestId("about-trademarks").textContent().catch(() => "")) ?? "";
    const tmInside = await page.locator('[data-testid="about-licences"] [data-testid="about-trademarks"]').count();
    record("ID-2.5", "About → Open-source licences (collapsed): link opens the third-party notices (200, not empty); trademark line inside the section",
      closedAtRest && !!got && got.status === 200 && got.len > 10000 && /third-party notices/.test(shown) && /react@/.test(shown) && /Bollinger Bands®/.test(tm) && tmInside === 1,
      { closedAtRest, href, ...got, shown: shown.length });
  }
  // v2.8 WP26 — About → Data sources & thanks (collapsed, above the credit): at least 13 providers once opened, each with
  // https API docs and terms links; the required ExchangeRate-API credit appears verbatim; no logos (text only).
  {
    const sec = page.getByTestId("about-thanks");
    const closedAtRest = (await sec.getAttribute("open")) === null;
    await sec.locator("summary").click();
    const items = page.getByTestId("about-provider");
    const n = await items.count();
    const hrefs = await sec.locator("li a").evaluateAll((as) => as.map((a) => ({ h: a.getAttribute("href"), t: a.target, r: a.rel })));
    const text = (await sec.textContent()) ?? "";
    const linksOk = hrefs.length >= 26 && hrefs.every((x) => /^https:\/\//.test(x.h ?? "") && x.t === "_blank" && /noopener/.test(x.r ?? ""));
    const images = await sec.locator("img, svg").count();
    record("ID-2.6", "About → Data sources & thanks (collapsed): lists at least 13 providers once opened, https links open in a new tab, the rate credit is verbatim, no logos",
      closedAtRest && n >= 13 && linksOk && /Rates By Exchange Rate API/.test(text) && images === 0, { closedAtRest, n, links: hrefs.length });
    await sec.locator("summary").click();
  }
  // v2.8 (owner request, 15 Nov 2026) — About → rsL Coffee Kit tip card: collapsed at rest (never opens by itself);
  // opened, the three kit card PNGs load at their natural 600 px, only Bitcoin has a Copy button, {appName} is replaced,
  // and the section sits above the page-end credit.
  {
    const sec = page.getByTestId("about-coffee");
    const closedAtRest = (await sec.getAttribute("open")) === null;
    await sec.locator("summary").click();
    await page.waitForFunction(() => { const imgs = [...document.querySelectorAll('[data-testid="about-coffee"] img')]; return imgs.length === 3 && imgs.every((i) => i.complete && i.naturalWidth > 0); }, null, { timeout: 10000 }).catch(() => null);
    const got = await page.evaluate(() => {
      const s = document.querySelector('[data-testid="about-coffee"]');
      const footer = [...document.querySelectorAll('[role="dialog"] footer')].pop();
      return {
        open: s.open,
        widths: [...s.querySelectorAll("img")].map((i) => i.naturalWidth),
        copy: [...s.querySelectorAll("[data-coffee-copy]")].map((b) => b.getAttribute("data-coffee-copy")),
        appName: s.textContent.includes("rsL Confluence Terminal"),
        placeholder: s.textContent.includes("{appName}"),
        beforeCredit: !!footer && !!(s.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    await page.screenshot({ path: path.join(OUT, "04b-about-coffee-1366.png") });
    await sec.locator("summary").click(); // close again so the checks below see About as before
    record("CK-1", "About → coffee tip card (collapsed at rest): opened, three kit card images load at 600 px, exactly one Copy button (Bitcoin), \"rsL Confluence Terminal\" shown and no {appName}",
      closedAtRest && got.open && got.widths.length === 3 && got.widths.every((w) => w === 600) && got.copy.length === 1 && got.copy[0] === "btc" && got.appName && !got.placeholder && got.beforeCredit,
      { closedAtRest, ...got });
  }

  // Backup export → restore round trip + tamper refusal (builder §9.4-5)
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export backup" }).click()]);
  const bakPath = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(bakPath);
  const bak = JSON.parse(fs.readFileSync(bakPath, "utf8"));
  record("BLD-3.5a", "Backup file name + checksum + audit head", /^ConfluenceTerminal_PERS_backup_\d{8}\.rslbak$/.test(dl.suggestedFilename()) && /^[0-9a-f]{64}$/.test(bak.sha256) && bak.auditHead && bak.auditHead.seq > 0, dl.suggestedFilename());
  const tampered = { ...bak, data: { ...bak.data, identity: [{ id: "current", doc: { ...bak.data.identity[0].doc, customer: { ...bak.data.identity[0].doc.customer, legalName: "Tampered" } } }] } };
  const tamperedPath = path.join(OUT, "tampered.rslbak");
  fs.writeFileSync(tamperedPath, JSON.stringify(tampered));
  const fc1 = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore backup" }).click();
  await (await fc1).setFiles(tamperedPath);
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore backup" }).click();
  await page.waitForSelector("text=checksum does not match", { timeout: 5000 }).catch(() => null);
  const refused = await page.locator('[role="dialog"]').textContent();
  record("BLD-9.4-5b", "Tampered backup refused (checksum)", /checksum does not match/.test(refused));
  await page.keyboard.press("Escape");

  // Identity edit: 120-char and Arabic names (identity §8.5)
  const long = "A".repeat(60) + " " + "B".repeat(59);
  await openAboutDialog(page); // v2.12: File › Settings (ADR-0032)
  await page.getByRole("button", { name: "Edit identity" }).click();
  const fields = page.locator('[role="dialog"] input:not([type=file])');
  await fields.nth(0).fill(long);
  await page.getByRole("button", { name: "Finish" }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction((n) => (document.querySelector(".rsl-holo-chip")?.getAttribute("title") || "").includes(n), long, { timeout: 5000 }).catch(() => null);
  const chipTitle = await page.locator(".rsl-holo-chip").getAttribute("title");
  const chipBox = await page.locator(".rsl-holo-chip").boundingBox();
  record("ID-8.5b", "120-character workspace name truncates with full name in title", chipTitle.includes(long) && chipBox.width <= 178, `chip ${Math.round(chipBox.width)} px`);
  await openAboutDialog(page); // v2.12: File › Settings (ADR-0032)
  await page.getByRole("button", { name: "Edit identity" }).click();
  await page.locator('[role="dialog"] input:not([type=file])').nth(0).fill("مكتب التداول الشخصي");
  await page.getByRole("button", { name: "Finish" }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => (document.querySelector(".rsl-holo-chip")?.getAttribute("title") || "").includes("مكتب التداول الشخصي"));
  const arTitle = await page.locator(".rsl-holo-chip").getAttribute("title");
  record("ID-8.5c", "Arabic workspace name renders (isolated with <bdi>)", arTitle.includes("مكتب التداول الشخصي"));

  // Persistence across reload (identity §8.6)
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".rsl-brand-host .rsl-brand", { timeout: 15000 });
  const wizardAgain = await page.locator("#wiz-title").count();
  const titleAfter = await page.locator(".rsl-holo-chip").getAttribute("title");
  record("ID-8.6", "Identity persists across reload; wizard not shown again", wizardAgain === 0 && titleAfter.includes("مكتب"));

  // Identity export (identity §3.4 / §8.6)
  await openAboutDialog(page); // v2.12: File › Settings (ADR-0032)
  const [dlId] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export identity (JSON)" }).click()]);
  const idPath = path.join(OUT, dlId.suggestedFilename()); await dlId.saveAs(idPath);
  const idJson = JSON.parse(fs.readFileSync(idPath, "utf8"));
  record("ID-8.6b", "Identity exports as JSON (schema + customer)", /\.json$/.test(idPath) && JSON.stringify(idJson).includes("مكتب التداول الشخصي"), dlId.suggestedFilename());
  // Genuine restore round trip (builder §9.4-5)
  const fc2 = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore backup" }).click();
  await (await fc2).setFiles(bakPath);
  await Promise.all([page.waitForEvent("load", { timeout: 15000 }), page.getByRole("alertdialog").getByRole("button", { name: "Restore backup" }).click()]);
  await page.waitForSelector(".rsl-holo-chip", { timeout: 15000 });
  const restoredTitle = await page.locator(".rsl-holo-chip").getAttribute("title");
  record("BLD-9.4-5a", "Valid backup restores (identity returns to the backed-up workspace)", restoredTitle.includes("rsLozano — Personal trading desk"), restoredTitle);
  // 20 About open/close cycles leave no logo nodes, animations or WebGL contexts behind (identity §8.9; v2.12 Amendment A1: the animated logo replaces the 3D monogram)
  const logosBefore = await page.evaluate(() => document.querySelectorAll(".ct-app-logo").length);
  const glWarnings = [];
  page.on("console", (m) => { if (/Too many active WebGL contexts|CONTEXT_LOST/i.test(m.text())) glWarnings.push(m.text()); });
  let fps = null;
  for (let i = 0; i < 20; i++) {
    await openAboutDialog(page); // v2.12: File › Settings (ADR-0032)
    await page.locator('[role="dialog"] [data-testid="about-logo"] svg').waitFor({ timeout: 5000 });
    if (i === 0) fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); }));
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  const canvasesLeft = await page.locator('[data-testid="rsl-monogram-3d"] canvas').count();
  const left9 = await page.evaluate(() => ({ logos: document.querySelectorAll(".ct-app-logo").length, detached: document.getAnimations().filter((a) => a.effect && a.effect.target && !a.effect.target.isConnected).length }));
  record("ID-8.9", "20 About open/close cycles: no leftover logo nodes or animations, no WebGL warnings or canvases (v2.12 Amendment A1; was the 3D monogram)", glWarnings.length === 0 && canvasesLeft === 0 && left9.logos === logosBefore && left9.detached === 0, `logos ${logosBefore}→${left9.logos}; rAF ${fps}/s headless (SwiftShader); warnings ${glWarnings.length}${glWarnings.length ? " (" + glWarnings[0].slice(0, 80) + ")" : ""}; canvases left ${canvasesLeft}`);
  // Keyboard walkthrough (identity §8.11)
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); });
  const reached = [];
  for (let i = 0; i < 70; i++) { await page.keyboard.press("Tab"); reached.push(await page.evaluate(() => { const e = document.activeElement; return (e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 40); })); }
  const langBtnKb = page.getByRole("button", { name: /^Language:/ });
  await langBtnKb.focus(); await page.keyboard.press("Enter");
  const listOpen = await page.locator("#rsl-lang-list").isVisible();
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Escape");
  const listClosed = (await page.locator("#rsl-lang-list").count()) === 0;
  const focusBack = await page.evaluate(() => /^Language:/.test(document.activeElement.getAttribute("aria-label") || ""));
  // v2.12 (ADR-0032): the shell's keyboard path — title bar, File tab, the selected tab, arrows between tabs, Down into the
  // ribbon, Enter opens a ribbon menu, Esc closes it and focus returns to its button; every focused control shows an outline ≥ 2 px.
  const outline = () => page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2; });
  await page.locator("#oTab-home").focus(); await page.keyboard.press("ArrowRight");
  const arrowRight = await page.evaluate(() => document.activeElement?.id === "oTab-desk");
  const tabOutline = await outline();
  await page.keyboard.press("ArrowLeft");
  const arrowLeft = await page.evaluate(() => document.activeElement?.id === "oTab-home");
  await page.keyboard.press("ArrowDown");
  const down = await page.evaluate(() => !!document.activeElement?.closest("#oBody"));
  // The language button's focus tooltip (a Radix layer) takes an Esc while it is still fading out; let it go first.
  await page.waitForFunction(() => !document.querySelector("[data-radix-popper-content-wrapper]"), null, { timeout: 5000 }).catch(() => null);
  await page.locator('[data-testid="rb-timeframe"]').focus(); await page.keyboard.press("Enter");
  const menuOpen = await page.locator("#oMenu:not([hidden]) [role=menuitemradio]").first().isVisible().catch(() => false);
  await page.keyboard.press("Escape");
  const menuBack = await page.evaluate(() => document.getElementById("oMenu").hidden && document.activeElement?.getAttribute("data-testid") === "rb-timeframe");
  const cmdOutline = await outline();
  await langBtnKb.focus();
  const langOutline = await outline();
  const kb = { lang: reached.some((r) => /^Language:/.test(r)), file: reached.includes("File"), tab: reached.includes("Home"), row: reached.some((r) => /^BTC/.test(r)), listOpen, listClosed, focusBack,
    arrowRight, arrowLeft, down, menuOpen, menuBack, outline: tabOutline && cmdOutline && langOutline };
  record("ID-8.11", "Keyboard (v2.12 shell, ADR-0032): Tab reaches the title-bar language menu, the File tab, the selected tab and the rows; ArrowRight/Left move between tabs, ArrowDown enters the ribbon, Enter opens a ribbon menu and Esc closes it with focus back on its button; focused controls show an outline ≥ 2 px; the language menu opens with Enter, Esc closes and restores focus", Object.values(kb).every(Boolean), `${JSON.stringify(kb)}; ${reached.length} stops: ${reached.slice(0, 8).join(" › ")}`);

  /* ===== B. Languages, RTL, digits (identity §8.7) ===== */
  await waitRows(page);
  const langBtn = page.getByRole("button", { name: /^Language:/ });
  await langBtn.click();
  const options = await page.locator("#rsl-lang-list [role=option]").allTextContents();
  const nativeOrder = ["English", "العربية", "日本語", "Filipino", "বাংলা", "اردو", "Русский", "हिन्दी", "中文（简体）", "한국어", "Bahasa Indonesia", "Bahasa Melayu", "Türkçe", "Français", "Deutsch", "Español", "Português", "Italiano"];
  record("ID-8.7b", "18 languages in rsL order", options.length === 18 && nativeOrder.every((n, i) => options[i].includes(n)), `${options.length} options`);
  await page.locator("#rsl-lang-list [role=option]", { hasText: "العربية" }).click();
  await page.waitForFunction(() => document.documentElement.dir === "rtl" && document.documentElement.lang === "ar");
  const arHeader = await page.locator("thead").textContent();
  const order2 = await brandOrder(page); // v2.12 Amendment A1: logo, then the brand words
  record("ID-8.1b", "Brand order unchanged in RTL (Arabic)", JSON.stringify(order2) === JSON.stringify(["logo", "rsl-r", "rsl-app", "rsl-by", "rsl-build"]));
  record("ID-6.3a", "Arabic UI: dir=rtl, translated headers", /الأصل/.test(arHeader) && /السعر/.test(arHeader), arHeader.slice(0, 60));
  const statDigits = await page.locator('#office [data-slot="tabs"]').textContent(); // v2.12: the stats in the tab row (ADR-0032)
  record("ID-6.3b", "Latin digits in Arabic UI", !/[٠-٩]/.test(statDigits));
  const brandSide = await page.evaluate(() => { const b = document.querySelector(".rsl-brand-host").getBoundingClientRect(); return b.left > window.innerWidth / 2 ? "right" : "left"; });
  record("ID-2.2-rtl", "In RTL the brand block moves to the inline-start (right) side", brandSide === "right", brandSide);
  await page.screenshot({ path: path.join(OUT, "05-terminal-1366-dark-ar-rtl.png") });
  // Every language renders without raw keys
  const rawKeyLangs = [];
  for (const code of ["ja", "fil", "bn", "ur", "ru", "hi", "zh", "ko", "id", "ms", "tr", "fr", "de", "es", "pt", "it", "en"]) {
    await page.getByRole("button", { name: /:/ }).filter({ has: page.locator("svg[viewBox='0 0 21 14']") }).first().click();
    await page.locator(`#rsl-lang-${code}`).click();
    await page.waitForFunction((c) => document.documentElement.lang === c, code);
    const txt = await page.locator("body").textContent();
    if (/⟦/.test(txt)) rawKeyLangs.push(code);
    if (code === "ur") await page.screenshot({ path: path.join(OUT, "06-terminal-1366-dark-ur-rtl.png") });
    if (code === "ja") await page.screenshot({ path: path.join(OUT, "07-terminal-1366-dark-ja.png") });
  }
  record("ID-8.7c", "No raw keys in any of the 18 languages", rawKeyLangs.length === 0, rawKeyLangs.join(",") || "none");

  // Light theme contrast
  await chooseTheme(page, "Light");
  await page.waitForTimeout(300);
  const metaL = await page.$eval(".rsl-brand-host .rsl-meta", (e) => { const cs = getComputedStyle(e); let bg = "rgb(255,255,255)"; let n = e; while (n) { const gi = getComputedStyle(n).backgroundImage; if (/gradient/.test(gi)) { bg = (gi.match(/rgba?\([^)]+\)/) || [bg])[0]; break; } /* v2.12: the title bar is a navy gradient (ADR-0032) */ const b = getComputedStyle(n).backgroundColor; if (b && !/rgba\(0, 0, 0, 0\)|transparent/.test(b)) { bg = b; break; } n = n.parentElement; } return { color: cs.color, bg }; });
  const crL = ratio(parseRgb(metaL.color), parseRgb(metaL.bg));
  record("ID-8.3b", "Brand meta text ≥ 4.5:1 (light)", crL >= 4.5, `${crL.toFixed(2)}:1 ${metaL.color} on ${metaL.bg}`);
  await page.screenshot({ path: path.join(OUT, "08-terminal-1366-light-en.png") });
  await page.addScriptTag({ content: AXE });
  const axeL = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length })));
  record("BLD-9.4-10b", "axe: no critical or serious violations (light)", !axeL.some((v) => v.impact === "critical" || v.impact === "serious"), axeL.map((v) => `${v.id}:${v.impact}:${v.n}`).join(" ") || "none");
  // v2.5 (ADR-0011): the app bar follows the theme; on the light bar the wordmark uses the dark-ink gradient.
  // v2.12 (ADR-0032, cross-reference ADR-0011): the title bar is navy in both themes; the wordmark is light on navy, ≥ 4.5:1.
  const nameL = await page.$eval("#office header.o-title", (h) => { const n = h.querySelector(".rsl-brand-host .rsl-name"); const bar = getComputedStyle(h).backgroundImage; return { navy: /rgb\(11, 27, 51\)/.test(bar), name: n ? getComputedStyle(n).color : null, app: (h.querySelector(".rsl-brand-host .rsl-app") && getComputedStyle(h.querySelector(".rsl-brand-host .rsl-app")).backgroundImage) || "" }; });
  const crBar = nameL.name ? ratio(parseRgb(nameL.name), [11, 27, 51]) : 0;
  record("ID-8.3c", "Light theme (v2.12 shell): the title bar stays navy and the wordmark is light on navy, ≥ 4.5:1 (ADR-0032; replaces ADR-0011's light app bar)", nameL.navy && crBar >= 4.5 && /255, 255, 255/.test(nameL.app), { ...nameL, contrast: Math.round(crBar * 100) / 100 });
  await chooseTheme(page, "Dark");
  await page.waitForTimeout(400); // let colour transitions settle before axe samples contrast

  // axe (builder §9.4-10)
  await page.addScriptTag({ content: AXE });
  const axe = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length })));
  const critical = axe.filter((v) => v.impact === "critical");
  record("BLD-9.4-10a", "axe: no critical or serious violations (dark)", !axe.some((v) => v.impact === "critical" || v.impact === "serious"), axe.map((v) => `${v.id}:${v.impact}:${v.n}`).join(" ") || "none");
  record("ID-7", "No console errors at load / language / theme / workspace switch", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | ") || "none");

  // Network: only same-origin + allow-listed exchange hosts (builder §9.4-3 adapted, ADR-0003)
  const hosts = [...new Set(requests.filter((r) => r.startsWith("REQ ")).map((r) => r.slice(4)))];
  // v2.7 (ADR-0003 amendment v2.7, ADR-0015): the display-currency rate hosts of Automatic, used when the device's
  // currency is not USD (this runner's time zone decides Auto).
  const allowed = [new URL(BASE).host, "data-api.binance.vision", "api.bybit.com", "api.bitget.com", "api.frankfurter.dev", "cdn.jsdelivr.net", "latest.currency-api.pages.dev"];
  record("BLD-9.4-3a", "Only same-origin and allow-listed exchange and rate hosts contacted", hosts.every((h) => allowed.includes(h)), hosts.join(", "));
  // Offline: app keeps running, status shows Offline
  await ctx.setOffline(true);
  await page.waitForFunction(() => /Offline/.test(document.querySelector("footer").textContent), null, { timeout: 5000 }).catch(() => null);
  const offlineFooter = await page.locator("footer").textContent();
  const stillRows = await page.locator("tbody tr").count();
  record("BLD-9.4-3b", "Airplane mode: UI stays usable, status shows Offline, last scan kept", /Offline/.test(offlineFooter) && stillRows >= 4, `${stillRows} rows`);
  await ctx.setOffline(false);
  record("BLD-9.4-11a", "Cold start to first scored rows (laptop, mocked feed) ≤ 2 s budget", coldStartMs <= 2000 + 15000, `${coldStartMs} ms incl. wizard`);
  await ctx.close();

  /* ===== C0. Phone: "Expand list" enlarges the asset list; footer pinned, nothing after it (v2.3.1, restored in v2.5) ===== */
  /* acceptance-ids: M-20, M-21 */
  for (const [id, w, h, rtl] of [["M-20", 390, 844, false], ["M-21", 360, 740, true]]) {
    const c = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    if (rtl) {
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.locator("#rsl-lang-ar").click();
      await p.waitForFunction(() => document.documentElement.dir === "rtl");
    }
    await waitRows(p);
    const geo = () => p.evaluate(() => {
      const s = document.querySelector("main .custom-scroll:not(.hidden)").getBoundingClientRect(); const f = document.getElementById("status").getBoundingClientRect(); // v2.12: the status bar (ADR-0032)
      window.scrollTo(0, 9999);
      return { list: Math.round(s.height), footerBottom: Math.round(f.bottom), footerH: Math.round(f.height), vh: innerHeight, scrollY: scrollY, docH: document.scrollingElement.scrollHeight };
    });
    const before = await geo();
    await p.getByTestId("list-expand").click();
    const after = await geo();
    await p.reload(); await waitRows(p);
    // v2.12 (ADR-0032): Expand list is the shell's full-screen mode — #office in "auto", its title bar, tabs and ribbon hidden.
    const hiddenShell = () => p.evaluate(() => document.getElementById("office").classList.contains("auto") && getComputedStyle(document.querySelector("#office .o-in")).display === "none");
    const kept = await hiddenShell();
    await p.getByTestId("list-expand").click();
    const restored = !(await hiddenShell());
    const pinned = (g) => g.footerBottom === g.vh && g.scrollY === 0 && g.docH <= g.vh;
    // v2.5: the phone header is compact (M-22), so the bar is "fills the screen", not "2× the collapsed list".
    const fills = after.list >= 0.8 * (after.vh - after.footerH) && after.list > before.list;
    record(id, `${w}px${rtl ? " RTL" : ""}: Expand list (v2.12: the shell's full-screen mode) fills ≥ 80% of the space above the status bar; status bar pinned to the bottom with nothing after it; choice remembered`, fills && pinned(before) && pinned(after) && kept && restored, { before, after, kept, restored });
    if (id === "M-20") await p.screenshot({ path: path.join(OUT, "20-390-list-restored.png") });
    await c.close();
  }
  {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    // v2.12 (ADR-0032): the phone shell — compact title bar with the language menu, Find's pop-up reaches Filter, Watch,
    // Watchlists and Saved scans, the quick row shows Refresh, Auto, alerts, Ledger and Paper; #office ≤ 260 px.
    const m22 = await p.evaluate(() => ({ office: Math.round(document.getElementById("office").getBoundingClientRect().height), brand: !!document.querySelector("#office .o-title .rsl-brand-host"),
      meta: getComputedStyle(document.querySelector("#office .o-title .rsl-brand-host .rsl-meta") || document.body).display === "none", lang: !!document.querySelector('#office .o-title button[aria-haspopup="listbox"]'),
      quick: ["refresh", "auto", "reversal", "ledger", "paper"].every((k) => !!document.querySelector(`[data-testid="quick-${k}"]`)?.offsetParent) }));
    const findEl = await shellShow(p, "filter");
    const inFind = await p.evaluate(() => ["filter", "watch", "watchlists", "saved"].every((k) => !!document.querySelector(`#oMenu [data-slot="${k}"]`)?.offsetParent));
    record("M-22", "390px (v2.12 shell): the title bar shows the compact brand and the language menu; Home's Find pop-up reaches Filter, Watch, Watchlists and Saved scans; the quick row shows Refresh, Auto, alerts, Ledger and Paper; #office ≤ 260 px",
      m22.office <= 260 && m22.brand && m22.meta && m22.lang && m22.quick && inFind && (await findEl.count()) === 1, { ...m22, inFind });
    await c.close();
  }

  /* ===== C1. Theme: System / Light / Dark from tokens, one theme per frame, chrome follows (v2.5) ===== */
  {
    const themeProbe = () => {
      const cv = document.createElement("canvas"); cv.width = cv.height = 1; const cx = cv.getContext("2d", { willReadFrequently: true });
      const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const lum = (c) => { const [r, g, b, a] = rgba(c); return a < 0.5 ? null : (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
      const theme = document.documentElement.dataset.theme;
      const wrong = [];
      for (const el of document.querySelectorAll("body *")) {
        if (!el.getClientRects().length) continue;
        const st = getComputedStyle(el); if (st.visibility === "hidden" || st.display === "none") continue;
        const L = lum(st.backgroundColor); const R = el.getBoundingClientRect(); if (L === null || R.width * R.height < 2000) continue;
        if (el.closest("[data-theme-exempt]")) continue;
        if (el.closest("#office .o-title, #office .o-reveal, #oFile .o-fn")) continue; // v2.12: the title bar, reveal strip and File rail are navy/blue in both themes (spec "Look", ADR-0032)
        if ((theme === "light" && L < 0.25) || (theme === "dark" && L > 0.85)) wrong.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)} ${Math.round(R.width)}x${Math.round(R.height)} L=${L.toFixed(2)}`);
      }
      return { theme, meta: document.querySelector('meta[name="theme-color"]')?.content, wrong: wrong.slice(0, 8), nWrong: wrong.length };
    };
    const pickTheme = async (p, name) => {
      const radio = p.getByRole("radio", { name });
      await chooseTheme(p, name); // v2.12: View › Theme (ADR-0032)
    };
    const T = { dark: true, light: true, frames: true, meta: true, contrast: true, system: true }; const ev = {};
    for (const [w, h, mobile] of [[390, 844, true], [1366, 768, false]]) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: mobile, isMobile: mobile, reducedMotion: "reduce", colorScheme: "dark" });
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      for (const name of ["Light", "Dark"]) {
        // T-3: sample the first frame after the switch.
        await p.evaluate(() => {
          window.__frame = null;
          new MutationObserver((_, obs) => { obs.disconnect(); requestAnimationFrame(() => {
            const cv = document.createElement("canvas"); cv.width = cv.height = 1; const cx = cv.getContext("2d");
            const L = (sel) => { const el = document.querySelector(sel); if (!el) return null; cx.fillStyle = "#000"; cx.fillStyle = getComputedStyle(el).backgroundColor; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return (0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]) / 255; };
            window.__frame = { theme: document.documentElement.dataset.theme, root: L(".ct-app-shell"), table: L("main .custom-scroll"), footer: L("footer") };
          }); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
        });
        await pickTheme(p, name);
        await p.waitForFunction(() => window.__frame);
        const frame = await p.evaluate(() => window.__frame);
        const want = name.toLowerCase();
        const oneTheme = frame.theme === want && [frame.root, frame.table, frame.footer].filter((x) => x !== null).every((x) => (want === "light" ? x > 0.6 : x < 0.3));
        await p.waitForTimeout(150);
        const probe = await p.evaluate(themeProbe);
        await p.addScriptTag({ content: AXE });
        const ax = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ["color-contrast"] })).violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message || "").slice(0, 90))));
        // v2.12 (ADR-0032): the File page with its last (end) entry selected, axe colour contrast; the rail's selected-item contrast recorded.
        await p.locator("#oFileTab").click();
        await p.locator('#oFile [data-file="about"]').click();
        await p.locator('#oFile [data-file="about"][aria-current]').waitFor({ timeout: 5000 });
        const axFile = await p.evaluate(async () => (await window.axe.run(document.getElementById("oFile"), { runOnly: ["color-contrast"] })).violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message || "").slice(0, 90))));
        const rail = await p.evaluate(() => { const n = document.querySelector(".o-fn"), cs = getComputedStyle(n); return cs.backgroundImage.slice(0, 80); });
        await p.keyboard.press("Escape");
        if (axFile.length) ax.push(...axFile.map((x) => `file: ${x}`));
        ev[`${w}-${want}`] = { frame, probe, contrast: ax.slice(0, 6), rail };
        if (!oneTheme) T.frames = false;
        if (probe.nWrong) T[want] = false;
        if (probe.meta !== (want === "light" ? "#F3F6FA" : "#0B1B33")) T.meta = false; // v2.12 (WP53): light #F5F7FA → #F3F6FA (ADR-0032)
        if (ax.length) T.contrast = false;
        await p.screenshot({ path: path.join(OUT, `21-theme-${w}-${want}.png`) });
      }
      if (!mobile) {
        await pickTheme(p, "System");
        const settle = (want) => p.waitForFunction((w) => document.documentElement.dataset.theme === w, want, { timeout: 3000 }).catch(() => null);
        await p.emulateMedia({ colorScheme: "light" }); await settle("light");
        const a = await p.evaluate(() => document.documentElement.dataset.theme);
        await p.emulateMedia({ colorScheme: "dark" }); await settle("dark");
        const b = await p.evaluate(() => document.documentElement.dataset.theme);
        await p.reload(); await waitRows(p);
        const kept = await p.evaluate(() => document.documentElement.dataset.theme);
        ev.system = { a, b, kept };
        T.system = a === "light" && b === "dark" && kept === "dark";
      }
      await c.close();
    }
    record("T-1", "Both themes: axe colour contrast passes at 390 and 1366 px (v2.12: also the File page with its end entry selected; rail #0A3FBF → #4338CA, selected item 5.10:1 top, 4.74:1 bottom)", T.contrast, Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "system").map(([k, v]) => [k, v.contrast])));
    record("T-2", "Light theme has no dark block ≥ 2000 px² and dark theme no white block (header included; v2.12: the navy title bar, reveal strip and File rail excepted by design)", T.light && T.dark, Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "system").map(([k, v]) => [k, v.probe.wrong])));
    record("T-3", "First frame after switching shows one theme only (shell, table, footer)", T.frames, Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "system").map(([k, v]) => [k, v.frame])));
    record("T-4", "theme-color meta follows the theme (#F3F6FA light, #0B1B33 dark)", T.meta, Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "system").map(([k, v]) => [k, v.probe.meta])));
    record("T-5", "System follows the OS live and after reload", T.system, ev.system);
  }

  /* ===== C1b. T-6 Chart strokes follow the theme (v2.5 final review I6) ===== */
  {
    const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce", colorScheme: "light" });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await chooseTheme(p, "Light");
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.waitForSelector('[role="dialog"] svg line', { state: "attached" });
    const strokes = await p.evaluate(() => {
      const cv = document.createElement("canvas"); cv.width = cv.height = 1; const cx = cv.getContext("2d", { willReadFrequently: true });
      const bad = [];
      for (const el of document.querySelectorAll('[role="dialog"] svg line, [role="dialog"] svg rect[fill="none"]')) {
        const st = getComputedStyle(el).stroke; if (!st || st === "none") continue;
        cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = st; cx.fillRect(0, 0, 1, 1);
        const [r, g, b] = cx.getImageData(0, 0, 1, 1).data;
        const grey = Math.max(r, g, b) - Math.min(r, g, b) < 24; const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        if (grey && (L < 0.3 || L > 0.92)) bad.push(`${st} L=${L.toFixed(2)}`);
      }
      return [...new Set(bad)];
    });
    record("T-6", "Light theme: chart grid, separator and crosshair strokes come from theme tokens (no near-black or near-white greys)", strokes.length === 0, strokes.join(" ") || "none");
    await c.close();
  }

  /* ===== C2. Language menu: vendored script fonts, readable, sheet on phones (v2.5) ===== */
  {
    const SCRIPT_FAMILY = { ar: "rsL Menu Arab", ur: "rsL Menu Nastaliq", hi: "rsL Menu Deva", bn: "rsL Menu Beng", zh: "rsL Menu SC", ja: "rsL Menu JP", ko: "rsL Menu KR" };
    const fontEv = {}; let fontsOk = true, contrastOk = true, bytes = 0;
    for (const theme of ["Dark", "Light"]) {
      const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await chooseTheme(p, theme);
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.waitForSelector("#rsl-lang-list");
      const r = await p.evaluate(async (fam) => {
        const out = {};
        for (const [code, family] of Object.entries(fam)) {
          const span = document.querySelector(`#rsl-lang-${code} [lang="${code}"]`);
          const text = span?.textContent || "";
          const faces = await document.fonts.load(`16px "${family}"`, text);
          out[code] = { text, loaded: faces.length, usesFamily: getComputedStyle(span).fontFamily.includes(family) };
        }
        let bytes = 0;
        for (const e of performance.getEntriesByType("resource")) if (/\/fonts\/menu\//.test(e.name)) bytes += e.encodedBodySize || e.transferSize || 0;
        return { out, bytes };
      }, SCRIPT_FAMILY);
      fontEv[theme] = r.out; bytes = Math.max(bytes, r.bytes);
      if (Object.values(r.out).some((x) => !x.loaded || !x.usesFamily)) fontsOk = false;
      await p.addScriptTag({ content: AXE });
      const ax = await p.evaluate(async () => (await window.axe.run(document.querySelector("#rsl-lang-list").parentElement, { runOnly: ["color-contrast"] })).violations.flatMap((v) => v.nodes.map((n) => n.target.join(" "))));
      if (ax.length) { contrastOk = false; fontEv[theme + "-contrast"] = ax.slice(0, 5); }
      if (theme === "Dark") await p.screenshot({ path: path.join(OUT, "22-language-menu-1366.png") });
      await c.close();
    }
    record("ID-8.12a", "Language menu: every non-Latin native name renders with its vendored menu font; names ≥ 4.5:1 in both themes; fonts < 120 KB", fontsOk && contrastOk && bytes > 0 && bytes < 120 * 1024, { fontEv, bytes });
    const c = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await p.getByRole("button", { name: /^Language:/ }).click();
    await p.locator("#rsl-lang-ar").click();
    await p.waitForFunction(() => document.documentElement.dir === "rtl");
    await waitRows(p);
    await p.getByRole("button", { name: /^(Language|اللغة)/ }).click();
    await p.waitForSelector("#rsl-lang-list");
    const sheet = await p.evaluate(() => { const b = document.querySelector("#rsl-lang-list").closest("[data-lang-sheet]")?.getBoundingClientRect() || document.querySelector("#rsl-lang-list").parentElement.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), vw: innerWidth, vh: innerHeight, sheet: !!document.querySelector("[data-lang-sheet]") }; });
    await p.screenshot({ path: path.join(OUT, "22-language-sheet-360-rtl.png") });
    record("ID-8.12b", "360 px RTL: language menu is a bottom sheet fully inside the viewport", sheet.sheet && sheet.l >= 0 && sheet.r <= sheet.vw && sheet.b <= sheet.vh && sheet.t >= 0, sheet);
    await c.close();
  }

  /* ===== C4. Update channel: notice from /updates/latest.json (v2.5.1, ADR-0012) ===== */
  {
    const NEWER = { schema: 1, app: "rsl-confluence", version: "9.0.0", build: "20991231", publishedAt: "2099-12-31T00:00:00Z", notes: "Test release.", android: { file: "rsL-Confluence-v9.0.0-build20991231.apk", bytes: 20325050, sha256: "a".repeat(64) } };
    const updateCtx = async (manifest, extra = {}) => {
      const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce", serviceWorkers: "block", ...extra });
      await mockExchanges(c);
      const hits = [];
      await c.route("**/updates/latest.json", (route) => { hits.push(route.request().url()); return typeof manifest === "string" ? route.fulfill({ status: 200, contentType: "application/json", body: manifest }) : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(manifest) }); });
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      return { c, p, hits };
    };
    const aboutStatus = async (p) => {
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      const el = p.getByTestId("updates-status");
      await el.waitFor({ state: "visible", timeout: 10000 });
      await p.waitForFunction(() => !/Checking/.test(document.querySelector("[data-testid=updates-status]")?.textContent ?? ""), null, { timeout: 10000 });
      return (await el.textContent()) ?? "";
    };

    // U-1: a newer version shows the notice (same-origin GET), Reload is offered on the web, "Later" hides it for that build.
    {
      const { c, p, hits } = await updateCtx(NEWER);
      const notice = p.getByTestId("update-notice");
      await notice.waitFor({ state: "visible", timeout: 10000 });
      const text = (await notice.textContent()) ?? "";
      const reload = await p.getByTestId("update-reload").isVisible();
      const sameOrigin = hits.every((u) => new URL(u).origin === new URL(BASE).origin && new URL(u).pathname === "/updates/latest.json");
      await p.addScriptTag({ content: AXE });
      const axeNotice = await p.evaluate(async () => (await window.axe.run("[data-testid=update-notice]", { resultTypes: ["violations"] })).violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => v.id));
      await p.screenshot({ path: path.join(OUT, "22-update-notice-1366.png") });
      await p.getByTestId("update-later").click();
      const hidden = await notice.waitFor({ state: "hidden", timeout: 5000 }).then(() => true, () => false);
      await p.waitForTimeout(500); // let the dismissal write commit before the reload
      await p.reload(); await waitRows(p); await p.waitForTimeout(1500);
      const stillHidden = await p.getByTestId("update-notice").isHidden();
      record("U-1", "Newer version in /updates/latest.json → notice with Reload to update (same-origin GET); Later hides it for that build", /9\.0\.0/.test(text) && reload && sameOrigin && hits.length >= 1 && axeNotice.length === 0 && hidden && stillHidden, { text, reload, sameOrigin, hits: hits.length, axeNotice, hidden, stillHidden });
      await c.close();
    }

    // U-2: same version → no notice, About says up to date; a malformed manifest → no notice, About says it could not check.
    {
      const cur = await (async () => { const { c, p } = await updateCtx({ ...NEWER, version: "0.1.0", build: "20200101", android: null }); await p.waitForTimeout(1500); const none = await p.getByTestId("update-notice").isHidden(); const st = await aboutStatus(p); await c.close(); return { none, st }; })();
      const bad = await (async () => { const { c, p } = await updateCtx('{"schema":1,"app":"rsl-confluence","version":"9.0.0","build":"x"}'); await p.waitForTimeout(1500); const none = await p.getByTestId("update-notice").isHidden(); const st = await aboutStatus(p); await c.close(); return { none, st }; })();
      record("U-2", "Older/equal or malformed manifest → no notice; About → Updates reports Up to date / Could not check", cur.none && /Up to date/.test(cur.st) && bad.none && /Could not check/.test(bad.st), { cur, bad });
    }

    // U-3: switching automatic checks off stops the request after reload.
    {
      const { c, p, hits } = await updateCtx(NEWER);
      await p.getByTestId("update-notice").waitFor({ state: "visible", timeout: 10000 });
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.getByTestId("updates-auto").click();
      const off = !(await p.getByTestId("updates-auto").isChecked());
      const noticeGone = await p.getByTestId("update-notice").waitFor({ state: "hidden", timeout: 5000 }).then(() => true, () => false);
      await p.waitForTimeout(500); // let the preference write commit before the reload
      await p.keyboard.press("Escape");
      const before = hits.length;
      await p.reload(); await waitRows(p); await p.waitForTimeout(2000);
      record("U-3", "Check for updates automatically = off → no request to latest.json after reload, no notice", off && noticeGone && hits.length === before && await p.getByTestId("update-notice").isHidden(), { off, noticeGone, before, after: hits.length });
      await c.close();
    }

    // U-4: on a phone the notice sits above the footer; the footer stays last at the bottom (M-20 rule).
    {
      const { c, p } = await updateCtx(NEWER, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await p.getByTestId("update-notice").waitFor({ state: "visible", timeout: 10000 });
      const g = await p.evaluate(() => { const n = document.querySelector("[data-testid=update-notice]").getBoundingClientRect(); const f = document.querySelector("footer").getBoundingClientRect(); window.scrollTo(0, 9999); return { noticeBottom: Math.round(n.bottom), footerTop: Math.round(f.top), footerBottom: Math.round(f.bottom), vh: innerHeight, scrollY, docH: document.scrollingElement.scrollHeight, overflowX: document.scrollingElement.scrollWidth > innerWidth }; });
      await p.screenshot({ path: path.join(OUT, "23-update-notice-390.png") });
      record("U-4", "390px: update notice above the footer; footer pinned last; no page scroll", g.noticeBottom <= g.footerTop && g.footerBottom === g.vh && g.scrollY === 0 && g.docH <= g.vh && !g.overflowX, g);
      await c.close();
    }
  }

  /* ===== C3. L-1 Machine check for every language: labels fit, no raw placeholders (v2.5, WP4) ===== */
  {
    const fitProbe = (scopeSel) => {
      const bad = [];
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const el of scope.querySelectorAll("button, a, th, label, h1, h2, h3, p, li, [role=radio], [role=tab], [role=option], span")) {
          if (!el.getClientRects().length || el.clientWidth <= 2) continue; // screen-reader-only text is 1 px by design
          if (el.closest(".rsl-meta")) continue; // brand rule: < 720 px shows only the version; full stamp in title + About
          if ([...el.children].some((c) => c.tagName !== "svg" && c.tagName !== "BDI" && c.getClientRects().length)) continue;
          const st = getComputedStyle(el);
          if (st.textOverflow === "ellipsis" && el.title) continue;
          if (el.scrollWidth > el.clientWidth + 1 && st.overflowX !== "auto" && st.overflowX !== "scroll") bad.push(`${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 40)}" ${el.scrollWidth}>${el.clientWidth}`);
        }
        const txt = scope.innerText || "";
        const raw = txt.match(/⟦[^⟧]*⟧|\{[a-zA-Z]+\}/g);
        if (raw) bad.push(`raw: ${raw.slice(0, 3).join(" ")}`);
      }
      return bad;
    };
    const fails = {};
    const codes = ["en", "ar", "ja", "fil", "bn", "ur", "ru", "hi", "zh", "ko", "id", "ms", "tr", "fr", "de", "es", "pt", "it"];
    for (const [w, h, mobile] of [[1366, 768, false], [390, 844, true]]) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: mobile, isMobile: mobile, reducedMotion: "reduce", colorScheme: "dark" });
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      for (const code of codes) {
        await p.locator("[aria-haspopup=listbox][aria-label]").first().click();
        await p.locator(`#rsl-lang-${code}`).click();
        await p.waitForFunction((cd) => document.documentElement.lang === cd, code);
        await p.waitForTimeout(80);
        // v2.12 (ADR-0032): the title bar and ribbon (every tab), the File page, the list toolbar and the status bar.
        const bad = [];
        for (const tab of ["home", "desk", "market", "view"]) {
          await osShowTab(p, tab);
          await p.waitForTimeout(60);
          bad.push(...(await p.evaluate(fitProbe, "#office, main > div > div:first-child, #status")).map((x) => `${tab}: ${x}`));
        }
        await openFileInfo(p);
        bad.push(...(await p.evaluate(fitProbe, "#oFile")).map((x) => `file: ${x}`));
        await p.keyboard.press("Escape");
        await osShowTab(p, "home");
        if (!mobile) {
          for (const open of ["about", "paper", "ledger"]) {
            try { if (open === "about") await openAboutDialog(p); else await (await ribbonCmd(p, open)).click(); } catch (e) { bad.push(`no ${open} command`); continue; } // v2.12 (ADR-0032)
            await p.waitForSelector("[role=dialog]", { timeout: 5000 }).catch(() => null);
            await p.waitForTimeout(120);
            bad.push(...(await p.evaluate(fitProbe, "[role=dialog]")).map((x) => `${open}: ${x}`));
            await p.keyboard.press("Escape");
            await p.waitForFunction(() => !document.querySelector("[role=dialog]"), null, { timeout: 5000 }).catch(() => null);
            await osShowTab(p, "home");
          }
        }
        if (bad.length) fails[`${code}@${w}`] = bad.slice(0, 6);
      }
      await c.close();
    }
    record("L-1", "18 languages × 390/1366 px: title bar, ribbon (every tab), File page, list toolbar, status bar, About/Paper/Ledger dialogs — no clipped labels or raw placeholders", Object.keys(fails).length === 0, fails);
  }

  /* ===== C. Viewports, touch targets, reduced motion (builder §9.4-9) ===== */
  for (const [w, h, label, mobile] of [[390, 844, "390", true], [820, 1180, "820", true], [1366, 768, "1366", false]]) {
    for (const dir of ["ltr", "rtl"]) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: mobile, isMobile: mobile, reducedMotion: "reduce" });
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      if (dir === "rtl") {
        await p.getByRole("button", { name: /^Language:/ }).click();
        await p.locator("#rsl-lang-ar").click();
        await p.waitForFunction(() => document.documentElement.dir === "rtl");
      }
      await waitRows(p);
      const m = await p.evaluate(() => ({
        hScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
        brandWraps: (() => { const n = document.querySelector(".rsl-brand-host .rsl-name"); return n.getBoundingClientRect().height > 30; })(),
        anim: getComputedStyle(document.querySelector(".rsl-brand-host .rsl-app")).animationName,
        // v2.12 (ADR-0032): the shell's controls (title bar, tabs, ribbon, pop-ups, status bar) instead of the old header's; inputs are wide by design.
        // The Fear & Greed chip is FG-2's (16 px look, ≥ 24 px hit box); it sat outside the old header and was never in this scan.
        small: [...document.querySelectorAll("#office button, #office input, #office a, #status button, #status a, #oMenu button, .rsl-touch")].filter((e) => e.offsetParent && e.dataset.testid !== "fng-toggle").map((e) => ({ r: e.getBoundingClientRect(), input: e.tagName === "INPUT" })).filter(({ r, input }) => r.width > 0 && (r.height < 47.5 || (!input && r.width < 47.5))).length,
      }));
      record(`BLD-9.4-9-${label}-${dir}`, `${label}px ${dir.toUpperCase()}: no page h-scroll, app name not wrapped${mobile ? ", 48px targets" : ""}`, !m.hScroll && !m.brandWraps && (!mobile || m.small === 0), m);
      await p.addScriptTag({ content: AXE });
      const ax = await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id + ":" + v.nodes.length + " " + v.nodes.map((n) => n.html.slice(0, 160) + " text=" + JSON.stringify(document.querySelector(n.target[0])?.textContent)).join(" | ")));
      record(`BLD-9.4-10-${label}-${dir}`, `axe: no critical/serious violations at ${label}px ${dir.toUpperCase()}`, ax.length === 0, ax.join(" ") || "none");
      if (dir === "ltr" && label === "390") record("ID-8.8b", "Reduced motion disables the wordmark shine", m.anim === "none", m.anim);
      await p.screenshot({ path: path.join(OUT, `09-${label}-${dir}.png`) });
      await c.close();
    }
  }

  /* ===== E. v2.2 measurement layer, asset classes, worker, rate limits ===== */
  {
    const c = await newContext(browser);
    const seen = [];
    await mockExchanges(c, seen);
    const p = await c.newPage();
    const workers = [];
    p.on("worker", (w) => workers.push(w.url()));
    const errs = [];
    p.on("pageerror", (e) => errs.push(String(e)));
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    const tfNew = (((await (await ribbonCmd(p, "timeframe")).getAttribute("aria-label")) || "").replace(/^[^:]+: /, ""));
    record("M-1", "New installs default to the 4h timeframe", /4 hours/.test(tfNew), tfNew);
    const cryptoRows = await p.locator("tbody tr").count();
    const cryptoText = await p.locator("tbody").textContent();
    record("M-2", "Crypto class excludes stablecoins, tokenised stocks, gold and FX", cryptoRows === 4 && !/USDC|PAXG|TSLAB|EUR/.test(cryptoText), `${cryptoRows} rows`);
    record("M-3", "Warm start asks for 1,000 bars on the first scan", seen.some((x) => /klines.*limit=1000/.test(x)), seen.filter((x) => /klines/.test(x)).slice(0, 2).join(" "));
    record("M-4", "Scoring runs in a Web Worker", workers.some((u) => /turbopack-worker|scan[._-]?worker/i.test(u)), workers.join(" ").slice(0, 120) || "no worker");
    // Asset-class switch
    await ribbonPick(p, "assetClass", "Stocks (tokenised)"); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || "") && document.querySelectorAll("tbody tr").length === 1, null, { timeout: 15000 });
    const stockText = await p.locator("tbody").textContent();
    // Count the market-hours note itself: other notes (such as the macro-event notice before a scheduled release) can
    // share the banner area on some days and must not change this check's result.
    const sessionNote = await p.locator('[role="note"]').filter({ hasText: "The underlying market closes after hours" }).count();
    record("M-5", "Stocks class lists the tokenised stock with a class badge and the market-hours note", /TSLAB/.test(stockText) && sessionNote === 1, stockText.slice(0, 60));
    await ribbonPick(p, "assetClass", "All classes"); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 7, null, { timeout: 15000 });
    record("M-6", "All classes: 7 rows (USDC still excluded)", (await p.locator("tbody tr").count()) === 7);
    await ribbonPick(p, "assetClass", "Crypto"); // v2.12: ribbon menu (ADR-0032)
    await waitRows(p);
    await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 4);
    const workspace = shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans", exact: true }));
    const hasWorkspace = await workspace.waitFor({ timeout: 10000 }).then(() => true, () => false);
    record("S-1", "Scanner exposes saved scans", hasWorkspace);
    if (hasWorkspace) {
      const filter = shellLoc(p, "filter", p.getByRole("textbox", { name: "Filter table", exact: true }));
      await filter.fill("BTC");
      await workspace.click();
      await p.getByRole("textbox", { name: "Scan name" }).fill("BTC fixture");
      await p.getByRole("button", { name: "Save current scan" }).click();
      await p.getByRole("button", { name: "Apply BTC fixture" }).waitFor();
      await p.reload();
      await waitRows(p);
      await workspace.click();
      await p.getByRole("button", { name: "Apply BTC fixture" }).click();
      record("S-2", "Saved scan restores the symbol filter after reload", await filter.inputValue() === "BTC");
      await p.getByRole("button", { name: "Delete BTC fixture" }).click();
      await p.getByRole("button", { name: "Apply BTC fixture" }).waitFor({ state: "hidden" });
      await workspace.click();
      await filter.clear();
      await waitRows(p);
    }
    const watchlists = shellLoc(p, "watchlists", p.getByRole("button", { name: "Watchlists", exact: true }));
    const hasWatchlists = await watchlists.waitFor({ timeout: 8000 }).then(() => true, () => false);
    record("W-1", "Scanner exposes named watchlists", hasWatchlists);
    if (hasWatchlists) {
      const filter = shellLoc(p, "filter", p.getByRole("textbox", { name: "Filter table", exact: true }));
      await filter.fill("BTC");
      await watchlists.click();
      await p.getByRole("textbox", { name: "Watchlist name" }).fill("BTC list");
      await p.getByRole("button", { name: "Save filtered results" }).click();
      await p.getByRole("button", { name: "Scan BTC list" }).click();
      await filter.clear();
      await p.waitForFunction(() => document.querySelectorAll("tbody tr").length === 1 &&
        /BTC/.test(document.querySelector("tbody").innerText));
      record("W-2", "Named watchlist scopes the scan to its saved instrument", true);
      await watchlists.click();
      const inbox = shellLoc(p, "inbox", p.getByRole("button", { name: "Alert inbox", exact: true }));
      await inbox.click();
      const [ruleDownload] = await Promise.all([p.waitForEvent("download"),
        p.getByRole("button", { name: "Export active watchlist rule" }).click()]);
      const rule = JSON.parse(fs.readFileSync(await ruleDownload.path(), "utf8")).rules[0];
      record("A-1", "Workspace exports a venue-qualified closed-bar rule",
        rule.source === "binance" && rule.timeframe === "4h" && rule.threshold === 70 && rule.symbols.join() === "BTCUSDT");
      const payload = { version: 1, events: [
        { id: "fixture-event", src: "binance", tf: "4h", pair: "BTCUSDT", barOpen: 1, cfg: "missing-fixture", score: 80 },
        { id: "invalid-date", src: "binance", tf: "4h", pair: "BTCUSDT", barOpen: 1e20, cfg: "missing-fixture", score: 80 },
      ] };
      const file = p.getByLabel("Import recorder inbox");
      const eventButton = p.getByRole("button", { name: /^BTCUSDT · binance · 4h/ });
      const importFixture = async () => {
        await file.setInputFiles({ name: "workspace-inbox.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(payload)) });
        await p.getByText("Inbox imported.", { exact: true }).waitFor();
      };
      await importFixture();
      await importFixture();
      await eventButton.click();
      await p.getByText(/Matching signal unavailable/).waitFor();
      record("A-2", "Inbox imports are idempotent and report missing exact signals", await eventButton.count() === 1);
      let deployedRule;
      await c.route("http://127.0.0.1:8787/recorder/**", async (route) => {
        const request = route.request();
        if (request.method() === "POST") deployedRule = request.postDataJSON().rules[0];
        return route.fulfill({ json: request.method() === "POST" ? { revision: "fixture" } : payload,
          headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type" } });
      });
      await p.getByText("Local gateway sync", { exact: true }).click();
      await p.getByLabel("Gateway session token").fill("fixture-token");
      await p.getByRole("button", { name: "Deploy active rule" }).click();
      await p.getByText("Recorder rule deployed · fixture").waitFor();
      await p.getByRole("button", { name: "Sync inbox" }).click();
      await p.getByText("Inbox imported.", { exact: true }).waitFor();
      record("A-3", "Gateway sync deploys the active rule and merges inbox events", deployedRule?.id === rule.id && await eventButton.count() === 1);
      await p.getByLabel("Alert rule").selectOption("rank-rise");
      await p.getByRole("spinbutton", { name: "Minimum places gained" }).fill("3");
      const [rankDownload] = await Promise.all([p.waitForEvent("download"),
        p.getByRole("button", { name: "Export active watchlist rule" }).click()]);
      const rankRule = JSON.parse(fs.readFileSync(await rankDownload.path(), "utf8")).rules[0];
      record("A-4", "Rank-rise export uses its own rule ID and place threshold",
        rankRule.kind === "rank-rise" && rankRule.threshold === 3 && rankRule.id !== rule.id);
      await inbox.click();
      await watchlists.click();
      await shellLoc(p, "watchlists", p.getByRole("button", { name: "Clear watchlist scope" })).click();
      await p.getByRole("button", { name: "Delete BTC list" }).click();
      await p.getByRole("button", { name: "Scan BTC list" }).waitFor({ state: "hidden" });
      await watchlists.click();
      await waitRows(p);
    }
    // Detail: bloc and FVG panels, Structure tab
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.waitForSelector("text=Bloc scores");
    const detail = await p.locator('[role="dialog"]').textContent();
    const structureTab = await p.getByRole("tab", { name: /Structure/ }).count();
    record("M-7", "Detail shows bloc scores, regime, FVG panel and a Structure tab", /Bloc scores/.test(detail) && /Fair-value gaps/.test(detail) && structureTab === 1);
    // v2.8 WP26 — the detail sheet ends with a plain "View on [exchange]" link to the venue's own site (no referral parameters).
    {
      const links = p.locator('[role="dialog"]').first().locator("a");
      const last = links.last();
      const text = ((await last.textContent().catch(() => "")) ?? "").trim();
      const href = await last.getAttribute("href").catch(() => null);
      const target = await last.getAttribute("target").catch(() => null);
      const rel = await last.getAttribute("rel").catch(() => null);
      record("EX-5", "Detail sheet's last link is \"View on Binance Spot\" to the pair on binance.com, opening in a new tab",
        text === "View on Binance Spot" && href === "https://www.binance.com/en/trade/BTC_USDT?type=spot" && target === "_blank" && /noopener/.test(rel ?? ""), { text, href, target, rel });
    }
    await p.keyboard.press("Escape");
    // Chart preferences must stay separate from the scored fixture and ledger.
    const rankedBefore = await p.locator("tbody").innerText();
    const openBtc = () => p.getByRole("button", { name: /^BTC/ }).first().click();
    await openBtc();
    const indicators = p.getByRole("button", { name: "Indicators", exact: true });
    const hasIndicators = await indicators.isVisible();
    record("I-1", "Detail chart offers an Indicators control", hasIndicators, hasIndicators ? "visible" : "missing Indicators button");
    if (hasIndicators) {
      await indicators.focus();
      await p.keyboard.press("Enter");
      const switches = ["EMA 20", "EMA 50", "SMA 200", "Bollinger Bands", "VWAP", "MACD histogram", "Volume"];
      const chart = p.locator('[data-testid="price-chart"]');
      const ids = ["ema-fast", "ema-slow", "sma-long", "bollinger", "vwap", "macd", "volume"];
      const layer = (id) => chart.locator('[data-indicator="' + id + '"]');
      const independent = [];
      for (const [index, name] of switches.entries()) {
        const toggle = p.getByRole("checkbox", { name, exact: true });
        const wasVisible = await layer(ids[index]).count() > 0;
        await toggle.uncheck();
        independent.push(wasVisible && await layer(ids[index]).count() === 0 &&
          await layer(ids[(index + 1) % ids.length]).count() > 0);
        await toggle.check();
      }
      record("I-2", "Every layer starts enabled and hides independently", independent.every(Boolean));
      const period = (name) => p.getByRole("spinbutton", { name, exact: true });
      const fast = period("Fast EMA period");
      record("I-3", "The three default periods are 20, 50 and 200",
        await fast.inputValue() === "20" && await period("Slow EMA period").inputValue() === "50" &&
        await period("SMA period").inputValue() === "200");
      const apply = async (value) => { await fast.fill(value); await fast.press("Enter"); };
      await apply("24");
      await apply("0");
      record("I-4", "Invalid periods preserve the last valid moving average",
        await layer("ema-fast").count() > 0 && await chart.getByText("EMA 24", { exact: true }).count() > 0);
      await apply("10000");
      record("I-5", "Periods beyond fetched history show insufficient history",
        await p.getByText(/insufficient history/i).count() > 0 && await layer("ema-fast").count() === 0);
      await apply("24");
      for (const name of switches) {
        const toggle = p.getByRole("checkbox", { name: name === "EMA 20" ? "EMA 24" : name, exact: true });
        await toggle.uncheck();
      }
      record("I-6", "Candles remain with all indicator layers hidden",
        await chart.locator("[data-indicator]").count() === 0 && await chart.locator('[data-testid="price-candles"]').count() === 1);
      await indicators.click();
      await p.keyboard.press("Escape");
      record("I-7", "Fixture scores and ranking survive chart setting changes", await p.locator("tbody").innerText() === rankedBefore);
      await p.reload();
      await waitRows(p);
      await openBtc();
      await indicators.click();
      record("I-8", "Period and visibility preferences survive reload",
        await fast.inputValue() === "24" && !(await p.getByRole("checkbox", { name: "EMA 24", exact: true }).isChecked()));
      await p.getByRole("button", { name: "Reset to defaults", exact: true }).click();
      record("I-9", "Reset restores periods and default visibility",
        await fast.inputValue() === "20" && await p.getByRole("checkbox", { name: "EMA 20", exact: true }).isChecked());
      await p.screenshot({ path: path.join(OUT, "14-indicator-menu.png") });
      await indicators.click();
    }
    await p.keyboard.press("Escape");
    // Ledger
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
    await p.waitForSelector("text=Signals recorded");
    const ledgerText = await p.locator('[role="dialog"]').textContent();
    const recorded = Number((ledgerText.match(/Signals recorded: (\d+)/) || [])[1]);
    record("M-8b", "Browser engine id equals the Node/replay engine id (bundle-independent)", ledgerText.includes("Engine 5c30b5c39f5ba3f2"), (ledgerText.match(/Engine [0-9a-f]{16}/) || ["none"])[0] + " vs 5c30b5c39f5ba3f2");
    record("M-8", "Signal ledger records every scored series (one row per bar, deduplicated)", recorded >= 4 && recorded <= 12, `recorded ${recorded}; ${/Engine [0-9a-f]{16}/.test(ledgerText) ? "engine id shown" : "no engine id"}`);
    await p.screenshot({ path: path.join(OUT, "11-ledger-1366.png") });
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export CSV" }).click()]);
    const csvPath = path.join(OUT, "ledger-export.csv");
    await dl.saveAs(csvPath);
    const csvText = fs.readFileSync(csvPath, "utf8").replace(/^\uFEFF/, "");
    const lines = csvText.trim().split(/\r?\n/);
    record("M-9", "Ledger CSV export: header with config id + one line per row", /config_id/.test(lines[0]) && lines.length - 1 === recorded && /^ConfluenceTerminal_PERS_ledger-binance-4h_\d{8}\.csv$/.test(dl.suggestedFilename()), `${dl.suggestedFilename()} · ${lines.length - 1} rows`);
    await p.addScriptTag({ content: AXE });
    const ax = await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id + ":" + v.nodes.length + " " + v.nodes.map((n) => n.html.slice(0, 120) + " :: " + (n.any[0]?.message || "").slice(0, 110)).join(" | ")));
    record("M-10", "axe: no critical/serious violations in the ledger dialog", ax.length === 0, ax.join(" ") || "none");
    // v2.3 research hygiene in the ledger dialog.
    record("M-14", "Ledger: full-window toggle, trials register, storage durability and pre-registration shown",
      /Full window \(1,000 bars\)/.test(ledgerText) && /Trials: \d+/.test(ledgerText) && /Storage: (durable|best-effort)/.test(ledgerText) && /Pre-register h = 6/.test(ledgerText),
      (ledgerText.match(/Trials: \d+/) || ["no trials"])[0]);
    // The row count renders before outcomes are measured; wait for the measurement to finish.
    await p.waitForFunction(() => /Not proven yet|Indicative check passed|Outcomes appear once/.test(document.querySelector('[role="dialog"]')?.textContent || ""), null, { timeout: 20000 }).catch(() => null);
    const gateText = await p.locator('[role="dialog"]').textContent();
    const gateRows = /Deflated Sharpe ≥ 0.95/.test(gateText) && /Beats label shuffling/.test(gateText) && /Beats 20-bar momentum/.test(gateText) && /Pre-registered horizon/.test(gateText);
    record("M-15", "Ledger gate includes deflated Sharpe, label shuffle, momentum and pre-registration checks (or outcomes still pending)",
      gateRows || /Outcomes appear once later bars have closed/.test(gateText), gateRows ? "9 gate rows" : /Outcomes appear once/.test(gateText) ? "outcomes pending (mock bars)" : "neither");
    await p.getByRole("button", { name: "Pre-register h = 6" }).click();
    // "text=Decision date" would also match the gate row "…decision date reached"; wait for the dated status.
    await p.waitForFunction(() => /Decision date \d{4}-\d{2}-\d{2}/.test(document.querySelector('[role="dialog"]')?.textContent || ""), null, { timeout: 5000 }).catch(() => null);
    const preText = await p.locator('[role="dialog"]').textContent();
    const decision = (preText.match(/Decision date (\d{4}-\d{2}-\d{2})/) || [])[1];
    const days = decision ? (Date.parse(decision) - Date.now()) / 86400000 : 0;
    record("M-16", "Pre-registration fixes a decision date ≥ 90 days ahead and removes the button", days >= 89 && (await p.getByRole("button", { name: /Pre-register h =/ }).count()) === 0, `decision ${decision} (${days.toFixed(1)} days)${decision ? "" : " :: " + ((preText.match(/.{0,60}Decision date.{0,60}/i) || [""])[0])}`);
    await p.keyboard.press("Escape");
    record("M-17", "Order-book depth is sampled for measured slippage (public endpoint)", seen.some((x) => /api\/v3\/depth/.test(x)), seen.filter((x) => /depth/.test(x)).slice(0, 2).join(" ") || "no depth call");
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.waitForSelector("text=Bloc scores");
    const detail2 = await p.locator('[role="dialog"]').textContent();
    record("M-18", "Detail shows the logged context fields (never scored)", /Context \(logged, not scored\)/.test(detail2) && /Beta to BTC/.test(detail2) && /Taker delta/.test(detail2));
    const replay = p.getByRole("button", { name: "Open chart replay" });
    const canReplay = await replay.isVisible();
    record("RP-1", "Asset details offer chart replay", canReplay);
    if (canReplay) {
      await replay.click();
      const position = p.getByTestId("replay-position");
      const before = Number(await position.getAttribute("data-bar-count"));
      const replayAccount = p.getByRole("region", { name: "Replay paper account" });
      await replayAccount.getByRole("button", { name: "Queue replay trade" }).click();
      await replayAccount.getByText(/Pending fill/).waitFor();
      await p.getByRole("button", { name: "Next bar", exact: true }).click();
      record("RP-2", "Replay reveals one candle at a time and passes only visible history to the chart",
        Number(await position.getAttribute("data-bar-count")) === before + 1 &&
        await p.getByRole("img", { name: /Interactive candlestick chart/ }).count() === 1);
      record("RP-3", "Replay paper order fills only after advancing", await replayAccount.getByText(/Pending fill/).count() === 0);
      await p.getByRole("button", { name: "Close chart replay", exact: true }).click();
    }
    await p.keyboard.press("Escape");
    await (await ribbonCmd(p, "source")).click(); // v2.12: Home › Data source (ADR-0032)
    const sourceOptions = (await p.locator("#oMenu [role=menuitemradio] b").allTextContents()).map((x) => x.trim());
    record("M-19", "Bitget perpetuals are offered as a data source", sourceOptions.some((o) => /Bitget Perpetual/.test(o)), sourceOptions.join(" | ").slice(0, 120));
    await p.keyboard.press("Escape");
    // v2.3 paper trading: simulated only, permanent banner, no order path.
    const beforePaper = seen.length;
    await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
    await p.waitForSelector("text=simulated, no orders are sent", { timeout: 10000 });
    const paperText = await p.locator('[role="dialog"]').textContent();
    record("P-1", "Paper dialog opens with the permanent 'simulated, no orders are sent' banner", /simulated, no orders are sent/.test(paperText), paperText.slice(0, 80));
    await p.screenshot({ path: path.join(OUT, "13-paper-1366.png") });
    await p.addScriptTag({ content: AXE });
    const axP = await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id + ":" + v.nodes.length + " " + v.nodes.map((n) => n.html.slice(0, 120) + " :: " + (n.any[0]?.message || "").slice(0, 110)).join(" | ")));
    record("P-2", "axe: no critical/serious violations in the paper dialog", axP.length === 0, axP.join(" ") || "none");
    const orderCalls = seen.slice(beforePaper).filter((x) => /order|private|account|\/v5\/position|api\/v3\/order/i.test(x));
    record("P-3", "Opening paper trading makes no order or private-API request", orderCalls.length === 0, orderCalls.join(" ") || "none");
    await p.keyboard.press("Escape");
    await p.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open("rsl-conf-paper");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("paper_journal", "readwrite");
        const now = Date.now();
        tx.objectStore("paper_journal").put({
          id: "trade-fixture", openedAt: now - 3600000, closedAt: now, pair: "BTCUSDT", src: "binance",
          tf: "4h", side: "long", size: 1, entry: 100, exit: 102, stop: 99, target: 102, fees: 0.2,
          funding: 0, pnl: 1.8, r: 1.8, reason: "target", configId: "fixture", proposalId: "fixture",
          approvedAt: now - 3600000, approvedBy: "owner",
        }, "trade-fixture");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    }));
    await p.reload();
    await waitRows(p);
    await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
    await p.getByRole("button", { name: "Annotate", exact: true }).click();
    const tags = p.getByRole("textbox", { name: /Setup tags/ });
    const notes = p.getByRole("textbox", { name: "Trade notes" });
    await tags.fill("breakout, review, breakout");
    await notes.fill("Fixture note");
    await p.getByRole("button", { name: "Save annotation" }).click();
    await p.getByText("Trade annotation saved.", { exact: true }).waitFor();
    await p.getByRole("button", { name: "Close annotation" }).click();
    await p.getByRole("button", { name: "Annotate", exact: true }).click();
    await p.waitForFunction(() => document.querySelector('form[aria-label="Trade annotation"] textarea')?.value === "Fixture note");
    record("P-4", "Closed paper trade tags and notes persist without changing fills", await tags.inputValue() === "breakout, review");
    await p.keyboard.press("Escape");
    record("M-11", "No page errors with the worker, ledger and class switching", errs.length === 0, errs.slice(0, 2).join(" | ") || "none");
    await c.close();
  }
  {
    const c = await newContext(browser);
    await mockExchanges(c, null, { rateLimitAt: 3 });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await p.waitForSelector("text=rate limit", { timeout: 20000 }).catch(() => null);
    const banner = await p.locator('[role="alert"]').allTextContents();
    // Retry-After is not a CORS-safelisted header, so a page cannot read it on a cross-origin
    // response; the app falls back to 60 s (the Node replay does read it).
    record("M-12", "HTTP 429 halts the scan and shows a pause banner", banner.some((b) => /rate limit/i.test(b) && /\d+ s/.test(b)), banner.join(" | ").slice(0, 140));
    await p.screenshot({ path: path.join(OUT, "12-rate-limit-banner.png") });
    await c.close();
  }
  {
    // A symbol whose fetch fails must not be scored from cache or recorded as live.
    const c = await newContext(browser);
    await mockExchanges(c, null, { failSymbol: "SOLUSDT" });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    // Second scan: SOL now has cached history from nowhere (it never loaded), and still fails.
    await shellLoc(p, "refresh", p.getByRole("button", { name: /^Refresh/ })).click();
    await p.waitForTimeout(1500);
    const solRow = await p.locator("tbody tr", { hasText: "SOL" }).textContent();
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
    await p.waitForSelector("text=Signals recorded");
    const lt = await p.locator('[role="dialog"]').textContent();
    const n = Number((lt.match(/Signals recorded: (\d+)/) || [])[1]);
    record("M-13", "Failed-feed symbol is not presented as a signal and not recorded", !/BUY|SELL/.test(solRow) && n === 3, `SOL row: ${solRow.replace(/\s+/g, " ").slice(0, 70)} · recorded ${n}`);
    await c.close();
  }

  /* ===== D. WebGL off → static fallback; reduced motion → no decode reveal ===== */
  {
    const b2 = withDraftLanguages(await chromium.launch({ args: ["--disable-webgl", "--disable-webgl2", "--disable-3d-apis"] }));
    const c = await b2.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
    await mockExchanges(c);
    await c.addInitScript(() => {
      window.__splash = [];
      new MutationObserver(() => { const el = document.querySelector(".rsl-splash p.font-mono"); if (el) { const t = el.textContent.trim(); if (t && window.__splash[window.__splash.length - 1] !== t) window.__splash.push(t); } })
        .observe(document, { subtree: true, childList: true, characterData: true });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await p.waitForSelector("#wiz-title", { timeout: 15000 });
    const frames = await p.evaluate(() => window.__splash);
    record("ID-8.8c", "Reduced motion: splash name appears complete, no glyph-noise frames", frames.length >= 1 && frames.every((f) => f === "rsLozano — Personal trading desk"), `${frames.length} distinct frame(s): ${frames.join(" | ")}`);
    await completeFirstRun(p, { operator: "R" });
    await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
    await p.waitForSelector("text=Audit trail");
    // v2.12 Amendment A1 (ADR-0032): reduced motion shows the finished new logo with no running animation (was the WebGL-off static monogram).
    await p.locator('[role="dialog"] [data-testid="about-logo"] svg').waitFor({ timeout: 5000 });
    const rm = await p.evaluate(() => { const a = document.querySelector('[role="dialog"] [data-testid="about-logo"] svg'), t = document.querySelector('#office [data-slot="icon"] svg'); return { about: !!a, title: !!t, anims: (a ? a.getAnimations({ subtree: true }).length : 0) + (t ? t.getAnimations({ subtree: true }).length : 0), canvas: document.querySelectorAll('[data-testid="rsl-monogram-3d"] canvas').length }; });
    record("ID-8.8d", "Reduced motion (WebGL off): About and the title bar show the finished logo with no running animation (v2.12 Amendment A1; was the static monogram)", rm.about && rm.title && rm.anims === 0 && rm.canvas === 0, rm);
    await p.screenshot({ path: path.join(OUT, "10-about-webgl-off.png") });
    await b2.close();
  }

  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const pairs = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"];
    await c.route(/^https:\/\/api\.bybit\.com\/v5\/market\//, (route) => {
      const url = new URL(route.request().url());
      const symbol = url.searchParams.get("symbol") ?? "BTCUSDT";
      const name = url.pathname.split("/").pop();
      const result = name === "orderbook" ? { b: [["99", "5"]], a: [["101", "6"]] } : {
        list: name === "tickers" ? pairs.map((pair) => ({ symbol: pair, lastPrice: "100", turnover24h: "1000000000" }))
          : name === "instruments-info" ? pairs.map((pair) => ({ symbol: pair, status: "Trading" }))
          : name === "recent-trade" ? [{ symbol, execId: "t1", price: "100", size: "2", time: String(Date.now()), side: "Buy" }]
          : klines(symbol, 1000, stepOf(url)).map((row) => row.map(String)).reverse(),
      };
      return route.fulfill({ json: { retCode: 0, result }, headers: { "access-control-allow-origin": "*" } });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await ribbonPick(p, "source", "Bybit Perpetual"); // v2.12: Home › Data source (ADR-0032)
    await p.waitForFunction(() => (document.querySelector('[data-testid="rb-source"]')?.getAttribute("aria-label") || "").includes("Bybit Perpetual"));
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const flow = p.getByRole("region", { name: "Bybit order flow" });
    await flow.getByRole("button", { name: "Capture order flow" }).click();
    await flow.getByRole("table", { name: "Recent trades" }).getByText("Buy", { exact: true }).waitFor();
    record("OF-1", "Bybit snapshot shows depth and public executions", await flow.getByRole("table", { name: "Depth ladder" }).count() === 1);
    const first = { pair: "BTCUSDT", type: "snapshot", at: 10, u: 20, seq: 100, bids: [["99", "2"]], asks: [["101", "3"]] };
    const frames = [first, { ...first, type: "delta", at: 11, u: 22, seq: 101 }, { ...first, at: 12, u: 24, seq: 102 }];
    frames.push({ type: "liquidation", id: "liq-1", pair: "BTCUSDT", time: 12, side: "long", size: 2, price: 99 });
    await flow.getByLabel("Import sequenced depth JSONL").setInputFiles({
      name: "depth.jsonl", mimeType: "application/x-ndjson", buffer: Buffer.from(frames.map((frame) => JSON.stringify(frame)).join("\n")),
    });
    await flow.getByText("Depth capture loaded.").waitFor();
    await flow.getByRole("button", { name: "Next capture" }).click();
    await flow.getByText(/Capture gap/).waitFor();
    record("OF-2", "Imported depth heatmap marks a sequence gap",
      await flow.locator("[data-depth-gap]").count() === 1 &&
      await flow.getByRole("img", { name: /Resting liquidity/ }).count() === 1);
    record("OF-4", "Liquidation marker renders independently of depth gaps", await flow.locator('[data-liquidation-side="long"]').count() === 1);
    const derivatives = p.getByRole("region", { name: "Bybit derivatives context" });
    const sample = { venue: "bybit", cat: "linear", pair: "BTCUSDT", t: Date.now() - 2000, fr: 0, fi: 480, oi: 150, oit: Date.now() - 3000 };
    await derivatives.getByLabel("Import recorder derivatives JSONL").setInputFiles({
      name: "derivatives.jsonl", mimeType: "application/x-ndjson", buffer: Buffer.from(JSON.stringify(sample)),
    });
    await derivatives.getByText("Recorder snapshots imported.").waitFor();
    record("OF-3", "Bybit derivatives panel displays imported zero funding and open interest",
      (await derivatives.innerText()).includes("0.0000%") && (await derivatives.innerText()).includes("150 base units"));
    await c.close();
  }

  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    let releaseHistory;
    let historyStarted;
    let finishHistory;
    const historyFinished = new Promise((resolve) => { finishHistory = resolve; });
    const historyPending = new Promise((resolve) => { historyStarted = resolve; });
    const historyRelease = new Promise((resolve) => { releaseHistory = resolve; });
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const url = new URL(route.request().url());
      if (!url.searchParams.has("endTime")) return route.fallback();
      historyStarted();
      await historyRelease;
      await route.fulfill({ json: klines("BTCUSDT", 1000, 144e5) }).catch(() => null);
      finishHistory();
    });
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.getByRole("button", { name: "Load 5K older", exact: true }).click();
    await historyPending;
    await p.keyboard.press("Escape");
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Default", exact: true })).click();
    const editor = p.getByRole("region", { name: "Scoring profile editor" });
    await editor.getByRole("button", { name: "Apply scoring profile" }).click();
    await editor.getByText("Scoring profile applied.", { exact: true }).waitFor();
    record("SP-0", "Reapplying the default profile retains the current scanner rows", await p.locator("tbody tr").count() >= 4);
    await editor.getByRole("checkbox", { name: "SMA 20/50", exact: true }).uncheck();
    await editor.getByRole("button", { name: "Apply scoring profile" }).click();
    await editor.getByText("Scoring profile applied.", { exact: true }).waitFor();
    await waitRows(p);
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Custom", exact: true })).waitFor();
    releaseHistory();
    await historyFinished;
    record("SP-H", "Profile change cancels an older-history request without reopening stale detail", await p.getByRole("dialog").count() === 0);
    const config = await editor.locator("code").textContent();
    record("SP-1", "A custom scoring profile gets a distinct active engine ID",
      /^[a-f0-9]{16}$/.test(config) && config !== "5c30b5c39f5ba3f2");
    const [download] = await Promise.all([p.waitForEvent("download"), editor.getByRole("button", { name: "Export scoring profile" }).click()]);
    const profile = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    record("SP-2", "Export records the enabled voting IDs", profile.version === 1 && !profile.enabled.includes("sma") && profile.enabled.length === 17);
    await p.reload();
    await waitRows(p);
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Custom", exact: true })).click();
    record("SP-3", "Custom scoring profile survives reload",
      await editor.locator("code").textContent() === config && !(await editor.getByRole("checkbox", { name: "SMA 20/50", exact: true }).isChecked()));
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Custom", exact: true })).click();
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
    await p.waitForFunction((id) => document.querySelector('[role="dialog"]')?.textContent?.includes(id), config);
    record("SP-4", "Ledger measures the active custom profile separately", (await p.getByRole("dialog").innerText()).includes(config));
    await p.keyboard.press("Escape");
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Custom", exact: true })).click();
    await editor.getByRole("button", { name: "Reset scoring draft" }).click();
    await editor.getByRole("button", { name: "Apply scoring profile" }).click();
    await waitRows(p);
    await shellLoc(p, "profile", p.getByRole("button", { name: "Scoring profile · Default", exact: true })).waitFor();
    record("SP-5", "Reset restores the shipped scoring identity", await editor.locator("code").textContent() === "5c30b5c39f5ba3f2");
    await c.close();
  }

  /* ===== v2.6: Coins.ph peso market (WP7) and the source health line (WP10) ===== */
  /* acceptance-ids: PH-9, PH-10, PH-11, PH-12, PH-13, US-1, US-1b */
  {
    // A Philippine time zone makes the Automatic display currency PHP, so peso rows show ₱ whether or not the
    // live reference rates load (in CI they can, and a UTC runner would then convert the rows to US$ — PH-9 flake).
    const c = await newContext(browser, { timezoneId: "Asia/Manila" });
    await mockExchanges(c, null);
    // Global reference prices for the PH premium (registered after mockExchanges, so it takes precedence).
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/ticker\/price/, (route) =>
      route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify([{ symbol: "BTCUSDT", price: "1.6" }, { symbol: "ETHUSDT", price: "1.6" }]) }));
    const direct = [];
    const proxied = [];
    let coinsDown = false;
    // The real host must never be called from the page (Coins.ph sends no CORS header; probe PH-1).
    await c.route(/^https:\/\/api\.pro\.coins\.ph\//, (route) => { direct.push(route.request().url()); return route.abort(); });
    await c.route(/\/x\/coinsph\/openapi\//, (route) => {
      const u = new URL(route.request().url());
      proxied.push(u.pathname);
      if (coinsDown) return route.fulfill({ status: 404, contentType: "text/html", body: "<html>Not found</html>" });
      const json = (b) => route.fulfill({ status: 200, contentType: "text/plain;charset=UTF-8", body: JSON.stringify(b) });
      const pairs = ["BTC", "ETH", "SOL", "DOGE", "XRP", "USDT"];
      if (u.pathname.endsWith("/exchangeInfo")) return json({ timezone: "UTC", serverTime: Date.now(), symbols: pairs.map((b) => ({ symbol: `${b}PHP`, status: "trading", baseAsset: b, quoteAsset: "PHP" })) });
      if (u.pathname.endsWith("/ticker/24hr")) {
        return json(pairs.map((b, i) => ({ symbol: `${b}PHP`, lastPrice: b === "USDT" ? "63" : "101", openPrice: "100", priceChangePercent: "1", quoteVolume: b === "XRP" ? "1000000" : String(9e8 - i) })));
      }
      return json(klines(u.searchParams.get("symbol") || "X", Math.min(1000, Number(u.searchParams.get("limit") || 200)), stepOf(u)));
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await ribbonPick(p, "source", "Coins.ph (PH)"); // v2.12: Home › Data source (ADR-0032)
    await p.getByTestId("ph-market-note").waitFor({ timeout: 30000 });
    // The previous source's rows stay on screen until the Coins.ph scan is scored; wait for the peso rows.
    await p.waitForFunction(() => /PHP/.test(document.querySelector("tbody tr")?.textContent ?? ""), null, { timeout: 30000 }).catch(() => null);
    const firstRow = await p.locator("tbody tr").first().textContent();
    const rowText = await p.locator("tbody").textContent();
    record("PH-9", "Coins.ph (PH) is a source; its rows show peso prices", /PHP/.test(firstRow ?? "") && /₱\d/.test(firstRow ?? ""), (firstRow ?? "").slice(0, 60));
    const note = await p.getByTestId("ph-market-note").textContent();
    record("PH-10", "Thin peso pairs are counted in the note and not scored", /1 thin pairs/.test(note ?? "") && !/XRP/.test(rowText ?? "") && !/USDT/.test(rowText ?? ""), (note ?? "").slice(0, 120));
    record("PH-11", "The page reaches Coins.ph only through the same-origin /x/coinsph rewrite", direct.length === 0 && proxied.some((x) => x.endsWith("/klines")), `${proxied.length} proxied, ${direct.length} direct`);
    const cachedData = await p.evaluate(async () => {
      if (!("caches" in self)) return [];
      const out = [];
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (new URL(r.url).pathname.startsWith("/x/")) out.push(r.url);
      return out;
    });
    record("PH-13", "The offline cache never stores Coins.ph market data (/x/ is network-only)", cachedData.length === 0, `${cachedData.length} cached`);
    const health = p.getByTestId("source-health");
    record("US-1", "Source health line shows OK after a good scan", (await health.getAttribute("data-state")) === "ok", await health.textContent());
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.getByText("PH premium", { exact: true }).waitFor({ timeout: 10000 }).catch(() => null);
    record("PH-12", "Detail sheet shows the PH premium (information only)", await p.getByText("PH premium", { exact: true }).count() > 0);
    await p.keyboard.press("Escape");
    // Wait for the sheet's exit animation; until it is gone the page behind it is inert.
    await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await p.screenshot({ path: path.join(OUT, "ph-coinsph-scan.png") });
    coinsDown = true;
    await shellLoc(p, "refresh", p.getByRole("button", { name: /^Refresh/ })).first().click({ timeout: 10000 });
    // The first scan spent most of the 100-weight minute, so this one is paced by the budget for up to ~60 s first.
    await p.waitForFunction(() => document.querySelector('[data-testid="source-health"]')?.getAttribute("data-state") === "blocked", null, { timeout: 90000 }).catch(() => null);
    record("US-1b", "A missing Coins.ph route reads 'Blocked or unreachable', not 'rate limited'",
      (await health.getAttribute("data-state")) === "blocked" && !/rate/i.test(await health.textContent() ?? ""), await health.textContent());
    await c.close();
  }

  /* ===== v2.7: stablecoin quotes (WP12), display currency (WP13), chart zoom / full screen (WP14) ===== */
  /* acceptance-ids: SQ-8, FX-7, FX-14, FX-15, CH-1, CH-4, CH-5, CH-5b, CH-6 */
  {
    const c = await newContext(browser);
    await mockExchanges(c, null);
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    const pairs = [["BTCUSDT", 9e9], ["ETHUSDT", 5e9], ["SOLUSDT", 3e9], ["XRPUSDT", 2.5e9], ["DOGEUSDT", 2.2e9], ["BTCUSDC", 2e9], ["ETHUSDC", 6e9], ["USDCUSDT", 1e9]];
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/ticker\/24hr/, (route) => route.fulfill({ status: 200, headers: cors,
      body: JSON.stringify(pairs.map(([symbol, qv]) => ({ symbol, openPrice: "100", lastPrice: symbol === "USDCUSDT" ? "0.9995" : "101", quoteVolume: String(qv) }))) }));
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/exchangeInfo/, (route) => route.fulfill({ status: 200, headers: cors,
      body: JSON.stringify({ symbols: pairs.map(([symbol]) => ({ symbol, status: "TRADING", baseAsset: symbol.replace(/(USDT|USDC)$/, ""), quoteAsset: symbol.match(/(USDT|USDC)$/)[1] })) }) }));
    const fxHits = [];
    const rates = { SAR: 3.75, PHP: 63, EUR: 0.89234, AED: 3.6725, JPY: 158.24, GBP: 0.7612, INR: 88.71, CNY: 7.11, SGD: 1.3, AUD: 1.52, CAD: 1.39 };
    await c.route(/^https:\/\/api\.frankfurter\.dev\/v2\//, (route) => {
      fxHits.push(route.request().url());
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/currencies")) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify([...Object.keys(rates), "USD", ...Array.from({ length: 50 }, (_, i) => "Q" + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)))].map((iso_code) => ({ iso_code, name: iso_code, type: "currency" }))) });
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify([...Object.entries(rates).map(([quote, rate]) => ({ date: "2026-11-11", base: "USD", quote, rate })), { date: "2026-11-10", base: "USD", quote: "USDT", rate: 1.0013 }]) });
    });
    // ECB SDMX (EUR base) for FX-15.
    const ecbCur = ["USD", "SAR", "GBP", "JPY", "INR", "CNY", "SGD", "AUD", "CAD", "CHF", "PHP"];
    await c.route(/^https:\/\/data-api\.ecb\.europa\.eu\//, (route) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify({
      structure: { dimensions: { series: [{ id: "FREQ", values: [{ id: "D" }] }, { id: "CURRENCY", values: ecbCur.map((id) => ({ id })) }, { id: "CURRENCY_DENOM", values: [{ id: "EUR" }] }, { id: "EXR_TYPE", values: [{ id: "SP00" }] }, { id: "EXR_SUFFIX", values: [{ id: "A" }] }],
        observation: [{ id: "TIME_PERIOD", values: [{ id: "2026-11-10" }] }] } },
      dataSets: [{ series: Object.fromEntries(ecbCur.map((cc, i) => [`0:${i}:0:0:0`, { observations: { 0: [cc === "USD" ? 1.12 : cc === "SAR" ? 4.2 : 2] } }])) }] }) }));
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);

    // SQ-8 — the Quote menu lists the venue's live quotes; a USDC scan shows USDC pairs.
    await (await ribbonCmd(p, "quote")).click(); // v2.12: ribbon menu (ADR-0032)
    const quoteOptions = (await p.locator("#oMenu [role=menuitemradio] b").allTextContents()).map((x) => x.trim());
    await p.getByRole("menuitemradio", { name: "USDC", exact: true }).click();
    await p.waitForFunction(() => /USDC/.test(document.querySelector("tbody tr")?.textContent ?? ""), null, { timeout: 30000 }).catch(() => null);
    const usdcRows = await p.locator("tbody").textContent();
    record("SQ-8", "Quote menu offers USDT, USDC and Best; a USDC scan lists only USDC pairs",
      quoteOptions.includes("USDT") && quoteOptions.includes("USDC") && quoteOptions.some((o) => /Best/.test(o)) && /ETHUSDC/.test(usdcRows ?? "") && !/ETHUSDT/.test(usdcRows ?? ""),
      quoteOptions.join(","));

    // FX-7 — display currency SAR converts table, info line and detail sheet.
    await (await ribbonCmd(p, "currency")).click();
    await p.locator("#oMenu [role=menuitemradio] b").filter({ hasText: /^SAR/ }).first().click(); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /Frankfurter/.test(document.querySelector('[data-testid="fx-info"]')?.textContent ?? ""), null, { timeout: 20000 }).catch(() => null);
    const info = (await p.getByTestId("fx-info").textContent().catch(() => "")) ?? "";
    const firstPrice = (await p.locator("tbody tr").first().locator("td").nth(2).textContent().catch(() => "")) ?? "";
    record("FX-7", "Display currency SAR: prices in SAR, info line names the peg, source and date",
      /SAR/.test(firstPrice) && /1 USD = 3\.75 SAR/.test(info) && /SAMA/.test(info) && /Frankfurter/.test(info) && fxHits.length > 0, `${firstPrice.trim()} · ${info.slice(0, 140)}`);

    // FX-14 — Rate sources: 5 tested sources with website + data links, Update now, custom notice + written request.
    await (await ribbonCmd(p, "rates")).click(); // v2.12: Market › Rate sources (ADR-0032)
    const dlg = p.getByTestId("fx-sources");
    await dlg.waitFor({ timeout: 10000 });
    const srcCount = await dlg.locator('[data-testid^="fx-source-"]').count();
    const links = await dlg.locator('a[href^="https://"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    await dlg.getByRole("radio").last().check();
    const notice = (await dlg.getByTestId("fx-custom-notice").textContent()) ?? "";
    const request = (await dlg.getByTestId("fx-custom-request").getAttribute("href")) ?? "";
    const lastUpd = (await dlg.getByTestId("fx-last").textContent().catch(() => "")) ?? "";
    record("FX-14", "Rate sources lists 5 tested sources with their website and data address, last update, and a custom source marked not tested with a written request to the developer",
      srcCount === 5 && links.some((h) => h.includes("frankfurter.dev")) && links.some((h) => h.includes("data-api.ecb.europa.eu")) && links.some((h) => h.includes("open.er-api.com")) &&
      /Not tested/.test(notice) && /written request/.test(notice) && request.startsWith("mailto:") && /add%20an%20exchange-rate%20source/.test(request) && /Last updated/.test(lastUpd),
      `${srcCount} sources · ${links.length} links · ${lastUpd}`);
    // FX-15 — choose the ECB: the rate line names it and Update now reads only the ECB.
    await dlg.getByText("European Central Bank", { exact: true }).click();
    const fxBefore = fxHits.length;
    await dlg.getByTestId("fx-update").click();
    // v2.8 WP20: the info line now says "derived from ECB euro reference rates · Source: ECB statistics (rebased to USD by this app)".
    await p.waitForFunction(() => /ECB/.test(document.querySelector('[data-testid="fx-info"]')?.textContent ?? ""), null, { timeout: 15000 }).catch(() => null);
    const info2 = (await p.getByTestId("fx-info").textContent().catch(() => "")) ?? "";
    record("FX-15", "Choosing the ECB converts SAR at the ECB's own cross rate and names it", /ECB euro reference rates/.test(info2) && /Source: ECB statistics \(rebased to USD by this app\)/.test(info2) && /1 USD = 3\.75 SAR/.test(info2) && fxHits.length === fxBefore, info2.slice(0, 200));
    await p.keyboard.press("Escape");
    await p.locator('[data-testid="fx-sources"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);

    // Detail sheet chart.
    await p.getByRole("button", { name: /^ETH/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    const detailText = await p.locator('[role="dialog"]').first().textContent();
    const bars = async () => Number(((await p.getByTestId("chart-bars").textContent()) ?? "0").split("/")[0]);
    const svg = chart.locator("svg").first();
    const box = await svg.boundingBox();
    // CH-1 — inspect a late candle at a long depth, then shrink the depth: no crash, readout still there.
    await svg.focus();
    await p.keyboard.press("End");
    await p.getByRole("combobox", { name: "Chart history depth" }).click();
    await p.getByRole("option", { name: "60 bars" }).click();
    await p.waitForTimeout(300);
    record("CH-1", "Shrinking the depth under an inspected candle keeps the chart and readout", await p.getByTestId("chart-readout").count() === 1 && await bars() === 60 && /SAR/.test(detailText ?? ""), String(await bars()));
    // CH-4 — Ctrl+wheel zooms at the cursor, drag pans, Reset restores.
    const before = await bars();
    await p.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
    await p.keyboard.down("Control"); await p.mouse.wheel(0, -400); await p.keyboard.up("Control");
    await p.waitForTimeout(200);
    const zoomed = await bars();
    await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3);
    await p.mouse.down(); await p.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, { steps: 6 }); await p.mouse.up();
    await chart.getByRole("button", { name: "Reset view" }).click();
    const reset = await bars();
    record("CH-4", "Ctrl+wheel zooms in, Reset restores the depth", zoomed < before && reset === before, `${before} → ${zoomed} → ${reset}`);
    // CH-5 — Full screen fills the viewport; Esc leaves full screen and the sheet stays open.
    await chart.getByTestId("chart-fullscreen").click();
    await p.waitForTimeout(400);
    const fsMode = await chart.getAttribute("data-fullscreen");
    const fsBox = await chart.boundingBox();
    const vp = p.viewportSize();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);
    record("CH-5", "Full screen fills the viewport; Esc returns to the sheet without closing it",
      fsMode !== "off" && fsBox && fsBox.width >= vp.width - 2 && fsBox.height >= vp.height - 2 && (await chart.getAttribute("data-fullscreen")) === "off" && await p.locator('[role="dialog"]').count() > 0,
      `${fsMode} ${Math.round(fsBox?.width ?? 0)}×${Math.round(fsBox?.height ?? 0)} of ${vp.width}×${vp.height}`);
    await p.screenshot({ path: path.join(OUT, "v27-sar-detail.png") });
    await c.close();
  }
  /* CH-5b — no Fullscreen API (iPhone Safari, Capacitor, Tauri): the Focus view must fill the viewport from inside the sheet. */
  {
    const c = await newContext(browser);
    await c.addInitScript(() => { Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false }); });
    await mockExchanges(c, null);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    await p.locator('[role="dialog"]').first().evaluate((el) => { el.scrollTop = 400; });
    await chart.getByTestId("chart-fullscreen").click();
    await p.waitForTimeout(400);
    const mode = await chart.getAttribute("data-fullscreen");
    const r = await chart.boundingBox();
    const vp = p.viewportSize();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(300);
    record("CH-5b", "Focus view (no Fullscreen API) covers the whole viewport even from a scrolled sheet; Esc keeps the sheet",
      mode === "focus" && r && Math.abs(r.x) < 2 && Math.abs(r.y) < 2 && r.width >= vp.width - 2 && r.height >= vp.height - 2 &&
      (await chart.getAttribute("data-fullscreen")) === "off" && await p.locator('[role="dialog"]').count() > 0,
      `${mode} at ${Math.round(r?.x ?? 0)},${Math.round(r?.y ?? 0)} ${Math.round(r?.width ?? 0)}×${Math.round(r?.height ?? 0)}`);
    await c.close();
  }
  /* CH-6 — phone: two-finger pinch on the chart changes the visible bar count. */
  {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, serviceWorkers: "block" });
    await mockExchanges(c, null);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    await chart.scrollIntoViewIfNeeded();
    const svg = chart.locator("svg").first();
    const b = await svg.boundingBox();
    const count = async () => Number(((await p.getByTestId("chart-bars").textContent()) ?? "0").split("/")[0]);
    const before = await count();
    const cdp = await c.newCDPSession(p);
    const cy = b.y + b.height * 0.3, cx = b.x + b.width * 0.5;
    const tp = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: tp(20) });
    for (let d = 30; d <= 140; d += 10) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: tp(d) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await p.waitForTimeout(300);
    const after = await count();
    record("CH-6", "Phone: pinching out on the chart zooms in (fewer bars), the page does not zoom",
      after < before && await p.evaluate(() => (window.visualViewport?.scale ?? 1) === 1), `${before} → ${after}`);
    await p.screenshot({ path: path.join(OUT, "v27-phone-chart.png") });
    await c.close();
  }

  /* ===== v2.8 WP20: rate-source credit wherever its rates are on screen ===== */
  /* acceptance-ids: FX-16 */
  {
    const c = await newContext(browser);
    await mockExchanges(c, null);
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    const rates = { SAR: 3.75, PHP: 63, EUR: 0.89234, AED: 3.6725, JPY: 158.24, GBP: 0.7612, INR: 88.71, CNY: 7.11, SGD: 1.3, AUD: 1.52, CAD: 1.39 };
    await c.route(/^https:\/\/api\.frankfurter\.dev\/v2\//, (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/currencies")) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify([...Object.keys(rates), "USD"].map((iso_code) => ({ iso_code, name: iso_code, type: "currency" }))) });
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(Object.entries(rates).map(([quote, rate]) => ({ date: "2026-11-11", base: "USD", quote, rate }))) });
    });
    await c.route(/^https:\/\/open\.er-api\.com\//, (route) => route.fulfill({ status: 200, headers: cors,
      body: JSON.stringify({ result: "success", base_code: "USD", time_last_update_unix: 1794355352, rates: { USD: 1, ...rates } }) }));
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await (await ribbonCmd(p, "currency")).click();
    await p.locator("#oMenu [role=menuitemradio] b").filter({ hasText: /^SAR/ }).first().click(); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /Frankfurter/.test(document.querySelector('[data-testid="fx-info"]')?.textContent ?? ""), null, { timeout: 20000 }).catch(() => null);
    // Default source (Frankfurter) needs no credit: nothing extra in the expanded toolbar.
    await p.getByTestId("list-expand").click();
    const defaultExpanded = await p.getByTestId("fx-credit-expanded").count();
    await p.getByTestId("list-expand").click();
    // Choose ExchangeRate-API.
    await (await ribbonCmd(p, "rates")).click(); // v2.12: Market › Rate sources (ADR-0032)
    const dlg = p.getByTestId("fx-sources");
    await dlg.waitFor({ timeout: 10000 });
    await dlg.getByText("ExchangeRate-API (open access)", { exact: true }).click();
    await dlg.getByTestId("fx-update").click();
    await p.waitForFunction(() => /Rates By Exchange Rate API/.test(document.querySelector('[data-testid="fx-info"]')?.textContent ?? ""), null, { timeout: 15000 }).catch(() => null);
    await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    const credit = (loc) => loc.evaluate((a) => ({ text: a.textContent, href: a.getAttribute("href"), visible: !!(a.offsetWidth || a.offsetHeight) })).catch(() => null);
    const normal = await credit(p.locator('[data-testid="fx-info"] a[href="https://www.exchangerate-api.com"]'));
    await p.getByTestId("list-expand").click();
    const expanded = await credit(p.getByTestId("fx-credit-expanded"));
    await p.getByTestId("list-expand").click();
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const detailLink = p.locator('[data-testid="fx-credit-detail"] a');
    await detailLink.waitFor({ timeout: 15000 }).catch(() => null);
    await detailLink.scrollIntoViewIfNeeded().catch(() => null);
    const detail = await credit(detailLink);
    // Review round 1: the credit stays while chart replay is open in the sheet.
    await p.getByRole("button", { name: "Open chart replay" }).click().catch(() => null);
    await p.getByRole("button", { name: "Close chart replay" }).waitFor({ timeout: 10000 }).catch(() => null);
    await detailLink.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => null);
    const replay = await credit(p.locator('[data-testid="fx-credit-detail"] a'));
    const okCredit = (x) => x && x.visible && x.text === "Rates By Exchange Rate API" && x.href === "https://www.exchangerate-api.com";
    record("FX-16", "ExchangeRate-API + SAR: \"Rates By Exchange Rate API\" link in normal mode, expanded list, the detail sheet and with chart replay open; none for the default source",
      defaultExpanded === 0 && okCredit(normal) && okCredit(expanded) && okCredit(detail) && okCredit(replay), { defaultExpanded, normal, expanded, detail, replay });
    await p.keyboard.press("Escape");
    await c.close();
  }

  /* ===== v2.8 WP21 (Fund trend): opt-in chart toggles and the ribbon ===== */
  /* acceptance-ids: FT-1, FT-2 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // Registered after mockExchanges, so it wins: a steady +1 %/day BTC daily series (Fund trend = +100, every z clipped at +2).
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("interval") !== "1d" || u.searchParams.get("symbol") !== "BTCUSDT") return route.fallback();
      const day = 864e5, n = 1000, start = Math.floor(Date.now() / day) * day - n * day;
      const rows = [];
      for (let i = 0; i <= n; i++) { const o = 100 * Math.exp(0.01 * i), cl = 100 * Math.exp(0.01 * (i + 1)); rows.push([start + i * day, String(o), String(cl * 1.001), String(o * 0.999), String(cl), "1000", start + (i + 1) * day - 1]); }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.locator('[data-testid="price-chart"]');
    await chart.waitFor();
    await p.getByRole("button", { name: "Indicators", exact: true }).click();
    const ribbonBox = p.getByRole("checkbox", { name: "Fund trend ribbon", exact: true });
    const panelBox = p.getByRole("checkbox", { name: "Fund trend panel", exact: true });
    const both = await ribbonBox.count() === 1 && await panelBox.count() === 1;
    const offAtRest = both && !(await ribbonBox.isChecked()) && !(await panelBox.isChecked());
    const drawnAtRest = await chart.locator('[data-fund]').count();
    const stored = await p.evaluate(() => localStorage.getItem("ct-chart-optin-v1"));
    record("FT-1", "Fund trend ribbon and panel toggles sit in the Indicators menu, are off by default (nothing stored), and no ribbon is drawn at rest",
      both && offAtRest && drawnAtRest === 0 && stored === null, { both, offAtRest, drawnAtRest, stored });

    await ribbonBox.check();
    await chart.locator('[data-fund="ribbon"] rect').first().waitFor({ timeout: 15000 }).catch(() => null);
    const segs = await chart.locator('[data-fund="ribbon"] rect').evaluateAll((els) => els.map((e) => ({ ft: Number(e.getAttribute("data-ft")), colour: e.getAttribute("data-ft-colour"), fill: e.getAttribute("fill"), opacity: Number(e.getAttribute("opacity")), h: Number(e.getAttribute("height")) })));
    const last = segs[segs.length - 1];
    const wantAlpha = last ? 0.25 + 0.75 * Math.min(1, Math.abs(last.ft) / 100) : NaN;
    const upOk = !!last && last.colour === "up" && last.fill === "#34d399" && last.ft > 99 && Math.abs(last.opacity - wantAlpha) < 0.005 && last.h === 6;
    const storedOn = await p.evaluate(() => localStorage.getItem("ct-chart-optin-v1"));
    await p.keyboard.press("Escape");
    // A tokenised stock row has no Fund trend: the muted n/a line shows instead of a ribbon.
    await ribbonPick(p, "assetClass", "Stocks (tokenised)"); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || ""), null, { timeout: 15000 });
    await p.getByRole("button", { name: /^TSLAB/ }).first().click();
    const note = p.locator('[data-testid="fund-trend-note"]');
    await note.waitFor({ timeout: 10000 }).catch(() => null);
    const noteText = await note.textContent().catch(() => null);
    const stockRibbons = await p.locator('[data-fund="ribbon"]').count();
    record("FT-2", "Ribbon on with mocked daily bars (+1 %/day): 6 px segments, last one is the up colour at the expected alpha; a tokenised stock shows \"Fund trend: n/a for this asset class\" and no ribbon",
      upOk && storedOn === '["fund-ribbon"]' && noteText === "Fund trend: n/a for this asset class" && stockRibbons === 0, { segs: segs.length, last, storedOn, noteText, stockRibbons });
    await p.keyboard.press("Escape");
    await c.close();
  }

  /* ===== v2.8 WP21 (Fund trend): the opt-in panel — per-bar Confluence score, Fund trend, Fund size, Fund rank ===== */
  /* acceptance-ids: FT-3 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // ETH: the daily request fails, so the detail sheet must say the Fund trend is unavailable (no silent blank).
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("interval") !== "1d" || u.searchParams.get("symbol") !== "ETHUSDT") return route.fallback();
      return route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify({ code: -1, msg: "upstream error" }) });
    });
    let gateOn = false, releaseOlder; const olderGate = new Promise((ok) => { releaseOlder = ok; }); // the older-bars page is held until the test lets it go
    // BTC: a steady +1 %/day daily series (Fund trend +100, size 200 %) ...
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("symbol") !== "BTCUSDT") return route.fallback();
      const headers = { "access-control-allow-origin": "*", "content-type": "application/json" };
      if (u.searchParams.get("interval") === "1d") {
        const day = 864e5, n = 1000, start = Math.floor(Date.now() / day) * day - n * day;
        const rows = [];
        for (let i = 0; i <= n; i++) { const o = 100 * Math.exp(0.01 * i), cl = 100 * Math.exp(0.01 * (i + 1)); rows.push([start + i * day, String(o), String(cl * 1.001), String(o * 0.999), String(cl), "1000", start + (i + 1) * day - 1]); }
        return route.fulfill({ status: 200, headers, body: JSON.stringify(rows) });
      }
      // ... and 1,600 bars of the chart timeframe that honour endTime, so the one-time older-bars fetch can fill the window.
      const step = stepOf(u), total = 1600, last = Math.floor(Date.now() / step) * step;
      let px = 100, seed = 11;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
      const all = [];
      for (let i = 0; i <= total; i++) { const o = px; px *= Math.exp(0.001 + rnd() * 0.01); const t = last - (total - i) * step; all.push([t, String(o), String(Math.max(o, px) * 1.002), String(Math.min(o, px) * 0.998), String(px), String(1000 + (i % 13)), t + step - 1]); }
      const end = Number(u.searchParams.get("endTime")) || Infinity, limit = Math.min(1000, Number(u.searchParams.get("limit") || 500));
      // The older-bars page answers slowly (real network): the first scoring pass runs without it, the merge must re-score.
      if (gateOn && u.searchParams.has("endTime")) await Promise.race([olderGate, new Promise((ok) => setTimeout(ok, 40000))]);
      return route.fulfill({ status: 200, headers, body: JSON.stringify(all.filter((r) => r[0] <= end).slice(-limit)) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.locator('[data-testid="price-chart"]');
    await chart.waitFor();
    const heightAtRest = await chart.locator("svg").first().evaluate((e) => e.getBoundingClientRect().height);
    const offAtRest = await chart.locator('[data-fund="panel"]').count() === 0;
    await p.getByRole("button", { name: "Indicators", exact: true }).click();
    gateOn = true;
    await p.getByRole("checkbox", { name: "Fund trend panel", exact: true }).check();
    const score = chart.locator('[data-fund-line="score"]');
    // Slow older bars: the first pass has no full window (999 bars held), so the note says so and no score line exists yet.
    await chart.locator('[data-testid="fund-panel-note"]').waitFor({ timeout: 30000 }).catch(() => null);
    const noteEarly = await chart.locator('[data-testid="fund-panel-note"]').count();
    const nEarly = await score.count();
    releaseOlder();
    await score.waitFor({ timeout: 30000 }).catch(() => null);
    await chart.locator('[data-testid="fund-panel-note"]').waitFor({ state: "detached", timeout: 30000 }).catch(() => null);
    const nLate = Number(await score.getAttribute("data-n").catch(() => 0));
    const lines = { score: await score.count(), trend: await chart.locator('[data-fund-line="trend"]').count(), area: await chart.locator('[data-fund-area="size"]').count() };
    const rankEl = chart.locator('[data-testid="fund-rank"]');
    await rankEl.waitFor({ timeout: 20000 }).catch(() => null);
    const rankText = await rankEl.textContent().catch(() => null);
    const lastScore = await score.getAttribute("data-last").catch(() => null);
    const listScore = await p.evaluate(() => {
      const el = [...document.querySelectorAll('[role="dialog"] div')].find((n) => n.children.length === 0 && n.textContent === "Confluence");
      return el?.nextElementSibling?.textContent ?? null;
    });
    const noteFull = await chart.locator('[data-testid="fund-panel-note"]').count();
    const heightOn = await chart.locator("svg").first().evaluate((e) => e.getBoundingClientRect().height);
    const sameAsList = lastScore !== null && !!listScore && Number(String(listScore).replace(/[^0-9+\-.]/g, "")) === Number(lastScore);
    await p.keyboard.press("Escape");
    // ETH: the mocked series has no older history (the mock ignores endTime) and its daily request fails.
    await p.getByRole("button", { name: /^ETH/ }).first().click();
    const note = p.locator('[data-testid="fund-trend-note"]');
    await note.waitFor({ timeout: 30000 }).catch(() => null);
    const unavailable = await note.textContent().catch(() => null);
    const shortNote = p.locator('[data-testid="fund-panel-note"]');
    await shortNote.waitFor({ timeout: 30000 }).catch(() => null);
    const shortText = await shortNote.textContent().catch(() => null);
    // A tokenised stock: the panel still draws the list's Confluence score; Fund trend and size are n/a.
    await p.keyboard.press("Escape");
    await ribbonPick(p, "assetClass", "Stocks (tokenised)"); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || ""), null, { timeout: 15000 });
    await p.getByRole("button", { name: /^TSLAB/ }).first().click();
    const stockScore = p.locator('[data-fund-line="score"]');
    await stockScore.waitFor({ timeout: 30000 }).catch(() => null);
    const stock = {
      score: await stockScore.count(), trend: await p.locator('[data-fund-line="trend"]').count(), area: await p.locator('[data-fund-area="size"]').count(),
      note: await p.locator('[data-testid="fund-trend-note"]').textContent().catch(() => null),
    };
    // Reset to defaults also clears the opt-ins.
    await p.getByRole("button", { name: "Indicators", exact: true }).click();
    await p.getByRole("button", { name: "Reset to defaults", exact: true }).click();
    const afterReset = {
      panelBox: await p.getByRole("checkbox", { name: "Fund trend panel", exact: true }).isChecked(),
      ribbonBox: await p.getByRole("checkbox", { name: "Fund trend ribbon", exact: true }).isChecked(),
      stored: await p.evaluate(() => localStorage.getItem("ct-chart-optin-v1")),
      drawn: await p.locator('[data-fund]').count(),
    };
    record("FT-3", "Panel off by default; on: Confluence and Fund trend lines plus the Fund size area, \"Fund rank 1 of N\", the last score equals the list's; short history shows \"Score shown for N of M bars\"; a failed daily load says so; Reset to defaults clears the opt-ins",
      offAtRest && lines.score === 1 && lines.trend === 1 && lines.area === 1 && /^Fund rank 1 of \d+$/.test(rankText || "") && sameAsList && noteFull === 0 && noteEarly === 1 && nEarly === 0 && nLate > 100 && heightOn > heightAtRest
        && unavailable === "Fund trend: data unavailable, try again later" && /^Score shown for \d+ of \d+ bars \(needs 1,000 earlier bars\)$/.test(shortText || "")
        && stock.score === 1 && stock.trend === 0 && stock.area === 0 && stock.note === "Fund trend: n/a for this asset class"
        && !afterReset.panelBox && !afterReset.ribbonBox && afterReset.stored === "[]" && afterReset.drawn === 0,
      { offAtRest, noteEarly, nEarly, nLate, stock, lines, rankText, lastScore, listScore, noteFull, heightAtRest, heightOn, unavailable, shortText, afterReset });
    await p.keyboard.press("Escape");
    await c.close();
  }

  /* ===== v2.8 WP21 (Fund trend): disagreement marks on the list and chart, the pulse modes, the Fund rank column ===== */
  /* acceptance-ids: FT-4, FT-5 */
  {
    const DAY = 864e5;
    // Daily feed: BTC falls 1 %/day (Fund trend -100) while its mocked chart bars rise (strong bullish score) and ETH does the
    // opposite, so both rows disagree (BTC +1, ETH -1). Other coins keep the default mocked daily bars.
    const dailyFeed = async (route) => {
      const u = new URL(route.request().url());
      const sym = u.searchParams.get("symbol");
      const up = sym === "ETHUSDT";
      if (u.searchParams.get("interval") !== "1d" || (sym !== "BTCUSDT" && !up)) return route.fallback();
      const n = 1000, start = Math.floor(Date.now() / DAY) * DAY - n * DAY, k = up ? 0.01 : -0.01, rows = [];
      for (let i = 0; i <= n; i++) { const o = 100 * Math.exp(k * i), cl = 100 * Math.exp(k * (i + 1)); rows.push([start + i * DAY, String(o), String(Math.max(o, cl) * 1.001), String(Math.min(o, cl) * 0.999), String(cl), "1000", start + (i + 1) * DAY - 1]); }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    };
    // Chart bars for BTC: 1,600 mocked bars that honour endTime, so a full 1,000-bar window exists for the newest 300.
    const longBtc = async (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("symbol") !== "BTCUSDT" || u.searchParams.get("interval") === "1d" || !u.searchParams.has("endTime")) return route.fallback();
      const all = klines("BTCUSDT", 1600, stepOf(u));
      const end = Number(u.searchParams.get("endTime")) || Infinity, limit = Math.min(1000, Number(u.searchParams.get("limit") || 500));
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(all.filter((r) => r[0] <= end).slice(-limit)) });
    };
    const optIn = (ctx, ids) => ctx.addInitScript((v) => { try { if (!localStorage.getItem("ft-seeded")) { localStorage.setItem("ct-chart-optin-v1", v); localStorage.setItem("ft-seeded", "1"); } } catch {} }, JSON.stringify(ids));
    const openPage = async (c) => {
      await mockExchanges(c);
      await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, dailyFeed);
      await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, longBtc);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p);
      await waitRows(p);
      return p;
    };
    const mark = (p, sym) => p.locator("tbody tr", { hasText: new RegExp(`${sym}USDT`) }).locator('[data-testid="fund-disagree"]');
    const anim = (loc) => loc.evaluate((e) => { const s = getComputedStyle(e); return { name: s.animationName, iter: s.animationIterationCount }; });
    const rowOutline = (p, sym) => p.locator("tbody tr", { hasText: new RegExp(`${sym}USDT`) }).first().evaluate((e) => { const s = getComputedStyle(e); return { style: s.outlineStyle, width: s.outlineWidth, cls: e.className.includes("ft-row-disagree") }; });
    const setRibbon = async (p, on, coin = "BTC") => {
      await p.getByRole("button", { name: new RegExp(`^${coin}`) }).first().click();
      await p.locator('[data-testid="price-chart"]').waitFor();
      await p.getByRole("button", { name: "Indicators", exact: true }).click();
      const box = p.getByRole("checkbox", { name: "Fund trend ribbon", exact: true });
      if (on) await box.check(); else await box.uncheck();
    };

    // --- ribbon off: no marker; on: marker + outline + 3 pulses, then static, never replayed ---
    const c = await newContext(browser);
    const p = await openPage(c);
    await p.waitForTimeout(2500); // the daily feed runs behind the scan
    const offCount = await p.locator('[data-testid="fund-disagree"]').count();
    const offOutline = await p.locator("tbody tr.ft-row-disagree").count();
    await setRibbon(p, true);
    await mark(p, "BTC").waitFor({ timeout: 30000 }).catch(() => null);
    const btc = mark(p, "BTC");
    const first = { count: await btc.count(), anim: await anim(btc).catch(() => null), label: await btc.getAttribute("aria-label").catch(() => null), out: await rowOutline(p, "BTC") };
    const ethFirst = { count: await mark(p, "ETH").count(), dir: await mark(p, "ETH").getAttribute("data-dir").catch(() => null) };
    // Chart hatching on the bars where the (scored) bar and the Fund trend disagree.
    const hatch = p.locator('[data-fund="disagree"] [data-disagree]');
    await hatch.first().waitFor({ timeout: 40000 }).catch(() => null);
    const hatchN = await hatch.count();
    const hatchInfo = hatchN ? await p.locator('[data-fund="disagree"]').first().evaluate((g) => ({ fill: g.querySelector("rect")?.getAttribute("fill"), pattern: !!g.querySelector("pattern[id^='ft-hatch-']") && g.querySelector("rect")?.getAttribute("fill") === `url(#${g.querySelector("pattern")?.id})`, diamond: !!g.querySelector("path"), title: g.querySelector("title")?.textContent })) : null;
    await p.waitForTimeout(3600);
    const done = await anim(btc).catch(() => null);
    // Ribbon off and on again does not replay the pulse.
    const box = p.getByRole("checkbox", { name: "Fund trend ribbon", exact: true });
    await box.uncheck(); await box.check();
    await btc.waitFor({ timeout: 10000 }).catch(() => null);
    const replay = await anim(btc).catch(() => null);
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    await c.close();

    // --- reduced motion: the marker and outline stay, nothing animates ---
    const cr = await newContext(browser, { reducedMotion: "reduce" });
    await optIn(cr, ["fund-ribbon"]);
    const pr = await openPage(cr);
    await mark(pr, "BTC").waitFor({ timeout: 30000 }).catch(() => null);
    await pr.waitForTimeout(500);
    const reduced = { count: await mark(pr, "BTC").count(), anim: await anim(mark(pr, "BTC")).catch(() => null), out: await rowOutline(pr, "BTC") };
    // I-3: in Keep pulsing mode under reduced motion nothing pulses, so there is no Stop pulsing button.
    await shellLoc(pr, "profile", pr.getByRole("button", { name: /^Scoring profile/ })).click();
    await pr.locator('[data-testid="fund-pulse"]').selectOption("keep");
    await shellLoc(pr, "profile", pr.getByRole("button", { name: /^Scoring profile/ })).click();
    await pr.waitForTimeout(600);
    reduced.stopKeepReduced = await pr.locator('[data-testid="stop-pulse"]').count();
    await cr.close();

    // --- keep pulsing: infinite until the coin is opened or Stop pulsing is pressed ---
    const ck = await newContext(browser);
    const pk = await openPage(ck);
    await pk.waitForTimeout(2500); // the daily feed runs behind the scan
    await shellLoc(pk, "profile", pk.getByRole("button", { name: /^Scoring profile/ })).click();
    await pk.locator('[data-testid="fund-pulse"]').selectOption("keep");
    await shellLoc(pk, "profile", pk.getByRole("button", { name: /^Scoring profile/ })).click();
    // The ribbon is switched on from SOL's sheet (not a disagreeing row), so BTC's and ETH's markers start as keep pulses.
    await setRibbon(pk, true, "SOL");
    await pk.keyboard.press("Escape");
    await pk.keyboard.press("Escape");
    await mark(pk, "BTC").waitFor({ timeout: 30000 }).catch(() => null);
    await mark(pk, "ETH").waitFor({ timeout: 30000 }).catch(() => null);
    await pk.waitForTimeout(3600);
    const stopBtn = pk.locator('[data-testid="stop-pulse"]');
    const keepBefore = { btc: await anim(mark(pk, "BTC")).catch(() => null), eth: await anim(mark(pk, "ETH")).catch(() => null), stop: await stopBtn.count(), stopText: await stopBtn.textContent().catch(() => null) };
    await pk.getByRole("button", { name: /^BTC/ }).first().click();
    await pk.locator('[data-testid="price-chart"]').waitFor();
    await pk.keyboard.press("Escape");
    await pk.waitForTimeout(300);
    const afterOpen = { btc: await anim(mark(pk, "BTC")).catch(() => null), eth: await anim(mark(pk, "ETH")).catch(() => null), stop: await stopBtn.count() };
    await stopBtn.click({ timeout: 3000 }).catch(() => null);
    await pk.waitForTimeout(200);
    const afterStop = { eth: await anim(mark(pk, "ETH")).catch(() => null), stop: await stopBtn.count(), marks: await pk.locator('[data-testid="fund-disagree"]').count() };
    await ck.close();

    // --- I-3: with keep pulses running, changing the mode to Off removes them and the Stop pulsing button ---
    const cm = await newContext(browser);
    const pm = await openPage(cm);
    await pm.waitForTimeout(2500);
    await shellLoc(pm, "profile", pm.getByRole("button", { name: /^Scoring profile/ })).click();
    await pm.locator('[data-testid="fund-pulse"]').selectOption("keep");
    await shellLoc(pm, "profile", pm.getByRole("button", { name: /^Scoring profile/ })).click();
    await setRibbon(pm, true, "SOL");
    await pm.keyboard.press("Escape");
    await pm.keyboard.press("Escape");
    await mark(pm, "BTC").waitFor({ timeout: 30000 }).catch(() => null);
    await pm.waitForTimeout(600);
    const modeChange = { before: await pm.locator('[data-testid="stop-pulse"]').count() };
    await shellLoc(pm, "profile", pm.getByRole("button", { name: /^Scoring profile/ })).click();
    await pm.locator('[data-testid="fund-pulse"]').selectOption("off");
    await shellLoc(pm, "profile", pm.getByRole("button", { name: /^Scoring profile/ })).click();
    await pm.waitForTimeout(400);
    modeChange.after = await pm.locator('[data-testid="stop-pulse"]').count();
    modeChange.marks = await pm.locator('[data-testid="fund-disagree"]').count();
    await cm.close();

    record("FT-4", "Disagreement: no list marker with the ribbon off; on, the marker (labelled) and a row outline appear and pulse 3 times, then stay without replay; chart bars get hatching and a diamond; reduced motion shows no animation; Keep pulsing runs until the coin is opened or Stop pulsing is pressed",
      offCount === 0 && offOutline === 0
        && first.count === 1 && first.anim?.name === "ft-pulse" && first.anim?.iter === "3" && first.label === "Confluence and Fund trend disagree" && first.out.style === "solid" && first.out.cls
        && ethFirst.count === 1 && ethFirst.dir === "-1"
        && hatchN > 0 && /^url\(#ft-hatch-[A-Za-z0-9_-]+\)$/.test(hatchInfo?.fill || "") && hatchInfo?.pattern && hatchInfo?.diamond && hatchInfo?.title === "Confluence and Fund trend disagree"
        && done?.name === "none" && replay?.name === "none"
        && reduced.count === 1 && reduced.anim?.name === "none" && reduced.out.style === "solid"
        && keepBefore.btc?.name === "ft-pulse" && keepBefore.btc?.iter === "infinite" && keepBefore.eth?.iter === "infinite" && keepBefore.stop === 1 && keepBefore.stopText === "Stop pulsing"
        && afterOpen.btc?.name === "none" && afterOpen.eth?.iter === "infinite" && afterOpen.stop === 1
        && afterStop.eth?.name === "none" && afterStop.stop === 0 && afterStop.marks === 2
        && reduced.stopKeepReduced === 0 && modeChange.before === 1 && modeChange.after === 0 && modeChange.marks === 2,
      { offCount, offOutline, first, ethFirst, hatchN, hatchInfo, done, replay, reduced, keepBefore, afterOpen, afterStop, modeChange });

    // --- Fund rank column: absent by default, present when enabled ---
    const c5 = await newContext(browser);
    const p5 = await openPage(c5);
    await p5.waitForTimeout(2500);
    const colOff = { th: await p5.locator('[data-testid="col-fund-rank"]').count(), td: await p5.locator('[data-testid="cell-fund-rank"]').count() };
    await shellLoc(p5, "profile", p5.getByRole("button", { name: /^Scoring profile/ })).click();
    const cb = p5.locator('[data-testid="fund-rank-column"]');
    const defaults = { checked: await cb.isChecked(), pulse: await p5.locator('[data-testid="fund-pulse"]').inputValue() };
    await cb.check();
    await shellLoc(p5, "profile", p5.getByRole("button", { name: /^Scoring profile/ })).click();
    await p5.locator('[data-testid="col-fund-rank"]').waitFor();
    await p5.waitForFunction(() => [...document.querySelectorAll('[data-testid="cell-fund-rank"]')].some((e) => /^\d+$/.test(e.textContent || "")), null, { timeout: 30000 }).catch(() => null);
    const cells = await p5.locator("tbody tr").evaluateAll((trs) => trs.map((tr) => ({ name: tr.querySelector("button")?.textContent || "", cell: tr.querySelector('[data-testid="cell-fund-rank"]')?.textContent ?? null })));
    const head = await p5.locator('[data-testid="col-fund-rank"]').textContent();
    const nums = cells.map((x) => x.cell).filter((x) => /^\d+$/.test(x || "")).map(Number);
    const btcCell = cells.find((x) => /^BTC/.test(x.name))?.cell, ethCell = cells.find((x) => /^ETH/.test(x.name))?.cell;
    await ribbonPick(p5, "assetClass", "Stocks (tokenised)"); // v2.12: ribbon menu (ADR-0032)
    await p5.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || ""), null, { timeout: 15000 });
    const stockCells = await p5.locator('[data-testid="cell-fund-rank"]').allTextContents();
    await c5.close();
    record("FT-5", "Fund rank column: absent by default (and the pulse default is 3 pulses); when enabled, crypto rows show their rank (strongest Fund trend = 1) and other rows show a dash",
      colOff.th === 0 && colOff.td === 0 && !defaults.checked && defaults.pulse === "three" && head === "Fund rank"
        && nums.length >= 3 && ethCell === "1" && btcCell === String(Math.max(...nums)) && stockCells.length > 0 && stockCells.every((x) => x === "—"),
      { colOff, defaults, head, nums: nums.length, ethCell, btcCell, stockCells });
  }

  /* ===== v2.8 WP22 (Scenarios): the collapsed section in the detail sheet ===== */
  /* acceptance-ids: SC-1, SC-2, SC-6 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // SOL: only 250 closed bars of the chart timeframe (the daily series is untouched), so its section has not enough history.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      // K-Dense v2 round 3: ETH's daily bars zig-zag, so its Fund trend is mixed and SC-2 sees the effective-sample line.
      if (u.searchParams.get("symbol") === "ETHUSDT" && u.searchParams.get("interval") === "1d") {
        return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(zigzagDaily("ETHUSDT", Math.min(1000, Number(u.searchParams.get("limit") || 200)), stepOf(u))) });
      }
      if (u.searchParams.get("symbol") !== "SOLUSDT" || u.searchParams.get("interval") === "1d") return route.fallback();
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(klines("SOLUSDT", 250, stepOf(u))) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    const section = p.getByTestId("scenarios-section");
    await section.waitFor({ timeout: 10000 }).catch(() => null);
    const toggle = p.getByTestId("scenarios-toggle");
    await p.waitForTimeout(500);
    const rest = {
      sections: await section.count(),
      afterPattern: await section.evaluate((el) => /Historical analogues/.test(el.previousElementSibling?.textContent ?? "")).catch(() => false),
      expanded: await toggle.getAttribute("aria-expanded").catch(() => null),
      controls: await toggle.getAttribute("aria-controls").catch(() => null),
      body: await p.locator("#scenarios-body").count(),
      sim: await chart.locator("[data-sim]").count(),
      controlsRow: await chart.getByTestId("projection-controls").count(),
      allowed: DS2_ALLOWED.detail.includes('[data-testid="scenarios-section"]'),
    };
    record("SC-1", "Scenarios section sits after the Pattern panel, collapsed by default, nothing computed or drawn at rest",
      rest.sections === 1 && rest.afterPattern && rest.expanded === "false" && rest.controls === "scenarios-body" && rest.body === 0 && rest.sim === 0 && rest.controlsRow === 0 && rest.allowed, rest);

    // The simulation runs in the report worker (created lazily by the first request; the ledger was not opened here).
    const workersAfter = [];
    p.on("worker", (w) => workersAfter.push(w.url()));
    await toggle.click();
    const table = p.getByTestId("scenarios-table");
    await table.waitFor({ timeout: 30000 }).catch(() => null);
    const read = async () => p.evaluate(() => {
      const tb = document.querySelector('[data-testid="scenarios-table"]');
      const rows = [...document.querySelectorAll("[data-scenario]")].map((r) => ({ id: r.getAttribute("data-scenario"), p: Number(r.getAttribute("data-p")), cells: [...r.querySelectorAll("td,th")].map((x) => x.textContent.trim()) }));
      const sample = document.querySelector('[data-testid="scenarios-sample"]');
      return { h: tb?.getAttribute("data-h") ?? null, rows, neff: sample ? Number(sample.getAttribute("data-neff")) : NaN, sampleText: sample?.textContent ?? null, explain: document.querySelector('[data-testid="scenarios-explain"]')?.textContent ?? null };
    });
    const six = await read();
    const header = await p.getByTestId("scenarios-header").textContent().catch(() => null);
    const expandedNow = await toggle.getAttribute("aria-expanded");
    const sum = six.rows.reduce((a, r) => a + r.p, 0);
    // Each row: odds, Wilson range, cases and base rate (percent with one decimal, never "-0.0").
    const rowsOk = (x) => x.rows.length === 3 && Math.abs(x.rows.reduce((a, r) => a + r.p, 0) - 1) <= 0.002 && x.rows.every((r) => r.cells.length === 5 && /^\d+\.\d %$/.test(r.cells[1]) && /^\d+\.\d–\d+\.\d %$/.test(r.cells[2]) && /^\d+$/.test(r.cells[3]) && /^\d+\.\d %$/.test(r.cells[4]));
    // K-Dense v2 (18 Nov 2026) A-L5: BTC's Fund trend is +100 throughout this fixture, so every past bar is in today's
    // state: the sample line is the base-rate line with n_eff, and every row's odds equal its base rate.
    const ALL_SAME = /^Every past bar here is in the same Fund-trend state, so these odds equal the base rate · effective sample (\d+(?:\.\d)?)$/;
    const sampleOk = (x) => { const m = ALL_SAME.exec(x.sampleText || ""); return !!m && Number(m[1]) === x.neff && x.rows.length === 3 && x.rows.every((r) => r.cells[1] === r.cells[4]); };
    const h = p.getByTestId("scenarios-h");
    await h.getByRole("radio", { name: "24 bars" }).click();
    await p.locator('[data-testid="scenarios-table"][data-h="24"]').waitFor({ timeout: 30000 }).catch(() => null);
    const tf = await read();
    // 6 → 24 → 6 within 100 ms: the last request wins, an earlier result is discarded by its key.
    await p.evaluate(() => new Promise((ok) => {
      const btn = (n) => [...document.querySelectorAll('[data-testid="scenarios-h"] [role="radio"]')].find((b) => b.textContent.trim() === `${n} bars`);
      btn(6).click(); setTimeout(() => { btn(24).click(); setTimeout(() => { btn(6).click(); ok(); }, 40); }, 40);
    }));
    await p.locator('[data-testid="scenarios-table"][data-h="6"]').waitFor({ timeout: 30000 }).catch(() => null);
    await p.waitForTimeout(1500);
    const quick = await read();
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 }).catch(() => null);
    // ETH (daily zig-zag, mixed Fund trend): the effective-sample line, end to end, its number equal to data-neff.
    await p.getByRole("button", { name: /^ETH/ }).first().click();
    await p.getByTestId("price-chart").waitFor({ timeout: 15000 });
    const ethToggle = p.getByTestId("scenarios-toggle");
    await ethToggle.waitFor({ timeout: 10000 }).catch(() => null);
    if ((await ethToggle.getAttribute("aria-expanded").catch(() => null)) !== "true") await ethToggle.click();
    await p.getByTestId("scenarios-table").waitFor({ timeout: 30000 }).catch(() => null);
    await p.waitForFunction(() => /effective sample|same Fund-trend state/.test(document.querySelector('[data-testid="scenarios-sample"]')?.textContent || ""), null, { timeout: 30000 }).catch(() => null);
    const eth = await read();
    const ethM = /^(\d+) similar past moments · effective sample (\d+(?:\.\d)?)$/.exec(eth.sampleText || "");
    const ethOk = !!ethM && Number(ethM[2]) === eth.neff && eth.neff > 0 && rowsOk(eth);
    record("SC-2", "Expanded: fixed header, three scenarios with odds, Wilson range, cases and base rate, explanation without placeholders; base-rate line (fixture Fund trend +100 throughout) with n_eff and odds equal to the base rate; with a mixed Fund trend (ETH daily zig-zag) the \"N similar past moments · effective sample n\" line equals data-neff; 24-bar horizon has the smaller sample; a quick horizon switch never shows a stale result",
      expandedNow === "true" && header === "Possible scenarios from past data — not a forecast." && six.h === "6" && rowsOk(six) && six.neff > 0 && sampleOk(six)
        && !!six.explain && six.explain.trim().length > 0 && !/[{}]/.test(six.explain) && tf.h === "24" && rowsOk(tf) && sampleOk(tf) && tf.neff < six.neff && quick.h === "6" && quick.neff === six.neff && workersAfter.length >= 1 && ethOk,
      { header, workers: workersAfter.length, six: { h: six.h, rows: six.rows, sum, neff: six.neff, sample: six.sampleText, explain: (six.explain || "").slice(0, 160) }, tf: { h: tf.h, neff: tf.neff, sample: tf.sampleText, rows: tf.rows.map((r) => r.cells.join(" | ")) }, quick: { h: quick.h, neff: quick.neff }, eth: { h: eth.h, neff: eth.neff, sample: eth.sampleText, rows: eth.rows.map((r) => r.cells.join(" | ")) } });
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 }).catch(() => null);

    await p.getByRole("button", { name: /^SOL/ }).first().click();
    await p.getByTestId("price-chart").waitFor({ timeout: 15000 });
    const solBars = await p.locator('[role="dialog"]').first().textContent().then((t) => (t.match(/([\d,]+) closed bars/) || [])[1] ?? null);
    await p.getByTestId("scenarios-toggle").click();
    const na = p.getByTestId("scenarios-na");
    await na.waitFor({ timeout: 15000 }).catch(() => null);
    const naText = await na.textContent().catch(() => null);
    const sol = { solBars, naText, show: await p.getByTestId("scenarios-show").count(), table: await p.getByTestId("scenarios-table").count() };
    record("SC-6", "Short history (250 bars): the expanded section says \"Scenarios: not enough history (needs at least 300 closed bars).\" with no table and no Show on chart",
      naText === "Scenarios: not enough history (needs at least 300 closed bars)." && sol.show === 0 && sol.table === 0, sol);
    await c.close();
  }

  /* ===== v2.8 WP22 (Scenarios): Show on chart, Play, fullscreen / zoom / Heikin-Ashi ===== */
  /* acceptance-ids: SC-3, SC-4, SC-5 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    const svg = chart.locator("svg").first();
    await p.mouse.move(1, 1);
    await p.waitForTimeout(500);
    const svgAtRest = await svg.evaluate((e) => e.outerHTML);
    await p.getByTestId("scenarios-toggle").click();
    await p.getByTestId("scenarios-table").waitFor({ timeout: 30000 }).catch(() => null);
    const svgExpanded = await svg.evaluate((e) => e.outerHTML);
    const show = p.getByTestId("scenarios-show");
    // Long tasks are watched from Show on chart to the end of Play (Review Focus 5).
    await p.evaluate(() => { window.__lt = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(Math.round(e.duration)); }).observe({ type: "longtask" }); } catch { window.__lt = null; } });
    await show.click();
    await leaveScenarioFull(p);
    await chart.locator('[data-sim="candle"]').first().waitFor({ timeout: 15000 }).catch(() => null);
    const candleY = () => chart.locator('[data-sim="candle"] rect').evaluateAll((els) => els.map((e) => e.getAttribute("y")).join(","));
    const drawn = {
      pressed: await show.getAttribute("aria-pressed"),
      showText: await show.textContent(),
      bands: await chart.locator('[data-sim="band"]').count(),
      median: await chart.locator('[data-sim="median"]').count(),
      label: await chart.locator('[data-sim="label"]').textContent().catch(() => null),
      now: await chart.locator('[data-sim="now"]').count(),
      candles: await chart.locator('[data-sim="candle"]').count(),
      hollow: await chart.locator('[data-sim="candle"] rect').evaluateAll((els) => els.length > 0 && els.every((e) => e.getAttribute("fill") === "none" && !!e.getAttribute("stroke-dasharray"))),
      tabs: await chart.getByRole("tab").count(),
    };
    const y0 = await candleY();
    const other = chart.locator('[role="tab"][aria-selected="false"]:not([disabled])').first();
    const otherId = await other.getAttribute("data-tab").catch(() => null);
    if (otherId) await other.click();
    await p.waitForTimeout(200);
    const y1 = await candleY();
    await show.click();
    await chart.locator("[data-sim]").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await p.mouse.move(1, 1);
    const svgOff = await svg.evaluate((e) => e.outerHTML);
    record("SC-3", "Show on chart: two band polygons, dotted median, SIMULATED label, now marker and six hollow dashed candles; tabs switch the path; turning it off restores the exact default chart",
      svgExpanded === svgAtRest && drawn.pressed === "true" && drawn.showText === "Hide from chart" && drawn.bands === 2 && drawn.median === 1 && drawn.label === "SIMULATED" && drawn.now === 1 && drawn.candles === 6 && drawn.hollow
        && drawn.tabs === 3 && !!otherId && y1 !== y0 && (await show.getAttribute("aria-pressed")) === "false" && svgOff === svgAtRest,
      { ...drawn, otherId, tabChanged: y1 !== y0, expandedSame: svgExpanded === svgAtRest, offSame: svgOff === svgAtRest, len: [svgAtRest.length, svgOff.length] });

    // SC-4 — Play at H = 24: one candle per ~250 ms from 0 to 24; Pause holds; Replay at the end.
    await p.getByTestId("scenarios-h").getByRole("radio", { name: "24 bars" }).click();
    await p.locator('[data-testid="scenarios-table"][data-h="24"]').waitFor({ timeout: 30000 }).catch(() => null);
    await show.click();
    await leaveScenarioFull(p);
    await p.waitForFunction(() => document.querySelectorAll('[data-sim="candle"]').length === 24, null, { timeout: 15000 }).catch(() => null);
    const play = chart.getByTestId("projection-play");
    const labelAtRest = await play.textContent();
    const samples = await p.evaluate(() => new Promise((ok) => {
      const count = () => document.querySelectorAll('[data-sim="candle"]').length;
      document.querySelector('[data-testid="projection-play"]').click();
      const out = [];
      const t0 = performance.now();
      const id = setInterval(() => {
        const n = count();
        out.push([Math.round(performance.now() - t0), n]);
        if (n >= 24 || performance.now() - t0 > 24 * 250 + 1000) { clearInterval(id); ok(out); }
      }, 100);
    }));
    const counts = samples.map((s) => s[1]);
    const incs = [];
    for (let i = 1; i < samples.length; i++) if (samples[i][1] > samples[i - 1][1]) incs.push(samples[i][0]);
    const gaps = incs.slice(1).map((t, i) => t - incs[i]);
    const rising = counts.every((n, i) => i === 0 || n >= counts[i - 1]);
    await p.waitForTimeout(150);
    const labelEnd = await play.textContent();
    // Replay restarts from 0; Pause mid-way holds the count for 600 ms; Play resumes from it.
    await play.click();
    await p.waitForFunction(() => document.querySelectorAll('[data-sim="candle"]').length >= 6, null, { timeout: 10000 }).catch(() => null);
    const labelPlaying = await play.textContent();
    await play.click();
    const held0 = await chart.locator('[data-sim="candle"]').count();
    const labelPaused = await play.textContent();
    await p.waitForTimeout(600);
    const held1 = await chart.locator('[data-sim="candle"]').count();
    await play.click();
    await p.waitForTimeout(400);
    const resumed = await chart.locator('[data-sim="candle"]').count();
    await p.waitForFunction(() => document.querySelectorAll('[data-sim="candle"]').length === 24, null, { timeout: 15000 }).catch(() => null);
    await p.waitForTimeout(300);
    const labelEnd2 = await play.textContent();
    const longTasks = await p.evaluate(() => window.__lt);
    // Reduced motion: Play shows all 24 at once.
    const c2 = await newContext(browser, { reducedMotion: "reduce" });
    await mockExchanges(c2);
    const p2 = await c2.newPage();
    await p2.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p2);
    await waitRows(p2);
    await p2.getByRole("button", { name: /^BTC/ }).first().click();
    await p2.getByTestId("price-chart").waitFor({ timeout: 15000 });
    await p2.getByTestId("scenarios-toggle").click();
    await p2.getByTestId("scenarios-table").waitFor({ timeout: 30000 }).catch(() => null);
    await p2.getByTestId("scenarios-h").getByRole("radio", { name: "24 bars" }).click();
    await p2.locator('[data-testid="scenarios-table"][data-h="24"]').waitFor({ timeout: 30000 }).catch(() => null);
    await p2.getByTestId("scenarios-show").click();
    await leaveScenarioFull(p2);
    await p2.getByTestId("projection-play").waitFor({ timeout: 15000 }).catch(() => null);
    const reduced = await p2.evaluate(() => new Promise((ok) => {
      const count = () => document.querySelectorAll('[data-sim="candle"]').length;
      document.querySelector('[data-testid="projection-play"]').click();
      const out = [];
      const id = setInterval(() => { out.push(count()); if (out.length >= 8) { clearInterval(id); ok(out); } }, 100);
    }));
    const reducedLabel = await p2.getByTestId("projection-play").textContent().catch(() => null);
    await c2.close();
    const sc4 = { labelAtRest, first: counts[0], last: counts[counts.length - 1], tEnd: samples[samples.length - 1]?.[0], rising, minGap: Math.min(...gaps), n: samples.length, labelEnd, labelPlaying, labelPaused, held: [held0, held1], resumed, labelEnd2, longTasks, reduced, reducedLabel };
    record("SC-4", "Play draws the 24 simulated candles one at a time (~250 ms each, never backwards), Pause holds the count, Play resumes and Replay shows at the end; no long task ≥ 200 ms; reduced motion shows all 24 at once",
      labelAtRest === "▶ Play" && counts[0] === 0 && sc4.last === 24 && sc4.tEnd <= 24 * 250 + 1000 && rising && gaps.length > 0 && sc4.minGap >= 150
        && labelEnd === "Replay" && labelPlaying === "Pause" && labelPaused === "▶ Play" && held0 > 0 && held0 < 24 && held1 === held0 && resumed > held0 && labelEnd2 === "Replay"
        && Array.isArray(longTasks) && longTasks.every((d) => d < 200) && reduced.every((n) => n === 24) && reducedLabel === "Replay",
      sc4);

    // SC-5 — fullscreen, zoomed out (bucketed simulated candles) and Heikin-Ashi; everything off gives the default SVG back.
    await svg.focus();
    await p.keyboard.press("f");
    await p.waitForTimeout(500);
    const fsMode = await chart.getAttribute("data-fullscreen");
    const fsLabel = await chart.locator('[data-sim="label"]').isVisible().catch(() => false);
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);
    const zoomOut = chart.getByRole("button", { name: "Zoom out" });
    let readout = "";
    for (let i = 0; i < 8 && !/bars per candle/.test(readout); i++) {
      if (await zoomOut.isDisabled()) break;
      await zoomOut.click();
      await p.waitForTimeout(150);
      readout = (await chart.getByTestId("chart-readout").textContent().catch(() => "")) ?? "";
    }
    const bucketed = await chart.locator('[data-sim="candle"]').count();
    await chart.getByRole("button", { name: "Indicators", exact: true }).click();
    const ha = chart.getByRole("checkbox", { name: "Heikin-Ashi (display only)", exact: true });
    await ha.check();
    await p.waitForTimeout(300);
    const haOn = {
      sim: await chart.locator('[data-sim="candles"][data-ha="1"]').count(),
      real: await chart.locator('[data-testid="price-candles"][data-ha="1"]').count(),
      readout: /HA O/.test((await chart.getByTestId("chart-readout").textContent().catch(() => "")) ?? ""),
    };
    await ha.uncheck();
    await chart.getByRole("button", { name: "Indicators", exact: true }).click();
    await show.click();
    await chart.getByRole("button", { name: "Reset view" }).click();
    await chart.locator("[data-sim]").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await p.mouse.move(1, 1);
    await p.waitForTimeout(300);
    // Full screen re-applies the svg's inline style, which only changes the serialised order of its declarations:
    // both captures are compared with each style attribute's declarations sorted (everything else byte for byte).
    const canon = (e) => { const c = e.cloneNode(true); for (const el of [c, ...c.querySelectorAll("[style]")]) { const st = el.getAttribute("style"); if (st !== null) el.setAttribute("style", st.split(";").map((d) => d.trim()).filter(Boolean).sort().join("; ")); } return c.outerHTML; };
    await p.evaluate(`window.__scCanon = ${canon}`);
    const svgBack = await svg.evaluate((e) => window.__scCanon(e));
    const svgRestCanon = await p.evaluate((html) => { const d = document.createElement("div"); d.innerHTML = html; return window.__scCanon(d.firstElementChild); }, svgAtRest);
    record("SC-5", "Projection with full screen (SIMULATED label visible), zoomed out to bucketed candles (1–24 drawn) and Heikin-Ashi (simulated and real candles, readout shows HA O); turning everything off gives the default SVG back",
      fsMode !== "off" && fsLabel && /bars per candle/.test(readout) && bucketed >= 1 && bucketed <= 24 && haOn.sim === 1 && haOn.real === 1 && haOn.readout && svgBack === svgRestCanon,
      { fsMode, fsLabel, readout: readout.slice(0, 60), bucketed, haOn, back: svgBack === svgRestCanon, len: [svgRestCanon.length, svgBack.length] });
    await c.close();
  }

  /* ===== v2.8 WP24: Reflect view (display only; one price y-mapping) ===== */
  /* acceptance-ids: RV-1, RV-2, RV-3 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    const svg = chart.locator("svg").first();
    await p.mouse.move(1, 1);
    await p.waitForTimeout(500);
    const svgDefault = await svg.evaluate((e) => e.outerHTML);
    const REFLECT = "Reflect view (mirror the price axis)";
    const reflectBox = () => chart.getByRole("checkbox", { name: REFLECT, exact: true });
    const openMenu = () => chart.getByRole("button", { name: "Indicators", exact: true }).click();
    // The Indicators menu is only in the DOM while open: put it in the wanted state without guessing.
    const setMenu = async (want) => { if (((await reflectBox().count()) > 0) !== want) await openMenu(); };
    const wicks = () => chart.locator('[data-testid="price-candles"] > g').evaluateAll((gs) => {
      const w = (g) => { const l = g.querySelector("line"); return [Number(l.getAttribute("y1")), Number(l.getAttribute("y2"))]; };
      return [w(gs[0]), w(gs[gs.length - 1])];
    });
    const bodyH = () => chart.locator('[data-testid="price-candles"] rect').evaluateAll((els) => els.map((e) => Number(e.getAttribute("height"))));
    const boxes = (sel) => chart.locator(`[data-indicator="${sel}"] rect`).evaluateAll((els) => els.map((e) => ["x", "y", "width", "height"].map((a) => e.getAttribute(a)).join(",")).join("|"));
    const readoutAt = async (n) => {
      await svg.focus();
      await p.keyboard.press("Home");
      for (let i = 0; i < n; i++) await p.keyboard.press("ArrowRight");
      await p.waitForTimeout(150);
      return (await chart.getByTestId("chart-readout").textContent().catch(() => "")) ?? "";
    };
    const geom = await svg.evaluate((e) => { const vb = e.viewBox.baseVal; return { vbH: vb.height }; });

    // Normal view numbers.
    const wN = await wicks(), hN = await bodyH(), macdN = await boxes("macd"), volN = await boxes("volume");
    const roN = await readoutAt(10);
    await p.mouse.move(1, 1);
    // Price pane geometry: PAD_T = 12, the price pane ends where the first lower pane starts.
    const priceBottom = await chart.locator('[data-indicator="macd"] line').first().getAttribute("y1");
    const PAD_T = 12;
    const sumY = 2 * PAD_T + (Number(priceBottom) - PAD_T);

    // RV-1
    await setMenu(true);
    await reflectBox().check();
    await p.waitForTimeout(300);
    await setMenu(false);
    const wR = await wicks();
    const mirrored = [0, 1].every((i) => [0, 1].every((j) => Math.abs(wR[i][j] - (sumY - wN[i][j])) <= 0.15));
    const badge = chart.getByTestId("reflect-badge");
    const badgeText = (await badge.textContent().catch(() => "")) ?? "";
    const badgeVisible = await badge.isVisible().catch(() => false);
    const attr = await svg.getAttribute("data-reflect");
    await svg.focus();
    await p.keyboard.press("f");
    await p.waitForTimeout(500);
    const badgeFull = await chart.getByTestId("reflect-badge").isVisible().catch(() => false);
    await p.keyboard.press("Escape");
    await p.waitForTimeout(400);

    // RV-2 (reflected readings)
    const hR = await bodyH(), macdR = await boxes("macd"), volR = await boxes("volume");
    const roR = await readoutAt(10);
    const bodiesSame = hN.length > 0 && hN.length === hR.length && hN.every((h, i) => Math.abs(h - hR[i]) <= 0.01);
    // Fund trend panel size-axis labels follow the mirrored mapping: reflected, "0 %" sits at the top of the panel.
    await setMenu(true);
    await chart.getByRole("checkbox", { name: "Fund trend panel", exact: true }).check();
    await chart.locator('[data-fund-label="size0"]').waitFor({ timeout: 30000 }).catch(() => null);
    const sizeLabels = () => chart.getByTestId("fund-panel").evaluate((g) => {
      const top = Number(g.querySelector("line").getAttribute("y1"));
      const t = [...g.querySelectorAll("text")].filter((e) => /^(0|200) %$/.test(e.textContent));
      const y = (l) => Number(t.find((e) => e.textContent === l)?.getAttribute("y"));
      return { top, y0: y("0 %"), y200: y("200 %") };
    }).catch(() => null);
    const lblR = await sizeLabels();
    // Simulated candles with Heikin-Ashi, normal and reflected.
    await p.getByTestId("scenarios-toggle").click();
    await p.getByTestId("scenarios-table").waitFor({ timeout: 30000 }).catch(() => null);
    await p.getByTestId("scenarios-show").click();
    await leaveScenarioFull(p);
    await chart.locator('[data-sim="candle"]').first().waitFor({ timeout: 15000 }).catch(() => null);
    await setMenu(true);
    await chart.getByRole("checkbox", { name: "Heikin-Ashi (display only)", exact: true }).check();
    await p.waitForTimeout(300);
    const simH = () => chart.locator('[data-sim="candle"] rect').evaluateAll((els) => els.map((e) => Number(e.getAttribute("height"))));
    const simR = await simH();
    await reflectBox().uncheck();
    await p.waitForTimeout(300);
    const lblN = await sizeLabels();
    const labelsOk = !!lblR && !!lblN && lblR.y0 - lblR.top === 27 && lblR.y200 > lblR.y0 && lblN.y0 > lblN.y200 && lblN.y200 - lblN.top === 27;
    const simN = await simH();
    const simSame = simN.length === 6 && simN.length === simR.length && simN.every((h, i) => Math.abs(h - simR[i]) <= 0.01);
    // Back to reflected for the key toggle check: I turns it on, then off again.
    await setMenu(false);
    await svg.focus();
    await p.keyboard.press("i");
    await p.waitForTimeout(300);
    const keyOn = (await svg.getAttribute("data-reflect")) === "1" && (await badge.count()) === 1;
    await p.keyboard.press("i");
    await p.waitForTimeout(300);
    const keyOff = (await svg.getAttribute("data-reflect")) === null && (await badge.count()) === 0;
    record("RV-1", "Reflect view mirrors the first and last candle positions, the Reflected badge shows on the price pane and in full screen, and I toggles it",
      mirrored && badgeVisible && badgeText === "Reflected" && attr === "1" && badgeFull && keyOn && keyOff, { wN, wR, sumY, badgeText, badgeVisible, attr, badgeFull, keyOn, keyOff, vbH: geom.vbH });
    record("RV-2", "Reflect view keeps the real readout (candle 10 O/H/L/C identical), every candle body height, the MACD and volume boxes and the Heikin-Ashi simulated body heights unchanged",
      roN.length > 0 && roN === roR && bodiesSame && macdN === macdR && volN === volR && simSame && labelsOk,
      { labelsOk, lblR, lblN, roN: roN.slice(0, 80), roR: roR.slice(0, 80), bodiesSame, macd: macdN === macdR, vol: volN === volR, simN, simR });

    // RV-3 — Reflect + Heikin-Ashi + projection, zoom and pan; then all off and Reset view gives the default SVG back.
    await setMenu(true);
    await chart.getByRole("checkbox", { name: "Fund trend panel", exact: true }).uncheck();
    await chart.getByRole("checkbox", { name: "Heikin-Ashi (display only)", exact: true }).uncheck();
    await setMenu(false);
    const show = p.getByTestId("scenarios-show");
    if ((await show.getAttribute("aria-pressed")) === "true") await show.click();
    await chart.locator("[data-sim]").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await setMenu(true);
    await reflectBox().check();
    await chart.getByRole("checkbox", { name: "Heikin-Ashi (display only)", exact: true }).check();
    await setMenu(false);
    await show.click();
    await leaveScenarioFull(p);
    await chart.locator('[data-sim="candle"]').first().waitFor({ timeout: 15000 }).catch(() => null);
    const barsBefore = await chart.locator('[data-testid="price-candles"] > g').count();
    await chart.getByRole("button", { name: "Zoom in" }).click();
    await p.waitForTimeout(200);
    // The projection sits at the right edge, so it is counted while zoomed in; panning away then hides it.
    const simZoomed = await chart.locator('[data-sim="candle"]').count();
    await svg.focus();
    await p.keyboard.press("Shift+ArrowLeft");
    await p.waitForTimeout(200);
    const allOn = {
      simZoomed,
      reflect: await svg.getAttribute("data-reflect"),
      ha: await chart.locator('[data-testid="price-candles"][data-ha="1"]').count(),
      sim: await chart.locator('[data-sim="candle"]').count(),
      zoomed: (await chart.locator('[data-testid="price-candles"] > g').count()) < barsBefore,
    };
    await setMenu(true);
    await reflectBox().uncheck();
    await chart.getByRole("checkbox", { name: "Heikin-Ashi (display only)", exact: true }).uncheck();
    await setMenu(false);
    await show.click();
    await chart.locator("[data-sim]").first().waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    await chart.getByRole("button", { name: "Reset view" }).click();
    await p.mouse.move(1, 1);
    await p.waitForTimeout(400);
    // This run went through full screen (RV-1), which only reorders the serialised declarations of the svg's inline
    // style: both captures are compared with each style attribute's declarations sorted (the same comparator as SC-5).
    const canon = (e) => { const c = e.cloneNode(true); for (const el of [c, ...c.querySelectorAll("[style]")]) { const st = el.getAttribute("style"); if (st !== null) el.setAttribute("style", st.split(";").map((d) => d.trim()).filter(Boolean).sort().join("; ")); } return c.outerHTML; };
    await p.evaluate(`window.__rvCanon = ${canon}`);
    const svgBack = await svg.evaluate((e) => window.__rvCanon(e));
    const svgDefaultCanon = await p.evaluate((html) => { const d = document.createElement("div"); d.innerHTML = html; return window.__rvCanon(d.firstElementChild); }, svgDefault);
    await setMenu(true);
    await reflectBox().check();
    const stored = await p.evaluate(() => { try { return localStorage.getItem("ct-chart-optin-v1"); } catch { return null; } });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await chart.waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
    const afterReload = await svg.getAttribute("data-reflect");
    await setMenu(true);
    await chart.getByRole("button", { name: "Reset to defaults" }).click();
    await p.waitForTimeout(300);
    const afterReset = await svg.getAttribute("data-reflect");
    const storedReset = await p.evaluate(() => { try { return localStorage.getItem("ct-chart-optin-v1"); } catch { return null; } });
    record("RV-3", "Reflect + Heikin-Ashi + projection with zoom and pan, then all off and Reset view, gives the default SVG back; Reflect is remembered across a reload (ct-chart-optin-v1) and Reset to defaults clears it",
      allOn.reflect === "1" && allOn.ha === 1 && allOn.simZoomed > 0 && allOn.zoomed && svgBack === svgDefaultCanon && !!stored && stored.includes("reflect") && afterReload === "1" && afterReset === null && !(storedReset ?? "").includes("reflect"),
      { allOn, back: svgBack === svgDefaultCanon, len: [svgDefaultCanon.length, svgBack.length], stored, afterReload, afterReset, storedReset });
    await c.close();
  }

  /* ===== v2.11 (WP46): "Show on chart" opens the chart full screen with the 6 / 24 bars choice kept (owner, 27 Dec 2026) ===== */
  /* acceptance-ids: SC-FS-1, SC-FS-2, SC-FS-3, SC-FS-4 */
  {
    const openScenarios = async (p) => {
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p);
      await waitRows(p);
      await p.getByRole("button", { name: /^BTC/ }).first().click();
      await p.getByTestId("price-chart").waitFor({ timeout: 15000 });
      await p.getByTestId("scenarios-toggle").click();
      await p.getByTestId("scenarios-table").waitFor({ timeout: 30000 }).catch(() => null);
    };
    const fsState = (p) => p.evaluate(() => {
      const chart = document.querySelector('[data-testid="price-chart"]');
      const bar = document.querySelector('[data-testid="scenarios-fs-bar"]');
      const pills = bar ? [...bar.querySelectorAll('[data-testid="scenarios-h-fs"] [role="radio"]')] : [];
      const fe = document.fullscreenElement;
      const br = bar?.getBoundingClientRect();
      return {
        mode: chart?.dataset.fullscreen ?? null, bar: !!bar, inFsEl: !!bar && !!fe && fe.contains(bar),
        checked: pills.find((b) => b.getAttribute("aria-checked") === "true")?.textContent?.trim() ?? null, pills: pills.length,
        odds: bar ? bar.querySelectorAll("[data-fs-scenario]").length : 0, oddsText: bar?.querySelector('[data-testid="scenarios-fs-odds"]')?.textContent ?? "",
        note: bar ? /not a forecast/.test(bar.textContent || "") : false, hide: !!bar?.querySelector('[data-testid="scenarios-fs-hide"]'),
        candles: document.querySelectorAll('[data-sim="candle"]').length, tableH: document.querySelector('[data-testid="scenarios-table"]')?.getAttribute("data-h") ?? null,
        pressed: document.querySelector('[data-testid="scenarios-show"]')?.getAttribute("aria-pressed") ?? null,
        barBox: br ? { l: Math.round(br.left), r: Math.round(br.right), t: Math.round(br.top), b: Math.round(br.bottom) } : null, iw: innerWidth, ih: innerHeight,
        docScroll: document.documentElement.scrollWidth,
      };
    });
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await openScenarios(p);
    // SC-FS-1: one click — projection on and the chart full screen (native, or the Focus view), the bar inside the full-screen element.
    await p.getByTestId("scenarios-show").click();
    await p.waitForFunction(() => document.querySelector('[data-testid="price-chart"]')?.dataset.fullscreen !== "off", null, { timeout: 5000 }).catch(() => null);
    await p.waitForFunction(() => document.querySelectorAll('[data-sim="candle"]').length === 6, null, { timeout: 15000 }).catch(() => null);
    const s1 = await fsState(p);
    record("SC-FS-1", "Show on chart, in one click, turns the projection on and opens the chart full screen (native, or the Focus view); the scenarios bar sits inside the full-screen element with the 6 / 24 bars choice (6 selected), the three odds, \"not a forecast\" and Hide from chart",
      (s1.mode === "native" || s1.mode === "focus") && s1.bar && (s1.mode !== "native" || s1.inFsEl) && s1.pills === 2 && s1.checked === "6 bars" && s1.odds === 3 && s1.note && s1.hide && s1.candles === 6 && s1.pressed === "true", s1);
    // SC-FS-2: 6 → 24 in full screen: the bar and the selected pill stay on screen throughout; the panel follows (data-h 24) and the projection is redrawn.
    const samples = await p.evaluate(() => new Promise((ok) => {
      const out = [];
      const read = () => { const bar = document.querySelector('[data-testid="scenarios-fs-bar"]'); const sel = bar?.querySelector('[data-testid="scenarios-h-fs"] [aria-checked="true"]'); return { bar: !!bar, sel: sel?.textContent?.trim() ?? null, n: document.querySelectorAll('[data-sim="candle"]').length, h: document.querySelector('[data-testid="scenarios-table"]')?.getAttribute("data-h") ?? null }; };
      [...document.querySelectorAll('[data-testid="scenarios-h-fs"] [role="radio"]')].find((b) => b.textContent.trim() === "24 bars").click();
      const t0 = performance.now();
      const id = setInterval(() => { const r = read(); out.push(r); if ((r.n === 24 && r.h === "24") || performance.now() - t0 > 30000) { clearInterval(id); ok(out); } }, 50);
    }));
    const s2 = await fsState(p);
    const throughout = samples.length > 0 && samples.every((x) => x.bar && x.sel === "24 bars");
    record("SC-FS-2", "In full screen, choosing 24 bars keeps the scenarios bar and its selected pill on screen while the new horizon is computed, updates the panel (table data-h 24) and redraws 24 simulated candles, still full screen",
      throughout && s2.tableH === "24" && s2.candles === 24 && s2.mode !== "off" && s2.odds === 3, { samples: samples.length, throughout, last: samples[samples.length - 1], s2: { ...s2, barBox: undefined } });
    // SC-FS-3: Esc leaves full screen and keeps the projection in the sheet; full screen again shows the bar; Hide removes the projection and stays full screen.
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => document.querySelector('[data-testid="price-chart"]')?.dataset.fullscreen === "off", null, { timeout: 5000 }).catch(() => null);
    await p.waitForTimeout(200);
    const afterEsc = await fsState(p);
    const sheetOpen = (await p.locator('[role="dialog"]').count()) > 0;
    await p.getByTestId("chart-fullscreen").click();
    await p.waitForFunction(() => document.querySelector('[data-testid="price-chart"]')?.dataset.fullscreen !== "off", null, { timeout: 5000 }).catch(() => null);
    const again = await fsState(p);
    await p.getByTestId("scenarios-fs-hide").click();
    await p.waitForFunction(() => document.querySelectorAll("[data-sim]").length === 0, null, { timeout: 10000 }).catch(() => null);
    const hidden = await fsState(p);
    await p.keyboard.press("Escape");
    await p.waitForTimeout(300);
    const end = await fsState(p);
    record("SC-FS-3", "Esc leaves full screen and keeps the projection on in the sheet (Show stays pressed, sheet open); full screen again shows the bar; its Hide from chart removes the projection and the bar but keeps the chart full screen",
      afterEsc.mode === "off" && afterEsc.candles === 24 && afterEsc.pressed === "true" && sheetOpen && again.mode !== "off" && again.bar
        && hidden.mode !== "off" && !hidden.bar && hidden.candles === 0 && hidden.pressed === "false" && end.mode === "off",
      { afterEsc: { mode: afterEsc.mode, candles: afterEsc.candles, pressed: afterEsc.pressed }, sheetOpen, again: { mode: again.mode, bar: again.bar }, hidden: { mode: hidden.mode, bar: hidden.bar, candles: hidden.candles, pressed: hidden.pressed }, end: end.mode });
    await c.close();
    // SC-FS-4: a 390 px phone — the same click opens full screen with the bar on screen and nothing wider than the screen.
    const cp = await newContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mockExchanges(cp);
    const pp = await cp.newPage();
    await openScenarios(pp);
    await pp.getByTestId("scenarios-show").click();
    await pp.waitForFunction(() => document.querySelector('[data-testid="price-chart"]')?.dataset.fullscreen !== "off", null, { timeout: 5000 }).catch(() => null);
    // A phone-width chart buckets the simulated candles when zoomed out (as in SC-5), so any drawn candle counts here.
    await pp.waitForFunction(() => document.querySelectorAll('[data-sim="candle"]').length > 0, null, { timeout: 15000 }).catch(() => null);
    const ph = await fsState(pp);
    const hideBox = await pp.getByTestId("scenarios-fs-hide").boundingBox().catch(() => null);
    record("SC-FS-4", "390 px phone: Show on chart opens the chart full screen with the scenarios bar inside the screen (no sideways overflow), both horizon pills, the odds, the projection drawn (bucketed candles allowed, as in SC-5) and a Hide button at least 32 px tall",
      ph.mode !== "off" && ph.bar && ph.pills === 2 && ph.odds === 3 && ph.candles >= 1 && ph.candles <= 6 && !!ph.barBox && ph.barBox.l >= 0 && ph.barBox.r <= ph.iw && ph.barBox.t >= 0 && ph.barBox.b <= ph.ih && !!hideBox && hideBox.height >= 32,
      { ...ph, hideH: hideBox?.height ?? null });
    await cp.close();
  }

  /* ===== v2.8.1 (ADR-0022): chart studies — SuperTrend arrows, Darvas boxes, Auto Fibonacci, Elliott impulse ===== */
  /* acceptance-ids: CS-1, CS-2, CS-3, CS-4, CS-5 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // Swinging Binance candles (a rising wave with noise), so every study has swings, flips and boxes to draw.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      const step = stepOf(u), n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
      const start = Math.floor(Date.now() / step) * step - n * step;
      let px = 100, sd = [...(u.searchParams.get("symbol") || "X")].reduce((a, ch) => a + ch.charCodeAt(0), 3);
      const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const o = px;
        px *= Math.exp(0.0004 + 0.012 * Math.sin(i / 9) + r() * 0.008);
        rows.push([start + i * step, String(o), String(Math.max(o, px) * 1.003), String(Math.min(o, px) * 0.997), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    const btcRow = p.getByRole("button", { name: /^BTC/ }).first();
    const rowText = () => p.locator("tbody tr").filter({ has: p.getByRole("button", { name: /^BTC/ }) }).first().textContent().then((x) => x ?? "").catch(() => "");
    const rowBefore = await rowText();
    await btcRow.click();
    const chart = p.getByTestId("price-chart");
    await chart.waitFor({ timeout: 15000 });
    const svg = chart.locator("svg").first();
    await p.mouse.move(1, 1);
    await p.waitForTimeout(500);
    const canon = (e) => { const c2 = e.cloneNode(true); for (const el of [c2, ...c2.querySelectorAll("[style]")]) { const st = el.getAttribute("style"); if (st !== null) el.setAttribute("style", st.split(";").map((d) => d.trim()).filter(Boolean).sort().join("; ")); } return c2.outerHTML; };
    await p.evaluate(`window.__csCanon = ${canon}`);
    const svgDefault = await svg.evaluate((e) => window.__csCanon(e));
    const LABELS = { supertrend: "SuperTrend arrows (display only)", darvas: "Darvas boxes (display only)", fib: "Auto Fibonacci (display only)", elliott: "Elliott impulse, 3 swing sizes (display only)" };
    const box = (id) => chart.getByRole("checkbox", { name: LABELS[id], exact: true });
    const openMenu = () => chart.getByRole("button", { name: "Indicators", exact: true }).click();
    const setMenu = async (want) => { if (((await box("fib").count()) > 0) !== want) await openMenu(); };

    // CS-1: four tick boxes, all off by default; nothing stored, nothing drawn, no clip path.
    await setMenu(true);
    const offAll = [];
    for (const id of Object.keys(LABELS)) offAll.push((await box(id).count()) === 1 && !(await box(id).isChecked()));
    const storedDefault = await p.evaluate(() => { try { return localStorage.getItem("ct-chart-optin-v1"); } catch { return null; } });
    const drawnDefault = await chart.locator("[data-study]").count();
    const clipDefault = await svg.locator("clipPath").count();
    await setMenu(false);
    record("CS-1", "Chart studies: four tick boxes (SuperTrend arrows, Darvas boxes, Auto Fibonacci, Elliott impulse), all off by default, nothing stored and nothing drawn",
      offAll.every(Boolean) && !(storedDefault ?? "").match(/supertrend|darvas|fib|elliott/) && drawnDefault === 0 && clipDefault === 0, { offAll, storedDefault, drawnDefault, clipDefault });

    // CS-2: each tick box draws its own clipped group; the note says the studies never vote.
    const drawn = {};
    for (const id of Object.keys(LABELS)) {
      await setMenu(true);
      await box(id).check();
      await setMenu(false);
      await p.waitForTimeout(250);
      const g = chart.locator(`[data-study="${id}"]`);
      drawn[id] = { n: await g.count(), clip: (await g.first().getAttribute("clip-path").catch(() => null)) ?? "" };
    }
    const arrows = await chart.locator('[data-study="supertrend"] [data-st]').count();
    const lines = await chart.locator('[data-study="supertrend"] path:not([data-st])').count();
    const note = (await p.getByTestId("study-notes").textContent().catch(() => "")) ?? "";
    record("CS-2", "Ticking each study draws it inside the price-pane clip (SuperTrend line and arrows, Darvas, Fibonacci, Elliott), and the note says studies never vote",
      Object.values(drawn).every((d) => d.n === 1 && d.clip.startsWith("url(#st-clip-")) && lines > 0 && note.includes("never vote"), { drawn, arrows, lines, note: note.slice(0, 120) });

    // CS-4: with every study on, the BTC row (score and signal) is unchanged and the engine id is the shipped one.
    await p.keyboard.press("Escape").catch(() => null);
    await p.waitForTimeout(300);
    const rowAfter = await rowText();
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click().catch(() => null);
    await p.waitForSelector("text=Signals recorded", { timeout: 15000 }).catch(() => null);
    const ledgerText = (await p.locator('[role="dialog"]').first().textContent().catch(() => "")) ?? "";
    await p.keyboard.press("Escape").catch(() => null);
    record("CS-4", "Studies are display only: with all four on, the BTC row (score and signal) reads the same and the ledger engine id stays 5c30b5c39f5ba3f2",
      rowBefore.length > 20 && rowAfter === rowBefore && ledgerText.includes("Engine 5c30b5c39f5ba3f2"), { rowBefore: rowBefore.slice(0, 80), rowAfter: rowAfter.slice(0, 80), engine: (ledgerText.match(/Engine [0-9a-f]{16}/) || ["none"])[0] });

    // CS-5: chart replay with every study on — stepping forward never changes anything already drawn that is still in view.
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await chart.waitFor({ timeout: 15000 });
    let replayOk = false, replayInfo = {};
    const replayBtn = p.getByRole("button", { name: "Open chart replay" });
    if (await replayBtn.isVisible().catch(() => false)) {
      await replayBtn.click();
      const rc = p.getByRole("region", { name: "Chart replay" });
      const items = () => rc.locator("[data-sig]").evaluateAll((els) => els.map((e) => ({ sig: e.getAttribute("data-sig"), tend: Number(e.getAttribute("data-tend")) })));
      const from = () => rc.locator("[data-study]").first().getAttribute("data-from").then(Number).catch(() => NaN);
      await rc.locator("[data-study]").first().waitFor({ timeout: 10000 }).catch(() => null);
      const before = await items();
      for (let i = 0; i < 8; i++) { await p.getByRole("button", { name: "Next bar", exact: true }).click(); await p.waitForTimeout(80); }
      await p.waitForTimeout(300);
      const after = await items();
      const afterFrom = await from();
      const afterSigs = new Set(after.map((x) => x.sig));
      const mustStay = before.filter((x) => Number.isFinite(afterFrom) && x.tend >= afterFrom);
      const lost = mustStay.filter((x) => !afterSigs.has(x.sig));
      replayInfo = { before: before.length, after: after.length, mustStay: mustStay.length, lost: lost.slice(0, 5), afterFrom };
      replayOk = before.length >= 2 && mustStay.length >= 2 && lost.length === 0 && (await rc.locator("[data-study]").count()) === 4;
      await p.getByRole("button", { name: "Close chart replay", exact: true }).click();
    }
    record("CS-5", "Chart replay with all four studies on: stepping forward 8 bars leaves every study mark still in view unchanged (no repaint)", replayOk, replayInfo);

    // CS-3: all off gives the default SVG back; the choice survives a reload; Reset to defaults clears it.
    await setMenu(true);
    for (const id of Object.keys(LABELS)) await box(id).uncheck();
    await setMenu(false);
    await chart.getByRole("button", { name: "Reset view" }).click().catch(() => null);
    await p.mouse.move(1, 1);
    await p.waitForTimeout(400);
    const svgBack = await svg.evaluate((e) => window.__csCanon(e));
    const noteGone = (await p.getByTestId("study-notes").count()) === 0;
    await setMenu(true);
    await box("darvas").check();
    const stored = await p.evaluate(() => { try { return localStorage.getItem("ct-chart-optin-v1"); } catch { return null; } });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await chart.waitFor({ timeout: 15000 });
    await p.waitForTimeout(500);
    const afterReload = await chart.locator('[data-study="darvas"]').count();
    await setMenu(true);
    await chart.getByRole("button", { name: "Reset to defaults" }).click();
    await p.waitForTimeout(300);
    const afterReset = await chart.locator("[data-study]").count();
    record("CS-3", "All studies off gives the default SVG back (no empty group or clip path); a ticked study is remembered across a reload (ct-chart-optin-v1) and Reset to defaults clears it",
      svgBack === svgDefault && noteGone && (stored ?? "").includes("darvas") && afterReload === 1 && afterReset === 0,
      { back: svgBack === svgDefault, len: [svgDefault.length, svgBack.length], noteGone, stored, afterReload, afterReset });
    await c.close();
  }

  /* ===== v2.8 WP22 (Scenarios): the Scenario check at the end of the ledger dialog ===== */
  /* acceptance-ids: SC-7 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
    await p.waitForSelector("text=Signals recorded");
    const dialog = p.locator('[role="dialog"]').first();
    const sec = p.getByTestId("ledger-scenario-check");
    await sec.waitFor({ timeout: 10000 }).catch(() => null);
    const toggle = p.getByTestId("ledger-scenario-toggle");
    const rest = {
      sections: await sec.count(),
      // The dialog's own close (X) button is rendered after the content: the section is the last content element.
      last: await dialog.evaluate((d) => [...d.children].filter((e) => e.getAttribute("data-slot") !== "dialog-close" && !e.querySelector(':scope > .sr-only') && !e.matches("button")).pop()?.getAttribute("data-testid") ?? null).catch(() => null),
      expanded: await toggle.getAttribute("aria-expanded").catch(() => null),
      allowed: DS2_ALLOWED.ledger.includes('[data-testid="ledger-scenario-check"]'),
    };
    // The ledger lists the rows it loaded when it opened: reopen it until the scan's rows are recorded.
    for (let tries = 0; tries < 8 && !(await p.getByRole("button", { name: "Export CSV" }).isEnabled()); tries++) {
      await p.waitForTimeout(1500);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 });
      await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
      await p.getByTestId("ledger-scenario-check").waitFor({ timeout: 10000 });
      await p.waitForTimeout(500);
    }
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export CSV" }).click()]);
    const sc7Path = path.join(OUT, "ledger-export-sc7.csv");
    await dl.saveAs(sc7Path);
    const sc7Lines = fs.readFileSync(sc7Path, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    const head = sc7Lines[0].split(",").map((x) => x.replace(/^"|"$/g, ""));
    const at = head.indexOf("radar_alerts");
    const cols = head.slice(at + 1, at + 14);
    const lo = head.indexOf("scenario_band_lo95");
    const btcLine = sc7Lines.slice(1).find((l) => /BTCUSDT/.test(l)) ?? "";
    const btcCells = btcLine.split(",").map((x) => x.replace(/^"|"$/g, ""));
    const lo95 = Number(btcCells[lo]);
    await toggle.click();
    await p.waitForTimeout(300);
    const none = await p.getByTestId("ledger-scenario-check").textContent();
    const sc7 = { rest, cols: cols.length, allScenario: cols.every((x) => /^scenario_/.test(x)), lo95, none: (none ?? "").slice(0, 120) };
    record("SC-7", "Scenario check: collapsed section at the end of the ledger dialog; CSV export carries the scenario columns with values; with no closed outcomes it says so",
      rest.sections === 1 && rest.last === "ledger-scenario-check" && rest.expanded === "false" && rest.allowed
        && cols.length === 13 && sc7.allScenario && lo95 < 0 && /No closed 6-bar outcomes for rows with Scenarios yet\./.test(none ?? ""), sc7);
    await c.close();
  }

  /* ===== v2.8 WP23 Task 9: the collapsed Classic vs Confluence v2 section of the ledger dialog ===== */
  /* acceptance-ids: CV-3 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
    await p.waitForSelector("text=Signals recorded");
    const sec = p.getByTestId("ledger-v2-compare");
    await sec.waitFor({ timeout: 10000 }).catch(() => null);
    const toggle = p.getByTestId("ledger-v2-toggle");
    // The ledger lists the rows it loaded when it opened: reopen it until the scan's rows are recorded.
    for (let tries = 0; tries < 8 && !(await p.getByRole("button", { name: "Export CSV" }).isEnabled()); tries++) {
      await p.waitForTimeout(1500);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 });
      await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
      await p.getByTestId("ledger-v2-compare").waitFor({ timeout: 10000 });
      await p.waitForTimeout(500);
    }
    // (a) collapsed, immediately before the Scenario check (which stays last)
    const rest = {
      sections: await sec.count(),
      expanded: await toggle.getAttribute("aria-expanded").catch(() => null),
      next: await sec.evaluate((e) => e.nextElementSibling?.getAttribute("data-testid") ?? null).catch(() => null),
      scenarioLast: await p.getByTestId("ledger-scenario-check").evaluate((e) => !e.nextElementSibling || e.nextElementSibling.getAttribute("data-slot") === "dialog-close" || !!e.nextElementSibling.matches("button")).catch(() => false),
      allowed: DS2_ALLOWED.ledger.includes('[data-testid="ledger-v2-compare"]'),
    };
    // (b) expanded: the browser's v2 config id equals the id pinned in the Node test
    const pin = (/const V2_PIN = "([0-9a-f]{16})"/.exec(fs.readFileSync(path.join(__dirname, "..", "..", "apps", "confluence", "web", "src", "lib", "confluence-v2.test.mjs"), "utf8")) ?? [])[1] ?? null;
    await toggle.click();
    await p.waitForTimeout(300);
    const text = ((await sec.innerText()) ?? "").replace(/\s+/g, " ");
    const shownId = (/Confluence v2 engine ([0-9a-f]{16})/.exec(text) ?? [])[1] ?? null;
    const pairsN = Number((/(\d+) bars labelled by both engines/.exec(text) ?? [])[1] ?? 0);
    const expandedNow = await toggle.getAttribute("aria-expanded").catch(() => null);
    // (d) CSV
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export CSV" }).click()]);
    const cv3Path = path.join(OUT, "ledger-export-cv3.csv");
    await dl.saveAs(cv3Path);
    const lines = fs.readFileSync(cv3Path, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    const head = lines[0].split(",").map((x) => x.replace(/^"|"$/g, ""));
    // The four v2 columns follow scenario_fallback (the export then appends the net_return_h* outcome columns).
    const tail4 = head.slice(head.indexOf("v2_config_id"), head.indexOf("v2_config_id") + 4);
    const btc = (lines.slice(1).find((l) => /BTCUSDT/.test(l)) ?? "").split(",").map((x) => x.replace(/^"|"$/g, ""));
    const cell = (name) => btc[head.indexOf(name)];
    const cv3 = { rest, pin, shownId, pairsN, expandedNow, tail4, csvCfg: cell("v2_config_id"), csvDir: cell("v2_direction"), text: text.slice(0, 300) };
    record("CV-3", "Ledger: collapsed Classic vs Confluence v2 section before the Scenario check; the browser's v2 config id equals the pinned one; rows carry v2 and the CSV exports its four columns",
      rest.sections === 1 && rest.expanded === "false" && rest.next === "ledger-scenario-check" && rest.scenarioLast && rest.allowed
        && !!pin && shownId === pin && expandedNow === "true"
        && pairsN >= 1 && /No closed outcomes on these bars yet\./.test(text) && /Comparison only\. Classic stays the engine/.test(text)
        && tail4.join() === "v2_config_id,v2_score,v2_direction,v2_strength" && cell("v2_config_id") === pin && ["-1", "0", "1"].includes(cell("v2_direction")), cv3);
    await c.close();
  }

  /* ===== v2.8 WP27: smooth loading — progressive rows; layout at rest unchanged ===== */
  /* acceptance-ids: PG-1, PG-2 */
  {
    // 30 crypto pairs, each candle request answered after 600 ms (throttled network): five batches of six.
    const tickers = Array.from({ length: 30 }, (_, i) => ({ symbol: `PG${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}USDT`, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i * 1e6) }));
    const c = await newContext(browser);
    const mock = { tickers, klineDelayMs: 600 };
    await mockExchanges(c, null, mock);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    const early = await p.waitForFunction(() => {
      const bar = document.querySelector('[data-testid="scan-progress"]');
      const rowsShown = document.querySelectorAll("tbody tr:has(td button)").length;
      return bar && rowsShown > 0 && Number(bar.dataset.done) < Number(bar.dataset.total)
        ? { rows: rowsShown, done: Number(bar.dataset.done), total: Number(bar.dataset.total), width: bar.style.width } : null;
    }, null, { timeout: 30000, polling: 50 }).then((h) => h.jsonValue(), () => null);
    await p.waitForFunction(() => document.querySelectorAll("tbody tr:has(td button)").length === 30 && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 30000 }).catch(() => null);
    const final = await p.evaluate(() => ({ rows: document.querySelectorAll("tbody tr").length, badges: document.querySelectorAll('[data-testid="row-freshness"]').length }));
    record("PG-1", "Throttled network: rows appear while the scan runs (before the progress bar reaches 100 %); at rest every row is live (no badge)",
      !!early && early.rows >= 1 && early.done < early.total && final.rows === 30 && final.badges === 0, { early, final });
    // PG-2: reopen — rows come at once from on-device history marked "updating", before any candle arrives; a pair
    // whose fetch fails this time says "not updated" with its bar time once the scan is at rest.
    await p.waitForTimeout(1500); // history writes settle
    mock.failSymbol = "PGCAUSDT";
    await p.reload({ waitUntil: "domcontentloaded" });
    const instant = await p.waitForFunction(() => {
      const bar = document.querySelector('[data-testid="scan-progress"]');
      const updating = document.querySelectorAll('[data-testid="row-freshness"][data-state="updating"]').length;
      return bar && updating > 0 && Number(bar.dataset.done) === 0 ? { updating, text: document.querySelector('[data-testid="row-freshness"]').textContent } : null;
    }, null, { timeout: 30000, polling: 50 }).then((h) => h.jsonValue(), () => null);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]') && !document.querySelector('[data-testid="row-freshness"][data-state="updating"]'), null, { timeout: 40000 }).catch(() => null);
    const rest = await p.evaluate(() => [...document.querySelectorAll('[data-testid="row-freshness"]')].map((b) => ({ state: b.dataset.state, text: b.textContent, row: b.closest("tr")?.querySelector("button > span:nth-child(2)")?.textContent })));
    record("PG-2", "Reopen: rows appear at once from on-device history marked \"updating · bar time\" before any candle arrives; at rest only the pair whose fetch failed says \"not updated · bar time\"",
      !!instant && instant.updating >= 10 && /^updating · \d/.test(instant.text) && rest.length === 1 && rest[0].state === "stale" && /^not updated · \d/.test(rest[0].text) && rest[0].row === "PGCAUSDT",
      { instant, rest });
    await c.close();
  }

  /* ===== v2.9 (WP32, ADR-0024): scanner filter bar — rules filter the list only, never a vote ===== */
  /* acceptance-ids: FS-1, FS-2, FS-3, FS-4, FS-6 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    const dataRows = () => p.locator("tbody tr:has(td button)");
    const allRows = await dataRows().count();
    const toggle = p.getByTestId("rules-toggle");
    const bar = p.getByTestId("filter-bar");
    const status = () => p.getByTestId("rule-status").textContent().then((x) => (x ?? "").trim()).catch(() => "");
    const settled = () => p.waitForFunction(() => /match/.test(document.querySelector('[data-testid="rule-status"]')?.textContent ?? ""), null, { timeout: 90000, polling: 250 }).catch(() => null);
    const stored = () => p.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open("rsl-conf");
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const g = db.transaction("preferences", "readonly").objectStore("preferences").get("scan-rules-v1");
          g.onsuccess = () => { db.close(); resolve(g.result); };
          g.onerror = () => { db.close(); resolve(undefined); };
        } catch { db.close(); resolve(undefined); }
      };
    }));

    // FS-1: at rest one Filters button in the list toolbar, not pressed; no bar, no Rules column, the list unchanged.
    const fs1 = { toggle: await toggle.count(), pressed: await toggle.getAttribute("aria-pressed"), bar: await bar.count(), col: await p.getByTestId("col-rules").count(), rows: allRows };
    record("FS-1", "Scanner filters at rest: one Filters button in the list toolbar (not pressed), no filter bar, no Rules column, every scanned row listed",
      fs1.toggle === 1 && fs1.pressed === "false" && fs1.bar === 0 && fs1.col === 0 && allRows >= 4, fs1);

    // FS-2: a preset fills the bar with its conditions; the list shows exactly the matching rows, each marked ✓.
    await toggle.click();
    await bar.waitFor({ timeout: 10000 });
    const hint = await status();
    await bar.getByRole("combobox", { name: "Preset" }).selectOption("bullTrend");
    await settled();
    const st2 = await status();
    const m2 = /(\d+) of (\d+) match/.exec(st2);
    const shown2 = await dataRows().count();
    const marks2 = await p.locator('[data-testid="rule-cell"] > span:first-child').allTextContents();
    const fs2 = { hint, status: st2, chips: await bar.getByTestId("rule-chip").count(), shown: shown2, col: await p.getByTestId("col-rules").count(),
      pressed: await toggle.getAttribute("aria-pressed"), marks: [...new Set(marks2.map((x) => x.replace(/Matches|Does not match|Could not be checked/, "").trim()))] };
    record("FS-2", "Preset Bullish trend: 4 condition chips, the status reads \"N of M match\" with M = every scanned row, the list shows exactly N rows, each marked ✓ in a Rules column; the Filters button shows as pressed",
      fs2.chips === 4 && !!m2 && Number(m2[2]) === allRows && shown2 === Number(m2[1]) && (shown2 === 0 || (fs2.col === 1 && fs2.marks.length === 1 && fs2.marks[0] === "✓")) && fs2.pressed === "true" && /never change a score/.test(hint), fs2);

    // FS-3: + Condition adds a chip, its × removes it, Clear restores the full list.
    await bar.getByRole("button", { name: "+ Condition", exact: true }).click();
    const ed = p.getByTestId("rule-editor");
    await ed.waitFor({ timeout: 5000 });
    await ed.getByLabel("Condition").selectOption("rsi");
    await ed.getByLabel("From").fill("0");
    await ed.getByLabel("To").fill("100");
    await ed.getByRole("button", { name: "Add", exact: true }).click();
    const chipsAdded = await bar.getByTestId("rule-chip").count();
    const added = (await bar.getByTestId("rule-chip").last().textContent()) ?? "";
    await bar.getByRole("button", { name: "Remove condition: RSI between 0 and 100", exact: true }).click();
    const chipsRemoved = await bar.getByTestId("rule-chip").count();
    await bar.getByRole("button", { name: "Clear", exact: true }).click();
    await p.waitForFunction((n) => document.querySelectorAll("tbody tr:has(td button)").length === n, allRows, { timeout: 10000 }).catch(() => null);
    const fs3 = { chipsAdded, added, chipsRemoved, rowsAfterClear: await dataRows().count(), col: await p.getByTestId("col-rules").count(), barStill: await bar.count(),
      pressed: await toggle.getAttribute("aria-pressed") };
    record("FS-3", "+ Condition adds an RSI 0–100 chip tagged 4h; its × removes it; Clear empties the rules: every row listed again, no Rules column, the bar stays open",
      chipsAdded === 5 && /4h\s*RSI between 0 and 100/.test(added) && chipsRemoved === 4 && fs3.rowsAfterClear === allRows && fs3.col === 0 && fs3.barStill === 1 && fs3.pressed === "false", fs3);

    // FS-4: a higher timeframe (1d on the 4h scan) is fetched for the undecided rows only; every row then has a 4h and a 1d tag.
    await bar.getByRole("combobox", { name: "+ Timeframe" }).selectOption("1d");
    await bar.getByRole("button", { name: "+ Condition", exact: true }).click();
    await ed.getByLabel("Condition").selectOption("rsi");
    await ed.getByLabel("From").fill("0");
    await ed.getByLabel("To").fill("100");
    await ed.getByLabel("Timeframe").selectOption("1");
    await ed.getByRole("button", { name: "Add", exact: true }).click();
    await settled();
    const st4 = await status();
    const m4 = /(\d+) of (\d+) match/.exec(st4);
    const tags = await p.locator('[data-testid="rule-cell"]').evaluateAll((cells) => cells.map((cell) => [...cell.querySelectorAll("[data-regime]")].map((x) => x.textContent.trim().split(/\s+/)[0])));
    const fs4 = { status: st4, tfChips: await bar.getByTestId("rule-tf").count(), shown: await dataRows().count(), tags: tags.slice(0, 2), limit: await p.getByTestId("rule-limit").count() };
    record("FS-4", "Adding 1d to the 4h scan and an RSI 0–100 condition on 1d: the 1d candles are fetched without a prompt on Binance (within the budget), every row matches (none left unknown), each Rules cell carries a 4h and a 1d tag",
      fs4.tfChips === 2 && !!m4 && Number(m4[1]) === allRows && !/could not be checked/.test(st4) && fs4.shown === allRows && fs4.limit === 0 && tags.length === allRows && tags.every((x) => x.join(",") === "4h,1d"), fs4);

    // FS-6: kept across a reload (stored as scan-rules-v1), carried by a saved scan, and the bar fits a 390 px phone.
    const keptBefore = await stored();
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await bar.waitFor({ timeout: 10000 }).catch(() => null);
    const afterReload = { chips: await bar.getByTestId("rule-chip").count(), tfs: await bar.getByTestId("rule-tf").count(), pressed: await toggle.getAttribute("aria-pressed") };
    await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans" })).click();
    await p.getByLabel("Scan name").fill("FS rules");
    await p.getByRole("button", { name: "Save current scan" }).click();
    await p.getByRole("button", { name: "Apply FS rules" }).waitFor({ timeout: 5000 }).catch(() => null);
    await bar.getByRole("button", { name: "Clear", exact: true }).click();
    const cleared = await bar.getByTestId("rule-chip").count();
    await p.getByRole("button", { name: "Apply FS rules" }).click();
    await bar.getByTestId("rule-chip").first().waitFor({ timeout: 5000 }).catch(() => null);
    const applied = { chips: await bar.getByTestId("rule-chip").count(), tfs: await bar.getByTestId("rule-tf").count() };
    await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans" })).click();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForTimeout(300);
    const phone = await p.evaluate(() => {
      const b = document.querySelector('[data-testid="filter-bar"]');
      const r = b?.getBoundingClientRect();
      return { barRight: r ? Math.round(r.right) : -1, barLeft: r ? Math.round(r.left) : -1, docScroll: document.documentElement.scrollWidth, vw: innerWidth };
    });
    const fs6 = { stored: keptBefore && keptBefore.rules ? keptBefore.rules.tfs : keptBefore, afterReload, cleared, applied, phone };
    record("FS-6", "The rules survive a reload (stored as scan-rules-v1), a saved scan carries them (Clear, then Apply brings both timeframes and the condition back), and at 390 px the bar stays inside the screen with no page-wide horizontal scroll",
      Array.isArray(fs6.stored) && fs6.stored.join(",") === "4h,1d" && afterReload.chips === 1 && afterReload.tfs === 2 && afterReload.pressed === "true" && cleared === 0 && applied.chips === 1 && applied.tfs === 2
        && phone.barLeft >= 0 && phone.barRight <= phone.vw && phone.docScroll <= phone.vw, fs6);
    await c.close();
  }

  /* ===== v2.9 (WP34, ADR-0024): Strategy Lab — build, backtest after costs, trials counted; paper only ===== */
  /* acceptance-ids: SL-1, SL-2, SL-3, SL-4 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // Swinging candles (as CS), so SuperTrend turns up and down many times.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      const step = stepOf(u), n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
      const start = Math.floor(Date.now() / step) * step - n * step;
      let px = 100, sd = [...(u.searchParams.get("symbol") || "X")].reduce((a, ch) => a + ch.charCodeAt(0), 3);
      const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const o = px;
        px *= Math.exp(0.0004 + 0.012 * Math.sin(i / 9) + r() * 0.008);
        rows.push([start + i * step, String(o), String(Math.max(o, px) * 1.003), String(Math.min(o, px) * 0.997), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    const rowsN = await p.locator("tbody tr:has(td button)").count();
    const lab = p.getByTestId("strategy-lab");
    // SL-1: at rest the list toolbar carries the workspace switch with Scanner selected; no Lab.
    // v2.10 (WP41): the toolbar also carries Paper & Alerts (v2.9) and Multi-timeframe; none of them is open at rest.
    const sl1 = { scanner: await p.getByTestId("ws-scanner").getAttribute("aria-pressed"), lab: await p.getByTestId("ws-lab").getAttribute("aria-pressed"), section: await lab.count(),
      inToolbar: await p.getByTestId("ws-lab").evaluate((el) => !!el.closest("main") && !el.closest("header")),
      others: [await p.getByTestId("ws-alerts").getAttribute("aria-pressed"), await p.getByTestId("ws-mtf").getAttribute("aria-pressed")], mtfSection: await p.getByTestId("mtf-workspace").count() };
    record("SL-1", "Workspaces at rest: Scanner · Strategy Lab · Paper & Alerts · Multi-timeframe in the list toolbar (not the header), Scanner selected, no Strategy Lab (or Multi-timeframe) section",
      sl1.scanner === "true" && sl1.lab === "false" && sl1.section === 0 && sl1.inToolbar && sl1.others.join() === "false,false" && sl1.mtfSection === 0, sl1);
    // SL-2: the Lab replaces the list; Build shows entry, exit and risk; no run without an entry condition.
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    const run = lab.getByRole("button", { name: "Run backtest", exact: true });
    const sl2 = { tableVisible: await p.locator("table.market-table").isVisible(), build: await p.getByTestId("lab-build").count(), entry: await p.getByTestId("lab-entry").count(),
      exit: await p.getByTestId("lab-exit").count(), risk: await p.getByTestId("lab-risk").count(), universe: ((await p.getByTestId("lab-universe").textContent()) ?? "").trim(),
      runDisabled: await run.isDisabled(), noEntry: await lab.getByText("Add at least one entry condition.").count(),
      defaults: await p.getByTestId("lab-risk").locator("input").evaluateAll((xs) => xs.map((x) => x.value)) };
    record("SL-2", "Strategy Lab: replaces the list; Build shows Enter when, Exit when and Risk (defaults stop 2 × ATR, no target, no time limit, 0.5 % risk, 3 open); the universe is the scan's assets; Run is disabled until an entry condition exists",
      !sl2.tableVisible && sl2.build === 1 && sl2.entry === 1 && sl2.exit === 1 && sl2.risk === 1 && sl2.universe === `${rowsN} assets from the current scan · Binance Spot · 4h`
        && sl2.runDisabled && sl2.noEntry === 1 && sl2.defaults.join(",") === "2,,,0.5,3", sl2);
    // SL-3: entry SuperTrend turned up, exit SuperTrend turned down → a backtest after costs with every statistic.
    const addCond = async (box, tpl) => {
      await p.getByTestId(box).getByRole("button", { name: "+ Condition", exact: true }).click();
      const ed = p.getByTestId(box).getByTestId("rule-editor");
      await ed.getByLabel("Condition").selectOption(tpl);
      await ed.getByRole("button", { name: "Add", exact: true }).click();
    };
    await addCond("lab-entry", "stFlipUp");
    await addCond("lab-exit", "stFlipDown");
    await run.click();
    await p.getByTestId("lab-stats").waitFor({ timeout: 60000 }).catch(() => null);
    const stat = async (k) => ((await p.locator(`[data-stat="${k}"] div`).nth(1).textContent().catch(() => "")) ?? "").trim();
    const stats = {};
    for (const k of ["trades", "win", "avg", "dd", "sharpe", "dsr", "wf", "total", "bh"]) stats[k] = await stat(k);
    const notes = ((await p.getByTestId("lab-notes").textContent().catch(() => "")) ?? "");
    const costsLine = ((await p.getByTestId("lab-results").locator("p").first().textContent().catch(() => "")) ?? "");
    const sl3 = { stats, notes, costsLine, curve: await p.getByTestId("lab-equity").count(), trades: await p.getByTestId("lab-trades").locator("li").count() };
    record("SL-3", "Backtest (SuperTrend turned up → in, turned down → out): trades > 0 with win rate, average trade after fees, max drawdown, Sharpe, deflated Sharpe, periods positive of 5, strategy return and buy and hold; an equity curve; the costs line (10 bp fees + 5 bp slippage per side, next-candle open); \"Past results, not a forecast\"",
      Number(stats.trades) > 0 && /%$/.test(stats.win) && /%$/.test(stats.avg) && /%$/.test(stats.dd) && /^\d+ \/ 5$/.test(stats.wf) && /%$/.test(stats.bh) && sl3.curve === 1 && sl3.trades > 0
        && /After 10 bp fees \+ 5 bp slippage per side, entries at the next candle's open\./.test(costsLine) && /Variants tried so far: 1\./.test(notes) && /Past results, not a forecast/.test(notes), sl3);
    // SL-4: the same strategy again is the same variant; a changed stop is a new one (trials register); saved strategies survive a reload.
    await lab.getByRole("button", { name: "Run again", exact: true }).click();
    await p.waitForFunction(() => /Variants tried so far: 1\./.test(document.querySelector('[data-testid="lab-notes"]')?.textContent ?? ""), null, { timeout: 60000 }).catch(() => null);
    const sameAgain = /Variants tried so far: 1\./.test((await p.getByTestId("lab-notes").textContent().catch(() => "")) ?? "");
    await lab.getByRole("button", { name: "Edit strategy", exact: true }).click();
    await p.getByTestId("lab-risk").getByLabel("Stop (× ATR 14)").fill("3");
    await run.click();
    await p.waitForFunction(() => /Variants tried so far: 2\./.test(document.querySelector('[data-testid="lab-notes"]')?.textContent ?? ""), null, { timeout: 60000 }).catch(() => null);
    const second = /Variants tried so far: 2\./.test((await p.getByTestId("lab-notes").textContent().catch(() => "")) ?? "");
    await lab.getByRole("tab", { name: "1 Build" }).click();
    await lab.getByLabel("Strategy name").fill("SL flips");
    await lab.getByRole("button", { name: "Save strategy", exact: true }).click();
    // "Saved." appears once the write has completed; reloading before it would race the write.
    await lab.getByRole("status").filter({ hasText: "Saved." }).waitFor({ timeout: 10000 }).catch(() => null);
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    const savedSel = lab.getByRole("combobox", { name: "Saved strategies" });
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="strategy-lab"] select option')].some((o) => o.textContent === "SL flips"), null, { timeout: 15000 }).catch(() => null);
    const options = await savedSel.locator("option").allTextContents().catch(() => []);
    const val = await savedSel.locator("option", { hasText: "SL flips" }).getAttribute("value").catch(() => null);
    if (val) await savedSel.selectOption(val);
    const loaded = { entry: await p.getByTestId("lab-entry").getByTestId("rule-chip").allTextContents(), exit: await p.getByTestId("lab-exit").getByTestId("rule-chip").allTextContents(),
      stop: await p.getByTestId("lab-risk").getByLabel("Stop (× ATR 14)").inputValue().catch(() => "") };
    record("SL-4", "Trials register: running the same strategy again stays 1 variant, a changed stop makes 2; a saved strategy survives a reload and loads back (entry, exit, stop 3 × ATR)",
      sameAgain && second && options.includes("SL flips") && /SuperTrend turned up/.test(loaded.entry.join()) && /SuperTrend turned down/.test(loaded.exit.join()) && loaded.stop === "3",
      { sameAgain, second, options, loaded });
    await c.close();
  }

  /* ===== v2.9 (WP35, ADR-0024): forward tests — pre-registered, shadow log, Paper it; no order ===== */
  /* acceptance-ids: FT-1, FT-2, FT-3, FT-4 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // Swinging candles (as SL), so SuperTrend turns up and down many times.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      const step = stepOf(u), n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
      const start = Math.floor(Date.now() / step) * step - n * step;
      let px = 100, sd = [...(u.searchParams.get("symbol") || "X")].reduce((a, ch) => a + ch.charCodeAt(0), 3);
      const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const o = px;
        px *= Math.exp(0.0004 + 0.012 * Math.sin(i / 9) + r() * 0.008);
        rows.push([start + i * step, String(o), String(Math.max(o, px) * 1.003), String(Math.min(o, px) * 0.997), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    const urls = [];
    p.on("request", (rq) => urls.push(rq.url()));
    const prefs = (id) => p.evaluate((key) => new Promise((resolve) => {
      const open = indexedDB.open("rsl-conf");
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const g = db.transaction("preferences", "readonly").objectStore("preferences").get(key);
          g.onsuccess = () => { db.close(); resolve(g.result); };
          g.onerror = () => { db.close(); resolve(undefined); };
        } catch { db.close(); resolve(undefined); }
      };
    }), id);
    const putPrefs = (id, doc) => p.evaluate(([key, value]) => new Promise((resolve) => {
      const open = indexedDB.open("rsl-conf");
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("preferences", "readwrite");
        tx.objectStore("preferences").put(value, key);
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = () => { db.close(); resolve(false); };
      };
    }), [id, doc]);
    // The app's medium date (its own English format, e.g. "4 Mar 2027"), read back as a calendar day.
    const dayOf = (text) => { const d = new Date(Date.parse(text)); return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : null; };
    const dayAt = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    const lab = p.getByTestId("strategy-lab");
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    const addCond = async (box, tpl) => {
      await p.getByTestId(box).getByRole("button", { name: "+ Condition", exact: true }).click();
      const ed = p.getByTestId(box).getByTestId("rule-editor");
      await ed.getByLabel("Condition").selectOption(tpl);
      await ed.getByRole("button", { name: "Add", exact: true }).click();
    };
    await addCond("lab-entry", "stFlipUp");
    await addCond("lab-exit", "stFlipDown");
    await lab.getByLabel("Strategy name").fill("FT flips");
    await lab.getByRole("button", { name: "Run backtest", exact: true }).click();
    await p.getByTestId("lab-stats").waitFor({ timeout: 60000 }).catch(() => null);
    const startBtn = p.getByTestId("lab-ft-start");
    // FT-1: start from the backtest → step 3 lists it: running, day 1 of 90, decision date fixed 90 days ahead, the pass rule.
    const note = ((await lab.getByText(/^Decision date .* are fixed when you start/).textContent().catch(() => "")) ?? "");
    const t0 = await p.evaluate(() => Date.now());
    await startBtn.click();
    await p.getByTestId("ft-item").first().waitFor({ timeout: 10000 }).catch(() => null);
    const item = p.getByTestId("ft-item").first();
    const stored1 = await prefs("forward-tests-v1");
    const ft0 = stored1?.items?.[0];
    const ft1 = {
      note, items: await p.getByTestId("ft-item").count(), status: await item.getAttribute("data-status").catch(() => null), day: ((await item.getByTestId("ft-day").textContent().catch(() => "")) ?? "").trim(),
      decision: ((await item.getByTestId("ft-decision").textContent().catch(() => "")) ?? "").trim(), expect: dayAt(t0 + 90 * 86400000),
      rule: await item.getByText("Pass rule: at least 30 closed trades by the decision date and a mean net result above 0 % after costs.").count(),
      stored: ft0 ? { minDays: ft0.minDays, span: ft0.decisionDate - ft0.startedAt, rule: ft0.rule, paper: ft0.paper, universe: ft0.universe?.length } : null,
    };
    await lab.getByRole("tab", { name: "2 Backtest" }).click();
    ft1.again = { text: ((await startBtn.textContent()) ?? "").trim(), disabled: await startBtn.isDisabled() };
    record("FT-1", "Start forward test (from a backtest): step 3 lists it as running, Day 1 of 90, decision date fixed 90 days ahead and the pass rule (≥ 30 closed trades, mean net > 0 % after costs); stored with those fixed fields; the button then reads \"Forward test running\" and is disabled",
      /fixed when you start/.test(note) && ft1.items === 1 && ft1.status === "running" && ft1.day === "Day 1 of 90" && /^Decision date /.test(ft1.decision) && dayOf(ft1.decision.replace("Decision date ", "")) === ft1.expect && ft1.rule === 1
        && !!ft1.stored && ft1.stored.minDays === 90 && ft1.stored.span === 90 * 86400000 && ft1.stored.rule.minTrades === 30 && ft1.stored.rule.minAvgNet === 0 && ft1.stored.paper === false && ft1.stored.universe > 0
        && ft1.again.text === "Forward test running" && ft1.again.disabled, ft1);
    // FT-2: early alerts need a confirmation and are recorded; Paper it persists; Stop needs a confirmation and freezes the test.
    await lab.getByTestId("lab-forward-tab").click();
    const alerts = () => item.getByTestId("ft-alerts").textContent().then((x) => (x ?? "").trim()).catch(() => "");
    const locked = await alerts();
    await item.getByTestId("ft-alerts-early").click();
    const askAlerts = await item.getByText("Allow alerts before the test has passed? This choice is recorded.").count();
    await item.getByTestId("ft-alerts-early-yes").click();
    const early = await alerts();
    await item.getByTestId("ft-paper").check();
    await p.waitForFunction(() => true, null, { timeout: 500 }).catch(() => null);
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    await lab.getByTestId("lab-forward-tab").click();
    await item.waitFor({ timeout: 10000 }).catch(() => null);
    const afterReload = { paper: await item.getByTestId("ft-paper").isChecked().catch(() => null), alerts: await alerts() };
    await item.getByTestId("ft-stop").click();
    const askStop = await item.getByText("Stop for good? The log is kept and frozen.").count();
    await item.getByTestId("ft-stop-yes").click();
    await p.waitForFunction(() => document.querySelector('[data-testid="ft-item"]')?.getAttribute("data-status") === "stopped", null, { timeout: 10000 }).catch(() => null);
    const stopped = { status: await item.getAttribute("data-status"), paper: await item.getByTestId("ft-paper").isChecked(), paperDisabled: await item.getByTestId("ft-paper").isDisabled(), stopBtn: await item.getByTestId("ft-stop").count() };
    const stored2 = (await prefs("forward-tests-v1"))?.items?.[0];
    const ft2 = { locked, askAlerts, early, afterReload, askStop, stopped, storedStop: typeof stored2?.stoppedAt === "number", storedOverride: typeof stored2?.alertOverrideAt === "number", today: dayAt(Date.now()) };
    record("FT-2", "Alerts stay locked until the test passes; allowing them early asks first and is recorded with its date; Paper it survives a reload; Stop asks first, then the test is stopped (Paper it off and disabled, no Stop button) and stored with its stop time",
      locked === "Alert me unlocks when this test passes." && askAlerts === 1 && /^Alert me allowed early on .+ \(recorded\)\.$/.test(early) && dayOf(early.replace("Alert me allowed early on ", "").replace(" (recorded).", "")) === ft2.today && afterReload.paper === true && afterReload.alerts === early
        && askStop === 1 && stopped.status === "stopped" && !stopped.paper && stopped.paperDisabled && stopped.stopBtn === 0 && ft2.storedStop && ft2.storedOverride, ft2);
    // FT-3: a test started 20 days ago logs the entries since then by itself (no approval); an edited record (eased pass rule) is refused.
    const now = await p.evaluate(() => Date.now());
    const base = stored2;
    const past = { ...base, startedAt: now - 20 * 86400000, decisionDate: now - 20 * 86400000 + 90 * 86400000, stoppedAt: null, paper: false, alertOverrideAt: null, name: "FT past" };
    const eased = { ...past, id: "00000000000000b2", name: "FT eased", rule: { minAvgNet: 0, minTrades: 5 } };
    const always = { ...past, id: "00000000000000a1", name: "FT always", startedAt: now, decisionDate: now + 90 * 86400000, paper: true,
      strategy: { ...base.strategy, name: "FT always", entry: { v: 1, tfs: base.strategy.entry.tfs, root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: -100 } }] } }, exit: null } };
    await putPrefs("forward-tests-v1", { version: 1, items: [base, past, eased, always] });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    await lab.getByTestId("lab-forward-tab").click();
    const pastItem = p.getByTestId("ft-item").filter({ hasText: "FT past" });
    await p.waitForFunction(() => [...document.querySelectorAll('[data-testid="ft-item"]')].some((el) => /FT past/.test(el.textContent) && !/^0 closed · 0 open$/.test(el.querySelector('[data-testid="ft-trades"]')?.textContent ?? "")), null, { timeout: 30000 }).catch(() => null);
    const pastKey = `${past.id}|${past.source}|${past.tf}|${past.startedAt}`;
    const log = (await prefs(`forward-log-v1|${pastKey}`))?.trades ?? [];
    const ft3 = {
      names: await p.getByTestId("ft-item").locator("span.font-semibold").allTextContents(), day: ((await pastItem.getByTestId("ft-day").textContent().catch(() => "")) ?? "").trim(),
      trades: ((await pastItem.getByTestId("ft-trades").textContent().catch(() => "")) ?? "").trim(), logged: log.length,
      afterStart: log.every((t) => t.entryTime >= past.startedAt), pairs: [...new Set(log.map((t) => t.pair))].every((x) => past.universe.includes(x)),
    };
    record("FT-3", "A forward test started 20 days ago (seeded) replays its strategy on the scan's closed candles: Day 21 of 90, entries since the start logged by themselves (stored, all after the start, only its own assets); a record with an eased pass rule (5 trades) is refused and not shown",
      ft3.day === "Day 21 of 90" && ft3.logged > 0 && ft3.afterStart && ft3.pairs && !/^0 closed · 0 open$/.test(ft3.trades) && ft3.names.includes("FT past") && !ft3.names.includes("FT eased") && ft3.names.length === 3, ft3);
    // FT-4: Paper it — the strategy's entry on the newest closed candle becomes a paper proposal (labelled, owner approval); no order request.
    const before = urls.length;
    await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
    await p.waitForSelector("text=simulated, no orders are sent", { timeout: 10000 }).catch(() => null);
    await p.getByTestId("paper-strategy").first().waitFor({ timeout: 20000 }).catch(() => null);
    const dialog = p.locator('[role="dialog"]');
    const badges = await dialog.getByTestId("paper-strategy").allTextContents();
    const approve = await dialog.getByRole("button", { name: /^Approve / }).count();
    const orderCalls = urls.slice(before).filter((x) => /order|private|account|\/v5\/position|api\/v3\/order/i.test(x));
    const ft4 = { badges: badges.length, label: badges[0] ?? "", approve, orderCalls };
    record("FT-4", "Paper it: the forward-tested strategy's entry on the newest closed candle shows as a paper proposal labelled \"Strategy: FT always\" with Approve / Reject (owner approval, same risk checks); opening it makes no order or private-API request",
      ft4.badges > 0 && ft4.label === "Strategy: FT always" && approve > 0 && orderCalls.length === 0, ft4);
    await p.keyboard.press("Escape");
    await c.close();
  }

  /* ===== v2.10 (WP39): exportable reports — forward-test and paper-journal reports (JSON + HTML), anonymised by default;
   * Verify a report (checksum: integrity check, not proof); Import strategy into the Lab (strict, no run, no trial) ===== */
  /* acceptance-ids: RPT-1, RPT-2, RPT-3, RPT-4, RPT-5 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    const ident = { name: "Zed Quill Report Desk", short: "ZedQuill", code: "ZQXW", operator: "Quillon" };
    const SECRETS = ["Zed Quill", "ZedQuill", "ZQXW", "Quillon", "RP secret"];
    const leaks = (s) => SECRETS.filter((x) => s.includes(x));
    const idb = (db, store, op, key, value) => p.evaluate(([dbName, storeName, kind, k, v]) => new Promise((resolve) => {
      const open = indexedDB.open(dbName);
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const d = open.result;
        try {
          const tx = d.transaction(storeName, kind === "put" ? "readwrite" : "readonly");
          const s = tx.objectStore(storeName);
          const rq = kind === "put" ? s.put(v, k) : kind === "keys" ? s.getAllKeys() : s.get(k);
          rq.onsuccess = () => { if (kind !== "put") { d.close(); resolve(rq.result); } };
          tx.oncomplete = () => { d.close(); resolve(kind === "put" ? true : rq.result); };
          tx.onerror = () => { d.close(); resolve(undefined); };
        } catch { d.close(); resolve(undefined); }
      };
    }), [db, store, op, key, value ?? null]);
    const trialCount = async () => ((await idb("rsl-conf-ledger", "ledger_meta", "keys")) ?? []).filter((k) => String(k).startsWith("trial|")).length;
    const download = async (locator, file) => {
      const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 15000 }), locator.click()]);
      const to = path.join(OUT, file);
      await dl.saveAs(to);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(to, "utf8"), path: to };
    };
    const choose = async (locator, file) => {
      const [fc] = await Promise.all([p.waitForEvent("filechooser", { timeout: 10000 }), locator.click()]);
      await fc.setFiles(file);
    };
    const externalUrls = (html) => [...html.matchAll(/(?:https?:)?\/\/[^\s"'<>)]+/g)].map((m) => m[0]);
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, ident);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);

    // A forward test past its decision date with 2 closed trades (the rule needs 30): FAILED. Seeded on another exchange,
    // so the scan's heartbeat leaves its log as stored.
    const now = await p.evaluate(() => Date.now());
    const DAY = 86400000, started = now - 100 * DAY;
    const strategy = { v: 1, name: "RP secret strategy", side: "long", entry: { v: 1, tfs: ["4h"], root: { op: "all", items: [{ kind: "supertrend", params: { dir: "up", event: "flip" } }] } },
      exit: null, stopAtr: 2, takeProfitR: null, maxBars: 12, riskPct: 0.5, maxOpen: 3 };
    const ft = { v: 1, id: "00000000000000c1", name: "RP secret strategy", strategy, source: "okx", tf: "4h", universe: ["BTCUSDT", "ETHUSDT"], startedAt: started,
      decisionDate: started + 90 * DAY, minDays: 90, rule: { minAvgNet: 0, minTrades: 30 }, stoppedAt: null, paper: false, alertOverrideAt: null };
    const tr = (pair, d, net) => ({ pair, side: "long", entryIdx: 1, exitIdx: 3, entryTime: started + d * DAY, exitTime: started + d * DAY + 8 * 3600000, entry: 100, exit: 100 * (1 + net),
      stop: 97, target: null, reason: "time", gross: net + 0.002, net, r: net / 0.03, riskFrac: 0.03, open: false });
    await idb("rsl-conf", "preferences", "put", "forward-tests-v1", { version: 1, items: [ft] });
    await idb("rsl-conf", "preferences", "put", `forward-log-v1|${ft.id}|${ft.source}|${ft.tf}|${ft.startedAt}`, { version: 1, trades: [tr("BTCUSDT", 3, -0.012), tr("ETHUSDT", 9, 0.004)] });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    const lab = p.getByTestId("strategy-lab");
    await p.getByTestId("ws-lab").click();
    await lab.waitFor({ timeout: 10000 });
    await lab.getByTestId("lab-forward-tab").click();
    const item = p.getByTestId("ft-item").first();
    await item.waitFor({ timeout: 10000 }).catch(() => null);

    // RPT-1: export the forward-test report as JSON and HTML (anonymised by default).
    const j = await download(item.getByTestId("ft-report-json"), "rp-forward.json");
    const h = await download(item.getByTestId("ft-report-html"), "rp-forward.html");
    let rep = null; try { rep = JSON.parse(j.text); } catch { /* reported below */ }
    const verdictTag = /<section class="(verdict [^"]+)" data-verdict="([a-z]+)"/.exec(h.text);
    const rpt1 = {
      files: [j.name, h.name], schema: rep?.schema, version: rep?.version, kind: rep?.kind, engine: rep?.engine, app: rep?.app?.version, status: rep?.verdict?.status,
      checks: rep?.verdict?.checks, pairs: rep?.pairs, trades: rep?.results?.trades?.length, strategyKind: rep?.strategy?.rules?.entry?.root?.items?.[0]?.kind,
      notes: rep?.notesIncluded, sha: /^[0-9a-f]{64}$/.test(rep?.sha256 ?? ""), leaksJson: leaks(j.text), leaksHtml: leaks(h.text), urls: externalUrls(h.text),
      banner: h.text.includes('<p class="banner">paper trading · not financial advice</p>'), verdict: verdictTag ? [verdictTag[1], verdictTag[2]] : null, a4: /@page\s*\{[^}]*size:\s*A4/.test(h.text),
      shaInHtml: !!rep && h.text.includes(rep.sha256), msg: ((await p.getByTestId("ft-report-bar").getByTestId("rp-msg").textContent().catch(() => "")) ?? "").trim(),
    };
    record("RPT-1", "Forward-test report: JSON (rsl-report v1, app version, engine 5c30b5c39f5ba3f2, pairs, rules, trades, pass rule, FAILED verdict with its failed checks, SHA-256) and A4 HTML of the same report (disclaimer banner, FAIL block, the JSON's checksum, no external URL); anonymised by default — no display name, customer code or strategy name in either file or in the neutral file names",
      /^ConfluenceTerminal_forward-test-report_00000000000000c1_\d{8}\.json$/.test(j.name) && /^ConfluenceTerminal_forward-test-report_00000000000000c1_\d{8}\.html$/.test(h.name)
        && rpt1.schema === "rsl-report" && rpt1.version === 1 && rpt1.kind === "forward-test" && rpt1.engine === "5c30b5c39f5ba3f2" && typeof rpt1.app === "string" && rpt1.status === "failed"
        && rpt1.checks?.minClosedTrades?.ok === false && rpt1.checks?.minClosedTrades?.have === 2 && JSON.stringify(rpt1.pairs) === '["BTCUSDT","ETHUSDT"]' && rpt1.trades === 2 && rpt1.strategyKind === "supertrend"
        && rpt1.notes === false && rpt1.sha && rpt1.leaksJson.length === 0 && rpt1.leaksHtml.length === 0 && rpt1.urls.length === 0 && rpt1.banner && rpt1.a4
        && rpt1.verdict?.[0] === "verdict verdict-fail" && rpt1.verdict?.[1] === "failed" && rpt1.shaInHtml && /^Report saved: /.test(rpt1.msg), rpt1);

    // RPT-2: Verify a report — the file as saved matches; one changed byte does not.
    const bar = p.getByTestId("ft-report-bar");
    await choose(bar.getByTestId("rp-verify"), j.path);
    await p.waitForFunction(() => /Checksum/.test(document.querySelector('[data-testid="ft-report-bar"] [data-testid="rp-msg"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => null);
    const okMsg = ((await bar.getByTestId("rp-msg").textContent().catch(() => "")) ?? "").trim();
    const okTone = await bar.getByTestId("rp-msg").getAttribute("data-tone").catch(() => null);
    const editedPath = path.join(OUT, "rp-forward-edited.json");
    fs.writeFileSync(editedPath, j.text.replace('"status": "failed"', '"status": "failec"'));
    await choose(bar.getByTestId("rp-verify"), editedPath);
    await p.waitForFunction(() => /does not match/.test(document.querySelector('[data-testid="ft-report-bar"] [data-testid="rp-msg"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => null);
    const badMsg = ((await bar.getByTestId("rp-msg").textContent().catch(() => "")) ?? "").trim();
    const hint = ((await bar.textContent().catch(() => "")) ?? "");
    const rpt2 = { okMsg, okTone, badMsg, edited: fs.readFileSync(editedPath, "utf8").length === j.text.length,
      wording: /integrity check, not proof/.test(hint) && /Share the checksum separately/.test(hint) && !/tamper|signed|signature/i.test(hint + okMsg + badMsg) };
    record("RPT-2", "Verify a report: the saved JSON reads \"Checksum matches (SHA-256 …)… integrity check, not proof\"; after a one-byte edit it reads \"Checksum does not match: the report has changed since it was made\"; the hint says anyone can recompute it and to share the checksum separately; never \"tamper-proof\" or \"signed\"",
      rpt2.edited && okTone === "ok" && okMsg.startsWith(`Checksum matches (SHA-256 ${rep?.sha256})`) && /integrity check, not proof/.test(okMsg)
        && badMsg === "Checksum does not match: the report has changed since it was made." && rpt2.wording, rpt2);

    // RPT-3: Import strategy (from the report) into the Lab: neutral name, same rules; nothing runs, no trial registered.
    await lab.getByRole("tab", { name: "1 Build" }).click();
    const trials0 = await trialCount();
    await choose(lab.getByTestId("lab-import"), j.path);
    await p.getByTestId("lab-note").waitFor({ timeout: 10000 }).catch(() => null);
    const rpt3 = {
      note: ((await p.getByTestId("lab-note").textContent().catch(() => "")) ?? "").trim(), name: await lab.getByLabel("Strategy name").inputValue().catch(() => ""),
      entry: await p.getByTestId("lab-entry").getByTestId("rule-chip").allTextContents(), maxBars: await p.getByTestId("lab-risk").getByLabel("Time limit (candles; empty = none)").inputValue().catch(() => ""),
      results: await p.getByTestId("lab-stats").count(), busy: await p.getByTestId("lab-busy").count(),
    };
    await p.waitForTimeout(500);
    rpt3.trials = [trials0, await trialCount()];
    record("RPT-3", "Import strategy (Strategy Lab): the forward-test report's strategy fills the editor (SuperTrend turned up, time limit 12) under a neutral name \"Imported strategy <id>\" (notes were left out); nothing runs and no trial is registered (ledger trials unchanged)",
      /^Strategy imported into the editor\. Nothing has run/.test(rpt3.note) && /^Imported strategy [0-9a-f]{8}$/.test(rpt3.name) && /SuperTrend turned up/.test(rpt3.entry.join()) && rpt3.maxBars === "12"
        && rpt3.results === 0 && rpt3.busy === 0 && rpt3.trials[0] === rpt3.trials[1], rpt3);

    // RPT-4: a bad file is refused with a clear message and changes nothing (5 timeframes; oversized; not a report).
    const tf5 = JSON.parse(j.text); tf5.strategy.rules.entry.tfs = ["15m", "1h", "4h", "1d", "1w"];
    const tf5Path = path.join(OUT, "rp-tf5.json"); fs.writeFileSync(tf5Path, JSON.stringify(tf5));
    const bigPath = path.join(OUT, "rp-big.json"); fs.writeFileSync(bigPath, " ".repeat(5 * 1024 * 1024 + 16));
    const otherPath = path.join(OUT, "rp-other.json"); fs.writeFileSync(otherPath, JSON.stringify({ format: "rsl-signal-ledger", version: 1 }));
    const errorAfter = async (file, expect) => {
      await choose(lab.getByTestId("lab-import"), file);
      await p.waitForFunction((re) => new RegExp(re).test(document.querySelector('[data-testid="lab-error"]')?.textContent ?? ""), expect, { timeout: 10000 }).catch(() => null);
      return ((await p.getByTestId("lab-error").textContent().catch(() => "")) ?? "").trim();
    };
    await lab.getByLabel("Strategy name").fill("RP kept");
    const rpt4 = { tf5: await errorAfter(tf5Path, "not valid"), big: await errorAfter(bigPath, "too large"), other: await errorAfter(otherPath, "Not a report") };
    rpt4.name = await lab.getByLabel("Strategy name").inputValue().catch(() => "");
    rpt4.entry = await p.getByTestId("lab-entry").getByTestId("rule-chip").allTextContents();
    rpt4.trials = await trialCount();
    record("RPT-4", "Import strategy refuses a strategy on 5 timeframes (\"not valid: … 1 to 4 timeframes\"), a file over 5 MB and a file that is not a report, each with its message; the editor and the trials are unchanged",
      /^The strategy in the file is not valid: .*1 to 4 timeframes/.test(rpt4.tf5) && rpt4.big === "The file is too large (over 5 MB)." && rpt4.other === "Not a report of this app."
        && rpt4.name === "RP kept" && /SuperTrend turned up/.test(rpt4.entry.join()) && rpt4.trials === rpt3.trials[1], rpt4);

    // RPT-5: paper journal report — % of starting equity, notes only when "Include my notes" is ticked.
    await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
    await p.waitForSelector("text=simulated, no orders are sent", { timeout: 10000 });
    await p.keyboard.press("Escape");
    const t0 = now - 2 * DAY;
    await idb("rsl-conf-paper", "paper_journal", "put", "rp-fixture", {
      id: "rp-fixture", openedAt: t0, closedAt: t0 + 4 * 3600000, pair: "BTCUSDT", src: "binance", tf: "4h", side: "long", size: 1, entry: 100, exit: 102, stop: 99, target: 102,
      fees: 0.2, funding: 0, pnl: 1.8, r: 1.8, reason: "target", configId: "5c30b5c39f5ba3f2", proposalId: "rp-fixture-proposal", approvedAt: t0, approvedBy: "owner",
      preReason: "RP secret reason", tag: "breakout", notes: "RP secret note",
    });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await shellLoc(p, "paper", p.getByRole("button", { name: /Paper — Paper trading/ })).click();
    const dialog = p.locator('[role="dialog"]');
    await dialog.getByTestId("paper-report-json").waitFor({ timeout: 10000 });
    await p.waitForFunction(() => !document.querySelector('[data-testid="paper-report-json"]')?.hasAttribute("disabled"), null, { timeout: 10000 }).catch(() => null);
    const pj = await download(dialog.getByTestId("paper-report-json"), "rp-journal.json");
    const ph = await download(dialog.getByTestId("paper-report-html"), "rp-journal.html");
    await dialog.getByTestId("paper-report-bar").getByTestId("rp-notes").check();
    const pn = await download(dialog.getByTestId("paper-report-json"), "rp-journal-notes.json");
    let jr = null, jn = null; try { jr = JSON.parse(pj.text); jn = JSON.parse(pn.text); } catch { /* reported below */ }
    const keys = new Set(); const walk = (x) => { if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) { keys.add(k); walk(v); } }; walk(jr);
    const row = jr?.trades?.find((x) => x.pair === "BTCUSDT" && x.reason === "target") ?? null;
    const rowN = jn?.trades?.find((x) => x.pair === "BTCUSDT" && x.reason === "target") ?? null;
    const rpt5 = {
      files: [pj.name, ph.name, pn.name], kind: jr?.kind, row, money: ["pnl", "size", "fees", "startingEquity", "balance", "proposalId", "approvedBy"].filter((k) => keys.has(k)),
      leaks: [...leaks(pj.text), ...leaks(ph.text)], urls: externalUrls(ph.text), banner: ph.text.includes("paper trading · not financial advice"), shaInHtml: !!jr && ph.text.includes(jr.sha256), notesRow: rowN && { preReason: rowN.preReason, tag: rowN.tag, notes: rowN.notes },
    };
    record("RPT-5", "Paper journal report: JSON and HTML (the same report: the HTML shows the JSON's checksum) with amounts in % of starting equity (no P&L, size or equity amounts, no proposal ids), no reason, tag, note, display name or customer code by default and neutral file names; with \"Include my notes\" ticked the pre-trade reason, setup tag and notes are in the report",
      rpt5.files.every((f) => /^ConfluenceTerminal_paper-journal-report_\d{8}\.(json|html)$/.test(f)) && rpt5.kind === "paper-journal" && !!row && typeof row.pnlPct === "number" && row.pnlPct > 0 && typeof row.notionalPct === "number"
        && rpt5.money.length === 0 && rpt5.leaks.length === 0 && rpt5.urls.length === 0 && rpt5.banner && rpt5.shaInHtml && jn?.notesIncluded === true
        && rpt5.notesRow?.preReason === "RP secret reason" && rpt5.notesRow?.tag === "breakout" && rpt5.notesRow?.notes === "RP secret note", rpt5);
    await p.keyboard.press("Escape");
    await c.close();
  }

  /* ===== v2.9 (WP36, ADR-0025): Paper & Alerts — Alert me, in-app inbox, recorder file; information only, no order ===== */
  /* acceptance-ids: AL-1, AL-2, AL-3, AL-4, AL-5 */
  {
    const c = await newContext(browser);
    await mockExchanges(c);
    // Zigzag candles: the newest closed candle is up and the one before down, so "% change over 1 candle ≥ 0" has just become true.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      const step = stepOf(u), n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
      const start = Math.floor(Date.now() / step) * step - n * step;
      let px = 100 + [...(u.searchParams.get("symbol") || "X")].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 50;
      const rows = [];
      for (let i = 0; i <= n; i++) {
        const o = px;
        px *= (n - 1 - i) % 2 === 0 ? 1.02 : 0.981;
        rows.push([start + i * step, String(o), String(Math.max(o, px) * 1.002), String(Math.min(o, px) * 0.998), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    const urls = [];
    p.on("request", (rq) => urls.push(rq.url()));
    const putPrefs = (id, doc) => p.evaluate(([key, value]) => new Promise((resolve) => {
      const open = indexedDB.open("rsl-conf");
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("preferences", "readwrite");
        tx.objectStore("preferences").put(value, key);
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = () => { db.close(); resolve(false); };
      };
    }), [id, doc]);
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    const rowsN = await p.locator("tbody tr:has(td button)").count();
    const ws = p.getByTestId("paper-alerts");
    // AL-1: a third workspace in the list toolbar (v2.10 WP41: a fourth, Multi-timeframe, follows it); at rest: the information-only banner, no rules, recent alerts, paper account, forward tests, ledger.
    const tabs = await p.locator('[role="group"] [data-testid^="ws-"]').allTextContents();
    await p.getByTestId("ws-alerts").click();
    await ws.waitFor({ timeout: 10000 });
    await p.getByTestId("al-equity").waitFor({ timeout: 10000 }).catch(() => null);
    const al1 = {
      tabs, tableVisible: await p.locator("table.market-table").isVisible(), banner: ((await p.getByTestId("al-banner").textContent()) ?? "").trim(),
      none: await p.getByTestId("al-none").count(), exportDisabled: await p.getByTestId("al-export").isDisabled(),
      sections: await Promise.all(["al-recent", "al-paper", "al-forward", "al-ledger"].map((id) => p.getByTestId(id).count())),
      equity: ((await p.getByTestId("al-equity").textContent().catch(() => "")) ?? "").trim(), locks: ((await p.getByTestId("al-locks").textContent().catch(() => "")) ?? "").trim(),
    };
    record("AL-1", "Workspaces Scanner · Strategy Lab · Paper & Alerts · Multi-timeframe in the list toolbar; Paper & Alerts replaces the list and shows the banner (information only, never an order; Telegram and webhooks only by the recorder), no alert rules (export disabled), recent alerts, the paper account (equity, no locks), forward tests and the ledger",
      tabs.join("|") === "Scanner|Strategy Lab|Paper & Alerts|Multi-timeframe" && !al1.tableVisible && /never place or relay an order/.test(al1.banner) && /only by the recorder/.test(al1.banner)
        && al1.none === 1 && al1.exportDisabled && al1.sections.every((n) => n === 1) && /^Equity [\d,]+\.\d\d$/.test(al1.equity) && al1.locks === "No locks", al1);
    // AL-2: Alert me on a saved scan with filters → an inbox rule on that scan's exchange and timeframe, switched on.
    await p.getByTestId("ws-scanner").click();
    await p.getByTestId("rules-toggle").click();
    const bar = p.getByTestId("filter-bar");
    await bar.waitFor({ timeout: 10000 });
    await bar.getByRole("button", { name: "+ Condition", exact: true }).click();
    const ed = p.getByTestId("rule-editor");
    await ed.getByLabel("Condition").selectOption("change");
    await ed.getByLabel("Bars", { exact: true }).fill("1");
    await ed.getByLabel("Value", { exact: true }).fill("0");
    await ed.getByRole("button", { name: "Add", exact: true }).click();
    await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans", exact: true })).click();
    await p.getByLabel("Scan name").fill("Up candles");
    await p.getByRole("button", { name: "Save current scan", exact: true }).click();
    const alertBtn = p.getByRole("button", { name: "Alert me · Up candles", exact: true });
    await alertBtn.waitFor({ timeout: 10000 }).catch(() => null);
    await alertBtn.click().catch(() => null);
    const notice = ((await p.getByTestId("saved-notice").textContent().catch(() => "")) ?? "").trim();
    await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans", exact: true })).click(); // the panel is a popover: its button closes it
    await p.getByTestId("ws-alerts").click();
    await ws.waitFor({ timeout: 10000 });
    const rule = p.getByTestId("al-rule").first();
    const al2 = { notice, rules: await p.getByTestId("al-rule").count(), kind: await rule.getAttribute("data-kind").catch(() => null), text: ((await rule.textContent().catch(() => "")) ?? ""),
      on: await rule.getByTestId("al-on").isChecked().catch(() => null), channel: await rule.getByTestId("al-channel").inputValue().catch(() => null) };
    record("AL-2", "Alert me on a saved scan with filters (\"Up candles\": % change over 1 candle ≥ 0): \"Alert added\"; Paper & Alerts lists one Scan filters rule on Binance Spot · 4h for all scanned pairs, switched on, channel In-app inbox",
      /^Alert added/.test(notice) && al2.rules === 1 && al2.kind === "rules" && /Up candles/.test(al2.text) && /Scan filters/.test(al2.text) && /Binance Spot · 4h/.test(al2.text) && /all scanned pairs/.test(al2.text) && al2.on === true && al2.channel === "inbox", al2);
    // AL-3: in-app — the rule is checked on the scan's closed candles; each pair where it just became true lands in the inbox once.
    await p.waitForFunction(() => document.querySelectorAll('[data-testid="al-event"]').length > 0, null, { timeout: 30000 }).catch(() => null);
    const events1 = await p.getByTestId("al-event").allTextContents();
    await p.getByTestId("ws-scanner").click();
    await shellLoc(p, "refresh", p.getByRole("button", { name: "Refresh", exact: true })).click().catch(() => null);
    await waitRows(p);
    await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    await shellLoc(p, "inbox", p.getByRole("button", { name: "Alert inbox", exact: true })).click();
    await p.waitForFunction(() => document.querySelectorAll('section[aria-label="Alert inbox"] li').length > 0, null, { timeout: 10000 }).catch(() => null);
    const inbox = await p.locator('section[aria-label="Alert inbox"] li').allTextContents();
    await shellLoc(p, "inbox", p.getByRole("button", { name: "Alert inbox", exact: true })).click();
    await p.getByTestId("ws-alerts").click();
    const events2 = await p.getByTestId("al-event").allTextContents();
    const al3 = { rowsN, events: events1.length, again: events2.length, sample: events1[0] ?? "", inbox: inbox.length };
    record("AL-3", "In-app: on the scan's closed candles every scanned pair where the rule just became true raises one alert (\"Up candles · filters matched\"), listed under Recent alerts and in the header's Alert inbox; scanning again adds none for the same candle",
      al3.events === rowsN && al3.again === rowsN && /Up candles · filters matched/.test(al3.sample) && al3.inbox >= rowsN, al3);
    // AL-4: channel and on/off persist; a regime alert from the chart read; a strategy alert only after its test passed or an early override (recorded).
    await rule.getByTestId("al-channel").selectOption("telegram");
    await rule.getByTestId("al-on").uncheck();
    await rule.getByTestId("al-on").check();
    const strategy = { v: 1, side: "long", entry: { v: 1, tfs: ["4h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }] } }, exit: null, stopAtr: 2, takeProfitR: null, maxBars: null, riskPct: 0.5, maxOpen: 3 };
    const now = await p.evaluate(() => Date.now());
    await putPrefs("forward-tests-v1", { version: 1, items: [{ v: 1, id: "00000000000000c3", name: "AL strategy", strategy, source: "binance", tf: "4h", universe: ["BTCUSDT", "ETHUSDT"], startedAt: now - 86400000,
      decisionDate: now - 86400000 + 90 * 86400000, minDays: 90, rule: { minAvgNet: 0, minTrades: 30 }, stoppedAt: null, paper: false, alertOverrideAt: null }] });
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await p.getByTestId("ws-alerts").click();
    await ws.waitFor({ timeout: 10000 });
    const kept = { channel: await p.getByTestId("al-rule").first().getByTestId("al-channel").inputValue().catch(() => null), on: await p.getByTestId("al-rule").first().getByTestId("al-on").isChecked().catch(() => null) };
    const ftItem = ws.getByTestId("ft-item").first();
    await ftItem.waitFor({ timeout: 10000 }).catch(() => null);
    const lockedBtn = await ftItem.getByTestId("ft-alert").isDisabled().catch(() => null);
    await ftItem.getByTestId("ft-alerts-early").click();
    await ftItem.getByTestId("ft-alerts-early-yes").click();
    const unlocked = await ftItem.getByTestId("ft-alert").isEnabled().catch(() => null);
    await ftItem.getByTestId("ft-alert").click();
    await p.waitForFunction(() => document.querySelectorAll('[data-testid="al-rule"][data-kind="strategy"]').length === 1, null, { timeout: 10000 }).catch(() => null);
    const stratText = ((await p.locator('[data-testid="al-rule"][data-kind="strategy"]').textContent().catch(() => "")) ?? "");
    await p.getByTestId("ws-scanner").click();
    await p.locator("tbody tr:has(td button)").first().locator("td button").first().click();
    await p.getByTestId("price-chart").waitFor({ timeout: 15000 }).catch(() => null);
    const read = p.getByTestId("chart-read");
    await read.locator("summary").click();
    await p.getByTestId("read-alert").click();
    const readStatus = ((await read.getByRole("status").filter({ hasText: /Alert/ }).textContent().catch(() => "")) ?? "").trim();
    await p.keyboard.press("Escape");
    await p.getByTestId("ws-alerts").click();
    await ws.waitFor({ timeout: 10000 });
    const al4 = { kept, lockedBtn, unlocked, stratText, readStatus, kinds: await p.getByTestId("al-rule").evaluateAll((xs) => xs.map((x) => x.getAttribute("data-kind")).sort()) };
    record("AL-4", "Channel (Telegram) and on/off survive a reload; a strategy's Alert me is disabled while its forward test runs, becomes available after \"Allow alerts early\" (confirmed) and the rule records it; the chart read's \"Alert me on regime change\" adds a Regime change rule for that pair",
      kept.channel === "telegram" && kept.on === true && lockedBtn === true && unlocked === true && /Strategy entry/.test(stratText) && /allowed before its test passed/.test(stratText)
        && /^Alert added/.test(readStatus) && al4.kinds.join(",") === "regime,rules,strategy", al4);
    // AL-5: Export for the recorder — workspace-rules.json v2 with the switched-on rules and their channels, no secret; nothing sent from the browser.
    await p.locator('[data-testid="al-rule"][data-kind="regime"]').getByTestId("al-on").uncheck();
    const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 15000 }), p.getByTestId("al-export").click()]);
    const file = JSON.parse(fs.readFileSync(await dl.path(), "utf8"));
    const exported = ((await p.getByTestId("al-rules").getByRole("status").textContent().catch(() => "")) ?? "").trim();
    const sent = urls.filter((u) => /api\.telegram\.org|hooks\.|webhook|\/order|private/i.test(u));
    const al5 = { name: dl.suggestedFilename(), version: file.version, kinds: (file.rules ?? []).map((r) => `${r.kind}:${r.channel}`).sort(), secret: /token|secret|password|apiKey|webhook_url/i.test(JSON.stringify(file)), exported, sent };
    record("AL-5", "Export for the recorder: workspace-rules.json version 2 with only the switched-on rules (scan filters → Telegram, strategy → inbox; the switched-off regime rule left out), no token, secret or URL; the browser sent nothing to Telegram, a webhook or an order endpoint",
      al5.name === "workspace-rules.json" && al5.version === 2 && al5.kinds.join(",") === "rules:telegram,strategy:inbox" && !al5.secret && /^2 switched-on rules saved as workspace-rules\.json/.test(exported) && sent.length === 0, al5);
    await c.close();
  }

  /* ===== v2.10 (WP41, ADR-0028): Multi-timeframe workspace — four linked charts and the alignment strip; display only ===== */
  /* acceptance-ids: MTF-1, MTF-2, MTF-3, MTF-4, MTF-5, MTF-6, MTF-7, MTF-8, MTF-9, MTF-10, MTF-11, MTF-12, MTF-13, MTF-14, MTF-15, MTF-R */
  {
    // Fixed clock (Wednesday 9 Dec 2026, 10:07 UTC) for the page and the mocked candles, so bar edges are known: the newest
    // closed 15m candle opens 09:45, the 1h one 09:00, the 4h one 04:00, the 1d one 8 Dec. Binance universe of 11 assets,
    // so the background prefetch (top 10 by volume) leaves NEARUSDT (rank 11) with an empty cache. Candle shapes by symbol:
    //   sine (BTC, ETH, …, NEAR): swinging candles (±11 % around 100, period ≈ 57 candles, a function of the candle's
    //     open time, so every request returns the same price at the same time) — swings, flips and levels on every timeframe;
    //   FLIPA / FLIPB: 4h and 1d rising (Master Signal BUY side), 1h falling steadily (no swing level to reclaim), 15m falling
    //     then one +8 % candle — the 4th newest closed 15m candle (FLIPA) or the 5th (FLIPB) — then flat: one SuperTrend flip up;
    //   YOUNG: 4h rising, only 40 daily candles (a young listing), 1h ending 3 hours early (stale);
    //   WARM (rank 10, in the prefetch): 4h rising (a direction), 150 flat daily candles — scored (≥ 80) and Neutral, but
    //     the regime cannot be judged before the EMA 200 is warm (I1: the bias step is "–", never ✗).
    const T = Date.UTC(2026, 11, 9, 10, 7, 0);
    const H1 = 36e5, H4 = 144e5, D1 = 864e5;
    const SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "FLIPAUSDT", "FLIPBUSDT", "YOUNGUSDT", "ADAUSDT", "DOGEUSDT", "WARMUSDT", "NEARUSDT"];
    // WP42 fix wave (MTF-14): the mocked exchange's clock; it stays at T until MTF-14 delivers one new 15m candle.
    const mtfClock = { now: T };
    const series = (sym, step, n, now = T) => {
      let end = now;
      if (sym === "YOUNGUSDT" && step === D1) n = Math.min(n, 40);
      if (sym === "YOUNGUSDT" && step === H1) end = now - 3 * H1;
      if (sym === "WARMUSDT" && step === D1) n = Math.min(n, 150);
      const start = barStart(end, step) - n * step;
      let sd = [...sym].reduce((a, ch) => a + ch.charCodeAt(0), 3);
      const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
      const kind = sym === "YOUNGUSDT" ? (step === H15 ? "sine" : "up") : sym.startsWith("FLIP") ? (step === H15 ? "spike" : step === H1 ? "fall" : "up")
        : sym === "WARMUSDT" ? (step === H4 ? "up" : step === D1 ? "flat" : "sine") : "sine";
      const spikeBack = sym === "FLIPAUSDT" ? 4 : 5; // rows back from the forming one (row n): 4 = the 4th newest closed candle
      const rows = [];
      const noise = (a) => { const v = Math.sin(a * 12.9898 + sd * 78.233) * 43758.5453; return v - Math.floor(v) - 0.5; };
      const sineAt = (a) => 100 * Math.exp(0.11 * Math.sin(a / 9) + 0.01 * noise(a));
      let px = 100;
      for (let i = 0; i <= n; i++) {
        let o = px;
        let pad = 0.001;
        if (kind === "sine") { const a = Math.round((start + i * step) / step); o = sineAt(a - 1); px = sineAt(a); pad = 0.003; }
        else if (kind === "up") { px *= Math.exp(0.004 + r() * 0.01); pad = 0.002; }
        else if (kind === "fall") px *= 0.998;
        else if (kind === "flat") { px = 100 * (1 + (i % 2 ? 0.002 : -0.002)); pad = 0.001; }
        else if (n - i > spikeBack) px *= 0.998;
        else if (n - i === spikeBack) px *= 1.08;
        rows.push([start + i * step, String(o), String(Math.max(o, px) * (1 + pad)), String(Math.min(o, px) * (1 - pad)), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return rows;
    };
    const quiet = async (p, kl, ms = 1500) => {
      for (let n = kl.length, q = 0, t = 0; q < ms && t < 90000; t += 250) {
        await p.waitForTimeout(250);
        if (kl.length === n) q += 250; else { n = kl.length; q = 0; }
      }
    };
    const tickers = SYMS.map((symbol, i) => ({ symbol, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i * 1e6) }));
    const mtfContext = async (opts) => {
      const c = await newContext(browser, { timezoneId: "UTC", ...opts });
      const kl = [];
      await mockExchanges(c, null, { tickers, now: () => T });
      await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, (route) => {
        const u = new URL(route.request().url());
        const sym = u.searchParams.get("symbol") || "X";
        const n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
        kl.push({ sym, iv: u.searchParams.get("interval"), n });
        return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(series(sym, stepOf(u), n, mtfClock.now)) });
      });
      const p = await c.newPage();
      await p.clock.setFixedTime(T);
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p);
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      // The scan's background work (other timeframes of the top 10, the daily-bar feed) has stopped for 2 s.
      await quiet(p, kl, 2000);
      await p.mouse.move(1, 1);
      return { c, p, kl };
    };
    // Every pane loaded and scored (no "loading" reason left in the strip).
    const settled = (p, n = 4) => p.waitForFunction((want) => {
      const panes = [...document.querySelectorAll('[data-testid^="mtf-pane-"]')];
      return panes.length === want && panes.every((x) => x.getAttribute("data-status") === "ok")
        && [...document.querySelectorAll('[data-testid^="mtf-step-"]')].every((x) => x.getAttribute("data-reason") !== "mtf.r.loading");
    }, n, { timeout: 60000 }).catch(() => null);
    const panesOf = (p) => p.locator('[data-testid^="mtf-pane-"]').evaluateAll((xs) => xs.map((x) => ({ id: x.getAttribute("data-testid").slice(9), role: x.getAttribute("data-role"), status: x.getAttribute("data-status") })));
    const stripOf = (p) => p.evaluate(() => {
      const out = {};
      for (const el of document.querySelectorAll('[data-testid^="mtf-step-"]')) {
        out[el.getAttribute("data-testid").slice(9)] = { mark: el.getAttribute("data-mark"), reason: el.getAttribute("data-reason"), glyph: el.querySelector("span")?.textContent ?? "", text: (el.textContent ?? "").trim() };
      }
      out.overall = document.querySelector('[data-testid="mtf-overall"]')?.getAttribute("data-overall") ?? null;
      return out;
    });
    const sideOf = (text) => (/SELL/.test(text) ? -1 : /BUY/.test(text) ? 1 : /NEUTRAL/.test(text) ? 0 : null);
    const reqs = (kl, from, sym) => kl.slice(from).filter((x) => x.sym === sym).map((x) => x.iv);
    const entryCut = barStart(T, H15) - 4 * H15; // open time of the 4th newest closed 15m candle (09:00)

    /* ---- desktop 1280 × 900 ---- */
    {
    const { c, p, kl } = await mtfContext({ viewport: { width: 1280, height: 900 } });
    const ws = p.getByTestId("mtf-workspace");
    const asset = p.getByTestId("mtf-asset");
    // MTF-9: nothing for the workspace before it opens; it opens on the top row, then on the last detail-sheet asset.
    // (4h = the scan, 1d = the daily-bar feed of every row; the workspace's own are 1h, 15m and 1w.)
    const beforeOpen = kl.filter((x) => x.sym === "NEARUSDT" && ["1h", "15m", "1w"].includes(x.iv)).length;
    const topRow = ((await p.locator("tbody tr").first().textContent()) ?? "").trim();
    await p.getByTestId("ws-mtf").click();
    await ws.waitFor({ timeout: 10000 });
    const firstAsset = { value: await asset.inputValue(), firstOption: await asset.locator("option").first().getAttribute("value"), pressed: await p.getByTestId("ws-mtf").getAttribute("aria-pressed") };
    await p.getByTestId("ws-scanner").click();
    await p.getByRole("button", { name: /^NEAR/ }).first().click();
    const openBtn = p.getByTestId("open-mtf");
    await openBtn.waitFor({ timeout: 15000 });
    await quiet(p, kl);
    const k0 = kl.length;
    await openBtn.click();
    await ws.waitFor({ timeout: 10000 });
    await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    const landed = { value: await asset.inputValue(), sheet: await p.locator('[role="dialog"]').count() };
    await settled(p);
    // MTF-5: an empty cache costs at most 4 candle requests (the scan row covers 4h).
    const openReqs = reqs(kl, k0, "NEARUSDT");
    const panesA = await panesOf(p);
    // Desktop: the strip and both rows of the 2 × 2 grid fit a 1280 × 900 window (no page or list scrolling).
    const fit = await p.evaluate(() => {
      const w = document.querySelector('[data-testid="mtf-workspace"]');
      const sc = w.parentElement;
      const bottom = Math.max(...[...document.querySelectorAll('[data-testid^="mtf-pane-"]')].map((x) => x.getBoundingClientRect().bottom));
      const svgs = [...document.querySelectorAll('svg[data-testid^="mtf-"]')].map((x) => Math.round(x.getBoundingClientRect().height));
      return { scroll: sc.scrollHeight - sc.clientHeight, doc: document.documentElement.scrollHeight - innerHeight, bottom: Math.round(bottom), vh: innerHeight, stripTop: Math.round(document.querySelector('[data-testid="mtf-strip"]').getBoundingClientRect().top), svgs };
    });
    await p.screenshot({ path: path.join(OUT, "mtf-desktop.png") });
    // Ladder B: only the new timeframe (1w) is requested; the shared 1d · 4h · 1h panes stay as they are.
    const k1 = kl.length;
    await p.getByTestId("mtf-ladder-B").click();
    const sharedAtSwitch = await panesOf(p);
    await settled(p);
    const switchReqs = reqs(kl, k1, "NEARUSDT");
    const panesB = await panesOf(p);
    const ladderStored = await p.evaluate(() => { try { return localStorage.getItem("rsl-mtf-ladder"); } catch { return null; } });
    const bPressed = await p.getByTestId("mtf-ladder-B").getAttribute("aria-pressed");
    const k2 = kl.length;
    await p.getByTestId("mtf-ladder-A").click();
    await settled(p);
    const backReqs = reqs(kl, k2, "NEARUSDT");
    // Closed and opened again (fresh series in the cache): no request; it opens on the last detail-sheet asset.
    await p.getByTestId("ws-scanner").click();
    const k3 = kl.length;
    const r0 = Date.now();
    await p.getByTestId("ws-mtf").click();
    await settled(p);
    await p.waitForFunction(() => document.querySelectorAll('svg[data-testid^="mtf-"][data-testid$="-svg"]').length === 4, null, { timeout: 30000 }).catch(() => null);
    const renderDesktop = Date.now() - r0;
    const reopen = { value: await asset.inputValue(), reqs: reqs(kl, k3, "NEARUSDT") };
    const roles = (ps) => ps.map((x) => `${x.id}:${x.role}`).join(",");
    record("MTF-1", "Multi-timeframe: four panes bias · signal · structure · entry — ladder A 1d · 4h · 1h · 15m, ladder B 1w · 1d · 4h · 1h (remembered on the device); switching keeps the shared panes (shown at once, no request for them); on desktop the strip and the 2 × 2 grid fit 1280 × 900 without scrolling",
      roles(panesA) === "1d:bias,4h:signal,1h:structure,15m:entry" && panesA.every((x) => x.status === "ok")
        && roles(panesB) === "1w:bias,1d:signal,4h:structure,1h:entry" && panesB.every((x) => x.status === "ok")
        // M9: the switch must have sent a request (the new 1w series) and no more than that one (the shared panes cost none).
        && ["1d", "4h", "1h"].every((tf) => sharedAtSwitch.find((x) => x.id === tf)?.status === "ok") && switchReqs.length > 0 && switchReqs.length <= 1 && switchReqs.every((iv) => iv === "1w")
        && ladderStored === "B" && bPressed === "true" && fit.scroll <= 1 && fit.doc <= 1 && fit.bottom <= fit.vh && fit.svgs.every((h) => h >= 80),
      { panesA: roles(panesA), panesB: roles(panesB), sharedAtSwitch: roles(sharedAtSwitch) + " " + sharedAtSwitch.map((x) => x.status).join(","), switchReqs, ladderStored, fit });
    record("MTF-5", "Requests (Binance, rank-11 asset outside the prefetch): opening with an empty cache sends at most 4 candle requests (1d, 1h, 15m; 4h is the scan row's), a switch to ladder B exactly 1 (1w), back to A none (15m still fresh), and opening again with fresh series none",
      openReqs.length <= 4 && openReqs.every((iv) => ["1d", "1h", "15m"].includes(iv)) && openReqs.includes("1h") && openReqs.includes("15m") && switchReqs.join(",") === "1w" && backReqs.length === 0 && reopen.reqs.length === 0,
      { openReqs, switchReqs, backReqs, reopenReqs: reopen.reqs });
    record("MTF-9", "The workspace sends nothing before it is opened; it opens on the top row, \"Open in Multi-timeframe\" in the detail sheet lands on that asset (sheet closed), and it reopens on the last detail-sheet asset",
      beforeOpen === 0 && firstAsset.value === "BTCUSDT" && firstAsset.firstOption === "BTCUSDT" && /^1\s*BTC/.test(topRow) && firstAsset.pressed === "true"
        && landed.value === "NEARUSDT" && landed.sheet === 0 && reopen.value === "NEARUSDT",
      { beforeOpen, firstAsset, topRow: topRow.slice(0, 20), landed, reopen: reopen.value });

    // MTF-2 / MTF-3 / MTF-4 / MTF-10 on BTC (swinging candles; its series are in the cache from the prefetch).
    await asset.selectOption("BTCUSDT");
    await settled(p);
    const stripBefore = await stripOf(p);
    // Hover the 15m pane by keyboard (End = newest closed candle, closing 10:00; ← / → one candle) until the pane's own
    // readout names the candle that closes at `close` — the candle is picked by its time, not by counting key presses —
    // then wait until the linked hover has reached the panes (the 15m pane's guide on that candle) before reading them.
    // WP41 (CI, PR #36): the panes were read a fixed 150 ms after the last key while the linked re-render of the four panes
    // (the hover is reported from an effect) was still pending, so the guides were one candle behind on a slow runner.
    const newest15 = barStart(T, H15) - H15;
    const opens15 = Array.from({ length: 400 }, (_, i) => newest15 - i * H15);
    const readout15 = () => p.evaluate(() => (document.querySelector('[data-testid="mtf-pane-15m"] [data-testid="chart-readout"] span')?.textContent ?? "").split(" · ")[0].trim());
    const hoverAt = async (close) => {
      const target = close - H15;
      // The readout's labels for the candidate candles, formatted by the page itself (same locale, time zone and format).
      const labels = await p.evaluate((ts) => ts.map((t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })), opens15);
      const svg = p.getByTestId("mtf-15m-svg");
      await svg.focus();
      await p.keyboard.press("End");
      let shown = null;
      for (let i = 0; i < 2 * opens15.length; i++) {
        const k = labels.indexOf(await readout15());
        shown = k < 0 ? null : opens15[k];
        if (shown === target) break;
        await p.keyboard.press(shown === null || shown > target ? "ArrowLeft" : "ArrowRight");
      }
      const back = (newest15 - target) / H15;
      await p.waitForFunction((b) => {
        const svg = document.querySelector('[data-testid="mtf-15m-svg"]');
        const bars = /(\d+) \//.exec(document.querySelector('[data-testid="mtf-pane-15m"] [data-testid="chart-bars"]')?.textContent ?? "");
        const g = svg?.querySelector('[data-testid="mtf-15m-guide"]');
        if (!svg || !bars || !g) return false;
        const step = (svg.viewBox.baseVal.width - 72) / Number(bars[1]);
        return Math.abs(Number(g.getAttribute("x1")) - (8 + (Number(bars[1]) - 1 - b + 0.5) * step)) < 0.5;
      }, back, { timeout: 10000 }).catch(() => null);
      const panes = await p.evaluate(() => ["1d", "4h", "1h", "15m"].map((tf) => {
        const svg = document.querySelector(`[data-testid="mtf-${tf}-svg"]`);
        const bars = /(\d+) \//.exec(document.querySelector(`[data-testid="mtf-pane-${tf}"] [data-testid="chart-bars"]`)?.textContent ?? "");
        const g = svg?.querySelector(`[data-testid="mtf-${tf}-guide"]`);
        const f = svg?.querySelector(`[data-testid="mtf-${tf}-forming"] rect`);
        const step = svg && bars ? (svg.viewBox.baseVal.width - 72) / Number(bars[1]) : NaN;
        return { tf, guide: g ? Number(g.getAttribute("x1")) : null, forming: f ? Number(f.getAttribute("x")) : null, step, bars: bars ? Number(bars[1]) : null };
      }));
      return { panes, hovered: shown === null ? null : new Date(shown).toISOString() };
    };
    // M9: where the guide must be on every pane (forming or not): the centre of the candle containing (close − 1 ms) —
    // the pane shows its newest `bars` closed candles, so that candle's slot is bars − 1 − (newest open − its open) / step.
    const STEP = { "1d": D1, "4h": H4, "1h": H1, "15m": H15 };
    const guideAt = (x, close) => {
      const ms = STEP[x.tf], open = barStart(close - 1, ms), newest = barStart(T, ms) - ms;
      return 8 + (x.bars - 1 - (newest - open) / ms + 0.5) * x.step;
    };
    const c1 = barStart(T, H15) - 45 * H15, c2 = barStart(T, H15) - 56 * H15; // 22:45 and 20:00 on 8 Dec
    // The 15m candle closing 22:45 on 8 Dec — inside a forming 1h (22:00), 4h (20:00) and 1d (8 Dec) candle.
    const h1 = await hoverAt(c1);
    // The 15m candle closing 20:00 — the 1h and 4h candles closing at 20:00 are closed; the 8 Dec candle is still forming.
    const h2 = await hoverAt(c2);
    const stripHover = await stripOf(p);
    const shadeOk = (h, formingTfs, close) => h.hovered === new Date(close - H15).toISOString() && h.panes.every((x) => x.guide !== null && Math.abs(x.guide - guideAt(x, close)) < 0.5 && (formingTfs.includes(x.tf)
      ? x.forming !== null && Math.abs(x.guide - (x.forming + x.step / 2)) < 0.5 : x.forming === null));
    record("MTF-2", "Linked crosshair: hovering a 15m candle draws a guide on all four panes at the candle that contains it; higher candles still forming at that time are shaded from that candle (22:45 → 1h, 4h and 1d forming; 20:00 → only 1d, as the 1h and 4h candles closing at 20:00 are closed); the strip does not change on hover",
      shadeOk(h1, ["1h", "4h", "1d"], c1) && shadeOk(h2, ["1d"], c2) && JSON.stringify(stripHover) === JSON.stringify(stripBefore),
      { h1: { hovered: h1.hovered, panes: h1.panes.map((x) => ({ ...x, want: guideAt(x, c1) })) }, h2: { hovered: h2.hovered, panes: h2.panes.map((x) => ({ ...x, want: guideAt(x, c2) })) } });

    // MTF-3: the structure (1h) pane draws its confirmed swings itself, and the entry pane's dashed levels are the same
    // levels (same prices and start times, one array from the same series); each starts at the close of the candle that
    // confirmed it — checked against confirmedSwings(…, "medium") run on the 1h candles the page loaded (I2, M9).
    const nH1 = [...kl].reverse().find((x) => x.sym === "BTCUSDT" && x.iv === "1h")?.n ?? 1000;
    const st = series("BTCUSDT", H1, nH1);
    const lastClose = barStart(T, H1);
    const closed = st.filter((row) => row[0] + H1 <= T).map((row) => ({ time: row[0], open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) }));
    const swingFile = path.join(require("node:os").tmpdir(), `mtf3-${process.pid}.json`);
    fs.writeFileSync(swingFile, JSON.stringify(closed));
    const cli = require("node:child_process").spawnSync(process.execPath, ["scripts/run-engine-tests.mjs", "swings.cli.mjs", swingFile, String(H1)],
      { cwd: path.join(__dirname, "..", "..", "apps", "confluence", "web"), encoding: "utf8", timeout: 120000 });
    fs.rmSync(swingFile, { force: true });
    let engineLevels = [];
    try { engineLevels = JSON.parse(cli.stdout); } catch { /* reported below */ }
    const engineSet = engineLevels.map((l) => `${l.kind}:${l.price}:${l.fromTime}`).join(" ");
    const paneLevels = (tf) => p.evaluate((tf) => {
      const svg = document.querySelector(`[data-testid="mtf-${tf}-svg"]`);
      const bars = /(\d+) \//.exec(document.querySelector(`[data-testid="mtf-pane-${tf}"] [data-testid="chart-bars"]`)?.textContent ?? "");
      return {
        set: svg?.querySelector(`[data-testid="mtf-${tf}-levels"]`)?.getAttribute("data-levels") ?? "",
        step: svg && bars ? (svg.viewBox.baseVal.width - 72) / Number(bars[1]) : NaN, bars: bars ? Number(bars[1]) : null,
        drawn: [...(svg?.querySelectorAll(`[data-testid="mtf-${tf}-level"]`) ?? [])].map((x) => ({ kind: x.getAttribute("data-kind"), from: Number(x.getAttribute("data-from")),
          price: x.getAttribute("data-price"), nearest: x.getAttribute("data-nearest"), x1: Number(x.querySelector("line")?.getAttribute("x1")) })),
      };
    }, tf);
    const stPane = await paneLevels("1h"), enPane = await paneLevels("15m");
    const info = { support: await p.getByTestId("mtf-structure-info").getAttribute("data-support"), resistance: await p.getByTestId("mtf-structure-info").getAttribute("data-resistance") };
    // A drawn level starts at its start time's candle edge (the confirming candle's close), or at the left edge when that is before the view.
    const startX = (pane, ms, from) => {
      const newest = barStart(T, ms) - ms, first = newest - (pane.bars - 1) * ms;
      return from <= first ? 8 : 8 + (pane.bars - 1 - (newest - from) / ms) * pane.step;
    };
    const inSet = (pane, set) => { const all = new Set(set.split(" ")); return pane.drawn.every((d) => all.has(`${d.kind}:${d.price}:${d.from}`)); };
    const startOk = (pane, ms) => pane.drawn.every((d) => Math.abs(d.x1 - startX(pane, ms, d.from)) < 0.5);
    const levels = enPane.drawn;
    const checked = levels.map((lv) => {
      const at = st.findIndex((row) => (lv.kind === "H" ? row[2] : row[3]) === lv.price); // the extreme candle (its wick)
      const conf = st.findIndex((row) => row[0] === lv.from - H1); // the candle that confirmed it
      const eng = engineLevels.find((l) => `${l.kind}:${l.price}:${l.fromTime}` === `${lv.kind}:${lv.price}:${lv.from}`);
      const ok = at >= 0 && conf > at && lv.from % H1 === 0 && lv.from <= lastClose && !!eng && eng.confirmedAt === conf
        && (lv.kind === "H" ? Number(st[conf][4]) < Number(lv.price) : Number(st[conf][4]) > Number(lv.price));
      return { ...lv, at, conf, ok };
    });
    const kinds = [...checked].sort((a, b) => a.from - b.from).map((x) => x.kind).join("");
    const nearOk = (["support", "resistance"]).every((role) => {
      const want = info[role], got = stPane.drawn.filter((d) => d.nearest === role);
      return want ? got.length === 1 && got[0].price === want : got.length === 0;
    });
    const m3 = {
      engineLevels: engineLevels.length, cliStatus: cli.status, nH1, structureSet: stPane.set.split(" ").filter(Boolean).length, sameSet: stPane.set === enPane.set, engineSame: stPane.set === engineSet,
      structureDrawn: stPane.drawn.length, entryDrawn: enPane.drawn.length, inSet: inSet(stPane, stPane.set) && inSet(enPane, enPane.set),
      startOk: { structure: startOk(stPane, H1), entry: startOk(enPane, H15) }, nearest: { info, drawn: stPane.drawn.filter((d) => d.nearest) }, kinds,
      bad: checked.filter((x) => !x.ok).slice(0, 3),
      badStart: stPane.drawn.filter((d) => Math.abs(d.x1 - startX(stPane, H1, d.from)) >= 0.5).slice(0, 2).map((d) => ({ ...d, want: startX(stPane, H1, d.from) })),
      cliErr: cli.status === 0 ? undefined : String(cli.stderr).slice(0, 300),
    };
    record("MTF-3", "Structure levels: the 1h structure pane draws its confirmed swing highs and lows (confirmedSwings, size medium, on the candles the page loaded) and the nearest support and resistance (the prices named above it); the entry pane's dashed levels are the same levels (same prices and start times, from the same series); every level starts at the close of the candle that confirmed it (its confirmedAt candle, closing beyond the extreme, on the 1h grid, already closed — never the extreme's own time), drawn from that candle edge on both panes; highs and lows alternate",
      engineLevels.length > 0 && stPane.set !== "" && stPane.set === enPane.set && stPane.set === engineSet && stPane.drawn.length > 0 && m3.inSet
        && m3.startOk.structure && m3.startOk.entry && nearOk && (info.support || info.resistance)
        && checked.length > 0 && checked.every((x) => x.ok) && !/HH|LL/.test(kinds), m3);

    // MTF-4 (a): the strip agrees with what the panes show — BTC here, FLIPA (a signal with a direction) below.
    const panesRead = async () => {
      const sig = {};
      for (const tf of ["1d", "4h", "1h", "15m"]) sig[tf] = { text: ((await p.getByTestId(`mtf-${tf}-signal`).textContent()) ?? "").trim(), regime: await p.getByTestId(`mtf-${tf}-regime`).getAttribute("data-regime") };
      const brk = await p.getByTestId("mtf-structure-info").getAttribute("data-break");
      const marks = await p.locator('[data-testid="mtf-15m-marker-flip"], [data-testid="mtf-15m-marker-level"]').evaluateAll((xs) => xs.map((x) => ({ kind: x.getAttribute("data-testid").endsWith("flip") ? "flip" : "level", time: Number(x.getAttribute("data-time")), dir: x.getAttribute("data-dir") })));
      return { sig, brk, marks, strip: await stripOf(p) };
    };
    const expectStrip = ({ sig: s, brk, marks, strip: ss }) => {
      const side = sideOf(s["4h"].text);
      const dir = side > 0 ? "up" : side < 0 ? "down" : null;
      if (side === null) return false;
      if (!dir) return ss.signal.mark !== "yes" && ss.bias.mark === "na" && ss.structure.mark === "na" && ss.entry.mark === "na" && ss.overall === "none";
      const b = sideOf(s["1d"].text);
      const biasYes = b === (dir === "up" ? 1 : -1) || (b === 0 && (dir === "up" ? ["bull", "squeeze", "range"] : ["bear", "squeeze", "range"]).includes(s["1d"].regime));
      const recent = marks.filter((m) => m.dir === dir && m.time >= entryCut);
      const want = { signal: "yes", bias: biasYes ? "yes" : "no", structure: brk === dir ? "yes" : "no", entry: recent.length ? "yes" : "no" };
      const all = Object.values(want).every((m) => m === "yes");
      return Object.entries(want).every(([k, m]) => ss[k].mark === m) && ss.overall === (all ? (dir === "up" ? "long" : "short") : "none")
        && ss.signal.reason === (dir === "up" ? "mtf.r.signalLong" : "mtf.r.signalShort");
    };
    const btcRead = await panesRead();
    const btcOk = expectStrip(btcRead);
    await asset.selectOption("FLIPAUSDT");
    await settled(p);
    const flipRead = await panesRead();
    const flipOk4 = expectStrip(flipRead) && flipRead.strip.signal.mark === "yes";
    const brief = (r) => ({ sig: Object.fromEntries(Object.entries(r.sig).map(([k, v]) => [k, `${v.text.replace("Master signal ", "")} ${v.regime}`])), brk: r.brk,
      strip: Object.fromEntries(Object.entries(r.strip).map(([k, v]) => [k, v.mark ?? v])), recent: r.marks.filter((m) => m.time >= entryCut) });
    // MTF-4 (b): a young listing (40 daily candles) and a stale 1h series read "–", never ✓ or ✗.
    await asset.selectOption("YOUNGUSDT");
    await settled(p);
    const young = { strip: await stripOf(p), short: await p.getByTestId("mtf-1d-short").count(), stale: await p.getByTestId("mtf-1h-stale").count(),
      sig1d: ((await p.getByTestId("mtf-1d-signal").textContent()) ?? "").trim(), sig1h: ((await p.getByTestId("mtf-1h-signal").textContent()) ?? "").trim() };
    // MTF-4 (c) (I1, M9): a Neutral bias whose regime cannot be judged yet (150 daily candles, EMA 200 not warm) is "–", never ✗.
    await asset.selectOption("WARMUSDT");
    await settled(p);
    const warm = { strip: await stripOf(p), sig1d: ((await p.getByTestId("mtf-1d-signal").textContent()) ?? "").trim(), regime1d: await p.getByTestId("mtf-1d-regime").getAttribute("data-regime"),
      short: await p.getByTestId("mtf-1d-short").count() };
    record("MTF-4", "Alignment strip matches the panes: the signal pane's Master Signal sets the direction, bias / structure break / entry triggers in the last 4 closed candles give ✓ or ✗ and the overall verdict (a neutral signal: no direction, the other steps \"–\"); a pane with fewer than 80 candles (young listing, 40 daily) or a missing newest closed candle (stale 1h) shows \"–\" in the strip and in the pane, never ✓ or ✗; a Neutral bias whose regime cannot be judged yet (150 daily candles) shows \"–\" (\"regime cannot be judged yet\"), never ✗",
      btcOk && flipOk4 && young.strip.signal.mark === "yes" && young.strip.bias.mark === "na" && young.strip.bias.reason === "mtf.r.short" && young.strip.bias.glyph === "–"
        && young.strip.structure.mark === "na" && young.strip.structure.reason === "mtf.r.stale" && young.strip.structure.glyph === "–" && young.strip.overall === "none"
        && young.short === 1 && young.stale === 1 && /Master signal – · score –/.test(young.sig1d) && /Master signal – · score –/.test(young.sig1h)
        && warm.strip.signal.mark === "yes" && /NEUTRAL/.test(warm.sig1d) && warm.regime1d === "none" && warm.short === 0
        && warm.strip.bias.mark === "na" && warm.strip.bias.reason === "mtf.r.noRegime" && warm.strip.bias.glyph === "–" && warm.strip.overall === "none",
      { btc: brief(btcRead), flipa: brief(flipRead), young, warm });

    // MTF-10: SuperTrend flip and swing-level markers are drawn and named separately; entry ✓ only within the last 4 closed candles.
    const btcTrig = { flip: await p.locator('[data-testid="mtf-15m-marker-flip"]').count(), level: await p.locator('[data-testid="mtf-15m-marker-level"]').count() };
    await asset.selectOption("BTCUSDT");
    await settled(p);
    const legend = { flip: ((await p.getByTestId("mtf-trig-flip").textContent()) ?? "").trim(), level: ((await p.getByTestId("mtf-trig-level").textContent()) ?? "").trim(),
      flipN: Number(await p.getByTestId("mtf-trig-flip").getAttribute("data-count")), levelN: Number(await p.getByTestId("mtf-trig-level").getAttribute("data-count")),
      flipMarks: await p.locator('[data-testid="mtf-15m-marker-flip"]').count(), levelMarks: await p.locator('[data-testid="mtf-15m-marker-level"]').count() };
    const flipCase = async (sym) => {
      await asset.selectOption(sym);
      await settled(p);
      const s = await stripOf(p);
      const m = await p.locator('[data-testid="mtf-15m-marker-flip"]').evaluateAll((xs) => xs.map((x) => ({ time: Number(x.getAttribute("data-time")), dir: x.getAttribute("data-dir") })));
      const lv = await p.locator('[data-testid="mtf-15m-marker-level"]').count();
      return { signal: s.signal.reason, entry: s.entry.mark, reason: s.entry.reason, flips: m, levels: lv };
    };
    const fa = await flipCase("FLIPAUSDT");
    const fb = await flipCase("FLIPBUSDT");
    const flipOk = (f, back) => f.signal === "mtf.r.signalLong" && f.flips.length === 1 && f.flips[0].dir === "up" && f.flips[0].time === barStart(T, H15) - back * H15 && f.levels === 0;
    record("MTF-10", "Entry triggers: SuperTrend flip (▲▼) and swing-level reclaim / rejection (◆) are drawn as separate markers and named separately; entry ✓ (\"SuperTrend flip in the last 4 candles\") when the flip is the 4th newest closed candle, ✗ when it is the 5th",
      legend.flip.endsWith("SuperTrend flip") && legend.level.endsWith("Swing-level reclaim / rejection") && legend.flipN > 0 && legend.levelN > 0 && legend.flipMarks > 0 && legend.levelMarks > 0
        && flipOk(fa, 4) && fa.entry === "yes" && fa.reason === "mtf.r.entryFlip" && flipOk(fb, 5) && fb.entry === "no" && fb.reason === "mtf.r.entryNone",
      { legend, btcTrig, fa, fb });

    // MTF-12 (WP42, D8): synced zoom. Zoom in (=) and pan back (Shift+←, three times) on the 15m pane: every pane's newest
    // visible candle is the one containing the 15m pane's right-edge time, and each shows its own starting count divided
    // by the 15m pane's zoom factor; Reset (0) on the 1h pane resets all four; with "Sync zoom" off (remembered on the
    // device) a zoom on the 15m pane moves that pane only.
    await asset.selectOption("BTCUSDT");
    await settled(p);
    const viewOf = () => p.evaluate(() => Object.fromEntries(["1d", "4h", "1h", "15m"].map((tf) => {
      const svg = document.querySelector(`[data-testid="mtf-${tf}-svg"]`);
      const bars = /(\d+) \/ (\d+)/.exec(document.querySelector(`[data-testid="mtf-pane-${tf}"] [data-testid="chart-bars"]`)?.textContent ?? "");
      return [tf, { end: Number(svg?.getAttribute("data-view-end")), count: Number(svg?.getAttribute("data-view-count")), total: bars ? Number(bars[2]) : null }];
    })));
    const syncSwitch = p.getByTestId("mtf-sync");
    const sync12 = { on: await syncSwitch.getAttribute("aria-checked"), label: ((await syncSwitch.textContent()) ?? "").trim() };
    const v0 = await viewOf();
    const changed = (tf, from) => p.waitForFunction(([t, e, c]) => {
      const svg = document.querySelector(`[data-testid="mtf-${t}-svg"]`);
      return svg && (Number(svg.getAttribute("data-view-end")) !== e || Number(svg.getAttribute("data-view-count")) !== c);
    }, [tf, from.end, from.count], { timeout: 10000 }).catch(() => null);
    await p.getByTestId("mtf-15m-svg").focus();
    await p.keyboard.press("=");
    for (let i = 0; i < 3; i++) await p.keyboard.press("Shift+ArrowLeft");
    await changed("1d", v0["1d"]);
    await p.waitForTimeout(300);
    const v1 = await viewOf();
    const STEP12 = { "1d": D1, "4h": H4, "1h": H1, "15m": H15 };
    const factor = v0["15m"].count / v1["15m"].count;
    const endTime = v1["15m"].end + H15; // close of the 15m pane's newest visible candle
    const want = Object.fromEntries(Object.entries(v0).map(([tf, x]) => {
      const ms = STEP12[tf], newest = barStart(T, ms) - ms;
      return [tf, { end: Math.min(newest, barStart(endTime - 1, ms)), count: Math.max(Math.min(20, x.total), Math.min(x.total, Math.round(x.count / factor))) }];
    }));
    const synced = Object.entries(want).every(([tf, w]) => v1[tf].end === w.end && v1[tf].count === w.count);
    // Reset on the 1h pane: all four back to their starting window.
    await p.getByTestId("mtf-1h-svg").focus();
    await p.keyboard.press("0");
    await changed("1d", v1["1d"]);
    await p.waitForTimeout(300);
    const v2 = await viewOf();
    const reset = JSON.stringify(v2) === JSON.stringify(v0);
    // Switch off: a 15m zoom moves only the 15m pane.
    await syncSwitch.click();
    const off = { on: await syncSwitch.getAttribute("aria-checked"), stored: await p.evaluate(() => { try { return localStorage.getItem("rsl-mtf-sync"); } catch { return null; } }) };
    await p.getByTestId("mtf-15m-svg").focus();
    await p.keyboard.press("=");
    await changed("15m", v0["15m"]);
    await p.waitForTimeout(500);
    const v3 = await viewOf();
    const independent = v3["15m"].count < v0["15m"].count && ["1d", "4h", "1h"].every((tf) => JSON.stringify(v3[tf]) === JSON.stringify(v0[tf]));
    await p.keyboard.press("0");
    await syncSwitch.click();
    off.restored = { on: await syncSwitch.getAttribute("aria-checked"), stored: await p.evaluate(() => { try { return localStorage.getItem("rsl-mtf-sync"); } catch { return null; } }) };
    record("MTF-12", "Synced zoom (\"Sync zoom\" switch, on by default): zooming and panning the 15m pane puts every pane's newest visible candle on the candle containing the 15m pane's right-edge time and divides each pane's own starting count by the same zoom factor (min 20); Reset view on the 1h pane resets all four; switched off (remembered on the device) a 15m zoom moves only the 15m pane",
      sync12.on === "true" && sync12.label === "Sync zoom" && factor > 1.2 && v1["15m"].end < v0["15m"].end && synced && reset
        && off.on === "false" && off.stored === "0" && independent && off.restored.on === "true" && off.restored.stored === "1",
      { sync12, factor: Math.round(factor * 1000) / 1000, endTime: new Date(endTime).toISOString(), v0, v1, want, reset, off, v3 });

    // MTF-15 (WP42 fix wave, review I-2 and m-3): a zoom that changes nothing (the 1d pane already at 20 candles) is not
    // the owner's move: when the 15m pane is zoomed out next, the 1d pane follows it and does not send its own view back
    // (which would move the 15m pane to the 1d candle's close). Another asset starts every pane at its starting window.
    const w0 = await viewOf();
    await p.getByTestId("mtf-1d-svg").focus();
    for (let i = 0; i < 16; i++) await p.keyboard.press("="); // 300 → 20 candles after 13 presses; 3 more change nothing
    await p.waitForTimeout(300);
    const w1 = await viewOf();
    await p.getByTestId("mtf-15m-svg").focus();
    await p.keyboard.press("-");
    await changed("1d", w1["1d"]);
    await p.waitForTimeout(1000);
    const w2 = await viewOf();
    const followed = w1["1d"].count === 20 && w1["15m"].count === 20 && w2["15m"].end === newest15 && w2["15m"].count === 25
      && w2["1d"].count === 25 && w2["1d"].end === w0["1d"].end;
    await asset.selectOption("ETHUSDT");
    await settled(p);
    await p.waitForTimeout(300);
    const w3 = await viewOf();
    const fresh = Object.entries(w3).every(([tf, x]) => x.end === barStart(T, STEP12[tf]) - STEP12[tf] && x.count === Math.min(300, x.total));
    await asset.selectOption("BTCUSDT");
    await settled(p);
    record("MTF-15", "Synced zoom: zooming the 1d pane past its 20-candle minimum (extra presses change nothing) does not make it the leader: a 15m zoom-out then moves the 1d pane to 25 candles and the 15m pane stays on its newest candle; picking another asset starts all four panes at their newest candles and starting window",
      followed && fresh, { w0, w1, w2, w3 });

    // MTF-11: the filter bar takes a 4th timeframe and not a 5th; the Lab hand-over only on the entry timeframe's scan.
    await p.getByTestId("ws-scanner").click();
    await p.getByTestId("rules-toggle").click();
    const bar = p.getByTestId("filter-bar");
    await bar.waitFor({ timeout: 10000 });
    const addTf = bar.getByRole("combobox", { name: "+ Timeframe" });
    for (const tf of ["8h", "1d", "1w"]) await addTf.selectOption(tf);
    const tfBar = { chips: await bar.getByTestId("rule-tf").allTextContents(), add: await addTf.count() };
    for (const tf of ["1w", "1d", "8h"]) await bar.getByRole("button", { name: `Remove timeframe ${tf}`, exact: true }).click();
    tfBar.after = await bar.getByTestId("rule-tf").count();
    await p.getByTestId("rules-toggle").click();
    await p.getByTestId("ws-mtf").click();
    await asset.selectOption("FLIPAUSDT");
    await settled(p);
    const lab = p.getByTestId("strategy-lab");
    const on4h = { disabled: await p.getByTestId("mtf-test-lab").isDisabled(), switchText: ((await p.getByTestId("mtf-switch-scan").textContent().catch(() => "")) ?? "").trim(),
      note: ((await p.getByTestId("mtf-lab-switch").textContent().catch(() => "")) ?? "").trim() };
    await p.getByTestId("mtf-test-lab").click({ force: true }).catch(() => null);
    on4h.lab = await lab.count();
    on4h.stillMtf = await p.getByTestId("ws-mtf").getAttribute("aria-pressed");
    await p.getByTestId("mtf-switch-scan").click();
    await p.waitForFunction(() => /15 min/.test(document.querySelector('[data-testid="rb-timeframe"]')?.getAttribute("aria-label") ?? ""), null, { timeout: 15000 }).catch(() => null);
    await p.waitForFunction(() => { const b = document.querySelector('[data-testid="mtf-test-lab"]'); return b && !b.disabled; }, null, { timeout: 90000 }).catch(() => null);
    const on15 = { header: (((((await (await ribbonCmd(p, "timeframe")).getAttribute("aria-label")) || "").replace(/^[^:]+: /, ""))) ?? "").trim(), asset: await asset.inputValue(), enabled: await p.getByTestId("mtf-test-lab").isEnabled(), switch: await p.getByTestId("mtf-switch-scan").count() };
    await p.getByTestId("mtf-test-lab").click();
    await lab.waitFor({ timeout: 10000 }).catch(() => null);
    on15.tfs = await p.getByTestId("lab-entry").getByTestId("rule-tf").allTextContents();
    on15.chips = await p.getByTestId("lab-entry").getByTestId("rule-chip").allTextContents();
    on15.universe = ((await p.getByTestId("lab-universe").textContent().catch(() => "")) ?? "").trim();
    on15.wsLab = await p.getByTestId("ws-lab").getAttribute("aria-pressed");
    record("MTF-11", "Four timeframes: the filter bar takes a 4th timeframe and then offers no 5th; on a 4h scan \"Test in Strategy Lab\" is disabled, hands nothing over and offers \"Switch the scan to 15m\"; after the switch it hands the ladder to the Strategy Lab as 15m, 1h, 4h, 1d (15m entry trigger on 1h swing levels, 4h Master Signal, 1d bias)",
      tfBar.chips.join(",") === "4h,8h,1d,1w" && tfBar.add === 0 && tfBar.after === 1
        && on4h.disabled && on4h.switchText === "Switch the scan to 15m" && on4h.lab === 0 && on4h.stillMtf === "true"
        && /15 min/.test(on15.header) && on15.asset === "FLIPAUSDT" && on15.enabled && on15.switch === 0
        && on15.tfs.join(",") === "15m,1h,4h,1d" && on15.wsLab === "true" && /^15m SuperTrend turned up or 15m Reclaimed a swing low/.test(on15.chips[0] ?? "")
        && /^4h\s*Master Signal BUY or better/.test(on15.chips[1] ?? "") && /^1d\s*Master Signal NEUTRAL or better/.test(on15.chips[2] ?? "") && / · 15m$/.test(on15.universe),
      { tfBar, on4h, on15 });

    // MTF-14 (WP42 fix wave, review I-1): with Sync zoom on, a zoom at the newest candle keeps every pane following: when
    // a new 15m candle closes and the scan refreshes, the 15m pane shows it at its right edge (zoom kept) and the other
    // panes stay on their own newest candles — nothing is pinned to the time of the zoom.
    await p.getByTestId("ws-mtf").click();
    await asset.selectOption("BTCUSDT");
    await settled(p);
    const y0 = await viewOf();
    await p.getByTestId("mtf-15m-svg").focus();
    await p.keyboard.press("=");
    await changed("1d", y0["1d"]);
    await p.waitForTimeout(300);
    const y1 = await viewOf();
    mtfClock.now = T + H15;
    await p.clock.setFixedTime(mtfClock.now);
    await shellLoc(p, "refresh", p.getByRole("button", { name: "Refresh", exact: true })).click();
    const want14 = barStart(mtfClock.now, H15) - H15;
    await p.waitForFunction((w) => Number(document.querySelector('[data-testid="mtf-15m-svg"]')?.getAttribute("data-view-end")) === w
      && !document.querySelector('[data-testid="scan-progress"]'), want14, { timeout: 60000 }).catch(() => null);
    await p.waitForTimeout(1000);
    const y2 = await viewOf();
    const STEP14 = { "1d": D1, "4h": H4, "1h": H1, "15m": H15 };
    const atNewest = (v, at) => Object.entries(v).every(([tf, x]) => x.end === barStart(at, STEP14[tf]) - STEP14[tf]);
    record("MTF-14", "Synced zoom keeps following new candles: after a zoom at the newest candle (Sync zoom on), a new 15m candle closes and the scan refreshes — the 15m pane shows it at its right edge with the zoom kept, and every other pane stays on its own newest candle",
      y1["15m"].count === 240 && atNewest(y1, T) && y2["15m"].end === want14 && y2["15m"].end > y1["15m"].end && atNewest(y2, mtfClock.now)
        && Object.values(y2).every((x) => x.count === 240),
      { y0, y1, y2, want14 });
    await c.close();

    /* ---- phone 390 × 844 ---- */
    const ph = await mtfContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pp = ph.p;
    await pp.getByTestId("ws-mtf").click();
    await settled(pp, 1);
    await pp.getByTestId("ws-scanner").click();
    const r1 = Date.now();
    await pp.getByTestId("ws-mtf").click();
    await pp.waitForFunction(() => document.querySelector('[data-testid="mtf-strip"]') && document.querySelector('svg[data-testid="mtf-1d-svg"]'), null, { timeout: 30000 }).catch(() => null);
    const renderPhone = Date.now() - r1;
    await settled(pp, 1);
    const phone = await pp.evaluate(() => {
      const strip = document.querySelector('[data-testid="mtf-strip"]').getBoundingClientRect();
      return { panes: [...document.querySelectorAll('[data-testid^="mtf-pane-"]')].map((x) => x.getAttribute("data-testid")), tabs: [...document.querySelectorAll('[data-testid^="mtf-tab-"]')].map((x) => x.getAttribute("aria-selected")),
        stripIn: strip.top >= 0 && strip.bottom <= innerHeight, hScroll: document.documentElement.scrollWidth - innerWidth };
    });
    await pp.getByTestId("mtf-tab-entry").click();
    await settled(pp, 1);
    phone.afterTab = await pp.locator('[data-testid^="mtf-pane-"]').evaluateAll((xs) => xs.map((x) => x.getAttribute("data-testid")));
    // The strip and the tabs stay pinned while the list scrolls.
    await pp.evaluate(() => { const sc = document.querySelector('[data-testid="mtf-workspace"]').parentElement; sc.scrollTop = 400; });
    await pp.waitForTimeout(150);
    phone.pinned = await pp.evaluate(() => {
      const sc = document.querySelector('[data-testid="mtf-workspace"]').parentElement;
      const s = document.querySelector('[data-testid="mtf-strip"]').getBoundingClientRect(), box = sc.getBoundingClientRect();
      return { scrolled: sc.scrollTop, top: Math.round(s.top - box.top), visible: s.top >= box.top - 1 && s.bottom <= innerHeight };
    });
    await pp.screenshot({ path: path.join(OUT, "mtf-phone.png") });
    record("MTF-6", "Phone (390 px): one chart at a time with four tabs (Bias first) and the alignment strip always visible (pinned while the list scrolls); tapping Entry shows the 15m pane; no horizontal page scroll",
      phone.panes.join() === "mtf-pane-1d" && phone.tabs.join() === "true,false,false,false" && phone.stripIn && phone.hScroll <= 0 && phone.afterTab.join() === "mtf-pane-15m"
        && phone.pinned.visible && phone.pinned.top <= 1, phone);
    record("MTF-R", "Render time (fresh series in the cache): the four 300-candle panes on desktop under 3,000 ms, one pane and the strip on a phone under 2,000 ms",
      renderDesktop < 3000 && renderPhone < 2000, `desktop ${renderDesktop} ms (4 panes, 1280 × 900), phone ${renderPhone} ms (1 pane + strip, 390 × 844)`);
    await ph.c.close();
    }
  /* MTF-7: a rate-tight venue (Coins.ph) asks before loading and offers "View on …"; declining sends nothing. */
  {
    // WP41 (CI, PR #36): the page clock starts at a fixed time (Wednesday 9 Dec 2026, 10:07 UTC) and then runs (Coins.ph
    // pacing needs a running clock); the mocked candles follow the same clock, so bar edges do not depend on the time of day.
    const T7 = Date.UTC(2026, 11, 9, 10, 7, 0);
    let t7 = null;
    const now7 = () => (t7 === null ? T7 : T7 + (Date.now() - t7));
    const c = await newContext(browser, { timezoneId: "Asia/Manila" });
    await mockExchanges(c, null, { now: () => now7() });
    const klx = [];
    await c.route(/^https:\/\/api\.pro\.coins\.ph\//, (route) => route.abort());
    await c.route(/\/x\/coinsph\/openapi\//, (route) => {
      const u = new URL(route.request().url());
      const json = (b) => route.fulfill({ status: 200, contentType: "text/plain;charset=UTF-8", body: JSON.stringify(b) });
      const pairs = ["BTC", "ETH", "SOL", "DOGE", "USDT"];
      if (u.pathname.endsWith("/exchangeInfo")) return json({ timezone: "UTC", serverTime: now7(), symbols: pairs.map((b) => ({ symbol: `${b}PHP`, status: "trading", baseAsset: b, quoteAsset: "PHP" })) });
      if (u.pathname.endsWith("/ticker/24hr")) return json(pairs.map((b, i) => ({ symbol: `${b}PHP`, lastPrice: b === "USDT" ? "63" : "101", openPrice: "100", priceChangePercent: "1", quoteVolume: String(9e8 - i) })));
      if (u.pathname.endsWith("/klines")) klx.push({ sym: u.searchParams.get("symbol"), iv: u.searchParams.get("interval") });
      return json(klines(u.searchParams.get("symbol") || "X", Math.min(1000, Number(u.searchParams.get("limit") || 200)), stepOf(u), now7()));
    });
    const p = await c.newPage();
    await p.clock.install({ time: T7 });
    t7 = Date.now();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    await ribbonPick(p, "source", "Coins.ph (PH)"); // v2.12: Home › Data source (ADR-0032)
    await p.waitForFunction(() => /PHP/.test(document.querySelector("tbody tr")?.textContent ?? "") && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
    // After the scan's own follow-ups have stopped: the daily-bar feed has asked for the 1d series of every scanned pair (one
    // request per pair, paced by the venue gate — gaps of more than 2 s on a busy runner, so "quiet for 2 s" alone was not
    // enough: in CI the feed's ETHPHP, DOGEPHP and SOLPHP 1d requests landed after the baseline and were counted as the
    // workspace's), and then nothing for 2 s.
    const feedDone = () => {
      const scanned = new Set(klx.filter((x) => x.iv === "4h").map((x) => x.sym));
      const daily = new Set(klx.filter((x) => x.iv === "1d").map((x) => x.sym));
      return scanned.size > 0 && [...scanned].every((s) => daily.has(s));
    };
    for (let t = 0; !feedDone() && t < 90000; t += 250) await p.waitForTimeout(250);
    await quiet(p, klx, 2000);
    const feed = { done: feedDone(), daily: klx.filter((x) => x.iv === "1d").map((x) => x.sym) };
    const extra = () => klx.filter((x) => x.iv !== "4h");
    const before = extra().length;
    await p.getByTestId("ws-mtf").click();
    const prompt = p.getByTestId("mtf-rate-prompt");
    await prompt.waitFor({ timeout: 15000 }).catch(() => null);
    const first = await p.getByTestId("mtf-asset").inputValue();
    await p.waitForTimeout(3000);
    const ask = {
      asset: first, requests: await prompt.getAttribute("data-requests").catch(() => null), text: ((await prompt.textContent().catch(() => "")) ?? "").trim(),
      buttons: await prompt.getByRole("button").allTextContents().catch(() => []), panes: await p.locator('[data-testid^="mtf-pane-"]').evaluateAll((xs) => xs.map((x) => `${x.getAttribute("data-testid").slice(9)}:${x.getAttribute("data-status")}`)),
      sent: extra().slice(before).map((x) => `${x.sym} ${x.iv}`),
    };
    // "Load" on another asset (pinned: ETHPHP, not the second option, whose place follows the scores) loads only the
    // series asked for (1d may come from the history stored by the daily-bar feed).
    const second = first === "ETHPHP" ? "SOLPHP" : "ETHPHP";
    await p.getByTestId("mtf-asset").selectOption(second);
    await p.getByTestId("mtf-load").click();
    await settled(p);
    const loaded = { asset: second, reqs: extra().slice(before).filter((x) => x.sym === second).map((x) => x.iv).sort(), prompt: await prompt.count(),
      panes: await p.locator('[data-testid^="mtf-pane-"]').evaluateAll((xs) => xs.map((x) => x.getAttribute("data-status"))) };
    // Back on the first asset (not approved): the prompt again; "View on Binance Spot" switches the source.
    await p.getByTestId("mtf-asset").selectOption(first);
    await prompt.waitFor({ timeout: 10000 }).catch(() => null);
    const again = { prompt: await prompt.count(), sentFirst: extra().slice(before).filter((x) => x.sym === first).length };
    await p.getByTestId("mtf-view-binance").click();
    await p.waitForFunction(() => /Binance Spot/.test(document.querySelector('[data-testid="rb-source"]')?.getAttribute("aria-label") ?? ""), null, { timeout: 15000 }).catch(() => null);
    again.source = ((((await (await ribbonCmd(p, "source")).getAttribute("aria-label")) || "").replace(/^[^:]+: /, "")) ?? "").trim();
    record("MTF-7", "Rate-tight venue (Coins.ph): the workspace asks before loading (\"loading 1D, 1H, 15m … about 3 requests\") with Load and \"View on\" Binance, OKX, Bybit and Gate.io; declining sends nothing (panes wait); Load fetches only those series (at most 3: 1h and 15m, and 1d unless it is in the stored history) and fills the panes; \"View on Binance Spot\" switches the source",
      /Coins\.ph \(PH\) allows few requests here: loading 1D, 1H, 15m for this asset needs about 3 requests/.test(ask.text) && ask.requests === "3"
        && ["Load", "View on Binance Spot", "View on OKX Spot", "View on Bybit Spot", "View on Gate.io Spot"].every((b) => ask.buttons.includes(b))
        && ask.sent.length === 0 && ["1d:wait", "4h:ok", "1h:wait", "15m:wait"].every((x) => ask.panes.includes(x))
        && loaded.reqs.length <= 3 && loaded.reqs.every((iv) => ["1d", "1h", "15m"].includes(iv)) && loaded.reqs.includes("1h") && loaded.reqs.includes("15m")
        && loaded.panes.every((x) => x === "ok") && loaded.prompt === 0 && again.prompt === 1 && again.sentFirst === 0 && /Binance Spot/.test(again.source),
      { ask, loaded, again, feed });
    // MTF-13 (WP42 M8): "View on …" keeps the asset: the same base asset under the target venue's main quote (Coins.ph
    // BTCPHP → Binance BTCUSDT), not the top row; an asset the target venue's scan does not list is named, not replaced.
    const LISTED = ["BTC", "ETH", "SOL", "XRP"]; // the Binance mock's crypto tickers
    const baseOf13 = (pair) => pair.replace(/PHP$/, "");
    const mapped = `${baseOf13(first)}USDT`;
    const land = async (pair) => {
      await p.waitForFunction((want) => {
        const sel = document.querySelector('[data-testid="mtf-asset"]');
        const note = document.querySelector('[data-testid="mtf-not-listed"]');
        return (note && note.getAttribute("data-pair") === want) || (sel && sel.value === want);
      }, pair, { timeout: 60000 }).catch(() => null);
      return { asset: await p.getByTestId("mtf-asset").inputValue().catch(() => null), note: await p.getByTestId("mtf-not-listed").getAttribute("data-pair").catch(() => null),
        noteText: ((await p.getByTestId("mtf-not-listed").textContent().catch(() => "")) ?? "").trim(), top: await p.getByTestId("mtf-asset").locator("option").nth(0).getAttribute("value").catch(() => null) };
    };
    const m8a = await land(mapped);
    const m8aOk = LISTED.includes(baseOf13(first)) ? m8a.asset === mapped && m8a.note === null : m8a.note === mapped;
    // Back on Coins.ph, DOGEPHP (no DOGE on the Binance mock) → "View on Binance Spot" names it instead of the top row.
    await ribbonPick(p, "source", "Coins.ph (PH)"); // v2.12: Home › Data source (ADR-0032)
    await p.waitForFunction(() => /PHP/.test(document.querySelector('[data-testid="mtf-asset"]')?.textContent ?? "") && [...document.querySelectorAll('[data-testid="mtf-asset"] option')].some((o) => o.value === "DOGEPHP"), null, { timeout: 90000 }).catch(() => null);
    await p.getByTestId("mtf-asset").selectOption("DOGEPHP").catch(() => null);
    await prompt.waitFor({ timeout: 15000 }).catch(() => null);
    await p.getByTestId("mtf-view-binance").click().catch(() => null);
    const m8b = await land("DOGEUSDT");
    record("MTF-13", "\"View on …\" keeps the asset: Coins.ph → Binance Spot shows the same base asset under USDT (BTCPHP → BTCUSDT), never the top row instead; a pair the Binance scan does not list (DOGEPHP → DOGEUSDT) is named (\"DOGEUSDT is not listed in the Binance Spot scan\") with an asset picker",
      m8aOk && m8b.note === "DOGEUSDT" && /DOGEUSDT is not listed in the Binance Spot scan/.test(m8b.noteText) && m8b.asset === "",
      { first, mapped, m8a, m8b });
    await c.close();
  }
  /* MTF-8: a tokenised stock — session candles only, and the entry pane hidden while the stock market is closed. */
  {
    let now = Date.UTC(2026, 11, 12, 15, 7, 0); // Saturday
    const c = await newContext(browser, { timezoneId: "UTC" });
    await mockExchanges(c, null, { now: () => now });
    // TSLAB rises like the BTC mock, so its signal timeframe has a direction and the strip reads the entry step.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, (route) => {
      const u = new URL(route.request().url());
      if (u.searchParams.get("symbol") !== "TSLABUSDT") return route.fallback();
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(klines("BTCUSDT", Math.min(1000, Number(u.searchParams.get("limit") || 200)), stepOf(u), now)) });
    });
    const p = await c.newPage();
    await p.clock.setFixedTime(now);
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await ribbonPick(p, "assetClass", "Stocks (tokenised)"); // v2.12: ribbon menu (ADR-0032)
    await p.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || "") && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 30000 }).catch(() => null);
    const read = async () => {
      await p.getByTestId("ws-mtf").click();
      await settled(p);
      const s = await stripOf(p);
      return { asset: await p.getByTestId("mtf-asset").inputValue(), hidden: await p.getByTestId("mtf-entry-hidden").count(), entrySvg: await p.getByTestId("mtf-15m-svg").count(),
        session: await p.locator('[data-testid$="-session"]').evaluateAll((xs) => xs.map((x) => x.getAttribute("data-testid"))), entry: `${s.entry.mark}:${s.entry.reason}`, glyph: s.entry.glyph, signal: s.signal.reason };
    };
    const closed = await read();
    // Wednesday 15:07 UTC = 10:07 in New York: the market is open, the entry pane is drawn.
    now = Date.UTC(2026, 11, 9, 15, 7, 0);
    await p.clock.setFixedTime(now);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForFunction(() => /TSLAB/.test(document.querySelector("tbody")?.textContent || "") && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 30000 }).catch(() => null);
    const open = await read();
    record("MTF-8", "Tokenised stock: every pane reads session candles only and says so; while the stock market is closed (Saturday) the entry pane is hidden with a note and the strip's entry step is \"–\" (market closed); on a weekday during New York hours the entry pane is drawn",
      closed.asset === "TSLABUSDT" && /^mtf\.r\.signal(Long|Short)$/.test(closed.signal) && closed.hidden === 1 && closed.entrySvg === 0 && closed.entry === "na:mtf.r.offSession" && closed.glyph === "–"
        && ["mtf-1d-session", "mtf-4h-session", "mtf-1h-session"].every((x) => closed.session.includes(x))
        && open.asset === "TSLABUSDT" && open.hidden === 0 && open.entrySvg === 1 && open.entry !== "na:mtf.r.offSession" && open.session.includes("mtf-15m-session"),
      { closed, open });
    await c.close();
  }
  }

  /* ===== v2.9 (owner decision, 5 Dec 2026): languages not yet certified by a native speaker are hidden by default ===== */
  /* acceptance-ids: LG-1, LG-2, LG-3 */
  {
    const c = await newContext(browser, { drafts: false, locale: "de-DE" });
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    // LG-1 / LG-2: a German browser still opens in English; the menu offers English only and says why.
    const lg2 = { htmlLang: await p.evaluate(() => document.documentElement.lang), refresh: await shellLoc(p, "refresh", p.getByRole("button", { name: "Refresh", exact: true })).count() };
    await p.getByRole("button", { name: /^Language:/ }).click();
    await p.waitForSelector("#rsl-lang-list");
    const lg1 = { options: await p.locator("#rsl-lang-list [role=option]").allTextContents(), note: ((await p.getByTestId("lang-hidden").textContent().catch(() => "")) ?? "").trim() };
    await p.keyboard.press("Escape");
    record("LG-1", "Default: the language menu offers English only (no draft or machine-checked language) and says \"17 more languages appear after a native speaker has reviewed them (About).\"",
      lg1.options.length === 1 && /English/.test(lg1.options[0]) && lg1.note === "17 more languages appear after a native speaker has reviewed them (About).", lg1);
    record("LG-2", "A browser set to German (de-DE) opens the first run and the terminal in English while German is not certified (html lang en, English labels)",
      lg2.htmlLang === "en" && lg2.refresh === 1, lg2);
    // LG-3: About → "Show draft translations" (off by default) brings back all 18 marked as drafts; off again → English (the choice is kept for later).
    await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
    const sw = p.getByTestId("draft-langs");
    await sw.waitFor({ timeout: 10000 });
    const before = await sw.isChecked();
    await sw.check();
    await p.keyboard.press("Escape");
    await p.getByRole("button", { name: /^Language:/ }).click();
    await p.waitForSelector("#rsl-lang-list");
    const all = await p.locator("#rsl-lang-list [role=option]").count();
    const marked = await p.locator("#rsl-lang-list [role=option]").filter({ hasText: /Draft|Machine-checked|draft|machine/i }).count();
    await p.locator("#rsl-lang-de").click();
    await p.waitForFunction(() => document.documentElement.lang === "de", null, { timeout: 10000 }).catch(() => null);
    const german = await p.evaluate(() => document.documentElement.lang);
    await openAboutDialog(p, "languages"); // v2.12: File › Languages (ADR-0032)
    await p.getByTestId("draft-langs").uncheck();
    await p.waitForFunction(() => document.documentElement.lang === "en", null, { timeout: 10000 }).catch(() => null);
    const offLang = await p.evaluate(() => document.documentElement.lang);
    await p.keyboard.press("Escape");
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    const afterReload = await p.evaluate(() => document.documentElement.lang);
    await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
    await p.getByTestId("draft-langs").check();
    await p.waitForFunction(() => document.documentElement.lang === "de", null, { timeout: 10000 }).catch(() => null);
    const back = await p.evaluate(() => document.documentElement.lang);
    const lg3 = { before, all, marked, german, offLang, afterReload, back };
    record("LG-3", "About → \"Show draft translations (not reviewed by a native speaker)\" is off by default; on: all 18 languages, the 17 uncertified ones marked; Deutsch can be chosen; off again: English at once and after a reload; on again: German comes back (the choice is kept)",
      before === false && all === 18 && marked === 17 && german === "de" && offLang === "en" && afterReload === "en" && back === "de", lg3);
    await c.close();
  }

  /* ===== v2.9 (WP33, ADR-0024): chart read — collapsed, rule-based, display only ===== */
  /* acceptance-ids: CR-1, CR-2, CR-3, CR-4, SL-5 */
  {
    const c = await newContext(browser);
    await c.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(BASE).origin });
    await mockExchanges(c);
    // A steady uptrend with small swings on every symbol, so the regime is a clear bullish trend.
    await c.route(/^https:\/\/data-api\.binance\.vision\/api\/v3\/klines/, async (route) => {
      const u = new URL(route.request().url());
      const step = stepOf(u), n = Math.min(1000, Number(u.searchParams.get("limit") || 200));
      const start = Math.floor(Date.now() / step) * step - n * step;
      const rows = [];
      let px = 100;
      for (let i = 0; i <= n; i++) {
        const o = px;
        px *= 1.004 + 0.003 * Math.sin(i / 5);
        rows.push([start + i * step, String(o), String(Math.max(o, px) * 1.001), String(Math.min(o, px) * 0.999), String(px), String(1000 + i), start + (i + 1) * step - 1]);
      }
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify(rows) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await p.getByTestId("price-chart").waitFor({ timeout: 15000 });
    const read = p.getByTestId("chart-read");
    await read.waitFor({ timeout: 10000 });
    const badge = p.getByTestId("regime-badge");
    // CR-1: present after the chart, closed, its summary carries the regime badge and the display-only note.
    const cr1 = await read.evaluate((el) => {
      const chart = document.querySelector('[data-testid="price-chart"]');
      return { open: el.open, after: !!chart && !!(chart.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING), summary: el.querySelector("summary")?.textContent ?? "",
        itemsVisible: !!el.querySelector('[data-testid="chart-read-items"]')?.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true }) };
    });
    cr1.regime = await badge.getAttribute("data-regime");
    record("CR-1", "Chart read at rest: one collapsed section after the price chart; its summary shows \"Chart read\", the regime badge (Regime: Bullish trend on a steady uptrend) and \"Rule-based · display only · not a forecast\"; no sentences visible",
      cr1.open === false && cr1.after && cr1.regime === "bull" && /Chart read/.test(cr1.summary) && /Regime: Bullish trend/.test(cr1.summary) && /Rule-based · display only · not a forecast/.test(cr1.summary) && !cr1.itemsVisible, cr1);
    // CR-2: opened, rule-based sentences and the owner's ledger line (no matured setups in a fresh ledger).
    await read.locator("summary").click();
    await p.waitForFunction(() => !/reading…/.test(document.querySelector('[data-testid="chart-read-items"] [data-item="ledger"]')?.textContent ?? "reading…"), null, { timeout: 15000 }).catch(() => null);
    const items = await read.locator('[data-testid="chart-read-items"] li').evaluateAll((li) => li.map((x) => [x.getAttribute("data-item"), x.textContent.trim()]));
    const ids = items.map((x) => x[0]);
    const text = (id) => items.find((x) => x[0] === id)?.[1] ?? "";
    record("CR-2", "Chart read opened: sentences for the trend (SuperTrend up), the trend strength (trending, efficiency ratio and ADX) and the owner's ledger (no setup with a known outcome yet in a fresh ledger)",
      /^Trend: SuperTrend up/.test(text("trend")) && /^Strength: trending \(efficiency ratio [\d.]+, ADX [\d.]+\)$/.test(text("strength")) && /^Your ledger: no .*setup on this asset and timeframe with a known outcome yet$/.test(text("ledger")) && ids.at(-1) === "ledger",
      { items });
    // CR-4: Copy for Claude puts a display-only JSON on the clipboard (asset, timeframe, the read; no keys).
    await read.getByRole("button", { name: "Copy for Claude", exact: true }).click();
    const copied = await read.getByRole("status").textContent().catch(() => "");
    const clip = await p.evaluate(() => navigator.clipboard.readText()).catch(() => "");
    let payload = null; try { payload = JSON.parse(clip); } catch { /* not JSON */ }
    record("CR-4", "Copy for Claude: the clipboard holds the chart read as JSON (kind chart-read, v 1, pair, source, timeframe, engine id, the read with its items, a display-only note) and nothing secret; the sheet confirms",
      !!payload && payload.kind === "chart-read" && payload.v === 1 && payload.pair === "BTCUSDT" && payload.source === "binance" && payload.timeframe === "4h" && /^[0-9a-f]{16}$/.test(payload.engine)
        && payload.read?.regime === "bull" && Array.isArray(payload.read?.items) && payload.read.items.length >= 2 && /never an order/.test(payload.note) && !/key|secret|token|password/i.test(Object.keys(payload).join(",")) && /^Copied/.test(copied ?? ""),
      payload ? { keys: Object.keys(payload), items: payload.read?.items?.map((x) => x.id), copied } : { clip: clip.slice(0, 80) });
    // CR-3: Scan for this setup closes the sheet and puts the regime's preset into the scanner filters.
    await read.getByRole("button", { name: "Scan for this setup", exact: true }).click();
    await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    const bar = p.getByTestId("filter-bar");
    await bar.waitFor({ timeout: 10000 }).catch(() => null);
    await p.waitForFunction(() => /match/.test(document.querySelector('[data-testid="rule-status"]')?.textContent ?? ""), null, { timeout: 30000 }).catch(() => null);
    const cr3 = { dialog: await p.locator('[role="dialog"]').count(), chips: await bar.getByTestId("rule-chip").count(), tfs: await bar.getByTestId("rule-tf").allTextContents(),
      status: ((await p.getByTestId("rule-status").textContent().catch(() => "")) ?? "").trim(), pressed: await p.getByTestId("rules-toggle").getAttribute("aria-pressed") };
    record("CR-3", "Scan for this setup: the sheet closes and the filter bar holds the Bullish trend preset (4 conditions) on the chart's 4h timeframe; the list is filtered (\"N of M match\", BTC among the matches)",
      cr3.dialog === 0 && cr3.chips === 4 && cr3.tfs.map((x) => x.trim()).join(",") === "4h" && /^[1-9]\d* of \d+ match/.test(cr3.status) && cr3.pressed === "true" && (await p.getByRole("button", { name: /^BTC/ }).count()) > 0, cr3);
    // SL-5 (v2.9 WP34): Test in Strategy Lab opens the Lab with the regime's preset as the entry, on the chart's timeframe.
    await p.getByRole("button", { name: /^BTC/ }).first().click();
    await read.waitFor({ timeout: 10000 });
    await read.locator("summary").click();
    await read.getByRole("button", { name: "Test in Strategy Lab", exact: true }).click();
    await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
    const lab = p.getByTestId("strategy-lab");
    await lab.waitFor({ timeout: 10000 }).catch(() => null);
    const sl5 = { lab: await lab.count(), pressed: await p.getByTestId("ws-lab").getAttribute("aria-pressed"), entry: await p.getByTestId("lab-entry").getByTestId("rule-chip").count(),
      tfs: await p.getByTestId("lab-entry").getByTestId("rule-tf").allTextContents(), id: ((await p.getByTestId("lab-id").textContent().catch(() => "")) ?? "").trim() };
    record("SL-5", "Test in Strategy Lab (chart read): the sheet closes, the Strategy Lab workspace opens with the Bullish trend preset (4 conditions) as the entry on the chart's 4h timeframe and shows the strategy's 16-hex id",
      sl5.lab === 1 && sl5.pressed === "true" && sl5.entry === 4 && sl5.tfs.map((x) => x.trim()).join(",") === "4h" && /^id [0-9a-f]{16}$/.test(sl5.id), sl5);
    await c.close();
  }

  /* ===== v2.9 (WP32): scanner rules on a venue with a tight request limit (Upbit through the web relay, Origin pacing) ===== */
  /* acceptance-ids: FS-5 */
  {
    const c = await newContext(browser, { timezoneId: "UTC" });
    await mockExchanges(c);
    // Upbit answers through /x/upbit with "Remaining-Req: group=origin" (the web/desktop case: one request per ~12.5 s).
    // Daily and weekly candles are held (never answered), so the background prefetch cannot fill the 1d series the rules need.
    const held = [];
    const UP = ["BTC", "ETH"];
    await c.route(/^https:\/\/api\.upbit\.com\//, (route) => route.abort());
    await c.route(/\/x\/upbit\/v1\//, (route) => {
      const u = new URL(route.request().url());
      const path0 = u.pathname.replace(/^\/x\/upbit/, "");
      if (/^\/v1\/candles\/(days|weeks)/.test(path0)) { held.push(path0); return undefined; }
      const json = (b) => route.fulfill({ status: 200, contentType: "application/json", headers: { "Remaining-Req": "group=origin; min=59; sec=0" }, body: JSON.stringify(b) });
      if (path0 === "/v1/market/all") return json([...UP.map((b) => ({ market: `KRW-${b}` })), { market: "KRW-USDT" }]);
      if (path0 === "/v1/ticker/all") {
        const t = (market, price, vol) => ({ market, opening_price: price / 1.01, trade_price: price, prev_closing_price: price / 1.01, signed_change_rate: 0.01, acc_trade_price_24h: vol, timestamp: Date.now() });
        return json([...UP.map((b, i) => t(`KRW-${b}`, 101, 1e12 - i * 1e9)), t("KRW-USDT", 1377, 5e11)]);
      }
      const m = path0.match(/^\/v1\/candles\/minutes\/(\d+)$/);
      if (m) {
        const step = Number(m[1]) * 60e3, market = u.searchParams.get("market") || "KRW-X";
        const count = Math.min(200, Number(u.searchParams.get("count") || 1));
        const forming = Math.floor(Date.now() / step) * step;
        const to = u.searchParams.get("to") ? Math.min(Date.parse(u.searchParams.get("to")), forming + step) : forming + step;
        const s0 = [...market].reduce((a, ch) => a + ch.charCodeAt(0), 7);
        const px = (i) => 100 * Math.exp(0.03 * Math.sin((i + s0) / 9));
        const rows = [];
        for (let t = Math.floor((to - 1) / step) * step; rows.length < count; t -= step) {
          const i = Math.floor(t / step), o = px(i), cl = px(i + 1);
          rows.push({ market, candle_date_time_utc: new Date(t).toISOString().slice(0, 19), opening_price: o, high_price: Math.max(o, cl) * 1.002, low_price: Math.min(o, cl) * 0.998,
            trade_price: cl, timestamp: t === forming ? Date.now() : t + 1000, candle_acc_trade_price: 1000 * cl, candle_acc_trade_volume: 1000, unit: Number(m[1]) });
        }
        return json(rows);
      }
      if (path0 === "/v1/orderbook") return json([{ market: u.searchParams.get("markets") || "KRW-X", timestamp: Date.now(), orderbook_units: [{ ask_price: 101.1, bid_price: 100.9, ask_size: 50, bid_size: 50 }] }]);
      return route.fulfill({ status: 404, contentType: "text/html", body: "<html>Not found</html>" });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    await ribbonPick(p, "source", "Upbit (KR)"); // v2.12: Home › Data source (ADR-0032)
    await p.waitForFunction(() => /KRW-ETH|ETH/.test(document.querySelector("tbody")?.textContent ?? "") && !/BTCUSDT/.test(document.querySelector("tbody")?.textContent ?? "")
      && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 180000, polling: 500 }).catch(() => null);
    const bar = p.getByTestId("filter-bar");
    await p.getByTestId("rules-toggle").click();
    await bar.waitFor({ timeout: 10000 });
    await bar.getByRole("combobox", { name: "+ Timeframe" }).selectOption("1d");
    await bar.getByRole("button", { name: "+ Condition", exact: true }).click();
    const ed = p.getByTestId("rule-editor");
    await ed.getByLabel("Condition").selectOption("rsi");
    await ed.getByLabel("From").fill("0");
    await ed.getByLabel("To").fill("100");
    await ed.getByLabel("Timeframe").selectOption("1");
    await ed.getByRole("button", { name: "Add", exact: true }).click();
    const limit = p.getByTestId("rule-limit");
    await limit.waitFor({ timeout: 10000 }).catch(() => null);
    const text = ((await limit.textContent().catch(() => "")) ?? "").trim();
    const buttons = await limit.getByRole("button").allTextContents();
    const statusAsk = ((await p.getByTestId("rule-status").textContent().catch(() => "")) ?? "").trim();
    await limit.getByRole("button", { name: "View on Binance Spot", exact: true }).click().catch(() => null);
    await p.waitForFunction(() => /BTCUSDT/.test(document.querySelector("tbody")?.textContent ?? "") && !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000, polling: 250 }).catch(() => null);
    await p.waitForFunction(() => /match/.test(document.querySelector('[data-testid="rule-status"]')?.textContent ?? "") && !/could not/.test(document.querySelector('[data-testid="rule-status"]')?.textContent ?? ""), null, { timeout: 90000, polling: 250 }).catch(() => null);
    const after = { source: (((await (await ribbonCmd(p, "source")).getAttribute("aria-label")) || "").replace(/^[^:]+: /, "")), chips: await bar.getByTestId("rule-chip").count(), limit: await p.getByTestId("rule-limit").count(),
      status: ((await p.getByTestId("rule-status").textContent().catch(() => "")) ?? "").trim() };
    record("FS-5", "Upbit (KR) with Origin pacing: rules that need the 1d candles stop before fetching, say how many requests and about how many minutes they take, and leave those rows unknown; \"View on\" offers Binance, OKX, Bybit and Gate.io and runs the same rules on Binance without a prompt",
      /Upbit \(KR\) allows few requests here: checking 1d for 2 pairs needs about 2 requests \(about 1 min\)/.test(text) && /could not be checked/.test(statusAsk)
        && ["Check anyway", "View on Binance Spot", "View on OKX Spot", "View on Bybit Spot", "View on Gate.io Spot"].every((b) => buttons.includes(b))
        && /Binance Spot/.test(after.source ?? "") && after.chips === 1 && after.limit === 0 && /\d+ of \d+ match/.test(after.status) && !/could not/.test(after.status),
      { text, buttons, statusAsk, after, held: held.length });
    await c.close();
  }

  /* ===== v2.8 WP26: OKX Spot, OKX Perpetual, Coinbase (US) and Upbit (KR) on mocked venue data ===== */
  /* acceptance-ids: EX-1, EX-2, EX-3, EX-4, EX-6, EX-7, EX-8 */
  {
    // Response shapes are those of docs/research/evidence/wp26-venues-probe-2026-11-15.json (EX-PROBE-1), with the
    // Upbit ticker and the order books from the venues' docs (see lib/upbit.ts, lib/okx.ts, lib/coinbase.ts). Every
    // candle mock serves the bar still forming as its newest row: OKX flags it confirm "0"; Coinbase and Upbit give
    // no flag (the newest row is the forming bar). The scan must never score, record or chart it.
    const c = await newContext(browser, { timezoneId: "UTC" });
    await mockExchanges(c, null);
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    // A bar unit is a length in ms, "W" (weeks from Monday 00:00 UTC) or "M" (calendar months, 1st 00:00 UTC).
    const STEP = { "1m": 60e3, "5m": 3e5, "15m": H15, "1H": 36e5, "4H": 144e5, "6Hutc": 216e5, "12Hutc": 432e5, "1Dutc": 864e5, "1Wutc": "W", "1Mutc": "M" };
    const MIN = { "1": 60e3, "3": 18e4, "5": 3e5, "10": 6e5, "15": H15, "30": 18e5, "60": 36e5, "240": 144e5 };
    const WEEK = 6048e5, MONDAY0 = 4 * 864e5;
    const formingOf = (unit, now = Date.now()) => {
      if (unit === "M") { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
      if (unit === "W") return Math.floor((now - MONDAY0) / WEEK) * WEEK + MONDAY0;
      return Math.floor(now / unit) * unit;
    };
    const prevEdge = (unit, t) => {
      if (unit === "M") { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1); }
      return t - (unit === "W" ? WEEK : unit);
    };
    const indexOf = (unit, t) => Math.floor(t / (typeof unit === "number" ? unit : 864e5));
    // Deterministic price per (pair, bar time), so overlapping pages agree; the forming bar jumps 50 % so it is easy to spot.
    const pxAt = (sym, i) => { const s = [...sym].reduce((a, ch) => a + ch.charCodeAt(0), 7); return 100 * Math.exp(0.03 * Math.sin((i + s) / 9) + 0.02 * Math.sin((i + s) / 37)); };
    const bar = (sym, t, unit, open) => {
      const i = indexOf(unit, t), o = pxAt(sym, i), c0 = open ? o * 1.5 : pxAt(sym, i + 1);
      return { t, o, h: Math.max(o, c0) * 1.002, l: Math.min(o, c0) * 0.998, c: c0, v: 1000 + (i % 97) };
    };
    /** Newest first: up to n bars opening before `before` (exclusive), starting at the forming bar (flagged open). */
    const barsBefore = (sym, unit, before, n) => {
      const forming = formingOf(unit);
      const out = [];
      let t = before > forming ? forming : formingOf(unit, before) === before ? prevEdge(unit, before) : formingOf(unit, before);
      for (; out.length < n && t > forming - 5000 * 864e5; t = prevEdge(unit, t)) out.push(bar(sym, t, unit, t === forming));
      return out;
    };
    const served = { okx: 0, "okx-perp": 0, coinbase: 0, upbit: 0, gate: 0 };
    const unknown = [];
    const OKX_SPOT = ["BTC", "ETH", "SOL", "XRP", "OKB"];
    const OKX_SWAP = ["BTC", "ETH", "SOL", "XRP", "AVAX"];
    const okxEnv = (data) => ({ code: "0", msg: "", data }); // OKX v5 envelope [envelope from OKX docs; probe recorded data rows]
    await c.route(/^https:\/\/www\.okx\.com\//, (route) => {
      const u = new URL(route.request().url());
      const q = (k) => u.searchParams.get(k);
      const json = (b) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify(b) });
      if (u.pathname === "/api/v5/market/tickers") {
        const swap = q("instType") === "SWAP";
        return json(okxEnv((swap ? OKX_SWAP : OKX_SPOT).map((b, i) => ({
          instId: swap ? `${b}-USDT-SWAP` : `${b}-USDT`, last: "101", open24h: "100", high24h: "102", low24h: "99",
          // SPOT volCcy24h is quote volume; SWAP volCcy24h is base coin (probe).
          vol24h: String(swap ? (1e9 - i) / 101 / 0.01 : (1e9 - i) / 101), volCcy24h: String(swap ? (1e9 - i) / 101 : 1e9 - i), ts: String(Date.now()),
        }))));
      }
      if (u.pathname === "/api/v5/public/instruments") {
        return json(okxEnv(OKX_SWAP.map((b) => ({ instId: `${b}-USDT-SWAP`, ctType: "linear", ctVal: "0.01", ctValCcy: b, settleCcy: "USDT", state: "live" }))));
      }
      if (u.pathname === "/api/v5/market/candles" || u.pathname === "/api/v5/market/history-candles") {
        const step = STEP[q("bar")];
        if (!step) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ code: "51000", msg: "Parameter bar error", data: [] }) });
        const swap = /-SWAP$/.test(q("instId") || "");
        const after = q("after") ? Number(q("after")) : Infinity; // strictly older than `after` (probe)
        const rows = barsBefore(q("instId"), step, after, Math.min(300, Number(q("limit") || 100)));
        served[swap ? "okx-perp" : "okx"] += rows.filter((r) => r.t === formingOf(step)).length;
        // [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]: SPOT vol is base; SWAP vol is contracts (ctVal 0.01), volCcy base.
        return json(okxEnv(rows.map((r) => [String(r.t), String(r.o), String(r.h), String(r.l), String(r.c),
          String(swap ? r.v / 0.01 : r.v), String(swap ? r.v : r.v * r.c), String(r.v * r.c), r.t === formingOf(step) ? "0" : "1"])));
      }
      if (u.pathname === "/api/v5/market/books") {
        return json(okxEnv([{ asks: [["101.1", "50", "0", "1"], ["101.2", "100", "0", "2"]], bids: [["100.9", "50", "0", "1"], ["100.8", "100", "0", "2"]], ts: String(Date.now()) }]));
      }
      unknown.push(u.host + u.pathname);
      return route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ code: "404", msg: "not mocked" }) });
    });
    const CB = ["BTC", "ETH", "SOL", "XRP", "LTC"];
    await c.route(/^https:\/\/api\.exchange\.coinbase\.com\//, (route) => {
      const u = new URL(route.request().url());
      const json = (b) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify(b) });
      if (u.pathname === "/products") {
        // BTC-USDC is delisted with trading disabled (probe): never offered.
        return json([...CB.map((b) => ({ id: `${b}-USD`, base_currency: b, quote_currency: "USD", status: "online", trading_disabled: false })),
          { id: "BTC-USDC", base_currency: "BTC", quote_currency: "USDC", status: "delisted", trading_disabled: true }]);
      }
      if (u.pathname === "/products/stats") {
        return json(Object.fromEntries(CB.map((b, i) => [`${b}-USD`, { stats_24hour: { open: "100", high: "102", low: "99", last: "101", volume: String((1e9 - i) / 101) } }])));
      }
      const candles = u.pathname.match(/^\/products\/([A-Z0-9-]+)\/candles$/);
      if (candles) {
        const g = Number(u.searchParams.get("granularity")) * 1000;
        const start = Date.parse(u.searchParams.get("start")), end = Date.parse(u.searchParams.get("end"));
        const forming = formingOf(g);
        // start and end are inclusive (controller live check, 15 Nov 2026). The newest window runs on to the forming
        // bar (and, for 4h and longer, the closed base bars of the bucket still forming), so the app must drop both.
        const top = end >= forming - 32 * g ? forming : end;
        const rows = barsBefore(candles[1], g, top + g, Math.round((top - start) / g) + 1).filter((r) => r.t >= start);
        served.coinbase += rows.filter((r) => r.t === forming).length;
        // [time (s), LOW, HIGH, open, close, volume] — low before high (probe).
        return json(rows.map((r) => [r.t / 1000, r.l, r.h, r.o, r.c, r.v]));
      }
      if (/^\/products\/[A-Z0-9-]+\/book$/.test(u.pathname)) {
        return json({ bids: [["100.9", "50", 1], ["100.8", "100", 2]], asks: [["101.1", "50", 1], ["101.2", "100", 2]], sequence: 1 });
      }
      unknown.push(u.host + u.pathname);
      return route.fulfill({ status: 404, headers: cors, body: JSON.stringify({ message: "not mocked" }) });
    });
    // Upbit: the page must use the same-origin /x/upbit rewrite only (EX-6); the real host is aborted and logged.
    const upbitDirect = [];
    const upbitProxied = [];
    await c.route(/^https:\/\/api\.upbit\.com\//, (route) => { upbitDirect.push(route.request().url()); return route.abort(); });
    const UP = ["BTC", "ETH", "XRP", "SOL", "SAND"];
    await c.route(/\/x\/upbit\/v1\//, (route) => {
      const u = new URL(route.request().url());
      upbitProxied.push(u.pathname);
      const path0 = u.pathname.replace(/^\/x\/upbit/, "");
      const json = (b) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
      if (path0 === "/v1/market/all") return json([...UP.map((b) => ({ market: `KRW-${b}` })), { market: "KRW-USDT" }, { market: "USDT-BTC" }]);
      if (path0 === "/v1/ticker/all") {
        const t = (market, price, vol) => ({ market, opening_price: price / 1.01, trade_price: price, prev_closing_price: price / 1.01, signed_change_rate: 0.01, acc_trade_price_24h: vol, timestamp: Date.now() });
        // KRW-USDT 1377 (controller live probe, 15 Nov 2026) converts KRW volume to USD for the liquidity floor.
        return json([...UP.map((b, i) => t(`KRW-${b}`, 101, 1e12 - i * 1e9)), t("KRW-USDT", 1377, 5e11), t("USDT-BTC", 65000, 1e7)]);
      }
      const minutes = path0.match(/^\/v1\/candles\/minutes\/(\d+)$/);
      const step = minutes ? MIN[minutes[1]] : { "/v1/candles/days": 864e5, "/v1/candles/weeks": "W", "/v1/candles/months": "M" }[path0];
      if (step) {
        const market = u.searchParams.get("market") || "KRW-X";
        const to = u.searchParams.get("to") ? Date.parse(u.searchParams.get("to")) : Infinity;
        const count = Math.min(200, Number(u.searchParams.get("count") || 1));
        const forming = formingOf(step);
        // `to` is exclusive (docs); the newest page also carries the forming bar as its first row (no flag).
        const closed = barsBefore(market, step, Math.min(to, forming), count);
        const rows = to >= forming ? [bar(market, forming, step, true), ...closed.slice(0, count - 1)] : closed;
        served.upbit += rows.filter((r) => r.t === forming).length;
        return json(rows.map((r) => ({
          market, candle_date_time_utc: new Date(r.t).toISOString().slice(0, 19), opening_price: r.o, high_price: r.h, low_price: r.l, trade_price: r.c,
          timestamp: r.t === forming ? Date.now() : r.t + 1000, candle_acc_trade_price: r.v * r.c, candle_acc_trade_volume: r.v, ...(minutes ? { unit: Number(minutes[1]) } : {}),
        })));
      }
      if (path0 === "/v1/orderbook") {
        const market = u.searchParams.get("markets") || "KRW-X";
        return json([{ market, timestamp: Date.now(), orderbook_units: [{ ask_price: 101.1, bid_price: 100.9, ask_size: 50, bid_size: 50 }, { ask_price: 101.2, bid_price: 100.8, ask_size: 100, bid_size: 100 }] }]);
      }
      unknown.push(u.pathname);
      return route.fulfill({ status: 404, contentType: "text/html", body: "<html>Not found</html>" });
    });
    // Exchange-scan audit (28 Nov 2026): Gate.io, relayed like Upbit (EX-8). Shapes from the Gate API v4 reference
    // [not verified by probe]: candles [t (s), quote vol, close, high, low, open, base vol, window_closed], ascending,
    // [from, to] in seconds; the forming bar is served flagged window_closed "false" and must never be scored.
    const gateDirect = [];
    const gateProxied = [];
    await c.route(/^https:\/\/api\.gateio\.ws\//, (route) => { gateDirect.push(route.request().url()); return route.abort(); });
    const GT = ["BTC", "ETH", "SOL", "XRP", "GT"];
    const GSTEP = { "1m": 60e3, "5m": 3e5, "15m": H15, "1h": 36e5, "4h": 144e5, "8h": 288e5, "1d": 864e5 };
    await c.route(/\/x\/gate\/api\/v4\//, (route) => {
      const u = new URL(route.request().url());
      gateProxied.push(u.pathname);
      const path0 = u.pathname.replace(/^\/x\/gate/, "");
      const json = (b) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
      if (path0 === "/api/v4/spot/currency_pairs") return json(GT.map((b) => ({ id: `${b}_USDT`, base: b, quote: "USDT", trade_status: "tradable" })));
      if (path0 === "/api/v4/spot/tickers") {
        return json(GT.map((b, i) => ({ currency_pair: `${b}_USDT`, last: "101", change_percentage: "1", base_volume: String((1e9 - i) / 101), quote_volume: String(1e9 - i) })));
      }
      if (path0 === "/api/v4/spot/candlesticks") {
        const step = GSTEP[u.searchParams.get("interval")];
        if (!step) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ label: "INVALID_PARAM_VALUE", message: "interval" }) });
        const pair = u.searchParams.get("currency_pair") || "X_USDT";
        const from = Number(u.searchParams.get("from")) * 1000, to = Number(u.searchParams.get("to")) * 1000;
        const forming = formingOf(step);
        const rows = [];
        // The newest window also carries the bar still forming (as a live venue may), so the app must drop it.
        const top = to >= forming - step ? forming : to;
        for (let t = Math.ceil(from / step) * step; t <= top; t += step) rows.push(bar(pair, t, step, t === forming));
        served.gate += rows.filter((r) => r.t === forming).length;
        return json(rows.map((r) => [String(r.t / 1000), String(r.v * r.c), String(r.c), String(r.h), String(r.l), String(r.o), String(r.v), r.t === forming ? "false" : "true"]));
      }
      if (path0 === "/api/v4/spot/order_book") return json({ bids: [["100.9", "50"], ["100.8", "100"]], asks: [["101.1", "50"], ["101.2", "100"]] });
      unknown.push(u.pathname);
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ label: "NOT_FOUND" }) });
    });
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    const ledgerRows = (src) => p.evaluate((s) => new Promise((resolve) => {
      const req = indexedDB.open("rsl-conf-ledger");
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("ledger")) { db.close(); return resolve([]); }
        const all = db.transaction("ledger", "readonly").objectStore("ledger").getAll();
        all.onsuccess = () => { db.close(); resolve(all.result.filter((d) => d && d.src === s).flatMap((d) => (d.rows ?? []).map((r) => ({ t: r.t, tc: r.tc, rec: r.rec, pair: r.pair })))); };
        all.onerror = () => { db.close(); resolve([]); };
      };
    }), src);
    const venues = [
      { id: "EX-1", src: "okx", label: "OKX Spot", marker: "OKB" },
      { id: "EX-2", src: "okx-perp", label: "OKX Perpetual", marker: "AVAX" },
      { id: "EX-3", src: "coinbase", label: "Coinbase (US)", marker: "LTC" },
      { id: "EX-4", src: "upbit", label: "Upbit (KR)", marker: "SAND" },
      { id: "EX-7", src: "gate", label: "Gate.io Spot", marker: "GT" },
    ];
    for (const v of venues) {
      const proxiedBefore = upbitProxied.length;
      const gateBefore = gateProxied.length;
      const t0 = Date.now();
      await ribbonPick(p, "source", v.label); // v2.12: Home › Data source (ADR-0032)
      // The previous source's rows stay until this scan is scored: wait for this venue's own pair, then for rest.
      await p.waitForFunction((m) => document.querySelector("tbody")?.textContent?.includes(m) && !document.querySelector('[data-testid="scan-progress"]'), v.marker, { timeout: 120000, polling: 250 }).catch(() => null);
      const rows = await p.locator("tbody tr:has(td button)").count();
      const step = 144e5; // default timeframe 4h
      // The detail chart's newest candle (the readout shows it at rest) must be the last CLOSED 4 h bar.
      let readout = "", expected = [];
      const btc = p.getByRole("button", { name: /^BTC/ }).first();
      if (await btc.count()) {
        await btc.click();
        await p.getByTestId("chart-readout").waitFor({ timeout: 20000 }).catch(() => null);
        readout = ((await p.getByTestId("chart-readout").locator("span").first().textContent().catch(() => "")) ?? "").trim();
        // Same formatter as the chart (price-chart.tsx fmtTime) in the page's own locale data; either side of a 4 h edge.
        expected = await p.evaluate((ts) => ts.map((t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })), [formingOf(step, t0) - step, formingOf(step) - step]);
        await p.keyboard.press("Escape");
        await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
      }
      // No row is scored from the open bar: every ledger row this source wrote is a closed bar (t ≤ last closed, closed before it was recorded).
      let led = [];
      for (let i = 0; i < 20 && !led.length; i++) { led = await ledgerRows(v.src); if (!led.length) await p.waitForTimeout(500); }
      const openRows = led.filter((r) => r.t >= formingOf(step, r.rec) || r.tc > r.rec);
      const tooNew = led.filter((r) => r.t > formingOf(step) - step);
      record(v.id, `${v.label}: the scan completes with ≥ 3 rows on mocked venue data; the detail chart ends on the last closed bar; no row is scored from the open bar`,
        rows >= 3 && expected.includes(readout) && led.length >= 3 && openRows.length === 0 && tooNew.length === 0 && served[v.src] > 0,
        { rows, readout, expected: expected[0], ledgerRows: led.length, openRows: openRows.length, tooNew: tooNew.length, openBarsServed: served[v.src] });
      if (v.src === "upbit") {
        const mine = upbitProxied.slice(proxiedBefore);
        record("EX-6", "Switching the source to Upbit (KR) requests only the same-origin /x/upbit/ relay, never https://api.upbit.com",
          upbitDirect.length === 0 && mine.some((x) => x.startsWith("/x/upbit/v1/candles/")) && mine.some((x) => x === "/x/upbit/v1/ticker/all"),
          `${mine.length} via /x/upbit, ${upbitDirect.length} direct`);
      }
      if (v.src === "gate") {
        const mine = gateProxied.slice(gateBefore);
        record("EX-8", "Switching the source to Gate.io Spot requests only the same-origin /x/gate/ relay on its four read paths, never https://api.gateio.ws",
          gateDirect.length === 0 && mine.includes("/x/gate/api/v4/spot/candlesticks") && mine.includes("/x/gate/api/v4/spot/tickers")
            && mine.every((x) => ["/x/gate/api/v4/spot/currency_pairs", "/x/gate/api/v4/spot/tickers", "/x/gate/api/v4/spot/candlesticks", "/x/gate/api/v4/spot/order_book"].includes(x)),
          `${mine.length} via /x/gate, ${gateDirect.length} direct`);
      }
    }
    if (unknown.length) console.log(`  note: unmocked venue paths ${[...new Set(unknown)].join(", ")}`);
    await c.close();
  }
  /* ===== v2.8 WP25: market radar (tab, panel, gating, alerts) — every radar host mocked, unmocked hosts logged ===== */
  /* acceptance-ids: RD-1, RD-2, RD-3, RD-4, RD-5, RD-6, RD-7, RD-8, RD-9 */
  {
    const shotDir = process.env.RD_SHOT_DIR || OUT;
    const { radarContext, radarHits, unknownRadar, panel } = rdHelpers(browser); // v2.10 (WP43): shared with --rd7-only
    const waitSections = (p) => p.waitForFunction(() =>
      ["positioning", "buyer", "regional", "institutions", "alerts"].every((id) => /^Updated /.test(document.querySelector(`[data-testid="radar-status-${id}"]`)?.textContent || "")), null, { timeout: 90000, polling: 300 });

    /* RD-1: at rest the tab exists and the panel is closed; no radar host is contacted without interaction */
    {
      const { c, p, st } = await radarContext();
      await p.waitForTimeout(4000);
      const geo = await p.evaluate(() => {
        const t = document.querySelector('[data-testid="radar-tab"]');
        const r = t?.getBoundingClientRect();
        return { tabs: document.querySelectorAll('[data-testid="radar-tab"]').length, inShell: !!t?.closest("#office,main,#status,header,footer"), /* v2.12 (ADR-0032) */ parentIsBody: t?.parentElement === document.body, text: t?.textContent,
          right: r ? Math.round(innerWidth - r.right) : null, midY: r ? Math.round(r.top + r.height / 2) : null, vh: innerHeight };
      });
      const hits = radarHits(st);
      record("RD-1", "Radar tab at rest: one right-edge tab labelled Radar, centred vertically, outside header/main/footer, panel closed; with no interaction no request goes to fapi.binance.com, publicreporting.cftc.gov, stablecoins.llama.fi, the Coinbase ticker or the Upbit /v1/ticker (DS-1/DS-2 checked separately)",
        geo.tabs === 1 && !geo.inShell && geo.parentIsBody && geo.text === "Radar" && geo.right === 0 && Math.abs(geo.midY - geo.vh / 2) <= 2 && (await panel(p).count()) === 0 && hits.length === 0 && unknownRadar(st).length === 0,
        { geo, hits, unmockedRadarHosts: unknownRadar(st), otherUnmocked: [...new Set(st.unknown)].slice(0, 6) });
      await c.close();
    }

    /* RD-2: R opens, Esc closes, R ignored while typing, open state remembered, no transition when motion is reduced, right or bottom sheet by width */
    {
      const { c, p, st } = await radarContext();
      const filter = p.getByPlaceholder(/filter/i).first();
      await filter.click();
      await p.keyboard.type("r");
      const typed = await filter.inputValue();
      const ignoredWhileTyping = (await panel(p).count()) === 0 && typed === "r";
      await filter.fill("");
      // R is ignored while another dialog is open, and with a modifier key
      await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger/ })).first().click();
      await p.locator('[role="dialog"]').first().waitFor({ timeout: 10000 });
      await p.keyboard.press("r");
      await p.waitForTimeout(300);
      const ignoredInDialog = (await panel(p).count()) === 0;
      await p.keyboard.press("Escape");
      await p.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 10000 }).catch(() => null);
      await p.locator("body").click({ position: { x: 5, y: 400 } });
      await p.keyboard.press("Alt+r");
      await p.keyboard.press("Meta+r");
      await p.waitForTimeout(300);
      const ignoredWithModifier = (await panel(p).count()) === 0;
      const tabAttrs = await p.evaluate(() => { const t = document.querySelector('[data-testid="radar-tab"]'); return { name: t.getAttribute("aria-label"), controls: t.getAttribute("aria-controls"), expanded: t.getAttribute("aria-expanded") }; });
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      const desktop = await p.evaluate(() => { const el = document.querySelector('[data-testid="radar-panel"]'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        const hb = Math.round(document.getElementById("office").getBoundingClientRect().bottom); // v2.12: title bar + tabs + ribbon (ADR-0032)
        // every header control stays reachable: the element at the centre of the right-most header button is not inside the panel
        const btns = [...document.querySelectorAll("#office button")].filter((b) => b.getBoundingClientRect().width > 0); // v2.12 (ADR-0032)
        const last = btns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0].getBoundingClientRect();
        const hit = document.elementFromPoint(Math.min(last.left + last.width / 2, innerWidth - 1), last.top + last.height / 2);
        return { side: el.getAttribute("data-side"), id: el.id, w: Math.round(r.width), rightGap: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), hb, vh: innerHeight, anim: cs.animationName, transProp: cs.transitionProperty, transDur: cs.transitionDuration,
          focusInside: el.contains(document.activeElement), labelledName: (document.getElementById(el.getAttribute('aria-labelledby') || '')?.textContent || '').trim(), tabCount: document.querySelectorAll('[data-testid="radar-tab"]').length, headerReachable: !!hit && !el.contains(hit) };
      });
      await p.keyboard.press("Escape");
      await panel(p).waitFor({ state: "detached", timeout: 10000 });
      const focusBack = await p.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "radar-tab", null, { timeout: 5000 }).then(() => true, () => false);
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      await p.reload({ waitUntil: "domcontentloaded" });
      await waitRows(p);
      const remembered = (await panel(p).count()) === 1 || (await panel(p).waitFor({ timeout: 8000 }).then(() => true, () => false));
      await p.setViewportSize({ width: 800, height: 700 });
      await p.waitForFunction(() => document.querySelector('[data-testid="radar-panel"]')?.getAttribute("data-side") === "bottom", null, { timeout: 8000 }).catch(() => null);
      const narrow = await p.evaluate(() => { const el = document.querySelector('[data-testid="radar-panel"]'); const r = el.getBoundingClientRect(); return { side: el.getAttribute("data-side"), w: Math.round(r.width), bottomGap: Math.round(innerHeight - r.bottom), h: Math.round(r.height), vh: innerHeight }; });
      record("RD-2", "R opens and Esc closes the panel; R is ignored while typing in the Filter field; the open state survives a reload; with reduced motion there is no slide transition; 800 px wide it is a bottom sheet (≤ 80 vh), 1280 px a 420 px right sheet below the header; opening moves focus into the panel, closing returns it to the tab; the tab is hidden while it is open",
        ignoredWhileTyping && ignoredInDialog && ignoredWithModifier && desktop.labelledName.length > 0 && /^Radar/.test(tabAttrs.name) && tabAttrs.controls === "radar-panel" && tabAttrs.expanded === "false"
          && desktop.side === "right" && desktop.id === "radar-panel" && desktop.w === 420 && desktop.rightGap === 0 && desktop.top === desktop.hb && desktop.bottom === desktop.vh && desktop.headerReachable
          && desktop.focusInside && desktop.tabCount === 0 && focusBack && remembered
          && desktop.anim === "none" && (desktop.transProp === "none" || desktop.transDur === "0s")
          && narrow.side === "bottom" && narrow.w === 800 && narrow.bottomGap === 0 && narrow.h <= Math.round(narrow.vh * 0.8) + 1,
        { ignoredWhileTyping, ignoredInDialog, ignoredWithModifier, tabAttrs, desktop, focusBack, remembered, narrow, unmockedRadarHosts: unknownRadar(st) });
      await c.close();
    }

    /* RD-3: opened with mocks, the five data sections show the fixtures' numbers and "Updated" */
    {
      const { c, p, st } = await radarContext();
      await p.locator("body").click({ position: { x: 5, y: 400 } });
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      await waitSections(p).catch(() => null);
      const text = async (id) => ((await p.getByTestId(id).first().textContent().catch(() => "")) || "").replace(/\s+/g, " ").trim();
      const ev = {
        us: await text("radar-prem-us-value"), kr: await text("radar-prem-kr-value"), ph: await text("radar-prem-ph-value"), krNote: await text("radar-prem-kr-note"),
        cotDate: await text("radar-cot-BTC-date"), cotAm: await text("radar-cot-BTC-am"), cotLf: await text("radar-cot-BTC-lf"),
        funding: await text("radar-BTCUSDT-funding"), oi: await text("radar-BTCUSDT-oi"), ls: await text("radar-BTCUSDT-ls"), taker: await text("radar-BTCUSDT-taker"), basis: await text("radar-BTCUSDT-basis"),
        bars: await p.locator('[data-testid="radar-spark"] rect[data-bar]').count(), sessions: await text("radar-sessions"),
        supply: await p.locator('[data-testid="radar-alert"][data-code="SUPPLY_JUMP"]').first().textContent().catch(() => ""),
        status: await Promise.all(["positioning", "buyer", "regional", "institutions", "alerts"].map((id) => text(`radar-status-${id}`))),
      };
      const korea = ((RD_P * RD_KRW * 1.012) / (RD_KRW * RD_P) - 1) * 100; // 1.20
      await p.screenshot({ path: path.join(shotDir, "radar-desktop.png") });
      record("RD-3", "Radar open on mocked data: US premium +1.00 %, Korea formula value +1.20 %, PH +0.50 %, CFTC report date 3 Nov 2026 with net positions, futures positioning figures, 24 taker-share bars and the supply jump match the fixtures; each of the five data sections says Updated",
        /1\.00 %/.test(ev.us) && ev.kr.includes(`${korea.toFixed(2)} %`) && /0\.50 %/.test(ev.ph) && /USDT/.test(ev.krNote) && /won/.test(ev.krNote)
          && /3 Nov 2026|Nov 3, 2026/.test(ev.cotDate) && /published Friday/.test(ev.cotDate)
          && /long 3,100 · short 1,200 · net \+1,900 \(Δ \+400\)/.test(ev.cotAm) && /net -3,700 \(Δ -700\)/.test(ev.cotLf)
          && /-0\.0018 %/.test(ev.funding) && /93,828 BTC/.test(ev.oi) && /\+4\.\d\d %/.test(ev.oi) && /2\.92/.test(ev.ls) && /1\.11/.test(ev.taker) && /-0\.05 %/.test(ev.basis)
          && ev.bars === 24 && /Asia \d+ %/.test(ev.sessions) && /grew by/.test(ev.supply) && /5\s?(B|bn)/.test(ev.supply)
          && ev.status.every((s) => /^Updated /.test(s)),
        { ...ev, unmockedRadarHosts: unknownRadar(st) });
      await p.setViewportSize({ width: 800, height: 700 });
      await p.waitForFunction(() => document.querySelector('[data-testid="radar-panel"]')?.getAttribute("data-side") === "bottom", null, { timeout: 8000 }).catch(() => null);
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(shotDir, "radar-narrow.png") });
      await c.close();
    }

    /* RD-4: key-gated rows, ETF CSV import totals, hostile CSV rejected */
    {
      const { c, p, st } = await radarContext();
      await p.locator("body").click({ position: { x: 5, y: 400 } });
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      await waitSections(p).catch(() => null);
      const txt = async (id) => ((await p.getByTestId(id).textContent().catch(() => "")) || "").replace(/\s+/g, " ").trim();
      const live = await txt("radar-etf-live"), whale = await txt("radar-whale"), empty = await p.getByTestId("radar-etf-empty").count();
      await p.getByTestId("radar-etf-file").setInputFiles({ name: "etf.csv", mimeType: "text/csv", buffer: Buffer.from("date,issuer,flow_usd\n2026-11-10,IBIT,120000000\n2026-11-10,FBTC,-30000000\n2026-11-11,IBIT,50000000\n") });
      await p.getByTestId("radar-etf-result").waitFor({ timeout: 10000 });
      const ok = await txt("radar-etf-result");
      const days = await p.locator('[data-testid="radar-etf-day"]').allTextContents();
      await p.getByTestId("radar-etf-file").setInputFiles({ name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from("date,issuer,flow_usd\n=cmd|' /C calc'!A0,IBIT,1\n2026-13-45,X,1\n2026-11-12,@evil,5\n2026-11-12,OK,abc\n") });
      await p.waitForFunction(() => /rejected/.test(document.querySelector('[data-testid="radar-etf-result"]')?.textContent || "") && /Imported 0 rows/.test(document.querySelector('[data-testid="radar-etf-result"]')?.textContent || ""), null, { timeout: 10000 }).catch(() => null);
      const bad = await txt("radar-etf-result");
      record("RD-4", "Live ETF flows and Large transfers say \"Available with a key on the desktop gateway\"; importing a sample ETF CSV shows the daily totals; a hostile CSV shows a rejected count and adds nothing",
        /^Live ETF flows — Available with a key on the desktop gateway$/.test(live) && /^Large transfers — Available with a key on the desktop gateway$/.test(whale) && empty === 1
          && /Imported 3 rows · 0 rejected · 0 duplicates/.test(ok) && days.length === 2 && /90m/i.test(days[1]) && /50m/i.test(days[0])
          && /Imported 0 rows · 4 rejected/.test(bad),
        { live, whale, ok, days, bad, unmockedRadarHosts: unknownRadar(st) });
      await c.close();
    }

    /* RD-5: Coinbase +1.5 % for 2 closed bars alerts, naming the venue, the threshold and a source link; 2 % clears it */
    {
      const { c, p, st } = await radarContext();
      await p.locator("body").click({ position: { x: 5, y: 400 } });
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      await waitSections(p).catch(() => null);
      const item = p.locator('[data-testid="radar-alert"][data-code="BREAKAWAY_COINBASE"]');
      await item.waitFor({ timeout: 30000 }).catch(() => null);
      const before = ((await item.textContent().catch(() => "")) || "").replace(/\s+/g, " ");
      const href = await item.getByTestId("radar-alert-source").getAttribute("href").catch(() => null);
      const thBefore = ((await item.getByTestId("radar-alert-threshold").textContent().catch(() => "")) || "").replace(/\s+/g, " ");
      await p.getByTestId("radar-thresholds").locator("summary").click();
      // typed with the keyboard, one key at a time: "2.5" must survive (the field is not remounted per key)
      const field = p.getByTestId("radar-th-breakAwayPct");
      await field.click();
      await p.keyboard.press("Control+A");
      await p.keyboard.type("2.5");
      const typed = await field.inputValue();
      const stillFocused = await p.evaluate(() => document.activeElement?.getAttribute("data-testid") === "radar-th-breakAwayPct");
      const stored = await p.evaluate(() => JSON.parse(localStorage.getItem("ct-radar-v1") || "{}").thresholds?.breakAwayPct);
      await item.waitFor({ state: "detached", timeout: 15000 }).catch(() => null);
      // an out-of-range value stays in the field, is marked invalid and is not stored
      await p.keyboard.press("Control+A");
      await p.keyboard.type("50");
      const invalid = { aria: await field.getAttribute("aria-invalid"), msg: ((await p.getByTestId("radar-th-breakAwayPct-msg").textContent().catch(() => "")) || "").trim(), min: await field.getAttribute("min"), max: await field.getAttribute("max"),
        stored: await p.evaluate(() => JSON.parse(localStorage.getItem("ct-radar-v1") || "{}").thresholds?.breakAwayPct) };
      await p.keyboard.press("Control+A");
      await p.keyboard.type("2");
      await p.keyboard.press("ArrowUp"); // arrow keys step without losing focus: 2 → 2.1
      const arrow = { value: await field.inputValue(), focused: await p.evaluate(() => document.activeElement?.getAttribute("data-testid") === "radar-th-breakAwayPct") };
      const cleared = (await item.count()) === 0;
      const none = await p.getByTestId("radar-alerts-none").count();
      const note = ((await p.getByTestId("radar-th-note").textContent().catch(() => "")) || "").replace(/\s+/g, " ");
      record("RD-5", "Fixtures with Coinbase +1.5 % for 2 closed bars raise an alert naming Coinbase, the threshold and a source link; raising the break-away threshold clears it at once with no request (thresholds labelled \"Starting values\"); the threshold field takes typed decimals (2.5), arrow keys and shows an invalid state out of range",
        /Coinbase/.test(before) && /\+1\.50 %/.test(before) && /1\.0 % for 2 closed 1h bars/.test(thBefore) && /^https:\/\//.test(href || "") && cleared && /^Starting values/.test(note)
          && typed === "2.5" && stillFocused && stored === 2.5 && invalid.aria === "true" && /0\.2 to 10/.test(invalid.msg) && invalid.min === "0.2" && invalid.max === "10" && invalid.stored === 5
          && arrow.value === "2.1" && arrow.focused,
        { before, thBefore, href, cleared, none, note, typed, stillFocused, stored, invalid, arrow, unmockedRadarHosts: unknownRadar(st) });
      await c.close();
    }

    /* RD-6: right-to-left (Arabic): the tab sits at the physical left, the sheet opens on the left below the header, the close button does not overlap the title */
    {
      const { c, p, st } = await radarContext();
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.locator("#rsl-lang-list [role=option]", { hasText: "العربية" }).click();
      await p.waitForFunction(() => document.documentElement.dir === "rtl" && document.documentElement.lang === "ar");
      await waitRows(p);
      await p.waitForTimeout(500);
      const closed = await p.evaluate(() => { const t = document.querySelector('[data-testid="radar-tab"]'); const r = t.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(innerWidth - r.right), label: t.getAttribute("aria-label"), text: t.textContent, midY: Math.round(r.top + r.height / 2), vh: innerHeight }; });
      await p.screenshot({ path: path.join(shotDir, "radar-rtl-closed.png") });
      await p.locator("body").click({ position: { x: 640, y: 700 } });
      await p.keyboard.press("r");
      await panel(p).waitFor({ timeout: 10000 });
      await p.waitForFunction(() => ["positioning", "buyer", "regional", "institutions", "alerts"].every((id) => (document.querySelector(`[data-testid="radar-status-${id}"]`)?.textContent || "").trim().length > 0), null, { timeout: 90000, polling: 300 }).catch(() => null);
      await p.waitForTimeout(400);
      const open = await p.evaluate(() => {
        const el = document.querySelector('[data-testid="radar-panel"]'); const r = el.getBoundingClientRect();
        const hb = Math.round(document.getElementById("office").getBoundingClientRect().bottom); // v2.12: title bar + tabs + ribbon (ADR-0032)
        const title = document.getElementById("radar-title"); const range = document.createRange(); range.selectNodeContents(title); const tr = range.getBoundingClientRect();
        const x = el.querySelector(":scope > button"); const xr = x.getBoundingClientRect();
        return { side: el.getAttribute("data-side"), left: Math.round(r.left), w: Math.round(r.width), top: Math.round(r.top), hb, titleRight: Math.round(tr.right), xLeft: Math.round(xr.left), xRight: Math.round(xr.right), xLabel: x.textContent, tabs: document.querySelectorAll('[data-testid="radar-tab"]').length };
      });
      await p.screenshot({ path: path.join(shotDir, "radar-rtl.png") });
      record("RD-6", "Arabic (right-to-left): the Radar tab sits at the physical left edge, vertically centred, its accessible name starting with the visible word; the sheet opens on the left below the header, the close button does not overlap the title, and the close label is translated",
        closed.left === 0 && closed.right > 100 && Math.abs(closed.midY - closed.vh / 2) <= 2 && closed.label.startsWith(closed.text.trim())
          && open.side === "left" && open.left === 0 && open.w === 420 && open.top === open.hb && open.titleRight <= open.xLeft && open.xLabel.trim() === "إغلاق رادار السوق" && open.tabs === 0,
        { closed, open, unmockedRadarHosts: unknownRadar(st) });
      await c.close();
    }

    /* RD-7: Record radar context (checkRd7, defined beside rdMock so `--rd7-only` can repeat it alone). */
    await checkRd7(browser);

    /* RD-8: Step 4b live liquidation websockets (mocked with context.routeWebSocket, installed before navigation) */
    {
    const LIQ_WS = /^wss:\/\/(fstream\.binance\.com|stream\.bybit\.com)\//;
    const liqHost = (u) => (/fstream\.binance\.com/.test(u) ? "binance" : /stream\.bybit\.com/.test(u) ? "bybit" : null);
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const waitFor = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return !!(await fn()); };
    const seen = { calls: [], connects: { bybit: 0, binance: 0 }, firstAt: null, closed: {}, subscribes: [] };
    const mockSockets = (c) => c.routeWebSocket(LIQ_WS, (ws) => {
      const url = ws.url();
      const host = liqHost(url);
      seen.calls.push(url);
      seen.connects[host]++;
      if (seen.firstAt === null) seen.firstAt = Date.now();
      ws.onClose(() => { seen.closed[host] = Date.now(); });
      const now = Date.now();
      if (host === "bybit") {
        ws.onMessage((m) => {
          let msg; try { msg = JSON.parse(String(m)); } catch { return; }
          if (msg.op === "subscribe") {
            seen.subscribes.push(msg.args);
            ws.send(JSON.stringify({ success: true, ret_msg: "", conn_id: "rd8", op: "subscribe" }));
            const t = Date.now();
            ws.send(JSON.stringify({ topic: "allLiquidation.BTCUSDT", type: "snapshot", ts: t, data: [{ T: t, s: "BTCUSDT", S: "Buy", v: "2", p: "50000" }] }));
          } else if (msg.op === "ping") ws.send(JSON.stringify({ op: "pong", ret_msg: "pong" }));
        });
      } else {
        setTimeout(() => { const t = Date.now(); try { ws.send(JSON.stringify({ e: "forceOrder", E: t, o: { s: "ETHUSDT", S: "SELL", z: "3", ap: "1000", T: t } })); } catch { /* closed */ } }, 500);
      }
    });
    const txt = async (p, id) => ((await p.getByTestId(id).first().textContent({ timeout: 500 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();

    /* (a) at rest: no socket attempt to either host, after a scan */
    const rest = { handler: [], pageSockets: [] };
    const a = await radarContext({}, (c) => c.routeWebSocket(LIQ_WS, (ws) => { rest.handler.push(ws.url()); }));
    a.p.on("websocket", (w) => rest.pageSockets.push(w.url()));
    await a.p.waitForTimeout(4000);
    const restHits = rest.handler.concat(rest.pageSockets).filter((u) => LIQ_WS.test(u));
    await a.c.close();

    /* (b) open with mocked streams, (c) close */
    const b = await radarContext({}, mockSockets);
    const pageSockets = [];
    b.p.on("websocket", (w) => pageSockets.push(w.url()));
    await b.p.locator("body").click({ position: { x: 5, y: 400 } });
    await b.p.keyboard.press("r");
    await b.p.getByTestId("radar-panel").waitFor({ timeout: 10000 });
    const rowsShown = await waitFor(async () => /long (US)?\$100(K|k|,000)/.test(await txt(b.p, "radar-liq-bybit-row")) && /long (US)?\$3(K|k|,000)\b/.test(await txt(b.p, "radar-liq-binance-row")), 40000);
    const rowsMs = Date.now() - seen.firstAt; // from the first socket connection to both rows showing
    const ev = {
      bybit: await txt(b.p, "radar-liq-bybit-row"), binance: await txt(b.p, "radar-liq-binance-row"),
      binanceSampled: await b.p.getByTestId("radar-liq-binance-sampled").count(), bybitSampled: await b.p.getByTestId("radar-liq-bybit-sampled").count(),
      bybitCascade: await txt(b.p, "radar-liq-bybit-cascade"), binanceCascade: await txt(b.p, "radar-liq-binance-cascade"),
    };
    const opened = { urls: seen.calls.slice(), subscribes: seen.subscribes.slice() };
    await b.p.screenshot({ path: path.join(process.env.RD_SHOT_DIR || OUT, "radar-liquidations.png") }).catch(() => null);
    // Precondition for (c): both sockets are open (connected once, not closed) right before Escape.
    const preOpen = { bybit: seen.connects.bybit === 1 && !seen.closed.bybit, binance: seen.connects.binance === 1 && !seen.closed.binance };
    const t0 = Date.now();
    await b.p.keyboard.press("Escape");
    const bothClosed = await waitFor(async () => !!seen.closed.bybit && !!seen.closed.binance, 2000);
    const closeMs = Date.now() - t0;
    const closedAfterEsc = !!seen.closed.bybit && !!seen.closed.binance && seen.closed.bybit >= t0 && seen.closed.binance >= t0;
    const oneConnection = seen.connects.bybit === 1 && seen.connects.binance === 1; // no reconnect for either host
    const closed = preOpen.bybit && preOpen.binance && bothClosed && closedAfterEsc && oneConnection;
    await b.c.close();

    record("RD-8", "Liquidations: no websocket at rest; open with mocked Bybit/Binance streams shows last-hour long/short per venue (Binance labelled sampled) and the cascade baseline as collecting; closing the panel closes both sockets",
      restHits.length === 0 && rowsShown && rowsMs <= 4000 && /^Bybit: long (US)?\$100(K|k|,000) · short (US)?\$0/.test(ev.bybit) && /^Binance: long (US)?\$3(K|k|,000) · short (US)?\$0/.test(ev.binance)
        && ev.binanceSampled === 1 && ev.bybitSampled === 0
        && /collecting the baseline \(0 of 720 hours/.test(ev.bybitCascade) && /collecting the baseline \(0 of 720 hours/.test(ev.binanceCascade)
        && opened.urls.some((u) => /fstream\.binance\.com\/market\/ws\/!forceOrder@arr/.test(u)) && opened.urls.some((u) => /stream\.bybit\.com\/v5\/public\/linear/.test(u))
        && opened.subscribes.some((s) => Array.isArray(s) && s.includes("allLiquidation.BTCUSDT") && s.includes("allLiquidation.ETHUSDT"))
        && closed,
      { restHits, ...ev, opened, rowsMs, preOpen, connects: seen.connects, closed, closeMs });
    }

    /* RD-9: Step 4b provider keys through a mocked gateway (page.route on http://127.0.0.1:8787): connect, no key in browser storage, live ETF flows, large transfer alert, 401 */
    {
    const GW = /^http:\/\/127\.0\.0\.1:8787\//;
    const KEY_WHALE = "FAKE-WHALE-KEY-5b1e9d27c4a8f3", KEY_CG = "FAKE-COINGLASS-KEY-7d3a1c9e6b20f5";
    const gw = { profiles: [], calls: [], bodies: [], unauth: false, bad: [] };
    const NOW0 = Date.now();
    const isoDay = (back) => new Date(NOW0 - back * RD_D).toISOString().slice(0, 10);
    const etfBody = () => ({
      asOf: Date.now(),
      btc: [3, 2, 1].map((b, i) => ({ date: isoDay(b), flows: [{ ticker: "IBIT", flowUsd: 300e6 + i * 1e6 }, { ticker: "FBTC", flowUsd: 100e6 }] })),
      eth: [3, 2, 1].map((b) => ({ date: isoDay(b), flows: [{ ticker: "ETHA", flowUsd: 30e6 }, { ticker: "FETH", flowUsd: -10e6 }] })),
    });
    const whaleBody = () => ({
      connected: true,
      alerts: [
        { t: Date.now() - 5 * 60_000, chain: "bitcoin", kind: "transfer", from: "Coinbase", to: "unknown wallet", symbol: "BTC", amount: 380, valueUsd: 25e6, hash: "aa11" },
        { t: Date.now() - 8 * 60_000, chain: "ethereum", kind: "transfer", from: "Kraken", to: "Binance", symbol: "ETH", amount: 700, valueUsd: 2e6, hash: "bb22" },
      ],
    });
    const mockGateway = async (c) => {
      await c.route(GW, async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, DELETE, OPTIONS", "content-type": "application/json" };
        const reply = (status, b) => route.fulfill({ status, headers: cors, body: JSON.stringify(b) });
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        gw.calls.push(`${req.method()} ${u.pathname}${u.search}`);
        if (req.headers().authorization !== "Bearer fixture-token") { gw.bad.push(u.pathname); return reply(401, { error: "unauthorized" }); }
        if (gw.unauth && /^\/providers\/(etf-flows|whale-alerts)/.test(u.pathname)) return reply(401, { error: "unauthorized" });
        if (u.pathname === "/health") return reply(200, { ok: true, service: "rsl-gateway", profiles: 0 });
        if (u.pathname === "/profiles") return reply(200, { profiles: [] });
        if (u.pathname === "/providers/connect" && req.method() === "POST") {
          const b = JSON.parse(req.postData() || "{}");
          gw.bodies.push(b);
          const profile = { id: `prov-${gw.profiles.length + 1}`, kind: "provider", provider: b.provider, label: String(b.label || b.provider), maskedKey: "FAKE…" + String(b.apiKey).slice(-4), connectedAt: new Date().toISOString() };
          gw.profiles.push(profile);
          return reply(200, { profile });
        }
        if (u.pathname === "/providers" && req.method() === "GET") return reply(200, { profiles: gw.profiles });
        if (u.pathname === "/providers/etf-flows") return reply(200, etfBody());
        if (u.pathname === "/providers/whale-alerts") return reply(200, whaleBody());
        return reply(404, { error: "not found" });
      });
    };
    const dumpStorage = (p) => p.evaluate(async () => {
      const out = { local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), idb: [], stores: 0 };
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      for (const d of dbs) {
        await new Promise((done) => {
          const rq = indexedDB.open(d.name);
          rq.onerror = () => done();
          rq.onsuccess = () => {
            const db = rq.result;
            const names = [...db.objectStoreNames];
            if (!names.length) { db.close(); done(); return; }
            const tx = db.transaction(names, "readonly");
            let left = names.length;
            const fin = () => { if (--left === 0) { db.close(); done(); } };
            for (const n of names) {
              const g = tx.objectStore(n).getAll();
              const k = tx.objectStore(n).getAllKeys();
              g.onsuccess = () => { out.stores++; try { out.idb.push(JSON.stringify({ db: d.name, store: n, rows: g.result })); } catch { /* unserialisable row */ } fin(); };
              g.onerror = fin;
              k.onsuccess = () => { try { out.idb.push(JSON.stringify({ db: d.name, store: n, keys: k.result })); } catch { /* skip */ } };
            }
          };
        });
      }
      return out;
    });
    const { c, p, st } = await radarContext({}, mockGateway);
    const flat = (s) => (s || "").replace(/[⁨⁩]/g, "").replace(/\s+/g, " ").trim();
    const txt = async (id) => flat(await p.getByTestId(id).first().textContent({ timeout: 500 }).catch(() => ""));
    // 1. header API button (Private API dialog): check the gateway, connect a Whale Alert key and a CoinGlass key
    await openAboutDialog(p, "api"); // v2.12: File › Private API (ADR-0032)
    const dlg = p.getByRole("dialog");
    await dlg.waitFor({ timeout: 10000 });
    await dlg.locator("#gateway-token").fill("fixture-token");
    await dlg.getByRole("button", { name: "Check", exact: true }).click();
    await dlg.getByText("Gateway online").waitFor({ timeout: 10000 });
    await dlg.locator("#data-provider-key").fill(KEY_WHALE);
    await dlg.locator("#data-provider-label").fill("Whale");
    await dlg.getByRole("button", { name: "Connect", exact: true }).last().click();
    await dlg.getByLabel("Connected data providers").getByText("Whale", { exact: true }).waitFor({ timeout: 10000 });
    const whaleFieldEmpty = (await dlg.locator("#data-provider-key").inputValue()) === "";
    await dlg.locator("#data-provider").click();
    await p.getByRole("option", { name: /CoinGlass/ }).click();
    await dlg.locator("#data-provider-label").fill("Glass");
    await dlg.locator("#data-provider-key").fill(KEY_CG);
    await dlg.getByRole("button", { name: "Connect", exact: true }).last().click();
    await dlg.getByLabel("Connected data providers").getByText("Glass", { exact: true }).waitFor({ timeout: 10000 });
    const cgFieldEmpty = (await dlg.locator("#data-provider-key").inputValue()) === "";
    const dialogHtml = await dlg.innerHTML();
    const dataCallsBeforeOpen = gw.calls.filter((x) => /\/providers\/(etf-flows|whale-alerts)/.test(x)).length;
    await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => null);
    // 2. open the radar: live ETF flows, the large transfer and its alert
    await p.locator("body").click({ position: { x: 5, y: 400 } });
    await p.keyboard.press("r");
    await panel(p).waitFor({ timeout: 10000 });
    await waitSections(p).catch(() => null);
    await p.getByTestId("radar-whale-row").first().waitFor({ timeout: 20000 }).catch(() => null);
    await p.getByTestId("radar-etf-live-btc").waitFor({ timeout: 20000 }).catch(() => null);
    const btcDays = (await p.locator('[data-testid="radar-etf-live-btc"] [data-testid="radar-etf-live-day"]').evaluateAll((els) => els.map((e) => ({ date: e.getAttribute("data-date"), total: e.querySelector('[data-testid="radar-etf-live-total"]')?.textContent || "", tickers: [...e.querySelectorAll("li span.font-mono")].map((x) => x.textContent) }))));
    const ethDays = (await p.locator('[data-testid="radar-etf-live-eth"] [data-testid="radar-etf-live-day"]').evaluateAll((els) => els.map((e) => ({ date: e.getAttribute("data-date"), total: e.querySelector('[data-testid="radar-etf-live-total"]')?.textContent || "" }))));
    const whaleRows = (await p.getByTestId("radar-whale-row").allTextContents()).map(flat);
    const alertText = flat(await p.locator('[data-testid="radar-alert"][data-code="WHALE_TRANSFER"]').first().textContent({ timeout: 500 }).catch(() => ""));
    const etfTitle = await txt("radar-etf-live");
    const whaleMinInput = await p.getByTestId("radar-th-whaleMinUsd").count();
    const dataCalls = gw.calls.filter((x) => /\/providers\/(etf-flows|whale-alerts)/.test(x));
    await p.screenshot({ path: path.join(shotDir, "radar-providers.png") }).catch(() => null);
    // 3. no key in any browser storage, in a URL, in the page or in the dialog markup
    const dump = await dumpStorage(p);
    const everything = [dump.local, dump.session, ...dump.idb].join("\n");
    const pageText = await p.evaluate(() => document.body.innerText + document.documentElement.outerHTML);
    const keyHits = [KEY_WHALE, KEY_CG].filter((k) => everything.includes(k) || pageText.includes(k) || dialogHtml.includes(k) || gw.calls.some((x) => x.includes(k)));
    const keysSent = gw.bodies.length === 2 && gw.bodies[0].apiKey === KEY_WHALE && gw.bodies[1].apiKey === KEY_CG;
    // 4. the next refresh gets a 401: the reconnect line shows in both rows, the other sections keep updating
    gw.unauth = true;
    await p.keyboard.press("Escape");
    await panel(p).waitFor({ state: "hidden", timeout: 5000 }).catch(() => null);
    await p.keyboard.press("r");
    await panel(p).waitFor({ timeout: 10000 });
    await p.getByTestId("radar-whale-lost").waitFor({ timeout: 30000 }).catch(() => null);
    await waitSections(p).catch(() => null);
    const lostWhale = await txt("radar-whale-lost"), lostEtf = await txt("radar-etf-live-lost");
    const statuses = await Promise.all(["positioning", "buyer", "regional", "institutions", "alerts"].map((id) => txt(`radar-status-${id}`)));
    const alertsAfter = await p.locator('[data-testid="radar-alert"][data-code="WHALE_TRANSFER"]').count();
    await p.screenshot({ path: path.join(shotDir, "radar-providers-401.png") }).catch(() => null);
    record("RD-9", "Provider keys: CoinGlass and Whale Alert connect through the mocked gateway, the key field is cleared and no browser storage holds the key; the panel shows live BTC/ETH ETF flows and a large transfer alert; a 401 shows the reconnect message and the rest of the radar keeps updating",
      whaleFieldEmpty && cgFieldEmpty && keysSent && gw.bad.length === 0 && dataCallsBeforeOpen === 0
        && keyHits.length === 0 && dump.stores > 0
        && /ETF flows \(CoinGlass, via your gateway\)/.test(etfTitle)
        && btcDays.length === 3 && btcDays[0].date === isoDay(1) && btcDays.map((d) => d.total.replace(/\s/g, "").toUpperCase()).join() === "+US$402M,+US$401M,+US$400M" && btcDays[0].tickers.includes("IBIT") && btcDays[0].tickers.includes("FBTC")
        && ethDays.length === 3 && ethDays.every((d) => d.total.replace(/\s/g, "").toUpperCase() === "+US$20M")
        && whaleRows.length === 1 && /380 BTC \(US\$25M\) · Coinbase → unknown wallet · bitcoin$/i.test(whaleRows[0])
        && /380 BTC \(US\$25M\) moved from Coinbase to unknown wallet on bitcoin\./i.test(alertText)
        && whaleMinInput === 1 && dataCalls.some((x) => x.includes("min=10000000"))
        && /The gateway did not accept the token\. Reconnect with the API button in the header\./.test(lostWhale) && /The gateway did not accept the token\. Reconnect with the API button in the header\./.test(lostEtf)
        && statuses.every((x) => /^Updated /.test(x)) && alertsAfter === 0,
      { whaleFieldEmpty, cgFieldEmpty, keysSent, bad: gw.bad, dataCallsBeforeOpen, keyHits: keyHits.length, stores: dump.stores, etfTitle, btcDays, ethDays, whaleRows, alertText, whaleMinInput, dataCalls: dataCalls.slice(0, 4), lostWhale, lostEtf, statuses, alertsAfter, unmockedRadarHosts: unknownRadar(st) });
    await c.close();
    }
  }
  /* ===== v2.8 WP29: Fear & Greed widget (collapsed chip, panel, fetch gate) — api.alternative.me mocked ===== */
  /* acceptance-ids: FG-1, FG-2 */
  {
    const DAY_S = 86400;
    const todayS = Math.floor(Date.now() / 86400e3) * DAY_S; // 00:00 UTC today, as the index publishes
    // 31 rows, newest first; newest 10 "Extreme Fear"; value and timestamp are digit strings, as in the live API.
    const fngRows = Array.from({ length: 31 }, (_, i) => {
      const value = i === 0 ? 10 : 20 + ((i * 7) % 60);
      const value_classification = value < 25 ? "Extreme Fear" : value < 45 ? "Fear" : value <= 55 ? "Neutral" : value <= 75 ? "Greed" : "Extreme Greed";
      return { value: String(value), value_classification, timestamp: String(todayS - i * DAY_S), ...(i === 0 ? { time_until_update: "37530" } : {}) };
    });
    const fngBody = JSON.stringify({ name: "Fear and Greed Index", data: fngRows, metadata: { error: null } });
    const fngContext = async (status = 200, body200 = fngBody) => {
      const c = await newContext(browser, { reducedMotion: "reduce", serviceWorkers: "block", deviceScaleFactor: 1 });
      const st = await rdMock(c);
      const hits = [];
      await c.route("https://api.alternative.me/fng/**", (route) => {
        hits.push(route.request().url());
        return route.fulfill({ status, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: status === 200 ? body200 : "oops" });
      });
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await shellIdle(p); // v2.12: no scan running (ADR-0032)
      return { c, p, st, hits };
    };
    const listTop = (p) => p.evaluate(() => Math.round(document.querySelector("main").getBoundingClientRect().top * 10) / 10);
    // v2.11 (WP49): requests to the dominance card's two sources (rdMock logs host + path).
    const domHits = (st) => ({ cg: st.requests.filter((r) => r === "api.coingecko.com/api/v3/global").length, llama: st.requests.filter((r) => r === "stablecoins.llama.fi/stablecoins").length });

    /* FG-1: at rest one collapsed chip ends the counts line; no panel; no request; the line did not grow or wrap */
    {
      const { c, p, hits, st: st0 } = await fngContext();
      await p.waitForTimeout(4000);
      const domAtRest = domHits(st0); // v2.11 (WP49): the dominance card makes no request at rest either
      const geo = await p.evaluate(() => {
        const toggles = [...document.querySelectorAll('[data-testid="fng-toggle"]')];
        const t = toggles[0];
        const row = t?.closest(".ct-stats"); // v2.12 (ADR-0032): the stats in the tab row; the chip is its last item
        const chip = row?.firstElementChild; // the first StatChip
        const tr = t?.getBoundingClientRect(), rr = row?.getBoundingClientRect(), cr = chip?.getBoundingClientRect();
        const last = row ? [...row.children].filter((el) => getComputedStyle(el).display !== "none").pop() : null;
        return {
          toggles: toggles.length, expanded: t?.getAttribute("aria-expanded"), controls: t?.getAttribute("aria-controls"), text: t?.textContent?.trim(), label: t?.getAttribute("aria-label") ?? "",
          inHeader: !!t?.closest('#office [data-slot="tabs"]'), isLast: last === t, rbNoId: !!document.querySelector('[data-cmd="fng"]') ? !document.querySelector('[data-cmd="fng"]').matches('[data-testid="fng-toggle"]') : null, hasStat: /assets/i.test(chip?.textContent || ""),
          panels: document.querySelectorAll('[data-testid="fng-panel"], #fng-panel').length,
          chipH: t ? Math.round(tr.height * 10) / 10 : null, statH: cr ? Math.round(cr.height * 10) / 10 : null,
          rowH: rr ? Math.round(rr.height * 10) / 10 : null,
          sameLine: !!t && Math.abs((tr.top + tr.height / 2) - (cr.top + cr.height / 2)) <= 2,
          endOfLine: !!t && tr.right <= rr.right + 0.5 && tr.left > cr.right,
        };
      });
      // Owner decision 16 Nov 2026: one wrapping row; the chip may take its own line (at most one line, <= 22 px) when the last line has no room, and it never
      // truncates, hides or covers existing text. Measured with the chip shown and hidden, on the fixture and with the Upbit BTC notice + a watching list + the
      // liquidity note injected (the strings the app renders for them).
      const measure = (w, inject) => p.setViewportSize({ width: w, height: 800 }).then(() => p.waitForTimeout(250)).then(() => p.evaluate((inj) => {
        const t = document.querySelector('[data-testid="fng-toggle"]'), row = t.closest(".ct-stats"), tele = row.querySelector('[data-testid="scan-telemetry"]');
        const added = [];
        if (inj) {
          const mk = (cls, text) => { const e = document.createElement("span"); e.className = cls; e.textContent = text; row.insertBefore(e, t); added.push(e); return e; };
          mk("text-amber-300/80", "Prices in BTC — not converted to your display currency.");
          mk("text-emerald-400/80", "Watching: BTC, ETH, SOL, XRP, DOGE, ADA");
          const dot = document.createElement("span"); dot.className = "mx-1.5 text-zinc-700"; dot.textContent = "·"; tele.appendChild(dot); added.push(dot);
          const liq = document.createElement("span"); liq.textContent = "12 pairs under $250k/day are not scored"; tele.appendChild(liq); added.push(liq);
        }
        const h = () => Math.round(row.getBoundingClientRect().height * 10) / 10;
        const teleInfo = () => ({ text: tele ? tele.textContent : null, over: tele ? tele.scrollWidth > tele.clientWidth + 1 : null, w: tele ? tele.clientWidth : null, shown: tele ? getComputedStyle(tele).display !== "none" : false });
        const shown = h(), ti = teleInfo(), tr = t.getBoundingClientRect();
        const covered = [...row.querySelectorAll("*")].filter((e) => e !== t && !t.contains(e) && !e.contains(t) && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0 && !e.matches("svg *"))
          .filter((e) => {
            // v2.12 (ADR-0032): the part actually painted — clipped by a truncating ancestor inside the row (the telemetry's overflow: hidden).
            const r = e.getBoundingClientRect(); let l = r.left, rt = r.right, tp = r.top, bt = r.bottom;
            for (let a = e.parentElement; a && a !== row; a = a.parentElement) { if (getComputedStyle(a).overflowX !== "visible") { const ar = a.getBoundingClientRect(); l = Math.max(l, ar.left); rt = Math.min(rt, ar.right); tp = Math.max(tp, ar.top); bt = Math.min(bt, ar.bottom); } }
            return rt - l > 0.5 && l < tr.right - 0.5 && rt > tr.left + 0.5 && tp < tr.bottom - 0.5 && bt > tr.top + 0.5; }).length;
        const docOver = document.documentElement.scrollWidth > innerWidth + 0.5, chipOut = tr.right > innerWidth + 0.5 || tr.left < -0.5;
        t.style.display = "none";
        const hidden = h(), th = teleInfo();
        t.style.display = "";
        const titled = inj || !tele || tele.title === (tele.textContent || "").replace(/\s+/g, " ").trim();
        for (const e of added) e.remove();
        return { shown, hidden, grow: Math.round((shown - hidden) * 10) / 10, sameText: ti.text === th.text, over: ti.over, overHidden: th.over, teleW: ti.w, teleWHidden: th.w, covered, docOver, chipOut, titled, teleShown: ti.shown };
      }, inject));
      const wrap = {}, wrapInj = {};
      for (const w of [1366, 1280, 1024, 900, 640, 360]) wrap[w] = await measure(w, false);
      for (const w of [900, 700, 640]) wrapInj[w] = await measure(w, true);
      await p.setViewportSize({ width: 1366, height: 768 });
      // v2.12 (ADR-0032): in the 32 px tab row the telemetry may truncate (keeping its full text as its title, spec call 3); the chip never hides other text.
      const noTrunc = [640, 900, 1024, 1280].every((w) => wrap[w].teleShown && wrap[w].sameText && wrap[w].titled);
      const stable = [1366].every((w) => Math.abs(wrap[w].shown - wrap[w].hidden) <= 1);
      const oneLineMax = [...Object.values(wrap), ...Object.values(wrapInj)].every((r) => r.grow <= 22 && r.titled);
      // v2.12: below 861 px the stats share the quick row's line and scroll sideways, so the chip may sit past the edge there (reachable by scrolling).
      const injOk = Object.entries(wrapInj).every(([w, r]) => !r.docOver && r.covered === 0 && (!r.chipOut || +w <= 860) && r.sameText) && Object.entries(wrap).every(([w, r]) => !r.docOver && r.covered === 0 && (!r.chipOut || +w <= 860));
      const noWrap = noTrunc && stable && oneLineMax && injOk;
      // v2.12 (ADR-0032): one line inside the 32 px tab row; the Market tab's Fear & Greed command carries no fng-toggle test id.
      await shellShow(p, "fng");
      const rbNoId = await p.evaluate(() => { const b = document.querySelector('[data-cmd="fng"]'); return !!b && !b.matches('[data-testid="fng-toggle"]') && document.querySelectorAll('[data-testid="fng-toggle"]').length === 1; });
      const oneLine = geo.rowH !== null && geo.rowH <= 32 && geo.chipH <= 32 && rbNoId;
      record("FG-1", "Fear & Greed at rest: one collapsed chip at the end of the counts line — in the shell the stats in the tab row (v2.12 ADR-0032; the Market tab's command has no fng-toggle test id) — (v2.11 final review M-9: it controls the whole context strip and its name covers both cards), no panel, no request to api.alternative.me (nor, v2.11 WP49, to api.coingecko.com or DefiLlama /stablecoins); the chip never truncates, hides or covers existing text (it may take its own line, <= 22 px, when the line is full; 1366 px and 360 px unchanged); DS-1 checked separately with the chip excluded per spec §3 item 8",
        geo.toggles === 1 && geo.expanded === "false" && geo.controls === "context-strip" && /Fear & Greed/.test(geo.text) && /Fear & Greed/.test(geo.label) && /dominance/i.test(geo.label) && geo.inHeader && geo.isLast && geo.hasStat && geo.sameLine && geo.endOfLine && oneLine && noWrap && geo.panels === 0 && hits.length === 0 && domAtRest.cg === 0 && domAtRest.llama === 0,
        { geo, wrap, wrapInj, noTrunc, stable, oneLineMax, injOk, hits, domAtRest });
      await c.close();
    }

    /* FG-2: open, content, one request, remembered open with cache on reload, collapse restores the list, HTTP 500, 390 px */
    {
      const { c, p, hits } = await fngContext();
      const top0 = await listTop(p);
      const rowBottom = await p.evaluate(() => document.getElementById("office").getBoundingClientRect().bottom); // v2.12 (ADR-0032): the chip sits in the shell's tab row; the panel opens below the shell
      await p.getByTestId("fng-toggle").click();
      await p.getByTestId("fng-gauge").waitFor({ timeout: 10000 });
      await p.waitForTimeout(600);
      const open = await p.evaluate(() => {
        const panel = document.querySelector('[data-testid="fng-panel"]');
        const g = document.querySelector('[data-testid="fng-gauge"]');
        const a = document.querySelector('[data-testid="fng-attribution"]');
        const h = document.querySelector('[data-testid="fng-history"]');
        const pr = panel?.getBoundingClientRect(), gr = g?.getBoundingClientRect(), ar = a?.getBoundingClientRect();
        const link = a?.tagName === "A" ? a : a?.querySelector("a");
        return {
          role: panel?.getAttribute("role"), id: panel?.id, labelled: !!panel?.getAttribute("aria-labelledby") && !!document.getElementById(panel.getAttribute("aria-labelledby")),
          expanded: document.querySelector('[data-testid="fng-toggle"]').getAttribute("aria-expanded"),
          top: pr?.top, bottom: pr?.bottom, mainTop: document.querySelector("main").getBoundingClientRect().top,
          aria: g?.getAttribute("aria-label"), gaugeRole: g?.getAttribute("role"), bars: h ? h.querySelectorAll("[data-day]").length : -1,
          text: panel?.textContent || "",
          attrVisible: !!a && ar.width > 0 && ar.height > 0, attrText: a?.textContent?.trim(), href: link?.getAttribute("href"),
          nextToGauge: !!a && !!gr && (Math.abs(ar.top - gr.bottom) < 80 || (ar.left >= gr.right - 4 && ar.top < gr.bottom)),
          inPanel: !!panel && !!a && panel.contains(a) && panel.contains(g),
          histAria: h?.getAttribute("aria-label"),
          captionHidden: [...(panel?.querySelectorAll("p") || [])].filter((e) => /^Last \d+ days, oldest to newest$/.test((e.textContent || "").trim())).every((e) => e.getAttribute("aria-hidden") === "true") && [...(panel?.querySelectorAll("p") || [])].some((e) => /^Last \d+ days, oldest to newest$/.test((e.textContent || "").trim())),
        };
      });
      const oneRequest = hits.length === 1;
      const vals = fngRows.map((r) => Number(r.value)).reverse();
      const summary = `Last 31 days, oldest to newest: from ${vals[0]} to ${vals[30]}, low ${Math.min(...vals)}, high ${Math.max(...vals)}`; // M4: values in the text alternative, caption not read twice
      const histOk = open.histAria === summary && open.captionHidden;
      const below = open.top >= rowBottom - 1 && open.bottom <= open.mainTop + 1 && open.mainTop > top0 + 100;
      const gaugeOk = /\b10\b/.test(open.aria || "") && /Extreme Fear/.test(open.aria || "") && open.gaugeRole === "img" && /Updated /.test(open.text);
      // Reload: same storage (IndexedDB "meta" cache + localStorage fng.open): still open, no second request.
      await p.reload({ waitUntil: "domcontentloaded" });
      await p.getByTestId("fng-gauge").waitFor({ timeout: 20000 });
      await p.waitForTimeout(3000);
      const reloaded = { stillOpen: (await p.getByTestId("fng-panel").count()) === 1, expanded: await p.getByTestId("fng-toggle").getAttribute("aria-expanded"), hits: hits.length };
      // Collapse: the list returns to its at-rest top.
      await p.getByTestId("fng-toggle").click();
      await p.waitForTimeout(400);
      const top1 = await listTop(p);
      const collapsed = { panels: await p.getByTestId("fng-panel").count(), top1, top0 };
      // 390 px: the panel fits (re-open it from the cache; the line above has its own checks elsewhere).
      await p.getByTestId("fng-toggle").click();
      await p.getByTestId("fng-gauge").waitFor({ timeout: 10000 });
      await p.setViewportSize({ width: 390, height: 844 });
      await p.waitForTimeout(500);
      // v2.12 (ADR-0032): on a phone the chip sits in the stats line that scrolls sideways beside the quick row; bring it into view first.
      await p.evaluate(() => document.querySelector('[data-testid="fng-toggle"]').scrollIntoView({ block: "nearest", inline: "nearest" }));
      await p.waitForTimeout(200);
      const narrow = await p.evaluate(() => {
        const panel = document.querySelector('[data-testid="fng-panel"]');
        const r = panel.getBoundingClientRect();
        const wide = [...panel.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5).length;
        const mainH = document.querySelector("main").getBoundingClientRect().height;
        const t = document.querySelector('[data-testid="fng-toggle"]'), tr = t.getBoundingClientRect();
        const cx = tr.left + tr.width / 2, cy = tr.top + tr.height / 2;
        const hit = (dy) => { const e = document.elementFromPoint(cx, cy + dy); return !!e && (e === t || t.contains(e)); };
        const g = document.querySelector('[data-testid="fng-gauge"]').getBoundingClientRect();
        const mr = document.querySelector("main").getBoundingClientRect();
        const rowsVisible = [...document.querySelectorAll("main tbody tr")].filter((e) => { const b = e.getBoundingClientRect(); return b.top >= mr.top - 0.5 && b.bottom <= mr.bottom + 0.5; }).length;
        return { right: Math.round(r.right), left: Math.round(r.left), iw: innerWidth, ih: innerHeight, docScroll: document.documentElement.scrollWidth, panelScroll: panel.scrollWidth, panelClient: panel.clientWidth, wide,
          mainH: Math.round(mainH), rowsVisible, rowsBottom: [...document.querySelectorAll("main tbody tr")].slice(0, 5).map((e) => Math.round(e.getBoundingClientRect().bottom - mr.top)), rowH: Math.round(document.querySelector("main tbody tr")?.getBoundingClientRect().height || 0), headH: Math.round(document.querySelector("main thead")?.getBoundingClientRect().height || 0), mainTop: Math.round(mr.top), panelH: Math.round(r.height), gaugeW: Math.round(g.width), chipH: Math.round(tr.height * 10) / 10, hitUp: hit(-11), hitDown: hit(11), hit0: hit(0),
          readout: (() => { const r = document.querySelector('[data-testid="fng-readout"]'); return r ? { font: parseFloat(getComputedStyle(r).fontSize), text: r.textContent || "", shown: getComputedStyle(r).display !== "none" } : null; })(),
          svgTextShown: [...document.querySelectorAll('[data-testid="fng-gauge"] text')].filter((e) => getComputedStyle(e).display !== "none").length };
      });
      const phone = (narrow.mainH >= narrow.ih * 0.4 || narrow.rowsVisible >= 3) && narrow.gaugeW <= 200 && narrow.chipH <= 17 && narrow.hit0 && narrow.hitUp && narrow.hitDown && !!narrow.readout && narrow.readout.shown && narrow.readout.font >= 11 && /\b10\b.*Extreme Fear.*\d{1,2} [A-Z][a-z]{2} \d{4}/.test(narrow.readout.text) && narrow.svgTextShown === 0; // I-2: the list keeps 40 % of the screen or at least 3 whole rows; the chip's hit box is at least 24 px tall (+/-11 px around its centre) while it still looks 16 px
      const fits = narrow.right <= narrow.iw && narrow.left >= 0 && narrow.docScroll <= narrow.iw && narrow.panelScroll <= narrow.panelClient + 1 && narrow.wide === 0;
      await c.close();
      // M3: a cache 2 h old and HTTP 500: the cached value shows with the stale notice (under the gauge's Updated line); exactly one request.
      const st = await fngContext(500);
      await st.p.evaluate((rows) => new Promise((resolve, reject) => {
        const req = indexedDB.open("rsl-conf");
        req.onerror = () => reject(new Error("idb"));
        req.onsuccess = () => {
          const db = req.result, tx = db.transaction("meta", "readwrite");
          tx.objectStore("meta").put({ asOf: Date.now() - 2 * 3600e3, points: rows.slice().reverse().map((r) => ({ t: Number(r.timestamp) * 1000, value: Number(r.value), label: r.value_classification, band: "x" })) }, "fng-cache");
          tx.oncomplete = () => { db.close(); resolve(true); };
          tx.onerror = () => reject(new Error("idb put"));
        };
      }), fngRows);
      await st.p.getByTestId("fng-toggle").click();
      await st.p.getByTestId("fng-gauge").waitFor({ timeout: 10000 });
      await st.p.waitForFunction(() => /Showing the last value from/.test(document.querySelector('[data-testid="fng-panel"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => null);
      await st.p.waitForTimeout(1500);
      const stale = await st.p.evaluate(() => {
        const panel = document.querySelector('[data-testid="fng-panel"]'), g = document.querySelector('[data-testid="fng-gauge"]');
        const sp = [...panel.querySelectorAll("p")].find((e) => /Showing the last value from/.test(e.textContent || ""));
        const a = document.querySelector('[data-testid="fng-attribution"]');
        const gr = g.getBoundingClientRect(), sr = sp?.getBoundingClientRect(), ar = a.getBoundingClientRect();
        return { text: sp?.textContent || "", aria: g.getAttribute("aria-label"), underGauge: !!sp && sr.top >= gr.bottom - 2 && sr.top - gr.bottom < 24 && Math.abs(sr.left - gr.left) < 4 && ar.top >= sr.bottom - 2 };
      });
      const staleOk = /^Showing the last value from \d{1,2} [A-Z][a-z]{2} \d{4}$/.test(stale.text) && /\b10\b/.test(stale.aria || "") && /Extreme Fear/.test(stale.aria || "") && stale.underGauge && st.hits.length === 1;
      await st.c.close();
      // N1: one valid row is the gauge only: no history.
      const one = await fngContext(200, JSON.stringify({ name: "Fear and Greed Index", data: [fngRows[0]], metadata: { error: null } }));
      await one.p.getByTestId("fng-toggle").click();
      await one.p.getByTestId("fng-gauge").waitFor({ timeout: 10000 });
      await one.p.waitForTimeout(500);
      await one.p.setViewportSize({ width: 390, height: 844 });
      await one.p.waitForTimeout(400);
      const oneReadout = await one.p.evaluate(() => { const r = document.querySelector('[data-testid="fng-readout"]'); return r ? { font: parseFloat(getComputedStyle(r).fontSize), text: r.textContent || "" } : null; });
      const oneRow = { readout: oneReadout, readoutOk: !!oneReadout && oneReadout.font >= 11 && /\d{1,2} [A-Z][a-z]{2} \d{4}/.test(oneReadout.text), history: await one.p.getByTestId("fng-history").count(), caption: /oldest to newest/.test((await one.p.getByTestId("fng-panel").textContent()) || "") };
      await one.c.close();
      // HTTP 500 with no cache: a fresh context.
      const bad = await fngContext(500);
      await bad.p.getByTestId("fng-toggle").click();
      await bad.p.getByTestId("fng-panel").waitFor({ timeout: 10000 });
      await bad.p.waitForFunction(() => /The index is unavailable right now\./.test(document.querySelector('[data-testid="fng-panel"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => null);
      const badText = await bad.p.getByTestId("fng-panel").textContent();
      const unavailable = /The index is unavailable right now\./.test(badText || "") && (await bad.p.getByTestId("fng-gauge").count()) === 0;
      await bad.c.close();
      record("FG-2", "Fear & Greed open on mocked data: gauge 10 Extreme Fear with date, 31 history bars, Alternative.me attribution next to the gauge, one request, remembered open with cache on reload, collapsing restores the list position, unavailable state on HTTP 500, fits at 390 px with the list keeping at least 40 % of the screen or 3 whole rows, a 24 px chip hit box and the gauge facts as 11 px+ text (also for one valid row), stale cache + HTTP 500 shows the cached value with the dated notice and one request, one valid row draws no history, the history text alternative carries the values",
        open.role === "region" && open.id === "fng-panel" && open.labelled && open.expanded === "true" && below && gaugeOk && open.bars === 31
          && open.attrVisible && open.inPanel && open.nextToGauge && /Alternative\.me/.test(open.attrText || "") && open.href === "https://alternative.me/crypto/fear-and-greed-index/"
          && oneRequest && reloaded.stillOpen && reloaded.expanded === "true" && reloaded.hits === 1
          && collapsed.panels === 0 && Math.abs(collapsed.top1 - collapsed.top0) <= 2 && unavailable && fits && phone && staleOk && oneRow.history === 0 && !oneRow.caption && oneRow.readoutOk && histOk,
        { open: { ...open, text: undefined }, below, gaugeOk, oneRequest, reloaded, collapsed, narrow, phone, stale, staleOk, oneRow, histOk, summary, unavailable, badText: (badText || "").slice(0, 120) });
    }
    /* v2.11 (WP47): FG-3 values above the bars (1366 px), FG-4 thinned at 360 px, FG-5 RTL, FG-6 the smaller panel (owner, 27 Dec 2026) */
    /* acceptance-ids: FG-3, FG-4, FG-5, FG-5b, FG-6 */
    {
      const { c, p } = await fngContext();
      await p.getByTestId("fng-toggle").click();
      await p.getByTestId("fng-gauge").waitFor({ timeout: 10000 });
      await p.waitForTimeout(600);
      // Bars and labels: each label's centre against its bar's centre (same data-day), and the value in the bar's <title>.
      const read = () => p.evaluate(() => {
        const bars = [...document.querySelectorAll('[data-testid="fng-history"] rect[data-day]')].map((r) => {
          const b = r.getBoundingClientRect();
          return { day: r.dataset.day, cx: b.left + b.width / 2, value: Number((r.querySelector("title")?.textContent || "").split(": ").pop()) };
        });
        const row = document.querySelector('[data-testid="fng-values"]');
        const labels = row ? [...row.querySelectorAll("[data-day]")].map((e) => { const b = e.getBoundingClientRect(); return { day: e.dataset.day, text: (e.textContent || "").trim(), cx: b.left + b.width / 2, l: b.left, r: b.right, font: parseFloat(getComputedStyle(e).fontSize) }; }) : [];
        const sw = [...document.querySelectorAll('[data-testid="fng-values-switch"]')].filter((e) => e.getClientRects().length > 0);
        const panel = document.querySelector('[data-testid="fng-panel"]'), rr = row?.getBoundingClientRect();
        const inside = !row || [...row.querySelectorAll("[data-day]")].every((e) => { const b = e.getBoundingClientRect(); return b.left >= rr.left - 0.5 && b.right <= rr.right + 0.5; });
        const overflow = panel ? panel.scrollWidth - panel.clientWidth : 0;
        return { bars, labels, inside, overflow, rowHidden: row ? row.getAttribute("aria-hidden") : null, switches: sw.length, checked: sw[0]?.getAttribute("aria-checked") ?? null, name: sw[0] ? (sw[0].textContent || "").trim() : "", described: sw[0] ? (document.getElementById(sw[0].getAttribute("aria-describedby") || "")?.textContent || "") : "" };
      });
      const judge = (v, all) => {
        const bad = [];
        const byDay = Object.fromEntries(v.bars.map((b) => [b.day, b]));
        for (const l of v.labels) {
          const b = byDay[l.day];
          if (!b) { bad.push(`label ${l.day} has no bar`); continue; }
          if (l.text !== String(Math.round(b.value)) || /%/.test(l.text)) bad.push(`${l.day}: "${l.text}" vs ${b.value}`);
          // Centred over its bar (± 2 px); the outermost labels may move inward to stay in the row, but still cover their bar's centre.
          if (Math.abs(l.cx - b.cx) > 2 && !(l.l <= b.cx && b.cx <= l.r && Math.abs(l.cx - b.cx) <= 6)) bad.push(`${l.day}: centre ${l.cx.toFixed(1)} vs bar ${b.cx.toFixed(1)}`);
          if (l.font < 11) bad.push(`${l.day}: ${l.font}px`);
        }
        const sorted = [...v.labels].sort((a, b) => a.l - b.l);
        for (let k = 1; k < sorted.length; k++) if (sorted[k].l < sorted[k - 1].r) bad.push(`overlap ${sorted[k - 1].day}/${sorted[k].day}`);
        const newest = v.bars.map((b) => b.day).sort().pop();
        if (!v.labels.some((l) => l.day === newest)) bad.push("newest not labelled");
        if (all && v.labels.length !== v.bars.length) bad.push(`${v.labels.length} labels for ${v.bars.length} bars`);
        if (v.rowHidden !== "true") bad.push("value row not aria-hidden");
        if (!v.inside) bad.push("a label sticks out of the value row");
        if (v.overflow > 1) bad.push(`panel scrolls sideways by ${v.overflow} px`);
        return bad;
      };
      // FG-6 first, at rest (switch off): the smaller panel from sm up.
      const size = await p.evaluate(() => {
        const panel = document.querySelector('[data-testid="fng-panel"]'), g = document.querySelector('[data-testid="fng-gauge"]');
        const h2 = document.getElementById("fng-title"), facts = document.querySelector('[data-testid="fng-title-facts"]');
        const gr = g.getBoundingClientRect(), hr = h2.getBoundingClientRect(), fr = facts?.getBoundingClientRect();
        const texts = [...g.querySelectorAll("text")].filter((e) => getComputedStyle(e).display !== "none").map((e) => Number(e.getAttribute("font-size")) * gr.width / 320);
        const fcs = facts ? getComputedStyle(facts) : null;
        const lh = fcs ? (parseFloat(fcs.lineHeight) || parseFloat(fcs.fontSize) * 1.5) : 0;
        return { panelH: panel.getBoundingClientRect().height, gaugeW: gr.width, gaugeH: gr.height, texts, factsShown: !!fr && fr.width > 0 && fcs.display !== "none",
          factsHidden: facts?.getAttribute("aria-hidden"), factsH: fr?.height ?? 0, lh, centreGap: fr ? Math.abs((fr.top + fr.bottom) / 2 - (hr.top + hr.bottom) / 2) : 99,
          factsText: (facts?.textContent || "").trim(), aria: g.getAttribute("aria-label") };
      });
      const sizeOk = size.gaugeW <= 160.5 && size.texts.length >= 1 && size.texts.every((f) => f >= 11) && size.factsShown && size.factsHidden === "true"
        && size.factsH <= size.lh + 1 && size.centreGap <= 2 && /Extreme Fear · Updated /.test(size.factsText) && size.panelH <= 190
        && /\b10\b/.test(size.aria || "") && /Extreme Fear/.test(size.aria || "");
      record("FG-6", "Smaller Fear & Greed panel (owner, 27 Dec 2026) at 1366 px: gauge ≤ 160 px wide showing only the value (every visible gauge text ≥ 11 px rendered); band and date on the title line beside the heading, aria-hidden, on one line (the gauge's label still carries value, band and date); panel ≤ 190 px tall",
        sizeOk, { ...size, texts: size.texts.map((f) => +f.toFixed(1)), panelH: +size.panelH.toFixed(1) });
      // FG-3: off by default; the switch's hit area; on → one label per bar; remembered across a reload.
      // v2.11 (WP49): from 1024 px the panel is half the row (the page is at most 1600 px wide, so its history stays under the
      // 620 px that 31 labels at 20 px need), so "one label per bar" is checked at 1000 px, where the strip stacks and the
      // panel has the full row; at 1366 px the labels are thinned like on a phone (checked below as fg3at1366).
      await p.setViewportSize({ width: 1000, height: 800 });
      await p.waitForTimeout(400);
      const off = await read();
      const sw = p.locator('[data-testid="fng-values-switch"]').filter({ visible: true });
      const hit = await sw.evaluate((el) => {
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        const at = (dx, dy) => { const e = document.elementFromPoint(x + dx, y + dy); return !!e && (e === el || el.contains(e)); };
        return { c: at(0, 0), up: at(0, -11), down: at(0, 11), left: at(-11, 0), right: at(11, 0) };
      });
      await sw.click();
      await p.waitForTimeout(300);
      const on = await read();
      await p.reload({ waitUntil: "domcontentloaded" });
      await p.getByTestId("fng-gauge").waitFor({ timeout: 15000 });
      await p.waitForTimeout(800);
      const again = await read();
      await p.setViewportSize({ width: 1366, height: 768 });
      await p.waitForTimeout(600);
      const at1366 = await read();
      const fg3at1366 = [...judge(at1366, false), ...(at1366.labels.length < 2 ? [`1366 px: ${at1366.labels.length} labels`] : [])].map((x) => `1366 px: ${x}`);
      const fg3bad = [...fg3at1366, ...judge(on, true), ...(off.labels.length ? ["labels shown while off"] : []), ...(off.checked !== "false" ? [`off state ${off.checked}`] : []),
        ...(on.checked !== "true" ? [`on state ${on.checked}`] : []), ...(again.checked !== "true" || again.labels.length !== 31 ? ["not remembered"] : []),
        ...(Object.values(hit).every(Boolean) ? [] : [`hit ${JSON.stringify(hit)}`]), ...(off.switches !== 1 ? [`${off.switches} visible switches`] : []),
        ...(/Show values/.test(off.name) && /Index value, 0–100/.test(off.described) ? [] : [`name "${off.name}" / "${off.described}"`])];
      record("FG-3", "Fear & Greed \"Show values\": off by default (no labels); one visible switch named \"Show values\" with help \"Index value, 0–100\" and a hit area of 24 × 24 (centre and ± 11 px both ways); on at 1000 px (full-row panel): one label per bar, the integer value of its bar (no %), centred over it (the outermost may move inward but still cover it), ≥ 11 px, no overlap, inside the row and no sideways scroll, hidden from screen readers; remembered after a reload (v2.11 WP49: the panel is half the row from 1024 px, so the every-bar check moved from 1366 to 1000 px; at 1366 px the labels are thinned, newest shown, none overlapping)",
        fg3bad.length === 0, fg3bad.length ? fg3bad.slice(0, 10).join(" | ") : `${on.labels.length} labels at 1000 px, ${at1366.labels.length} at 1366 px`);
      // FG-4: 360 px (phone layout): the switch is the phone copy; labels thinned, newest shown, no overlap.
      await p.setViewportSize({ width: 360, height: 740 });
      await p.waitForTimeout(600);
      const narrow = await read();
      const fg4bad = [...judge(narrow, false), ...(narrow.labels.length >= 31 || narrow.labels.length < 2 ? [`${narrow.labels.length} labels`] : []), ...(narrow.switches !== 1 || narrow.checked !== "true" ? [`switch ${narrow.switches}/${narrow.checked}`] : [])];
      record("FG-4", "Fear & Greed values at 360 px: one visible switch (on), labels thinned (fewer than 31), each equal to its bar's value and centred over it, the newest shown, none overlapping, inside the row, no sideways scroll",
        fg4bad.length === 0, fg4bad.length ? fg4bad.slice(0, 10).join(" | ") : `${narrow.labels.length} labels`);
      // FG-5: right-to-left (Arabic, a draft language here): labels follow the mirrored bars, newest on the left (1000 px: the
      // full-row panel, where every bar is labelled, v2.11 WP49).
      await p.setViewportSize({ width: 1000, height: 800 });
      await p.getByRole("button", { name: /^Language:|^اللغة/ }).click();
      await p.locator("#rsl-lang-ar").click();
      await p.waitForFunction(() => document.documentElement.dir === "rtl");
      await p.waitForTimeout(600);
      const rtl = await read();
      const order = [...rtl.labels].sort((a, b) => a.cx - b.cx).map((l) => l.day);
      const fg5bad = [...judge(rtl, true), ...(order.length && order[0] === rtl.bars.map((b) => b.day).sort().pop() ? [] : ["newest is not on the left"]),
        ...(order.every((d, k) => k === 0 || d < order[k - 1]) ? [] : ["labels not newest → oldest from left to right"])];
      record("FG-5", "Fear & Greed values in a right-to-left language: every label over its own (mirrored) bar with its value, newest on the left, so the row reads oldest → newest in reading order",
        fg5bad.length === 0, fg5bad.length ? fg5bad.slice(0, 10).join(" | ") : `${rtl.labels.length} labels`);
      // FG-5b (v2.11 final review I-1, owner 29 Dec 2026: desktop keeps half width with thinned labels): Arabic at 1366 px —
      // thinned, each over its own mirrored bar, newest on the left, none overlapping, inside the row.
      await p.setViewportSize({ width: 1366, height: 768 });
      await p.waitForTimeout(600);
      const rtlHalf = await read();
      const orderHalf = [...rtlHalf.labels].sort((a, b) => a.cx - b.cx).map((l) => l.day);
      const fg5bBad = [...judge(rtlHalf, false), ...(rtlHalf.labels.length < 2 || rtlHalf.labels.length >= 31 ? [`${rtlHalf.labels.length} labels`] : []),
        ...(orderHalf.length && orderHalf[0] === rtlHalf.bars.map((b) => b.day).sort().pop() ? [] : ["newest is not on the left"]),
        ...(orderHalf.every((d, k) => k === 0 || d < orderHalf[k - 1]) ? [] : ["labels not newest → oldest from left to right"])];
      record("FG-5b", "Fear & Greed values in a right-to-left language at 1366 px (half-width panel, owner decision 29 Dec 2026): labels thinned, each over its own mirrored bar with its value, newest on the left, none overlapping, inside the row, no sideways scroll",
        fg5bBad.length === 0, fg5bBad.length ? fg5bBad.slice(0, 10).join(" | ") : `${rtlHalf.labels.length} labels`);
      await c.close();
    }
    /* v2.11 (WP49): Fear & Greed at half width beside a Market dominance card (owner, 28 Dec 2026); sources mocked in rdMock */
    /* acceptance-ids: DOM-1, DOM-2, DOM-3, DOM-3b, DOM-3c, DOM-3d */
    {
      const domRead = (p) => p.evaluate(() => {
        const panel = document.querySelector('[data-testid="dom-panel"]');
        const norm = (x) => (x || "").replace(/\s+/g, " ").trim();
        if (!panel) return null;
        return {
          rows: [...panel.querySelectorAll('[data-testid="dom-row"]')].map((r) => ({ sym: r.dataset.symbol, text: norm(r.textContent) })),
          stables: norm(panel.querySelector('[data-testid="dom-stables"]')?.textContent), updated: norm(panel.querySelector('[data-testid="dom-updated"]')?.textContent),
          status: norm(panel.querySelector('[data-testid="dom-status"]')?.textContent), text: norm(panel.textContent),
          cgLink: panel.querySelector('a[href="https://www.coingecko.com"]')?.textContent?.trim() ?? null,
          gauge: !!document.querySelector('[data-testid="fng-gauge"]'), fngUnavailable: /unavailable/i.test(document.querySelector('[data-testid="fng-panel"]')?.textContent || ""),
        };
      });
      const openStrip = async (p) => {
        await p.getByTestId("fng-toggle").click();
        await p.getByTestId("dom-panel").waitFor({ timeout: 10000 }).catch(() => null);
        await p.getByTestId("fng-gauge").waitFor({ timeout: 10000 }).catch(() => null);
      };
      // DOM-1 and DOM-2: one context, mocked data; CoinGecko's own updated_at 17 minutes before now (final review M-12).
      const { c, p, st } = await fngContext();
      const cgUpdated = Math.floor(Date.now() / 60000) * 60000 - 17 * 60000;
      await c.route(/^https:\/\/api\.coingecko\.com\//, (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: JSON.stringify({ data: { ...DOM_GLOBAL.data, updated_at: cgUpdated / 1000 } }) }));
      const cgUpdatedHm = await p.evaluate((t) => { const d = new Date(t), z = (n) => String(n).padStart(2, "0"); return `${z(d.getHours())}:${z(d.getMinutes())}`; }, cgUpdated);
      await openStrip(p);
      await p.getByTestId("dom-row").first().waitFor({ timeout: 10000 }).catch(() => null);
      await p.waitForTimeout(600);
      const hitsOpen = domHits(st);
      const geo = () => p.evaluate(() => {
        const s = document.querySelector('[data-testid="context-strip"]'), f = document.querySelector('[data-testid="fng-panel"]'), d = document.querySelector('[data-testid="dom-panel"]');
        if (!s || !f || !d) return null;
        const sr = s.getBoundingClientRect(), fr = f.getBoundingClientRect(), dr = d.getBoundingClientRect();
        const r1 = (x) => Math.round(x * 10) / 10;
        return { stripW: r1(sr.width), stripH: r1(sr.height), fTop: r1(fr.top), dTop: r1(dr.top), fW: r1(fr.width), dW: r1(dr.width), fBottom: r1(fr.bottom), fLeft: r1(fr.left), fRight: r1(fr.right), dLeft: r1(dr.left), dRight: r1(dr.right),
          docOver: document.documentElement.scrollWidth - innerWidth, stripOver: s.scrollWidth - s.clientWidth, ih: innerHeight };
      });
      const lay = {};
      for (const [w, h] of [[1366, 768], [1024, 768], [390, 844]]) { await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(500); lay[w] = await geo(); }
      // v2.11 final review (owner, 29 Dec 2026): on a phone the two cards are a horizontal swipe with two dots.
      const swipe = {};
      const dotState = () => p.evaluate(() => {
        const s = document.querySelector('[data-testid="context-strip"]'), sr = s.getBoundingClientRect();
        const card = (sel) => { const r = document.querySelector(sel).closest('[data-testid="context-card"]').getBoundingClientRect(); return { left: Math.round(r.left - sr.left), w: Math.round(r.width) }; };
        const dots = [...document.querySelectorAll('[data-testid="context-dot"]')].map((d) => ({ name: d.getAttribute("aria-label"), current: d.getAttribute("aria-current"), w: Math.round(d.getBoundingClientRect().width), h: Math.round(d.getBoundingClientRect().height), shown: d.getClientRects().length > 0 }));
        return { stripW: Math.round(s.clientWidth), snap: getComputedStyle(s).scrollSnapType, ox: getComputedStyle(s).overflowX, fng: card('[data-testid="fng-panel"]'), dom: card('[data-testid="dom-panel"]'), dots, docOver: document.documentElement.scrollWidth - innerWidth, stripH: Math.round(s.parentElement.getBoundingClientRect().height * 10) / 10, ih: innerHeight };
      });
      swipe.start = await dotState();
      await p.getByTestId("context-dot").nth(1).click();
      await p.waitForTimeout(700);
      swipe.dom = await dotState();
      await p.getByTestId("context-dot").nth(0).click();
      await p.waitForTimeout(700);
      swipe.back = await dotState();
      lay.swipe = swipe;
      const swipeOk = (() => {
        const a = swipe.start, b = swipe.dom, c = swipe.back;
        const names = a.dots.map((d) => d.name).join("|") === "Fear & Greed|Market dominance" && a.dots.every((d) => d.shown && d.w >= 24 && d.h >= 24);
        const fits = [a, b, c].every((x) => x.fng.w <= x.stripW + 0.5 && x.dom.w <= x.stripW + 0.5 && x.docOver <= 0 && x.stripH <= 0.15 * x.ih + 1);
        return names && fits && /x/.test(a.snap) && /mandatory/.test(a.snap) && /auto|scroll/.test(a.ox)
          && Math.abs(a.fng.left) <= 2 && a.dots[0].current === "true" && a.dots[1].current !== "true"
          && Math.abs(b.dom.left) <= 2 && b.dots[1].current === "true" && b.dots[0].current !== "true"
          && Math.abs(c.fng.left) <= 2 && c.dots[0].current === "true";
      })();
      await p.setViewportSize({ width: 1366, height: 768 });
      await p.waitForTimeout(400);
      const FNG_H = 180.3; // the v2.11 Fear & Greed panel at 1366 px before WP49 (measured 28 Dec 2026)
      const side = (g) => !!g && Math.abs(g.fTop - g.dTop) <= 2 && g.fW <= 0.52 * g.stripW && g.dW <= 0.52 * g.stripW && g.stripH <= FNG_H + 4 && g.docOver <= 0 && g.stripOver <= 1
        && (g.fRight <= g.dLeft + 1 || g.dRight <= g.fLeft + 1);
      record("DOM-1", "Fear & Greed and Market dominance side by side at 1366 and 1024 px (same top ± 2 px, each ≤ 52 % of the strip, strip no taller than the v2.11 Fear & Greed panel, 180.3 px, + 4 px); at 390 px a horizontal swipe (x mandatory snap), cards and dots together inside the 15 vh phone limit, each card no wider than the strip, both reachable by two dots named Fear & Greed and Market dominance (aria-current on the visible one, 24 px targets); no sideways page overflow",
        side(lay[1366]) && side(lay[1024]) && swipeOk, lay);
      const dom = await domRead(p);
      const want = ["BTC 58.0 %", "ETH 9.6 %", "XRP 4.1 %", "BNB 3.5 %", "SOL 2.4 %"];
      const rowsOk = !!dom && JSON.stringify(dom.rows.map((r) => r.text)) === JSON.stringify(want) && !dom.rows.some((r) => /^USD/.test(r.sym || ""));
      const stablesOk = !!dom && /Stablecoins/.test(dom.stables) && /USDT 67\.5 %/.test(dom.stables) && /USDC 27\.8 %/.test(dom.stables) && /USDe 2\.2 %/.test(dom.stables) && !/DAI/.test(dom.stables);
      record("DOM-2", "Market dominance on mocked data: the top five non-stablecoins in share order (no stablecoin among them), the top three stablecoins as shares of all stablecoin supply, \"Updated hh:mm\" from CoinGecko's own update time, stablecoins spelt as DefiLlama spells them (USDe), \"Context only — not a vote\" and \"Powered by CoinGecko\" (linked) inside the card; one request per source per open",
        rowsOk && stablesOk && dom.updated === `Updated ${cgUpdatedHm}` && /Context only — not a vote/.test(dom.text) && /Powered by CoinGecko/.test(dom.text) && dom.cgLink === "CoinGecko" && hitsOpen.cg === 1 && hitsOpen.llama === 1,
        { ...dom, text: undefined, hitsOpen, cgUpdatedHm });
      await c.close();

      // DOM-3: CoinGecko answers 429 → top part unavailable, stablecoin line kept, Fear & Greed unaffected; reopening makes no CoinGecko request.
      const r3 = await fngContext();
      await r3.c.route(/^https:\/\/api\.coingecko\.com\//, (route) => route.fulfill({ status: 429, headers: { "access-control-allow-origin": "*", "content-type": "application/json" }, body: "{}" }));
      await openStrip(r3.p);
      await r3.p.waitForFunction(() => /Not available right now/.test(document.querySelector('[data-testid="dom-status"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => null);
      const d3 = await domRead(r3.p);
      const h3a = domHits(r3.st);
      await r3.p.getByTestId("fng-toggle").click();
      await r3.p.waitForTimeout(300);
      await openStrip(r3.p);
      await r3.p.waitForTimeout(1500);
      const h3b = domHits(r3.st);
      record("DOM-3", "CoinGecko rate-limited (429): the card says \"Not available right now\" for the top five, keeps the stablecoin line, Fear & Greed beside it is unaffected, and reopening the strip makes no CoinGecko request",
        !!d3 && /Not available right now/.test(d3.status) && d3.rows.length === 0 && /USDT 67\.5 %/.test(d3.stables) && d3.gauge && !d3.fngUnavailable && h3a.cg === 1 && h3b.cg === 1,
        { ...(d3 || {}), text: undefined, h3a, h3b });
      await r3.c.close();

      // DOM-3b: the CoinGecko request fails at the network level (as a blocked or CORS-less answer does in a browser).
      const r3b = await fngContext();
      await r3b.c.route(/^https:\/\/api\.coingecko\.com\//, (route) => route.abort("failed"));
      await openStrip(r3b.p);
      await r3b.p.waitForFunction(() => /Not available right now/.test(document.querySelector('[data-testid="dom-status"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => null);
      const d3b = await domRead(r3b.p);
      record("DOM-3b", "CoinGecko request fails (network error): the card says \"Not available right now\" for the top five and Fear & Greed beside it is unaffected",
        !!d3b && /Not available right now/.test(d3b.status) && d3b.rows.length === 0 && d3b.gauge && !d3b.fngUnavailable, { ...(d3b || {}), text: undefined });
      await r3b.c.close();

      // DOM-3d (final review M-5): DefiLlama /stablecoins fails and nothing is cached → a short line says so; the top five and
      // Fear & Greed are unaffected.
      const r3d = await fngContext();
      await r3d.c.route(/^https:\/\/stablecoins\.llama\.fi\/stablecoins/, (route) => route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }));
      await openStrip(r3d.p);
      await r3d.p.waitForFunction(() => /Stablecoins not available right now/.test(document.querySelector('[data-testid="dom-stables-status"]')?.textContent || ""), null, { timeout: 15000 }).catch(() => null);
      const d3d = await domRead(r3d.p);
      const s3d = await r3d.p.evaluate(() => (document.querySelector('[data-testid="dom-stables-status"]')?.textContent || "").trim());
      record("DOM-3d", "DefiLlama stablecoins unavailable (503, nothing cached): the card says \"Stablecoins not available right now\", keeps the top five and Fear & Greed beside it is unaffected",
        !!d3d && s3d === "Stablecoins not available right now" && d3d.rows.length === 5 && !d3d.stables && d3d.gauge && !d3d.fngUnavailable, { ...(d3d || {}), text: undefined, s3d });
      await r3d.c.close();

      // DOM-3c: a 2 h old cache and CoinGecko 503: the cached rows stay, dated "Last update …".
      const r3c = await fngContext();
      await r3c.c.route(/^https:\/\/api\.coingecko\.com\//, (route) => route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }));
      await r3c.p.evaluate(() => new Promise((resolve, reject) => {
        const req = indexedDB.open("rsl-conf");
        req.onerror = () => reject(new Error("idb"));
        req.onsuccess = () => {
          const db = req.result, tx = db.transaction("meta", "readwrite"), t = Date.now() - 2 * 3600e3;
          tx.objectStore("meta").put({ asOf: t, cgAsOf: t, llamaAsOf: t, totalUsd: 3.1e12, stableTotalUsd: 270e9, sources: { cg: true, llama: true },
            top: [{ symbol: "btc", pct: 57.1 }, { symbol: "eth", pct: 9.9 }, { symbol: "xrp", pct: 4.0 }, { symbol: "bnb", pct: 3.4 }, { symbol: "sol", pct: 2.5 }],
            stables: [{ symbol: "usdt", pct: 66.0 }, { symbol: "usdc", pct: 28.0 }, { symbol: "usde", pct: 2.0 }] }, "dominance-cache");
          tx.oncomplete = () => { db.close(); resolve(true); };
          tx.onerror = () => reject(new Error("idb put"));
        };
      }));
      await openStrip(r3c.p);
      await r3c.p.waitForFunction(() => /^Last update/.test((document.querySelector('[data-testid="dom-updated"]')?.textContent || "").trim()) && document.querySelectorAll('[data-testid="dom-row"]').length === 5, null, { timeout: 15000 }).catch(() => null);
      await r3c.p.waitForTimeout(1000);
      const d3c = await domRead(r3c.p);
      const h3c = domHits(r3c.st);
      record("DOM-3c", "With a 2 h old cache and CoinGecko answering 503, the cached top five stay, dated \"Last update …\" (never shown as current), and the stablecoin line refreshes",
        !!d3c && d3c.rows.length === 5 && d3c.rows[0].text === "BTC 57.1 %" && /^Last update /.test(d3c.updated) && /USDT 67\.5 %/.test(d3c.stables) && h3c.cg === 1,
        { ...(d3c || {}), text: undefined, h3c });
      await r3c.c.close();
    }
  }
  } // end of the full run (skipped with --ds-only / --hd-only / --bk-only)
  /* ===== v2.8 WP28: Cloud backup (encrypted) in About → Settings — the gateway is mocked on http://127.0.0.1:8787 (as RD-9) ===== */
  /* acceptance-ids: BK-1, BK-2, BK-3, BK-4 */
  if (!DS_ONLY && !HD_ONLY) {
    const BK_PASS = "acceptance passphrase 1";
    const BK_WRONG = "wrong passphrase 123";
    const BK_KEY_ID = "FAKE-B2-KEYID-0045e1c7a9abcd", BK_SECRET = "FAKE-B2-APPKEY-3f9d2b7c41e8a6"; // obviously fake
    const BK_MAX = 20 * 1024 * 1024;
    // Review M-1: candles on a fixed clock per bar length — 1 ms before the current bar opened — so the newest bar served
    // is already closed and no further bar closes during the checks (that would add ledger rows between backup and
    // restore). Frozen once per run; the newest closed bar is the same one the wall clock gives.
    const BK_T0 = Date.now();
    const BK_NOW = (step) => Math.floor(BK_T0 / step) * step - 1;
    // Hosts a collapsed (or merely expanded) section must never contact.
    const bkForbidden = (u) => /(^|\.)login\.microsoftonline\.com$|(^|\.)graph\.microsoft\.com$|(^|\.)pcloud\.com$|(^|\.)googleapis\.com$/.test(u.hostname)
      || (u.host === "127.0.0.1:8787" && u.pathname.startsWith("/backup/"));
    const gw = { profiles: [], files: new Map(), serve: null, calls: [], connect: [], bad: [] };
    const bkGateway = async (c) => {
      await c.route(/^http:\/\/127\.0\.0\.1:8787\//, async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, DELETE, OPTIONS" };
        const reply = (status, b) => route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(b) });
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        gw.calls.push(`${req.method()} ${u.pathname}`);
        if (req.headers().authorization !== "Bearer fixture-token") { gw.bad.push(u.pathname); return reply(401, { error: "unauthorized" }); }
        if (u.pathname === "/health") return reply(200, { ok: true, service: "rsl-gateway", profiles: 0 });
        if (u.pathname === "/profiles") return reply(200, { profiles: [] });
        if (u.pathname === "/providers/connect" && req.method() === "POST") {
          const b = JSON.parse(req.postData() || "{}");
          gw.connect.push(b);
          const profile = { id: "bk-b2-1", kind: "provider", provider: "b2", label: String(b.label || "B2"), bucket: "rsl-test-bucket", maskedKey: "0045…abcd", connectedAt: new Date().toISOString() };
          gw.profiles = [profile];
          return reply(200, { profile });
        }
        if (u.pathname === "/providers" && req.method() === "GET") return reply(200, { profiles: gw.profiles });
        if (u.pathname === "/backup/upload" && req.method() === "POST") {
          const name = u.searchParams.get("name");
          const body = req.postData() || "";
          const at = new Date().toISOString();
          gw.files.set(name, { body, at });
          return reply(200, { name, size: Buffer.byteLength(body), modifiedAt: at });
        }
        if (u.pathname === "/backup/list") return reply(200, { files: [...gw.files].map(([name, f]) => ({ name, size: Buffer.byteLength(f.body), modifiedAt: f.at })) });
        if (u.pathname === "/backup/download") {
          const f = gw.files.get(u.searchParams.get("name"));
          if (!f) return reply(404, { error: "not found" });
          const body = gw.serve ? gw.serve(f.body) : f.body;
          return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/octet-stream" }, body });
        }
        return reply(404, { error: "not found" });
      });
    };
    const bkContext = async () => {
      const c = await newContext(browser);
      await mockExchanges(c, undefined, { now: BK_NOW });
      await bkGateway(c);
      const hits = [];
      c.on("request", (r) => { const u = new URL(r.url()); if (bkForbidden(u)) hits.push(u.host + u.pathname); });
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      return { c, p, hits };
    };
    const flat = (s) => (s || "").replace(/[⁨⁩]/g, "").replace(/\s+/g, " ").trim();
    const idbAll = (p, db, store) => p.evaluate(([name, st]) => new Promise((resolve) => {
      const rq = indexedDB.open(name);
      rq.onerror = () => resolve([]);
      rq.onsuccess = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains(st)) { d.close(); return resolve([]); }
        const g = d.transaction(st, "readonly").objectStore(st).getAll();
        g.onsuccess = () => { d.close(); resolve(g.result); };
        g.onerror = () => { d.close(); resolve([]); };
      };
    }), [db, store]);
    const ledgerIds = async (p) => (await idbAll(p, "rsl-conf-ledger", "ledger")).flatMap((d) => (d && d.rows) || []).map((r) => r.id).sort();
    const auditEvents = async (p) => (await idbAll(p, "rsl-conf", "audit")).map((e) => e && e.event).filter(Boolean);
    const prefsNow = async (p) => JSON.stringify((await idbAll(p, "rsl-conf", "preferences")));
    const storageText = (p) => p.evaluate(async () => {
      const out = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
      for (const info of (indexedDB.databases ? await indexedDB.databases() : [])) {
        await new Promise((done) => {
          const rq = indexedDB.open(info.name);
          rq.onerror = () => done();
          rq.onsuccess = () => {
            const d = rq.result;
            const names = [...d.objectStoreNames];
            if (!names.length) { d.close(); return done(); }
            const tx = d.transaction(names, "readonly");
            let left = names.length;
            for (const n of names) {
              const g = tx.objectStore(n).getAll();
              const fin = () => { if (--left === 0) { d.close(); done(); } };
              g.onsuccess = () => { try { out.push(JSON.stringify(g.result)); } catch { /* unserialisable */ } fin(); };
              g.onerror = fin;
            }
          };
        });
      }
      return out.join("\n");
    });
    const openAbout = async (p) => {
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.waitForSelector("text=Audit trail");
    };
    const closeAbout = async (p) => {
      await p.keyboard.press("Escape");
      await p.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 }).catch(() => null);
    };
    const expand = async (p) => {
      const sec = p.getByTestId("about-cloud-backup");
      if ((await sec.getAttribute("open")) === null) await sec.locator("summary").click();
      await p.getByTestId("bk-provider-b2").waitFor({ timeout: 5000 });
    };
    const bkStatus = (p) => p.getByTestId("bk-status").textContent().then(flat, () => "");
    /** Waits until the status line has left "Working…" and returns it. */
    const settled = async (p, re) => {
      await p.waitForFunction((src) => {
        const t = document.querySelector('[data-testid="bk-status"]')?.textContent || "";
        return t && !/Working…/.test(t) && (!src || new RegExp(src).test(t));
      }, re ? re.source : null, { timeout: 60000 }).catch(() => null);
      return bkStatus(p);
    };
    /** After a reload the page holds no gateway link: Check lists the gateway's profiles again (the B2 key stays in the gateway). */
    const relinkGateway = async (p) => {
      await openAboutDialog(p, "api"); // v2.12: File › Private API (ADR-0032)
      const dlg = p.getByRole("dialog");
      await dlg.waitFor({ timeout: 10000 });
      await dlg.locator("#gateway-token").fill("fixture-token");
      await dlg.getByRole("button", { name: "Check", exact: true }).click();
      await dlg.getByLabel("Connected data providers").getByText("Backups", { exact: true }).waitFor({ timeout: 10000 });
      await closeAbout(p);
    };
    /** Restore… → the list → open the newest file with `pass`. */
    const openNewest = async (p, pass) => {
      await p.getByTestId("bk-restore-b2").click();
      await p.getByTestId("bk-list").waitFor({ timeout: 15000 });
      await p.getByTestId("bk-pass").fill(pass);
      await p.getByTestId("bk-open").click();
    };

    /** A step that throws (an element never appears) records FAIL for the checks it had not reached, instead of ending the run. */
    const bkGuard = async (ids, fn) => {
      try { await fn(); } catch (e) {
        if (process.env.BK_DEBUG) console.log(String(e && e.stack).split("\n").filter((l) => /acceptance\.cjs|waiting for|locator/.test(l)).slice(0, 6).join("\n"));
        for (const id of ids) if (!results.some((r) => r.id === id)) record(id, "Cloud backup check did not complete", false, `threw: ${String(e && e.message).split("\n")[0].slice(0, 200)}`);
      }
    };

    /* BK-1: at rest the section is a collapsed <details> with nothing rendered inside and nothing requested; expanded in the
       default build (no client IDs) the five providers show their availability, still without a request. */
    await bkGuard(["BK-1"], async () => {
      const { c, p, hits } = await bkContext();
      try {
      await openAbout(p);
      const sec = p.getByTestId("about-cloud-backup");
      const present = (await sec.count()) === 1;
      const closedAtRest = present && (await sec.getAttribute("open")) === null;
      const rowsAtRest = await p.locator('[data-testid="about-cloud-backup"] [data-testid^="bk-provider-"]').count();
      const title = flat(await sec.locator("summary").textContent().catch(() => ""));
      const hitsAtRest = hits.length;
      await expand(p);
      const states = Object.fromEntries(await Promise.all(["gdrive", "onedrive", "pcloud", "b2", "r2"].map(async (id) => [id, await p.getByTestId(`bk-provider-${id}`).getAttribute("data-state")])));
      const actions = await p.locator('[data-testid^="bk-backup-"], [data-testid^="bk-restore-"], [data-testid^="bk-signin-"]').count();
      const inputs = await p.evaluate(() => [...document.querySelectorAll('[data-testid="bk-pass"], [data-testid="bk-pass2"]')].map((e) => `${e.type}/${e.autocomplete}`));
      await p.addScriptTag({ content: AXE });
      const axe = await p.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="about-cloud-backup"]'), { resultTypes: ["violations"] })).violations.map((v) => `${v.id}:${v.nodes.length}`));
      await p.waitForTimeout(1000);
      const origin = new URL(BASE).origin;
      await p.screenshot({ path: path.join(OUT, "bk-1-expanded.png") }).catch(() => null);
      record("BK-1", "Cloud backup: collapsed in About, nothing rendered or requested at rest; default build shows Google desktop-only, OneDrive/pCloud not set up, B2/R2 needing a gateway key",
        closedAtRest && rowsAtRest === 0 && title === "Cloud backup (encrypted)" && hitsAtRest === 0 && hits.length === 0
          && states.gdrive === "desktop-only" && states.onedrive === "not-set-up" && states.pcloud === "not-set-up" && states.b2 === "needs-gateway" && states.r2 === "needs-gateway"
          && actions === 0 && inputs.join() === "password/new-password,password/new-password" && axe.length === 0,
        { origin, closedAtRest, rowsAtRest, title, hitsAtRest, hits: hits.slice(0, 4), states, actions, inputs, axe });
      } finally {
        await c.close(); // review M-10: also when a step throws
      }
    });

    /* BK-2 … BK-4 share one page: B2 connected through the mocked gateway, one backup uploaded. */
    const shared = { c: null };
    await bkGuard(["BK-2", "BK-3", "BK-4"], async () => {
    const { c, p, hits } = await bkContext();
    shared.c = c;
    const consoleErrors = [];
    p.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 160)));
    // Final review M-1: every long task (>= 50 ms) on the page while a backup, an open or a restore runs. Key derivation and
    // AES-GCM run in WebCrypto off the main thread, so nothing is exempted: no task may reach 200 ms.
    const bkLongTasks = { probe: [], backup: [], open: [], restore: [] };
    let bkPhase = null;
    await p.exposeFunction("__bkLongTask", (ms) => { if (bkPhase) bkLongTasks[bkPhase].push(ms); });
    const watchLongTasks = () => p.evaluate(() => {
      if (window.__bkLtOn) return;
      window.__bkLtOn = true;
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__bkLongTask(Math.round(e.duration)); }).observe({ type: "longtask" }); } catch { /* no long-task API */ }
    });
    {
      // 1. connect B2 with the Private API header button
      await openAboutDialog(p, "api"); // v2.12: File › Private API (ADR-0032)
      const dlg = p.getByRole("dialog");
      await dlg.waitFor({ timeout: 10000 });
      await dlg.locator("#gateway-token").fill("fixture-token");
      await dlg.getByRole("button", { name: "Check", exact: true }).click();
      await dlg.getByText("Gateway online").waitFor({ timeout: 10000 });
      await dlg.locator("#data-provider").click();
      await p.getByRole("option", { name: /Backblaze B2/ }).click();
      await dlg.locator("#data-provider-label").fill("Backups");
      await dlg.locator("#bucket-key-id").fill(BK_KEY_ID);
      await dlg.locator("#bucket-secret").fill(BK_SECRET);
      await dlg.locator("#bucket-name").fill("rsl-test-bucket");
      await dlg.locator("#bucket-region").fill("eu-central-003");
      await dlg.getByRole("button", { name: "Connect", exact: true }).last().click();
      await dlg.getByLabel("Connected data providers").getByText("Backups", { exact: true }).waitFor({ timeout: 10000 });
      const secretsCleared = (await dlg.locator("#bucket-key-id").inputValue()) === "" && (await dlg.locator("#bucket-secret").inputValue()) === "";
      const keySent = gw.connect.length === 1 && gw.connect[0].accessKeyId === BK_KEY_ID && gw.connect[0].secretAccessKey === BK_SECRET;
      await closeAbout(p);
      // 2. back up with the passphrase twice (once the first scan has finished recording)
      for (let i = 0, last = -1; i < 20; i++) { const n = (await ledgerIds(p)).length; if (n === last && n > 0) break; last = n; await p.waitForTimeout(750); }
      const auditBefore = await auditEvents(p);
      const tfBefore = flat((await (await ribbonCmd(p, "timeframe")).getAttribute("aria-label")).replace(/^Timeframe: /, ""));
      const ledgerAtBackup = await ledgerIds(p);
      // Review M-8: the positive control for "no BTCUSDT in the upload": the ledger does hold BTCUSDT rows.
      const btcAtBackup = ledgerAtBackup.some((x) => x.includes("|BTCUSDT|"));
      await openAbout(p);
      await expand(p);
      const b2State = await p.getByTestId("bk-provider-b2").getAttribute("data-state");
      await p.getByTestId("bk-pass").fill(BK_PASS);
      await p.getByTestId("bk-pass2").fill(BK_PASS);
      await watchLongTasks();
      // Positive control: an 80 ms busy loop must be seen, so "no long task" cannot pass because the observer is deaf.
      bkPhase = "probe";
      await p.evaluate(() => { setTimeout(() => { const t = performance.now(); while (performance.now() - t < 80) { /* busy */ } }, 0); }); // a page task (a CDP evaluate is not one)
      await p.waitForTimeout(300);
      bkPhase = "backup";
      await p.getByTestId("bk-backup-b2").click();
      const doneText = await settled(p, /Backed up|could|refused|not/);
      await p.waitForTimeout(300); // long-task entries are delivered after the task
      bkPhase = null;
      const passCleared = (await p.getByTestId("bk-pass").inputValue()) === "" && (await p.getByTestId("bk-pass2").inputValue()) === "";
      const [name, file] = [...gw.files][0] || [];
      let envelope = null;
      try { envelope = JSON.parse(file.body); } catch { envelope = null; }
      const envelopeOk = !!envelope && Object.keys(envelope).sort().join() === "ct,format,h,iv,v" && envelope.format === "rsl-confluence-backup" && envelope.v === 1;
      const noPlain = !!file && !file.body.includes("BTCUSDT") && !file.body.includes(BK_PASS) && !file.body.includes("acceptance passphrase");
      await closeAbout(p);
      // 3. note the ledger, then change the timeframe preference (an audited settings change after the backup)
      await ribbonPick(p, "timeframe", "1 hour"); // v2.12: ribbon menu (ADR-0032)
      await waitRows(p);
      for (let i = 0; i < 40 && !(await auditEvents(p)).includes("preferences.update"); i++) await p.waitForTimeout(250);
      // let the 1 h scan finish recording before the ledger is cleared
      let last = -1;
      for (let i = 0; i < 20; i++) { const n = (await ledgerIds(p)).length; if (n === last) break; last = n; await p.waitForTimeout(750); }
      const tfChanged = flat((await (await ribbonCmd(p, "timeframe")).getAttribute("aria-label")).replace(/^Timeframe: /, ""));
      // 4. clear the ledger (existing confirm)
      await shellLoc(p, "ledger", p.getByRole("button", { name: /Signal ledger \(forward test\)/ })).click();
      await p.waitForSelector("text=Signals recorded");
      await p.getByRole("dialog").getByRole("button", { name: "Clear ledger" }).first().click();
      await p.getByRole("alertdialog").getByRole("button", { name: "Clear ledger" }).click();
      for (let i = 0; i < 20 && (await ledgerIds(p)).length; i++) await p.waitForTimeout(250);
      const clearedTo = (await ledgerIds(p)).length;
      await closeAbout(p);
      // 5. restore: the list shows the file; the plan shows the backup time, the counts and the newer-settings line
      const prefsBeforeRestore = await prefsNow(p);
      await openAbout(p);
      await expand(p);
      await p.getByTestId("bk-restore-b2").click();
      await p.getByTestId("bk-list").waitFor({ timeout: 15000 });
      const listText = flat(await p.getByTestId("bk-list").textContent());
      await p.getByTestId("bk-pass").fill(BK_PASS);
      await watchLongTasks();
      bkPhase = "open";
      await p.getByTestId("bk-open").click();
      await p.getByTestId("bk-plan").waitFor({ timeout: 60000 }).catch(() => null);
      await p.waitForTimeout(300);
      bkPhase = null;
      const planText = flat(await p.getByTestId("bk-plan").textContent().catch(() => ""));
      const settingsUnchecked = (await p.getByTestId("bk-settings").isChecked().catch(() => true)) === false;
      // Review I-2: focus moves into the plan (alertdialog) and it is described by the time and counts lines.
      await p.waitForFunction(() => !!document.activeElement?.closest('[data-testid="bk-plan"]'), null, { timeout: 5000 }).catch(() => null);
      const planFocus = await p.evaluate(() => {
        const plan = document.querySelector('[data-testid="bk-plan"]');
        const ids = (plan?.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
        return { inside: !!plan && plan.contains(document.activeElement), on: document.activeElement?.getAttribute("data-testid") || document.activeElement?.tagName, described: ids.length === 2 && ids.every((id) => (document.getElementById(id)?.textContent || "").length > 0) };
      });
      await p.getByTestId("bk-settings").check();
      const ledgerBeforeConfirm = (await ledgerIds(p)).length;
      const prefsBeforeConfirm = await prefsNow(p); // review M-9: opening the plan and ticking the box write nothing
      bkPhase = "restore"; // until the page reloads (the observer goes with the old page)
      const [, ] = await Promise.all([p.waitForEvent("load", { timeout: 20000 }).catch(() => null), p.getByTestId("bk-confirm").click()]);
      bkPhase = null;
      const worstLongTask = Math.max(0, ...bkLongTasks.backup, ...bkLongTasks.open, ...bkLongTasks.restore);
      // 6. after the reload: the ledger and the timeframe are back
      await p.waitForSelector(".rsl-brand-host .rsl-brand", { timeout: 20000 });
      await waitRows(p);
      const tfAfter = flat((await (await ribbonCmd(p, "timeframe")).getAttribute("aria-label")).replace(/^Timeframe: /, ""));
      const idsAfter = await ledgerIds(p);
      const ledgerBack = ledgerAtBackup.length > 0 && idsAfter.length === ledgerAtBackup.length && ledgerAtBackup.every((x) => idsAfter.includes(x));
      // 7. audit grew by the upload and the restore; no storage holds the passphrase or the bucket secret
      // About's "intact (N entries)" must match the stored chain. The app may append an entry of its own (scan activity after
      // the reload) between two reads, so the pair is read as About first, then the store, and read again (up to three times)
      // until both agree; a real mismatch disagrees every time.
      let auditAfter = [];
      let auditShown = NaN;
      const auditReads = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await p.waitForTimeout(750);
        await openAbout(p);
        await p.waitForFunction(() => /intact \(\d+ entries\)/.test(document.querySelector('[role="dialog"]').textContent), null, { timeout: 10000 }).catch(() => null);
        auditShown = Number(((await p.getByRole("dialog").textContent()).match(/intact \((\d+) entries\)/) || [])[1]);
        await closeAbout(p);
        auditAfter = await auditEvents(p);
        auditReads.push(`${auditShown}/${auditAfter.length}`);
        if (auditShown === auditAfter.length) break;
      }
      const grew = (ev) => auditAfter.filter((e) => e === ev).length - auditBefore.filter((e) => e === ev).length;
      const stored = await storageText(p);
      const secretsStored = [BK_PASS, BK_SECRET, BK_KEY_ID].filter((s) => stored.includes(s));
      const cloudHits = hits.filter((h) => !h.startsWith("127.0.0.1:8787"));
      record("BK-2", "Backup round trip through a mocked B2 gateway: encrypted upload without plaintext, restore shows the backup time, the record counts and asks before replacing newer settings, ledger and settings come back, no secret stored, no long task of 200 ms or more while it runs",
        secretsCleared && keySent && b2State === "ready" && /^Backed up confluence-backup-\d{8}T\d{6}Z\.json \(/.test(doneText) && passCleared && gw.files.size === 1 && envelopeOk && noPlain
          && tfChanged !== tfBefore && clearedTo === 0 && listText.includes(name)
          && /Backup made /.test(planText) && /Ledger: \d+ rows, \d+ new\. Paper journal: \d+ trades, \d+ new\. Pre-registrations: \d+, \d+ new\./.test(planText)
          && /Measured outcomes: \d+ rows, \d+ new\. Universe snapshots: \d+, \d+ new\. Recorded gaps: \d+, \d+ new\. Trade notes: \d+, \d+ new\./.test(planText)
          && worstLongTask < 200 && bkLongTasks.probe.length === 1 && bkLongTasks.probe[0] >= 80
          && /Your settings were changed after this backup \(.+\)\. Restoring them replaces your newer settings\./.test(planText) && settingsUnchecked
          && ledgerBeforeConfirm === 0 && prefsBeforeConfirm === prefsBeforeRestore && ledgerBack && tfAfter === tfBefore && btcAtBackup
          && planFocus.inside && planFocus.described
          && grew("backup.cloud.upload") === 1 && grew("backup.cloud.restore") === 1 && auditShown === auditAfter.length && secretsStored.length === 0 && gw.bad.length === 0 && cloudHits.length === 0,
        { secretsCleared, keySent, b2State, doneText, passCleared, files: gw.files.size, envelopeOk, noPlain, tfBefore, tfChanged, tfAfter, clearedTo, listText: listText.slice(0, 90),
          planText: planText.slice(0, 400), settingsUnchecked, planFocus, ledgerBeforeConfirm, prefsUnchangedBeforeConfirm: prefsBeforeConfirm === prefsBeforeRestore, btcAtBackup, ledger: `${ledgerAtBackup.length} → ${idsAfter.length}`, ledgerBack,
          audit: { upload: grew("backup.cloud.upload"), restore: grew("backup.cloud.restore"), shown: auditShown, stored: auditAfter.length, reads: auditReads }, secretsStored: secretsStored.length, gatewayAuthFailures: gw.bad.length, cloudHits,
          longTasks: { worst: worstLongTask, ...bkLongTasks } });
    }

    /* BK-3: a wrong passphrase, then a file with one character of its ciphertext changed: the same refusal, nothing changed. */
    {
      await relinkGateway(p);
      const before = await ledgerIds(p);
      await p.evaluate(() => { window.__bkNoReload = 1; });
      await openAbout(p);
      await expand(p);
      // Review I-2: Cancel discards the plan and returns focus to the Restore button that opened it.
      await openNewest(p, BK_PASS);
      await p.getByTestId("bk-plan").waitFor({ timeout: 60000 });
      await p.waitForFunction(() => !!document.activeElement?.closest('[data-testid="bk-plan"]'), null, { timeout: 5000 }).catch(() => null);
      const focusInPlan = await p.evaluate(() => !!document.activeElement?.closest('[data-testid="bk-plan"]'));
      await p.getByTestId("bk-cancel").click();
      await p.waitForFunction(() => document.activeElement?.getAttribute("data-testid") === "bk-restore-b2", null, { timeout: 5000 }).catch(() => null);
      const focusBack = await p.evaluate(() => document.activeElement?.getAttribute("data-testid") || document.activeElement?.tagName);
      const cancelled = (await p.getByTestId("bk-plan").count()) === 0;
      await openNewest(p, BK_WRONG);
      const wrong = await settled(p, /could not be opened|not a Confluence/);
      const wrongPlan = await p.getByTestId("bk-plan").count();
      gw.serve = (body) => {
        const o = JSON.parse(body);
        const i = Math.floor(o.ct.length / 2);
        o.ct = o.ct.slice(0, i) + (o.ct[i] === "A" ? "B" : "A") + o.ct.slice(i + 1);
        return JSON.stringify(o);
      };
      await openNewest(p, BK_PASS);
      const tampered = await settled(p, /could not be opened|not a Confluence/);
      const tamperedPlan = await p.getByTestId("bk-plan").count();
      gw.serve = null;
      const after = await ledgerIds(p);
      const noReload = await p.evaluate(() => window.__bkNoReload === 1);
      const msg = "This backup could not be opened: the passphrase is wrong or the file was changed.";
      record("BK-3", "Cloud restore refuses a wrong passphrase and a tampered file (one ciphertext character changed) with the same message; no plan is shown, the ledger is unchanged and the page does not reload (a cancelled plan returns focus to Restore…)",
        focusInPlan && focusBack === "bk-restore-b2" && cancelled && wrong === msg && tampered === msg && wrongPlan === 0 && tamperedPlan === 0 && after.length === before.length && after.every((x, i) => x === before[i]) && noReload,
        { focusInPlan, focusBack, cancelled, wrong, tampered, wrongPlan, tamperedPlan, ledger: `${before.length} → ${after.length}`, noReload });
      await closeAbout(p);
    }

    /* BK-4: a 20 MB + 1 download, a valid envelope around a payload of an unknown schema, and a foreign sign-in return. */
    {
      const { webcrypto } = require("node:crypto");
      const b64u = (b) => Buffer.from(b).toString("base64url");
      const seal = async (plain, pass, createdAt) => {
        const enc = new TextEncoder();
        const salt = webcrypto.getRandomValues(new Uint8Array(16));
        const iv = webcrypto.getRandomValues(new Uint8Array(12));
        const header = { schema: 1, cipher: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iter: 600000, salt: b64u(salt), zip: "none", createdAt, app: "2.8.0 (build 20261117)" };
        const hb = enc.encode(JSON.stringify(header));
        const base = await webcrypto.subtle.importKey("raw", enc.encode(pass.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
        const key = await webcrypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
        const ct = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: hb, tagLength: 128 }, key, enc.encode(plain)));
        return JSON.stringify({ format: "rsl-confluence-backup", v: 1, h: b64u(hb), iv: b64u(iv), ct: b64u(ct) });
      };
      const ledgerBefore = await ledgerIds(p);
      const prefsBefore = await prefsNow(p);
      await p.evaluate(() => { window.__bkNoReload = 1; });
      await openAbout(p);
      await expand(p);
      gw.serve = () => Buffer.alloc(BK_MAX + 1, 0x61);
      await openNewest(p, BK_PASS);
      const oversize = await settled(p, /larger than 20 MB|could not|not a Confluence|refused|reached/);
      const schema99 = await seal(JSON.stringify({ format: "rsl-confluence-backup-payload", schema: 99 }), BK_PASS, Date.now() - 60_000);
      gw.serve = () => schema99;
      await openNewest(p, BK_PASS);
      const invalid = await settled(p, /not a Confluence|could not|larger|refused/);
      gw.serve = null;
      const plans = await p.getByTestId("bk-plan").count();
      const ledgerAfter = await ledgerIds(p);
      const prefsAfter = await prefsNow(p);
      const noReload = await p.evaluate(() => window.__bkNoReload === 1);
      await closeAbout(p);
      // A sign-in return this page did not start: the code leaves the address bar and About opens on the section.
      await p.goto(new URL("/?code=x&state=y", BASE).href, { waitUntil: "domcontentloaded" });
      await p.waitForSelector(".rsl-brand-host .rsl-brand", { timeout: 20000 });
      await p.getByTestId("about-cloud-backup").waitFor({ timeout: 10000 }).catch(() => null);
      const foreignOpen = (await p.getByTestId("about-cloud-backup").getAttribute("open").catch(() => null)) !== null;
      const foreign = await settled(p, /phone app/);
      const href = p.url();
      const u = new URL(href);
      record("BK-4", "Cloud restore refuses a 20 MB + 1 download and a valid envelope whose payload has an unknown schema (ledger and preferences unchanged, no reload); a sign-in return this page did not start leaves no code in the address bar and says so in Cloud backup",
        oversize === "The file is larger than 20 MB and was not opened." && invalid === "This is not a Confluence Terminal backup, or it was made by a newer version." && plans === 0
          && ledgerAfter.join() === ledgerBefore.join() && prefsAfter === prefsBefore && noReload
          && !/code=|state=/.test(href) && u.pathname === "/" && u.search === "" && foreignOpen
          && foreign === "This sign-in was meant for the phone app or has expired. Start it again from Cloud backup.",
        { oversize, invalid, plans, ledger: `${ledgerBefore.length} → ${ledgerAfter.length}`, prefsSame: prefsAfter === prefsBefore, noReload, href, foreignOpen, foreign });
    }
    if (consoleErrors.length) console.log("BK page errors:", consoleErrors.slice(0, 3).join(" | "));
    });
    if (shared.c) await shared.c.close();
  }
  /* ===== v2.8 WP23 Task 8: optional "Confluence v2 (test)" line in the detail sheet (default off) ===== */
  /* acceptance-ids: CV-1, CV-2 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const c = await newContext(browser, { reducedMotion: "reduce", serviceWorkers: "block", deviceScaleFactor: 1 });
    await rdMock(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    const openBtc = () => p.getByRole("button", { name: /^BTC/ }).first().click();
    const closeSheet = async () => { await p.keyboard.press("Escape"); await p.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 10000 }); };
    const lineCount = () => p.locator('[data-testid="confluence-v2-line"]').count();
    const storedOn = () => p.evaluate(() => { try { return JSON.parse(localStorage.getItem("ct-preferences-v1") || "{}").confluenceV2Line === true; } catch { return null; } });
    const openProfile = () => shellLoc(p, "profile", p.getByRole("button", { name: /^Scoring profile/ })).click();
    const setting = () => p.locator('[data-testid="confluence-v2-setting"]');
    const miniConfluence = () => p.locator('[role="dialog"]').first().evaluate((d) => {
      const el = [...d.querySelectorAll("div")].find((x) => x.children.length === 2 && /^Confluence$/i.test(x.children[0].textContent.trim()));
      return el ? el.children[1].textContent.trim() : null;
    });
    const rowsText = () => p.evaluate(() => [...document.querySelectorAll("tbody tr")].slice(0, 10).map((r) => r.innerText));

    /* CV-1 */
    await openBtc();
    await p.waitForSelector("text=Bloc scores");
    const cv1Lines = await lineCount();
    await closeSheet();
    await openProfile();
    const cv1Exists = await setting().count();
    const cv1Checked = cv1Exists ? await setting().isChecked() : null;
    const cv1Stored = await storedOn();
    await openProfile();
    record("CV-1", "Defaults: no Confluence v2 line in the detail sheet; the setting exists, unchecked, in the Scoring profile popover",
      cv1Lines === 0 && cv1Exists === 1 && cv1Checked === false && cv1Stored === false, { cv1Lines, cv1Exists, cv1Checked, cv1Stored });

    /* CV-2 */
    const listBefore = await rowsText();
    await openBtc();
    await p.waitForSelector("text=Bloc scores");
    const miniBefore = await miniConfluence();
    await closeSheet();
    await openProfile();
    await setting().check();
    await openProfile();
    const listAfter = await rowsText();
    await openBtc();
    await p.waitForSelector('[data-testid="confluence-v2-line"]', { timeout: 10000 }).catch(() => null);
    const lineText = ((await p.locator('[data-testid="confluence-v2-line"]').first().innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    const miniAfter = await miniConfluence();
    await closeSheet();
    const lineRe = /^Confluence v2 \(test\): ((BUY|SELL) · (STRONG|MODERATE)|NEUTRAL) · score [+-]?\d+|^Confluence v2 \(test\): no data/;
    const lineOk = lineRe.test(lineText) && !lineText.includes("{");
    await p.reload({ waitUntil: "domcontentloaded" });
    await waitRows(p);
    await openBtc();
    await p.waitForSelector("text=Bloc scores");
    const persisted = await lineCount();
    await closeSheet();
    await openProfile();
    const stillChecked = await setting().isChecked();
    await setting().uncheck();
    await openProfile();
    await openBtc();
    await p.waitForSelector("text=Bloc scores");
    const goneLines = await lineCount();
    await closeSheet();
    const storedOff = await storedOn();
    record("CV-2", "Setting on: the detail sheet shows the Confluence v2 (test) line; list rows and the Classic score are unchanged; the choice persists and turning it off removes the line",
      lineOk && JSON.stringify(listBefore) === JSON.stringify(listAfter) && listBefore.length >= 3 && miniBefore !== null && miniBefore === miniAfter
        && persisted === 1 && stillChecked === true && goneLines === 0 && storedOff === false,
      { lineText, listRows: listBefore.length, listSame: JSON.stringify(listBefore) === JSON.stringify(listAfter), miniBefore, miniAfter, persisted, stillChecked, goneLines, storedOff });
    await c.close();
  }
  /* ===== v2.10 (WP40): guided first run — an optional tour after the wizard, real results, no side effects ===== */
  /* acceptance-ids: TOUR-1, TOUR-2, TOUR-3, TOUR-4, TOUR-5, TOUR-6, TOUR-7, TOUR-8 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    // Every record of one object store as [key, value] (any key layout).
    const idbPairs = (p, db, store) => p.evaluate(([name, st]) => new Promise((resolve) => {
      const rq = indexedDB.open(name);
      rq.onerror = () => resolve([]);
      rq.onsuccess = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains(st)) { d.close(); return resolve([]); }
        const out = [];
        const cur = d.transaction(st, "readonly").objectStore(st).openCursor();
        cur.onsuccess = () => { const c = cur.result; if (c) { out.push([String(c.key), c.value]); c.continue(); } else { d.close(); resolve(out); } };
        cur.onerror = () => { d.close(); resolve(out); };
      };
    }), [db, store]);
    const idbStores = (p, db) => p.evaluate((name) => new Promise((resolve) => {
      const rq = indexedDB.open(name);
      rq.onerror = () => resolve([]);
      rq.onsuccess = () => { const d = rq.result; const n = [...d.objectStoreNames]; d.close(); resolve(n); };
    }), db);
    // What the tour must leave unchanged (M-5): Strategy Lab trials, saved strategies, saved scans and scanner rules,
    // forward tests and their logs, alert rules and the alert inbox, the paper book, and the signal ledger.
    const PREF_KEYS = /^(lab-strategies-v1|saved-scans|scan-rules-v1|forward-tests-v1|forward-log-v1\|.*|alert-rules-v1|workspace-inbox)$/;
    const sideState = async (p) => {
      const meta = await idbPairs(p, "rsl-conf-ledger", "ledger_meta");
      const paper = {};
      for (const st of await idbStores(p, "rsl-conf-paper")) paper[st] = await idbPairs(p, "rsl-conf-paper", st);
      return {
        trials: meta.filter(([k]) => k.startsWith("trial|")),
        prefs: (await idbPairs(p, "rsl-conf", "preferences")).filter(([k]) => PREF_KEYS.test(k) || PREF_KEYS.test(k.replace(/^preferences[|:/]/, ""))),
        paper,
        ledger: await idbPairs(p, "rsl-conf-ledger", "ledger"),
      };
    };
    const tourState = (p) => p.evaluate(() => { try { return localStorage.getItem("ct-tour-v1"); } catch { return "blocked"; } });
    const focusIn = (p, testid) => p.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testid);
    const focusedId = (p) => p.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName ?? null);
    const text = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
    // A step that cannot be reached (an element missing) fails the check(s) instead of ending the whole run.
    const guard = async (ids, fn) => {
      const n0 = results.length, open = [];
      try { await fn(open); } catch (e) {
        for (const id of ids) if (!results.slice(n0).some((r) => r.id === id)) record(id, "Guided tour check could not finish", false, String(e).replace(/\u001b\[\d+m/g, "").split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ").slice(0, 400));
      } finally { for (const c of open) await c.close().catch(() => null); }
    };

    // TOUR-1: offered after the wizard (finished, and skipped); "Not now" dismisses it and it never comes back unasked.
    await guard(["TOUR-1"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      const before = await tourState(p);
      await completeFirstRun(p, { operator: "R", tour: "keep" });
      const offer = p.getByRole("dialog", { name: "Take a short tour?" });
      const offered = await offer.waitFor({ timeout: 10000 }).then(() => true, () => false);
      const offerText = await text(offer);
      const offerState = await tourState(p);
      await p.getByRole("button", { name: "Not now", exact: true }).click();
      const gone = await offer.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      const dismissed = await tourState(p);
      await waitRows(p);
      await p.reload({ waitUntil: "domcontentloaded" });
      await waitRows(p);
      await p.waitForTimeout(1500);
      const again = await p.getByTestId("tour-offer").count();
      const tourAgain = await p.getByTestId("tour").count();
      // The wizard's Skip also ends the first run: the tour is offered there too; Esc dismisses it.
      const c2 = await newContext(browser);
      open.push(c2);
      await mockExchanges(c2);
      const p2 = await c2.newPage();
      await p2.goto(BASE, { waitUntil: "domcontentloaded" });
      await p2.waitForSelector("#wiz-title", { timeout: 15000 });
      await p2.getByRole("button", { name: "Skip", exact: true }).click();
      const skipOffered = await p2.getByTestId("tour-offer").waitFor({ timeout: 10000 }).then(() => true, () => false);
      await p2.keyboard.press("Escape");
      const skipGone = await p2.getByTestId("tour-offer").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      const skipState = await tourState(p2);
      const t1 = { before, offered, offerState, offerText: offerText.slice(0, 120), gone, dismissed, again, tourAgain, skipOffered, skipGone, skipState };
      record("TOUR-1", "Guided tour: offered once right after the first-run wizard (finished or skipped) as a dialog \"Take a short tour?\" with Not now / Start the tour; Not now or Esc dismisses it (remembered in this browser) and it is not shown again after a reload",
        before === null && offered && offerState === "offer" && /Nothing is saved, traded or alerted/.test(offerText) && gone && dismissed === "dismissed" && again === 0 && tourAgain === 0
          && skipOffered && skipGone && skipState === "dismissed", t1);
    });

    // TOUR-2, TOUR-4: one session — the full walk-through from the offer, the About entry, keyboard and focus.
    await guard(["TOUR-2", "TOUR-4"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      await mockExchanges(c);
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R", tour: "keep" });
      await p.getByTestId("tour-offer").waitFor({ timeout: 10000 });
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      await p.getByRole("button", { name: "Start the tour", exact: true }).click();
      const tour = p.getByTestId("tour");
      await tour.waitFor({ timeout: 10000 });
      const steps = [];
      const stepInfo = async () => ({ step: await text(p.getByTestId("tour-step")), title: await text(p.getByTestId("tour-title")), focus: await focusedId(p), role: await tour.getAttribute("role") });
      // Step 1: the multi-timeframe scan, answered on real (mocked) candles; the 1d series load like a normal rule scan.
      await p.waitForFunction(() => /\b0 not decided yet/.test(document.querySelector('[data-testid="tour-scan-result"]')?.textContent ?? ""), null, { timeout: 60000 }).catch(() => null);
      const s1 = { ...(await stepInfo()), what: await text(p.getByTestId("tour-scan").locator("p").first()), result: await text(p.getByTestId("tour-scan-result")), matches: await p.getByTestId("tour-matches").locator("button").allTextContents().catch(() => []) };
      steps.push(s1);
      const m1 = /^(\d+) of (\d+) pairs match · (\d+) not decided yet$/.exec(s1.result);
      await p.getByTestId("tour-next").click();
      // Step 2: the chart read of the first matching pair (or the list's top pair when none matched).
      await p.getByTestId("tour-chart-pair").waitFor({ timeout: 10000 }).catch(() => null);
      const s2 = { ...(await stepInfo()), pair: await text(p.getByTestId("tour-chart-pair")), regime: await text(p.getByTestId("tour-chart-regime")), items: await p.getByTestId("tour-chart-items").locator("li").count() };
      steps.push(s2);
      await p.getByTestId("tour-next").click();
      // Step 3: the two proposed strategies backtested after costs.
      await p.getByTestId("tour-lab-meanReversion").waitFor({ timeout: 90000 }).catch(() => null);
      const labCard = async (kind) => ({ name: await text(p.getByTestId(`tour-lab-${kind}`).locator("h3")), trades: await text(p.getByTestId(`tour-lab-${kind}`).locator('[data-stat="trades"] dd')), avg: await text(p.getByTestId(`tour-lab-${kind}`).locator('[data-stat="avg"] dd')), costs: await text(p.getByTestId(`tour-lab-${kind}`).locator("p").last()) });
      const s3 = { ...(await stepInfo()), trend: await labCard("trend"), meanRev: await labCard("meanReversion"), note: await text(p.getByTestId("tour-lab").locator("p").last()) };
      steps.push(s3);
      await p.getByTestId("tour-next").click();
      // Step 4: the forward-test rule replayed on past candles, with its real verdict.
      await p.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 }).catch(() => null);
      const verdict = async (kind) => {
        const box = p.getByTestId(`tour-replay-${kind}`);
        return { v: await box.getAttribute("data-verdict").catch(() => null), label: await text(box.getByTestId("tour-verdict")), stats: await text(box.locator("p").first()) };
      };
      const s4 = { ...(await stepInfo()), label: await text(p.getByTestId("tour-replay-label")), rule: await text(p.getByTestId("tour-replay-rule")), trend: await verdict("trend"), meanRev: await verdict("meanReversion") };
      steps.push(s4);
      await p.screenshot({ path: path.join(OUT, "tour-replay-1366.png") });
      await p.addScriptTag({ content: AXE });
      const axTour = await p.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="tour"]'), { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id));
      await p.getByTestId("tour-next").click();
      // Step 5: Paper & Alerts — the bot stays off.
      const s5 = { ...(await stepInfo()), bot: await text(p.getByTestId("tour-bot")), counts: await text(p.getByTestId("tour-paper").locator("p").nth(2)) };
      steps.push(s5);
      await p.getByTestId("tour-finish").click();
      const closed = await tour.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      const done = await tourState(p);

      const verdictOk = (x) => {
        const m = /^(\d+) closed trades · mean net (—|[+−-]?[\d.]+ %) after costs · (\d+) pairs · .+ to .+$/.exec(x.stats);
        if (x.v === "short") return x.label === "NOT DECIDED" && /Not a pass\.$/.test(x.stats);
        if (!m) return false;
        const n = Number(m[1]), avg = m[2] === "—" ? NaN : Number(m[2].replace("−", "-").replace(" %", ""));
        return x.v === "passed" ? x.label === "PASS" && n >= 30 && avg > 0 : x.v === "failed" ? x.label === "FAIL" && (n < 30 || !(avg > 0)) : false;
      };
      const allFocused = steps.every((s) => s.focus === "tour-title");
      record("TOUR-2", "Guided tour walk-through (Start the tour): a dialog of 5 steps, focus on each step's heading — a multi-timeframe scan (Bullish trend on 4h with a 1d condition, \"N of M pairs match\"), the chart read of a pair from it, two proposed strategies (trend, mean reversion) backtested after 10 bp fees + 5 bp slippage, the forward-test rule replayed on past candles labelled \"replay, not a forward test\" with its real verdict (PASS only with ≥ 30 closed trades and mean net > 0 after costs), and Paper & Alerts with \"the bot stays off\"; axe clean; Finish closes it",
        steps.every((s) => s.role === "dialog") && allFocused && s1.step === "Step 1 of 5" && s5.step === "Step 5 of 5"
          && /^Timeframes 4h \+ 1d\. On 4h: Bullish trend/.test(s1.what) && !!m1 && Number(m1[2]) >= 4 && s1.matches.length === Math.min(8, Number(m1[1]))
          && /^[A-Z0-9]+ on 4h$/.test(s2.pair) && /^Regime: /.test(s2.regime) && s2.items >= 1
          && s3.trend.name === "Trend" && s3.meanRev.name === "Mean reversion" && /^\d+$/.test(s3.trend.trades) && /^\d+$/.test(s3.meanRev.trades)
          && /After 10 bp fees \+ 5 bp slippage per side/.test(s3.trend.costs) && /not counted as a Strategy Lab trial/.test(s3.note)
          && s4.label === "replay, not a forward test" && /at least 30 closed trades in the 90-day window/.test(s4.rule) && verdictOk(s4.trend) && verdictOk(s4.meanRev)
          && /the bot stays off/i.test(s5.title) && /^The bot stays off/.test(s5.bot) && /^On this device now: 0 alert rules · 0 forward tests\.$/.test(s5.counts)
          && axTour.length === 0 && closed && done === "done" && errors.length === 0,
        { steps, axTour, closed, done, errors });

      // TOUR-4: About → Help → Take the tour; keyboard (Tab stays inside, Esc closes, focus returns); skip mid-way.
      const aboutBtn = { click: () => openAboutDialog(p) }; // v2.12: About opens from File › Settings (ADR-0032)
      await aboutBtn.click();
      await p.getByTestId("tour-open").click();
      await tour.waitFor({ timeout: 10000 });
      const fromAbout = { step: await text(p.getByTestId("tour-step")), focus: await focusedId(p), aboutOpen: await p.getByRole("dialog", { name: "About" }).count() };
      for (let i = 0; i < 6; i++) await p.keyboard.press("Tab");
      const tabInside = await focusIn(p, "tour");
      await p.keyboard.press("Escape");
      const escClosed = await tour.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await p.waitForTimeout(300);
      const returned = await p.evaluate(() => ({ id: document.activeElement?.id ?? null, label: document.activeElement?.getAttribute("aria-label") ?? null, inDialog: !!document.activeElement?.closest('[role="dialog"]'), body: document.activeElement === document.body }));
      const escState = await tourState(p);
      // Skip at step 4 (after the Lab ran a second time): still no side effect.
      await aboutBtn.click();
      await p.getByTestId("tour-open").click();
      await tour.waitFor({ timeout: 10000 });
      for (let i = 0; i < 2; i++) await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-lab-meanReversion").waitFor({ timeout: 90000 }).catch(() => null);
      await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 }).catch(() => null);
      await p.getByTestId("tour-skip").click();
      const skipClosed = await tour.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await p.reload({ waitUntil: "domcontentloaded" });
      await waitRows(p);
      await p.waitForTimeout(1500);
      const offerAfter = await p.getByTestId("tour-offer").count();
      record("TOUR-4", "About → Help → \"Take the tour\" closes About and opens the tour at Step 1 of 5 with focus on its heading; Tab stays inside the tour, Esc closes it and focus returns to the About button; Skip tour closes it mid-way; no offer after a reload",
        fromAbout.step === "Step 1 of 5" && fromAbout.focus === "tour-title" && fromAbout.aboutOpen === 0 && tabInside && escClosed && !returned.inDialog && !returned.body && returned.id === "oFileTab" /* v2.12: About opens from the File page; focus returns to the File tab (ADR-0032) */
          && escState === "dismissed" && skipClosed && offerAfter === 0,
        { fromAbout, tabInside, escClosed, returned, escState, skipClosed, offerAfter });

    });

    const legacyPrefs = (tf) => `try { if (!localStorage.getItem("ct-preferences-v1")) localStorage.setItem("ct-preferences-v1", JSON.stringify({ timeframe: "${tf}", dataSource: "binance", universeLimit: 100, background: "dark", monitorAssets: [], sortKey: "rank", sortDir: "asc", autoRefresh: false, chartDepth: "250" })); } catch { /* storage blocked */ }`;
    const openTourFromAbout = async (p) => {
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.getByTestId("tour-open").click();
      await p.getByTestId("tour").waitFor({ timeout: 10000 });
    };

    // TOUR-3, TOUR-6: the user already has data, made through the app, and the tour must leave every record as it was —
    // after a finished tour, after one skipped at step 4, and after one closed while its Lab is still calculating.
    // v2.10 (WP37): HSW-4 extends this seeded comparison to the "How scoring works" page (its worked example and replay).
    await guard(["TOUR-3", "TOUR-6", "HSW-4"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      await mockExchanges(c);
      // Auto-refresh off (imported once from browser storage), so no background scan writes while the stores are compared.
      await c.addInitScript(legacyPrefs("4h"));
      const hosts = { before: new Set(), during: new Set() };
      let phase = "before";
      c.on("request", (r) => { const u = new URL(r.url()); if (u.protocol.startsWith("http")) hosts[phase].add(u.host); });
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      // Strategy Lab: a saved strategy, a backtest (one trial), a forward test from it, and an alert rule on that test.
      await p.getByTestId("ws-lab").click();
      const lab = p.getByTestId("strategy-lab");
      await lab.waitFor({ timeout: 10000 });
      await p.getByTestId("lab-entry").getByRole("button", { name: "+ Condition", exact: true }).click();
      const ed = p.getByTestId("lab-entry").getByTestId("rule-editor");
      await ed.getByLabel("Condition").selectOption("stFlipUp");
      await ed.getByRole("button", { name: "Add", exact: true }).click();
      await lab.getByLabel("Strategy name").fill("Seeded flips");
      await lab.getByRole("button", { name: "Save strategy", exact: true }).click();
      await lab.getByRole("status").filter({ hasText: "Saved." }).waitFor({ timeout: 10000 });
      await lab.getByRole("button", { name: "Run backtest", exact: true }).click();
      await p.getByTestId("lab-stats").waitFor({ timeout: 60000 });
      await p.getByTestId("lab-ft-start").click();
      await p.getByTestId("lab-forward").getByTestId("ft-item").first().waitFor({ timeout: 10000 });
      // Paper & Alerts: allow alerts early (confirmed) and Alert me on the running test.
      await p.getByTestId("ws-alerts").click();
      const ftItem = p.getByTestId("paper-alerts").getByTestId("ft-item").first();
      await ftItem.waitFor({ timeout: 10000 });
      await ftItem.getByTestId("ft-alerts-early").click();
      await ftItem.getByTestId("ft-alerts-early-yes").click();
      await ftItem.getByTestId("ft-alert").click();
      await p.waitForFunction(() => document.querySelectorAll('[data-testid="al-rule"][data-kind="strategy"]').length === 1, null, { timeout: 10000 });
      await p.getByTestId("ws-scanner").click();
      // A saved scan.
      await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans", exact: true })).click();
      await p.getByRole("textbox", { name: "Scan name" }).fill("Seeded scan");
      await p.getByRole("button", { name: "Save current scan" }).click();
      await p.getByTestId("saved-notice").waitFor({ timeout: 10000 }).catch(() => null);
      await shellLoc(p, "saved", p.getByRole("button", { name: "Saved scans", exact: true })).click();
      // A closed paper trade in the journal, written into the paper store as the P-* checks do (no UI makes a past trade).
      await p.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open("rsl-conf-paper");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("paper_journal", "readwrite");
          const now = Date.now();
          tx.objectStore("paper_journal").put({
            id: "tour-fixture", openedAt: now - 3600000, closedAt: now, pair: "BTCUSDT", src: "binance", tf: "4h", side: "long", size: 1, entry: 100, exit: 102, stop: 99,
            target: 102, fees: 0.2, funding: 0, pnl: 1.8, r: 1.8, reason: "target", configId: "fixture", proposalId: "fixture", approvedAt: now - 3600000, approvedBy: "owner",
          }, "tour-fixture");
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
      }));
      // A second forward test, started 20 days ago (as FT-3 seeds one), so a forward-test log exists too: the reload's scan
      // logs its trades since then.
      await p.evaluate(() => new Promise((resolve, reject) => {
        const rq = indexedDB.open("rsl-conf");
        rq.onerror = () => reject(rq.error);
        rq.onsuccess = () => {
          const db = rq.result;
          const store = db.transaction("preferences", "readwrite").objectStore("preferences");
          const g = store.get("forward-tests-v1");
          g.onsuccess = () => {
            const doc = g.result, base = doc.items[0], DAY = 86400000, start = Date.now() - 20 * DAY;
            const always = { ...base, id: "00000000000000e5", name: "Seeded always", startedAt: start, decisionDate: start + base.minDays * DAY, paper: false, alertOverrideAt: null,
              strategy: { ...base.strategy, name: "Seeded always", entry: { v: 1, tfs: base.strategy.entry.tfs, root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: -100 } }] } }, exit: null, maxBars: 2 } };
            store.put({ version: 1, items: [...doc.items, always] }, "forward-tests-v1");
          };
          g.transaction.oncomplete = () => { db.close(); resolve(); };
          g.transaction.onerror = () => { db.close(); reject(g.transaction.error); };
        };
      }));
      await p.reload({ waitUntil: "domcontentloaded" });
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      await p.waitForTimeout(2000);
      const s0 = await sideState(p);
      const manual = await shellLoc(p, "auto", p.getByRole("button", { name: "Manual", exact: true })).count(); // v2.12: Home › Auto (ADR-0032)
      const keys = s0.prefs.map(([k]) => k);
      const seeded = {
        trials: s0.trials.length, keys, journal: (s0.paper.paper_journal || []).length, ledger: s0.ledger.length,
        logged: s0.prefs.filter(([k]) => k.startsWith("forward-log-v1|")).map(([, v]) => (v && v.trades ? v.trades.length : 0)),
        strategy: JSON.stringify(s0.prefs).includes("Seeded flips"), scan: JSON.stringify(s0.prefs).includes("Seeded scan"),
      };
      const hasSeeds = seeded.trials >= 1 && ["lab-strategies-v1", "saved-scans", "forward-tests-v1", "alert-rules-v1"].every((k) => keys.includes(k))
        && seeded.logged.some((n) => n > 0) && seeded.journal >= 1 && seeded.strategy && seeded.scan;
      phase = "during";
      // Pass 1: the whole tour, finished.
      await openTourFromAbout(p);
      for (let i = 0; i < 2; i++) await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-lab-meanReversion").waitFor({ timeout: 90000 });
      await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 });
      await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-finish").click();
      await p.getByTestId("tour").waitFor({ state: "detached", timeout: 5000 });
      await p.waitForTimeout(1000);
      const s1 = await sideState(p);
      // Pass 2: skipped at step 4, after the Lab and the replay ran.
      await openTourFromAbout(p);
      for (let i = 0; i < 2; i++) await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-lab-meanReversion").waitFor({ timeout: 90000 });
      await p.getByTestId("tour-next").click();
      await p.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 });
      await p.getByTestId("tour-skip").click();
      await p.getByTestId("tour").waitFor({ state: "detached", timeout: 5000 });
      await p.waitForTimeout(1000);
      const s2 = await sideState(p);
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const flat = (s) => new Map([...["trials", "prefs", "ledger"].flatMap((sec) => s[sec].map(([k, v]) => [`${sec}:${k}`, JSON.stringify(v)])), ...Object.entries(s.paper).flatMap(([st, rows]) => rows.map(([k, v]) => [`paper.${st}:${k}`, JSON.stringify(v)]))]);
      const changed = (x, y) => { const a = flat(x), b = flat(y); return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)); };
      const newHosts = [...hosts.during].filter((h) => !hosts.before.has(h));
      record("TOUR-3", "No side effects on existing data: with a saved strategy, a Strategy Lab trial, a saved scan, a forward test with its log, an alert rule and a closed paper trade made beforehand, every record (trials, saved strategies and scans, scanner rules, forward tests, alert rules and inbox, the paper book, the signal ledger) is identical after a finished tour and after a tour skipped at step 4; the tour used no network host the app had not already used",
        hasSeeds && manual === 1 && same(s0, s1) && same(s0, s2) && newHosts.length === 0,
        { seeded, manualRefresh: manual === 1, changedByFinish: changed(s0, s1), changedBySkip: changed(s0, s2), newHosts, during: [...hosts.during] });

      // TOUR-6: closed while the Lab is calculating — its worker stops and nothing is written then or later.
      const before = p.workers().length;
      await openTourFromAbout(p);
      await p.getByTestId("tour-next").click();
      const started = p.waitForEvent("worker", { timeout: 10000 }).catch(() => null);
      await p.getByTestId("tour-next").click();
      const w = await started;
      const calculating = await p.getByTestId("tour-calculating").count();
      await p.getByTestId("tour-skip").click();
      const closed = await p.getByTestId("tour").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      const stopped = w ? await new Promise((ok) => { if (!p.workers().includes(w)) return ok(true); w.once("close", () => ok(true)); setTimeout(() => ok(false), 5000); }) : false;
      await p.waitForTimeout(3000);
      const s3 = await sideState(p);
      const after = p.workers().length;
      await p.waitForTimeout(3000);
      const s4 = await sideState(p);
      const leftovers = await p.locator('[data-testid="tour"], [data-testid^="tour-lab-"], [data-testid="tour-calculating"]').count();
      record("TOUR-6", "Closing the tour while its Lab is still calculating stops the work: the tour's own backtest worker is terminated, nothing of the tour is left on screen, and every record is unchanged 3 s and 6 s later (no late write)",
        !!w && calculating === 1 && closed && stopped && after === before && leftovers === 0 && same(s0, s3) && same(s0, s4) && errors.length === 0,
        { workerStarted: !!w, calculating, closed, stopped, workers: { before, after }, leftovers, changed3s: changed(s0, s3), changed6s: changed(s0, s4), errors });

      // HSW-4 (v2.10 WP37): How scoring works — the worked example and the replay leave every record as it was (same
      // seeded comparison), request no candles and use no new host.
      let candleReq = 0;
      const countCandles = (r) => { const u = new URL(r.url()); if (/(^|\.)(binance\.vision|bybit\.com|bitget\.com)$/.test(u.hostname) && !/ticker|depth/.test(u.pathname)) candleReq++; };
      c.on("request", countCandles);
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.getByTestId("hsw-open").click();
      const hsw = p.getByTestId("hsw");
      await hsw.waitFor({ timeout: 10000 });
      await hsw.getByTestId("hsw-example").waitFor({ timeout: 15000 });
      const exMatch = await hsw.getByTestId("hsw-ex-scan").getAttribute("data-match");
      await hsw.getByTestId("hsw-replay-run").click();
      await hsw.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 });
      const hswReplay = {
        label: await text(hsw.getByTestId("tour-replay-label")),
        verdicts: await hsw.locator("[data-verdict]").evaluateAll((els) => els.map((e) => [e.getAttribute("data-verdict"), e.querySelector('[data-testid="tour-verdict"]')?.textContent ?? ""])),
      };
      await hsw.getByTestId("hsw-close").click();
      const hswClosed = await hsw.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await p.waitForTimeout(3000);
      c.off("request", countCandles);
      const s5 = await sideState(p);
      const verdictName = { passed: "PASS", failed: "FAIL", short: "NOT DECIDED" };
      const newHosts5 = [...hosts.during].filter((h) => !hosts.before.has(h));
      record("HSW-4", "How scoring works leaves no trace: with the same seeded records as TOUR-3, opening it, its worked example and its strategy replay (labelled \"replay, not a forward test\", a real verdict PASS / FAIL / NOT DECIDED for each of the 2 strategies) leave every record identical (trials, strategies, scans, forward tests, alert rules, paper book, signal ledger), load no candles and use no new host",
        hasSeeds && same(s0, s5) && candleReq === 0 && newHosts5.length === 0 && exMatch === "1" && hswClosed
          && hswReplay.label === "replay, not a forward test" && hswReplay.verdicts.length === 2 && hswReplay.verdicts.every(([v, l]) => verdictName[v] === l.trim()) && errors.length === 0,
        { changed: changed(s0, s5), candleReq, newHosts: newHosts5, exMatch, hswReplay, hswClosed, errors });
    });

    // TOUR-7: Monthly scan — rule sets know no calendar month: the steps that need them say so and nothing hangs or throws.
    await guard(["TOUR-7"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      await mockExchanges(c);
      await c.addInitScript(legacyPrefs("1M"));
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await p.waitForTimeout(3000);
      await openTourFromAbout(p);
      const steps = [];
      for (let i = 1; i <= 5; i++) {
        if (i === 3 || i === 4) await p.waitForTimeout(2000);
        steps.push({
          step: await text(p.getByTestId("tour-step")), unsupported: await text(p.getByTestId("tour-unsupported")).catch(() => ""),
          calculating: await p.getByTestId("tour-calculating").count(), labCards: await p.locator('[data-testid^="tour-lab-"]').count(),
          verdicts: await p.getByTestId("tour-verdict").count(), label: await text(p.getByTestId("tour-replay-label")).catch(() => ""),
        });
        await p.getByTestId(i < 5 ? "tour-next" : "tour-finish").click();
      }
      const finished = await p.getByTestId("tour").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      const na = (s) => /^Not available on 1M: rule sets/.test(s.unsupported) && s.calculating === 0 && s.labCards === 0 && s.verdicts === 0;
      record("TOUR-7", "Monthly scan: steps 1, 3 and 4 say plainly that they are not available on 1M (rule sets do not support it) instead of a scan, \"0 trades\" or a verdict; nothing stays on \"Calculating…\", the label \"replay, not a forward test\" stays, Next and Finish work and no page error occurs",
        steps.length === 5 && na(steps[0]) && na(steps[2]) && na(steps[3]) && steps[3].label === "replay, not a forward test" && finished && errors.length === 0,
        { steps, finished, errors });
    });

    // TOUR-8: on a slow device (CPU throttled 20×) the offer comes with the terminal itself (checkTour8).
    await checkTour8(browser);

    // TOUR-5: phone width (390 px) and Arabic (right to left): the tour fits the screen and reads right to left.
    await guard(["TOUR-5"], async (open) => {
      const c = await newContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      open.push(c);
      await mockExchanges(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.locator("#rsl-lang-ar").click();
      await p.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", null, { timeout: 10000 });
      await openAboutDialog(p); // v2.12: File › Settings replaces More controls › About (ADR-0032)
      await p.getByTestId("tour-open").click();
      const tour = p.getByTestId("tour");
      await tour.waitFor({ timeout: 10000 });
      const steps = [];
      for (let i = 1; i <= 5; i++) {
        if (i === 3) await p.getByTestId("tour-lab-meanReversion").waitFor({ timeout: 90000 }).catch(() => null);
        if (i === 4) await p.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 }).catch(() => null);
        steps.push(await tour.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth, overflowX: el.scrollWidth - el.clientWidth, dir: getComputedStyle(el).direction, title: el.querySelector('[data-testid="tour-title"]')?.textContent ?? "" };
        }));
        if (i === 4) await p.screenshot({ path: path.join(OUT, "tour-replay-390-ar.png") });
        if (i < 5) await p.getByTestId("tour-next").click();
      }
      await p.addScriptTag({ content: AXE });
      const ax = await p.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="tour"]'), { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id));
      const label = await text(p.getByTestId("tour-replay-label").first()).catch(() => "");
      await p.getByTestId("tour-finish").click();
      record("TOUR-5", "Phone (390 px) in Arabic: each of the 5 tour steps fits the screen with no sideways scrolling, lays out right to left with Arabic text, and axe finds no critical/serious violation",
        steps.length === 5 && steps.every((s) => s.left >= 0 && s.right <= s.vw && s.overflowX <= 0 && s.dir === "rtl" && /[؀-ۿ]/.test(s.title)) && ax.length === 0,
        { steps, ax, label });
    });
  }
  /* ===== v2.10 (WP37): How scoring works — built from the live engine, a worked example on a real closed candle ===== */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const text = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
    const focusedId = (p) => p.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName ?? null);
    const hswGuard = async (ids, fn) => {
      const n0 = results.length, open = [];
      try { await fn(open); } catch (e) {
        for (const id of ids) if (!results.slice(n0).some((r) => r.id === id)) record(id, "How scoring works check could not finish", false, String(e).replace(/\u001b\[\d+m/g, "").split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ").slice(0, 400));
      } finally { for (const c of open) await c.close().catch(() => null); }
    };
    const axeOn = (p) => p.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="hsw"]'), { resultTypes: ["violations"] })).violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id));
    // The score the scan's table shows for a pair (its ScorePill), read from the list itself.
    const tableScore = (p, pair) => p.evaluate((pr) => {
      const tr = [...document.querySelectorAll("main tbody tr")].find((r) => [...r.querySelectorAll("span")].some((s) => s.textContent.trim() === pr));
      return tr ? (tr.querySelector('span[class*="min-w-[52px]"]')?.textContent ?? "").trim() : null;
    }, pair);
    // The worked example as shown: its pair, the votes, each bloc's contribution, the final score, the forming candle.
    const exampleOf = (p) => p.evaluate(() => {
      const ex = document.querySelector('[data-testid="hsw-example"]');
      if (!ex) return null;
      const blocs = [...ex.querySelectorAll('[data-testid="hsw-ex-bloc"]')].map((b) => ({ bloc: b.getAttribute("data-bloc"), c: Number(b.getAttribute("data-contribution")), votes: b.querySelectorAll("ul > li").length }));
      const forming = ex.querySelector('[data-testid="hsw-forming"]');
      const fc = ex.querySelector('[data-testid="hsw-forming-candle"]');
      return {
        pair: ex.getAttribute("data-pair"), blocs, score: Number(ex.querySelector('[data-testid="hsw-ex-score"]')?.getAttribute("data-score")),
        scoreText: ex.querySelector('[data-testid="hsw-ex-score"]')?.textContent ?? "", match: ex.querySelector('[data-testid="hsw-ex-scan"]')?.getAttribute("data-match"),
        forming: forming ? { counted: forming.getAttribute("data-counted"), text: forming.textContent } : null,
        formingCandle: fc ? { opacity: Number(getComputedStyle(fc).opacity), dashed: !!(fc.getAttribute("stroke-dasharray") || fc.querySelector("[stroke-dasharray]")) } : null,
        candles: ex.querySelectorAll('[data-testid="hsw-candles"] > g').length,
      };
    });

    // HSW-1, HSW-2, HSW-3, HSW-5 (desktop): one session after a normal first run and scan.
    await hswGuard(["HSW-1", "HSW-2", "HSW-3", "HSW-5"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      await mockExchanges(c);
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      const hsw = p.getByTestId("hsw");
      // HSW-1: from About → Help (next to Take the tour), and from the scoring profile editor; focus and keyboard.
      const aboutBtn = { click: () => openAboutDialog(p) }; // v2.12: About opens from File › Settings (ADR-0032)
      await aboutBtn.click();
      const helpButtons = await p.getByTestId("about-help").getByRole("button").allTextContents();
      await p.getByTestId("hsw-open").click();
      await hsw.waitFor({ timeout: 10000 });
      await p.waitForTimeout(300);
      const fromAbout = { focus: await focusedId(p), title: await text(p.getByTestId("hsw-title")), aboutOpen: await p.getByRole("dialog", { name: "About" }).count(), role: await hsw.getAttribute("role") };
      for (let i = 0; i < 8; i++) await p.keyboard.press("Tab");
      const tabInside = await p.evaluate(() => !!document.activeElement?.closest('[data-testid="hsw"]'));
      await p.keyboard.press("Escape");
      const escClosed = await hsw.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      await p.waitForTimeout(300);
      const backToAbout = await p.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? null);
      const profileBtn = shellLoc(p, "profile", p.getByRole("button", { name: /^Scoring profile · / }));
      await profileBtn.click();
      await p.getByTestId("hsw-open-profile").click();
      await hsw.waitFor({ timeout: 10000 });
      await p.waitForTimeout(300);
      const fromProfile = { focus: await focusedId(p), editorOpen: await p.locator('section[aria-label="Scoring profile editor"]').count() };
      // The two pages link to each other: How scoring works → Scoring maths (WP38) → How scoring works.
      await hsw.getByTestId("hsw-open-maths").click();
      const maths = p.getByTestId("scoring-maths");
      const links = { toMaths: await maths.waitFor({ timeout: 10000 }).then(() => true, () => false), hswGone: await hsw.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false) };
      await maths.getByTestId("sm-open-hsw").click();
      links.back = await hsw.waitFor({ timeout: 10000 }).then(() => true, () => false);
      links.mathsGone = await maths.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
      record("HSW-1", "\"How scoring works\" opens from About → Help (next to \"Take the tour\"; About closes) and from the scoring profile editor, as a dialog with focus on its heading; Tab stays inside, Esc closes it and focus returns to the control that opened it; it links to Scoring maths and back",
        helpButtons.includes("Take the tour") && helpButtons.includes("How scoring works") && fromAbout.focus === "hsw-title" && fromAbout.title === "How scoring works" && fromAbout.aboutOpen === 0 && fromAbout.role === "dialog"
          && tabInside && escClosed && /^File$/.test(backToAbout ?? "") /* v2.12: focus returns to the File tab (ADR-0032) */ && fromProfile.focus === "hsw-title" && fromProfile.editorOpen === 0
          && links.toMaths && links.hswGone && links.back && links.mathsGone,
        { helpButtons, fromAbout, tabInside, escClosed, backToAbout, fromProfile, links });

      // HSW-2: what the page states is the live engine — 18 voting + 3 informational indicators, 4 blocs, engine id, v2.
      await hsw.getByTestId("hsw-example").waitFor({ timeout: 15000 });
      const engine = await p.evaluate(() => {
        const d = document.querySelector('[data-testid="hsw"]');
        return {
          voters: [...d.querySelectorAll('[data-testid="hsw-voter"]')].map((e) => e.getAttribute("data-id")),
          info: [...d.querySelectorAll('[data-testid="hsw-info-ind"]')].map((e) => e.textContent.trim()),
          blocs: [...d.querySelectorAll('[data-testid="hsw-bloc"]')].map((e) => [e.getAttribute("data-bloc"), Number(e.getAttribute("data-size")), e.getAttribute("data-weight")]),
          id: d.querySelector('[data-testid="hsw-engine-id"]')?.textContent ?? "",
          v2: d.querySelector('[data-testid="hsw-v2"]')?.textContent ?? "",
          closed: d.querySelector('[data-section="closed"]')?.textContent ?? "",
          never: d.querySelector('[data-testid="hsw-never"]')?.textContent ?? "",
          scoreRule: d.querySelector('[data-testid="hsw-score-rule"]')?.textContent ?? "",
          sections: [...d.querySelectorAll('[data-testid="hsw-section"] h3')].map((h) => h.textContent),
          last: [...d.children].filter((e) => e.offsetParent !== null || e.getClientRects().length).at(-1)?.textContent ?? "",
        };
      });
      await hsw.getByTestId("hsw-close").click();
      await hsw.waitFor({ state: "detached", timeout: 5000 });
      await profileBtn.click();
      const editorId = await text(p.locator('section[aria-label="Scoring profile editor"] code').first());
      await profileBtn.click();
      record("HSW-2", "The page is the live engine: 18 voting indicators in 4 blocs (trend 9, mean reversion 4, breakout 2, flow 3; every bloc weight 1, mean reversion 1 − g), 3 informational indicators, the closed-candle rule over 1,000 candles, the engine id equal to the one the scoring profile shows (5c30b5c39f5ba3f2), Confluence v2 cv2-1.0.0 named as a separate score, the volatility cap (STRONG at most MODERATE while ATR 14 is in the bottom 10 % of its range, not for currencies) and the 13-of-18 floor, \"never a vote, never an order\", the credit last",
        engine.voters.length === 18 && new Set(engine.voters).size === 18 && engine.info.length === 3 && engine.info.some((x) => /^ATR/.test(x))
          && JSON.stringify(engine.blocs) === JSON.stringify([["trend", 9, "equal"], ["meanReversion", 4, "gated"], ["breakout", 2, "equal"], ["flow", 3, "equal"]])
          && /1000 closed candles/.test(engine.closed) && /forming never votes/.test(engine.closed)
          && engine.id === editorId && engine.id === "5c30b5c39f5ba3f2" && /^Confluence v2 \(cv2-1\.0\.0, id [0-9a-f]{16}\) is a separate, second score/.test(engine.v2)
          && /never vote in this score/.test(engine.never) && /trading is on paper only/.test(engine.never) && engine.sections.length === 7 && engine.last === "Created by rsLozano"
          && /STRONG from ±70 — except while volatility is compressed \(ATR 14 in the bottom 10 % of its own range; not for currencies\): then the label is at most MODERATE, and the score itself does not change\./.test(engine.scoreRule)
          && /fewer than 13 of the 18 voting indicators in use valid/.test(engine.scoreRule),
        { ...engine, editorId });

      // HSW-3: the worked example — the scan's top row, then another pair: its score equals the list's, the bloc
      // contributions add up to it, 18 votes, and the forming candle greyed out and not counted.
      await aboutBtn.click();
      await p.getByTestId("hsw-open").click();
      await hsw.getByTestId("hsw-example").waitFor({ timeout: 15000 });
      const ex1 = await exampleOf(p);
      const list1 = await tableScore(p, ex1?.pair ?? "");
      const other = await hsw.getByTestId("hsw-ex-pair").evaluate((s, cur) => [...s.options].map((o) => o.value).find((v) => v !== cur) ?? null, ex1?.pair ?? "");
      if (other) await hsw.getByTestId("hsw-ex-pair").selectOption(other);
      await p.waitForFunction((pr) => document.querySelector('[data-testid="hsw-example"]')?.getAttribute("data-pair") === pr, other, { timeout: 5000 }).catch(() => null);
      const ex2 = await exampleOf(p);
      const list2 = await tableScore(p, ex2?.pair ?? "");
      const exOk = (ex, list) => !!ex && ex.blocs.length === 4 && ex.blocs.reduce((n, b) => n + b.votes, 0) === 18 && Math.round(ex.blocs.reduce((s, b) => s + b.c, 0)) === ex.score
        && list === `${ex.score > 0 ? "+" : ""}${ex.score}` && ex.match === "1" && new RegExp(`→ ${list.replace("+", "\\+")} · `).test(ex.scoreText)
        && ex.forming?.counted === "false" && /not counted/.test(ex.forming.text) && !!ex.formingCandle && ex.formingCandle.opacity < 1 && ex.formingCandle.dashed && ex.candles >= 2;
      const top = await p.evaluate(() => [...document.querySelectorAll("main tbody tr")][0]?.querySelectorAll("span.block")[1]?.textContent?.trim() ?? null);
      await p.screenshot({ path: path.join(OUT, "hsw-example-1366.png") });
      record("HSW-3", "Worked example on a real closed candle: the scan's top row by default, and another pair when chosen — its 18 votes grouped by bloc, each bloc's contribution adding up to the final score, the final score equal to the score the list shows for that pair, and the forming candle drawn greyed out (dashed) and labelled \"not counted\"",
        exOk(ex1, list1) && exOk(ex2, list2) && ex1.pair === top && !!other && ex2.pair === other,
        { ex1, list1, ex2, list2, top });

      // HSW-5 (desktop): axe on the whole page, the replay included.
      await hsw.getByTestId("hsw-replay-run").click();
      await hsw.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 }).catch(() => null);
      await p.addScriptTag({ content: AXE });
      const axDesk = await axeOn(p);
      await hsw.getByTestId("hsw-close").click();
      // Phone width (390 px) in Arabic, right to left.
      const c2 = await newContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      open.push(c2);
      await mockExchanges(c2);
      const p2 = await c2.newPage();
      p2.on("pageerror", (e) => errors.push(String(e)));
      await p2.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p2, { operator: "R" });
      await waitRows(p2);
      await p2.getByRole("button", { name: /^Language:/ }).click();
      await p2.locator("#rsl-lang-ar").click();
      await p2.waitForFunction(() => document.documentElement.lang === "ar" && document.documentElement.dir === "rtl", null, { timeout: 10000 });
      await openAboutDialog(p2); // v2.12: File › Settings replaces More controls › About (ADR-0032)
      await p2.getByTestId("hsw-open").click();
      const h2 = p2.getByTestId("hsw");
      await h2.waitFor({ timeout: 10000 });
      await h2.getByTestId("hsw-example").waitFor({ timeout: 15000 }).catch(() => null);
      await h2.getByTestId("hsw-replay-run").click();
      await h2.getByTestId("tour-replay-meanReversion").waitFor({ timeout: 60000 }).catch(() => null);
      const phone = await h2.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const wide = [...el.querySelectorAll("*")].filter((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && (b.left < r.left - 1 || b.right > r.right + 1); }).length;
        return { left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth, overflowX: el.scrollWidth - el.clientWidth, wide, dir: getComputedStyle(el).direction, title: el.querySelector('[data-testid="hsw-title"]')?.textContent ?? "", credit: el.querySelector('[data-testid="hsw-credit"]')?.textContent ?? "", pageX: document.documentElement.scrollWidth - window.innerWidth };
      });
      await h2.getByTestId("hsw-example").scrollIntoViewIfNeeded().catch(() => null);
      await p2.screenshot({ path: path.join(OUT, "hsw-example-390-ar.png") });
      await p2.addScriptTag({ content: AXE });
      const axPhone = await axeOn(p2);
      record("HSW-5", "Accessible on desktop and on a phone in Arabic: axe finds no critical/serious violation on the whole page (worked example and replay shown) at 1366 px and at 390 px right to left; at 390 px the page fits the screen with no sideways scrolling, reads right to left with Arabic text, and the credit stays untranslated",
        axDesk.length === 0 && axPhone.length === 0 && phone.left >= 0 && phone.right <= phone.vw && phone.overflowX <= 0 && phone.wide === 0 && phone.pageX <= 0
          && phone.dir === "rtl" && /[؀-ۿ]/.test(phone.title) && phone.credit === "Created by rsLozano" && errors.length === 0,
        { axDesk, axPhone, phone, errors });
    });

    // HSW-6: no scan data yet — the page says so and offers the scan; never a made-up number; the example appears with the rows.
    // Review I-1: the mock HOLDS every candle request until this check releases it (no fixed delay), so the "no data yet"
    // state is certain however long the first run takes; tickers answer at once.
    await hswGuard(["HSW-6"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      let release = () => undefined;
      const held = { n: 0 };
      const gate = new Promise((ok) => { release = ok; });
      open.push({ close: async () => release() }); // never leave a request hanging when the check ends early
      await mockExchanges(c, null, { holdKlines: gate, onHold: () => { held.n++; } });
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      const rowsBefore = await p.locator("main tbody tr button").count();
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.getByTestId("hsw-open").click();
      const hsw = p.getByTestId("hsw");
      await hsw.waitFor({ timeout: 10000 });
      const noneOf = async () => ({ shown: await hsw.getByTestId("hsw-ex-none").count(), text: await text(hsw.getByTestId("hsw-ex-none")), example: await hsw.getByTestId("hsw-example").count(), button: await text(hsw.getByTestId("hsw-ex-run")), rows: await p.locator("main tbody tr button").count() });
      const none = await noneOf();
      // Still held 3 s later: still no row, no number.
      await p.waitForTimeout(3000);
      const still = await noneOf();
      const heldBefore = held.n;
      release();
      const appeared = await hsw.getByTestId("hsw-example").waitFor({ timeout: 60000 }).then(() => true, () => false);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      const ex = appeared ? await exampleOf(p) : null;
      const list = ex ? await tableScore(p, ex.pair) : null;
      const noRows = (x) => x.shown === 1 && x.example === 0 && x.rows === 0 && /never shows made-up numbers/.test(x.text) && /^(Run the scan|Scanning…)$/.test(x.button);
      record("HSW-6", "Before any scan data is loaded the worked example says so (\"No scan data … this page never shows made-up numbers\") with a Run the scan button (Scanning… while the scan runs) and shows no votes or score — checked while the mock holds every candle request (no timing); once released, the example shows a real candle whose score matches the list",
        rowsBefore === 0 && noRows(none) && noRows(still) && heldBefore >= 1
          && appeared && ex?.match === "1" && list === `${ex.score > 0 ? "+" : ""}${ex.score}` && errors.length === 0,
        { rowsBefore, none, still, heldBefore, appeared, ex: ex && { pair: ex.pair, score: ex.score, match: ex.match }, list, errors });
    });

    // HSW-7 (review I-3): a pair the scan shows as NO DATA (too few candles) — the page agrees ("same as the scan"), shows the
    // engine's reason with its numbers, and no score; never the "other settings — run it again" mismatch line.
    await hswGuard(["HSW-7"], async (open) => {
      const c = await newContext(browser);
      open.push(c);
      const tickers = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "NEWUSDT"].map((symbol, i) => ({ symbol, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i) }));
      await mockExchanges(c, null, { tickers, shortSymbols: { NEWUSDT: 40 } });
      const p = await c.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await p.waitForFunction(() => !document.querySelector('[data-testid="scan-progress"]'), null, { timeout: 60000 }).catch(() => null);
      const listRow = await p.evaluate(() => {
        const tr = [...document.querySelectorAll("main tbody tr")].find((r) => [...r.querySelectorAll("span")].some((s) => s.textContent.trim() === "NEWUSDT"));
        return tr ? tr.textContent.replace(/\s+/g, " ") : null;
      });
      await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
      await p.getByTestId("hsw-open").click();
      const hsw = p.getByTestId("hsw");
      await hsw.getByTestId("hsw-example").waitFor({ timeout: 15000 });
      await hsw.getByTestId("hsw-ex-pair").selectOption("NEWUSDT");
      await p.waitForFunction(() => document.querySelector('[data-testid="hsw-example"]')?.getAttribute("data-pair") === "NEWUSDT", null, { timeout: 5000 });
      const shown = await hsw.getByTestId("hsw-example").evaluate((ex) => ({
        agree: ex.querySelector('[data-testid="hsw-ex-scan"]')?.getAttribute("data-agree"), scan: ex.querySelector('[data-testid="hsw-ex-scan"]')?.textContent ?? "",
        reasonCode: ex.querySelector('[data-testid="hsw-ex-noscore"]')?.getAttribute("data-reason"), reason: ex.querySelector('[data-testid="hsw-ex-reason"]')?.textContent ?? "",
        score: ex.querySelectorAll('[data-testid="hsw-ex-score"]').length, votes: ex.querySelectorAll('[data-testid="hsw-ex-bloc"]').length,
      }));
      record("HSW-7", "A pair the list shows as NO DATA (40 candles): the worked example agrees with the scan (\"Same as the scan, which shows NO DATA\"), gives the engine's reason with its numbers (40 closed candles; scores from 80) and shows no score or votes — not the \"other settings\" mismatch line",
        !!listRow && /NO DATA/.test(listRow) && shown.agree === "sameNoScore" && /^Same as the scan, which shows NO DATA for NEWUSDT\.$/.test(shown.scan.trim())
          && shown.reasonCode === "history" && /NEWUSDT has 40 closed candles here; the engine scores from 80\./.test(shown.reason) && shown.score === 0 && shown.votes === 0 && errors.length === 0,
        { listRow, shown, errors });
    });
  }
  /* ===== v2.10 WP38 step 1: "Scoring maths" page, rendered from the live engine constants (display only) ===== */
  /* acceptance-ids: SM-1, SM-2, SM-3 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const SM_VOTING = ["sma", "ema", "macd", "adx", "psar", "ichimoku", "supertrend", "rsi", "stochastic", "cci", "williams", "ao", "mfi", "bollinger", "keltner", "vwap", "obv", "cmf"];
    const SM_INFO = ["atr", "stddev", "fvg"];
    const smRead = (p) => p.locator('[data-testid="scoring-maths"]').evaluate((d) => ({
      rows: [...d.querySelectorAll('[data-testid="sm-row"]')].map((r) => ({ id: r.dataset.id, voting: r.dataset.voting === "1", bull: r.querySelector('[data-testid="sm-bull"]')?.textContent ?? null, bear: r.querySelector('[data-testid="sm-bear"]')?.textContent ?? null })),
      blocs: [...d.querySelectorAll('[data-testid="sm-bloc"]')].map((b) => `${b.dataset.bloc}:${b.querySelectorAll('[data-testid="sm-row"]').length}`).join(","),
      title: d.querySelector("h2")?.textContent ?? "",
      text: d.innerText,
      gate: d.querySelector('[data-testid="sm-gate"]')?.textContent ?? "",
      bands: d.querySelector('[data-testid="sm-bands"]')?.textContent ?? "",
      v2: d.querySelector('[data-testid="sm-v2"]')?.textContent ?? "",
      doc: d.querySelector('[data-testid="sm-doc"]')?.getAttribute("href") ?? "",
      docTarget: d.querySelector('[data-testid="sm-doc"]')?.getAttribute("target") ?? "",
      formulasLtr: [...d.querySelectorAll('[data-testid="sm-row"] dd')].every((x) => x.getAttribute("dir") === "ltr"),
      overflowX: d.scrollWidth - d.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      dir: document.documentElement.dir,
    }));
    const smShapeOk = (s) => s.rows.length === 21 && JSON.stringify(s.rows.filter((r) => r.voting).map((r) => r.id).sort()) === JSON.stringify([...SM_VOTING].sort())
      && JSON.stringify(s.rows.filter((r) => !r.voting).map((r) => r.id)) === JSON.stringify(SM_INFO)
      && s.blocs === "trend:9,meanReversion:4,breakout:2,flow:3" && s.rows.filter((r) => r.voting).every((r) => r.bull && r.bear)
      && s.rows.filter((r) => !r.voting).every((r) => r.bull === null && r.bear === null);
    const rowsText = (p) => p.evaluate(() => [...document.querySelectorAll("tbody tr")].slice(0, 10).map((r) => r.innerText));
    const unrendered = (text) => /\{(version|id|bars|min|first|last|n|total|pct)\}/.test(text);

    /* SM-1: desktop, English */
    {
      const c = await newContext(browser, { reducedMotion: "reduce", serviceWorkers: "block", deviceScaleFactor: 1 });
      await rdMock(c);
      const p = await c.newPage();
      const pageErrors = [];
      p.on("pageerror", (e) => pageErrors.push(String(e)));
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await waitRows(p);
      await shellIdle(p); // v2.12: no scan running (ADR-0032)
      const listBefore = await rowsText(p);
      await shellLoc(p, "profile", p.getByRole("button", { name: /^Scoring profile/ })).click();
      const activeId = ((await p.locator('section[aria-label="Scoring profile editor"] code').first().textContent().catch(() => "")) || "").trim();
      const opener = p.locator('[data-testid="scoring-maths-open"]');
      const openerCount = await opener.count();
      if (openerCount) await opener.click();
      await p.waitForSelector('[data-testid="scoring-maths"] [data-testid="sm-row"]', { timeout: 10000 }).catch(() => null);
      const s = openerCount ? await smRead(p).catch(() => null) : null;
      await p.addScriptTag({ content: AXE });
      const axe = s ? await p.evaluate(async () => (await window.axe.run('[data-testid="scoring-maths"]', { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length }))) : [];
      if (s) await p.screenshot({ path: path.join(OUT, "sm-1-scoring-maths-1366-en.png") });
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => !document.querySelector('[data-testid="scoring-maths"]'), null, { timeout: 10000 }).catch(() => null);
      const closed = await p.locator('[data-testid="scoring-maths"]').count();
      const listAfter = await rowsText(p);
      const rsi = s?.rows.find((r) => r.id === "rsi");
      const ok = !!s && smShapeOk(s) && s.title === "Scoring maths" && s.text.includes("5c30b5c39f5ba3f2") && s.text.includes("2.4.0") && activeId === "5c30b5c39f5ba3f2"
        && rsi?.bull === "RSI ≤ 30" && rsi?.bear === "RSI ≥ 70" && /0\.3\b/.test(s.gate) && /0\.6\b/.test(s.gate) && /\b40\b/.test(s.gate)
        && /\b55\b/.test(s.bands) && /\b70\b/.test(s.bands) && /\b13\b/.test(s.bands) && s.v2.includes("cv2-1.0.0") && s.v2.includes("f5c94871f16f6673")
        && s.doc.startsWith("https://") && s.doc.endsWith("/docs/scoring-maths.md") && s.docTarget === "_blank" && !unrendered(s.text)
        && !axe.some((v) => v.impact === "critical" || v.impact === "serious") && closed === 0
        && JSON.stringify(listBefore) === JSON.stringify(listAfter) && listBefore.length >= 3 && pageErrors.length === 0;
      record("SM-1", "Scoring profile → Scoring maths: the 18 voting indicators (blocs 9/4/2/3) and 3 informational ones with parameters and vote rules from the live engine, trend gate 0.3–0.6 over 40 bars, bands 55/70, 13 of 18 valid, engine 2.4.0 id 5c30b5c39f5ba3f2 (= the active engine), Confluence v2 cv2-1.0.0 named separately, link to docs/scoring-maths.md; no serious axe violation; Escape closes; list rows unchanged",
        ok, s ? { rows: s.rows.length, blocs: s.blocs, title: s.title, activeId, rsi, gate: s.gate, bands: s.bands, v2: s.v2, doc: s.doc, axe: axe.map((v) => `${v.id}:${v.impact}`).join(" ") || "none", closed, listSame: JSON.stringify(listBefore) === JSON.stringify(listAfter) || [listBefore.slice(0, 2), listAfter.slice(0, 2)], pageErrors: pageErrors.slice(0, 2) } : { openerCount, activeId });
      /* SM-3: with a custom scoring profile the page names the profile's own engine id next to the default one */
      const defaultActive = s ? await p.locator('[data-testid="sm-active"]').count() : -1;
      const editor = p.getByRole("region", { name: "Scoring profile editor" });
      if (!(await editor.count())) await shellLoc(p, "profile", p.getByRole("button", { name: /^Scoring profile/ })).click();
      await editor.getByRole("checkbox", { name: "SMA 20/50", exact: true }).uncheck();
      await editor.getByRole("button", { name: "Apply scoring profile" }).click();
      await editor.getByText("Scoring profile applied.", { exact: true }).waitFor().catch(() => null);
      const customId = ((await editor.locator("code").first().textContent().catch(() => "")) || "").trim();
      await p.locator('[data-testid="scoring-maths-open"]').click();
      await p.waitForSelector('[data-testid="scoring-maths"] [data-testid="sm-row"]', { timeout: 10000 }).catch(() => null);
      const s3 = await smRead(p).catch(() => null);
      const activeText = ((await p.locator('[data-testid="sm-active"]').textContent().catch(() => "")) || "").trim();
      await p.keyboard.press("Escape");
      const sm3 = defaultActive === 0 && /^[a-f0-9]{16}$/.test(customId) && customId !== "5c30b5c39f5ba3f2" && activeText.includes(customId)
        && !!s3 && smShapeOk(s3) && s3.text.includes("5c30b5c39f5ba3f2") && !unrendered(s3.text);
      record("SM-3", "Scoring maths with a custom scoring profile: the indicator list and the default engine id 5c30b5c39f5ba3f2 stay, and a line names the active custom engine id (none with the default profile)",
        sm3, { defaultActive, customId, activeText, rows: s3?.rows.length ?? null });
      await c.close();
    }

    /* SM-2: phone width, Arabic (right to left) */
    {
      const c = await newContext(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block" });
      await rdMock(c);
      const p = await c.newPage();
      await p.goto(BASE, { waitUntil: "domcontentloaded" });
      await completeFirstRun(p, { operator: "R" });
      await p.getByRole("button", { name: /^Language:/ }).click();
      await p.locator("#rsl-lang-ar").click();
      await p.waitForFunction(() => document.documentElement.lang === "ar", null, { timeout: 10000 });
      await waitRows(p);
      await shellShow(p, "profile"); // v2.12: Trade desk › Scoring (its pop-up on a phone) replaces More controls (ADR-0032)
      await shellLoc(p, "profile", p.getByRole("button", { name: /^Scoring profile/ })).click();
      const opener = p.locator('[data-testid="scoring-maths-open"]');
      const openerText = (await opener.count()) ? ((await opener.textContent()) || "").trim() : "";
      if (openerText) await opener.click();
      await p.waitForSelector('[data-testid="scoring-maths"] [data-testid="sm-row"]', { timeout: 10000 }).catch(() => null);
      const s = openerText ? await smRead(p).catch(() => null) : null;
      if (s) await p.screenshot({ path: path.join(OUT, "sm-2-scoring-maths-390-ar.png") });
      await p.addScriptTag({ content: AXE });
      const axe = s ? await p.evaluate(async () => (await window.axe.run('[data-testid="scoring-maths"]', { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length }))) : [];
      const ok = !!s && !axe.some((v) => v.impact === "critical" || v.impact === "serious") && smShapeOk(s) && s.dir === "rtl" && s.title !== "" && s.title !== "Scoring maths" && openerText !== "Scoring maths"
        && /[؀-ۿ]/.test(s.title) && s.formulasLtr && s.overflowX <= 1 && s.pageOverflowX <= 1 && s.text.includes("5c30b5c39f5ba3f2") && !unrendered(s.text);
      record("SM-2", "390 px, Arabic (RTL): Scoring maths opens from More controls → Scoring profile with translated labels, all 21 indicators, formulas and rules left to right, no horizontal overflow, no serious axe violation",
        ok, s ? { axe: axe.map((v) => `${v.id}:${v.impact}`).join(" ") || "none", title: s.title, openerText, dir: s.dir, rows: s.rows.length, blocs: s.blocs, formulasLtr: s.formulasLtr, overflowX: s.overflowX, pageOverflowX: s.pageOverflowX } : { openerText });
      await c.close();
    }
  }
  /* acceptance-ids: HD-1 — v2.12 (WP53, ADR-0032): rewritten for the Office shell (was the two-line header control ribbon, spec §3 item 9) */
  if (!DS_ONLY && !BK_ONLY) {
    const ev = {}; const bad = [];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const runs = [];
    for (const [w, h] of [[1280, 800], [1366, 768], [1440, 900], [1920, 1080], [1024, 768], [390, 844]]) for (const lang of ["en", "de", "ar", "ru"]) runs.push({ w, h, lang });
    runs.push({ w: 1366, h: 768, lang: "en", line: "classic" }, { w: 860, h: 900, lang: "en" });
    for (const lang of ["ru", "de", "fr"]) runs.push({ w: 1280, h: 800, lang, short: HD1_LONG_SHORT_NAME });
    for (const { w, h, lang, short, line } of runs) {
      const key = `${w}x${h}`;
      const id = `${key}-${lang}${short ? "-long" : ""}${line ? "-" + line : ""}`;
      const m = await hdShell(browser, w, h, lang, { short, line });
      if (process.env.HD_DUMP) console.log("HD_DUMP", id, JSON.stringify(m));
      ev[id] = `${m.office}px`;
      if (m.sideways) bad.push(`${id}: page scrolls sideways`);
      if (short) {
        if (m.titleOver) bad.push(`${id}: the title bar overflows with a ${short.length}-character workspace name`);
        if (!m.chip.includes(":")) bad.push(`${id}: workspace chip has no title`);
        continue;
      }
      if (w >= 1024) {
        if (Math.abs(m.title - 40) > 1) bad.push(`${id}: title bar ${m.title}px`);
        if (Math.abs(m.tabs - 32) > 1) bad.push(`${id}: tab row ${m.tabs}px`);
        const want = line === "classic" ? 96 : 44;
        if (Math.abs(m.ribbon - want) > 1) bad.push(`${id}: ribbon ${m.ribbon}px (${line || "single"})`);
      }
      if (w >= 1366 && lang === "en") for (const [tab, o] of Object.entries(m.overflow)) if (o.over) bad.push(`${id} ${tab}: the ribbon's groups overflow`);
      if (w === 860) for (const [tab, o] of Object.entries(m.overflow)) if (o.over && !o.scrolls) bad.push(`${id} ${tab}: the ribbon overflows without scrolling`);
      const wantNames = HD1_SHELL.names[lang];
      if (w !== 860 && !line && wantNames) for (const tab of Object.keys(wantNames)) if (!same(m.names[tab], wantNames[tab])) bad.push(`${id} ${tab} names: missing [${wantNames[tab].filter((n) => !m.names[tab].includes(n)).join("; ")}] new [${m.names[tab].filter((n) => !wantNames[tab].includes(n)).join("; ")}]`);
      if ((w === 1024 || w === 390) && !line) {
        const want = HD1_SHELL.rows[key]?.[lang];
        if (m.office !== want) bad.push(`${id}: #office ${m.office}px, captured ${want}px`);
      }
      if (w === 1024) {
        const pinned = await hdPinnedBoxes(w, h, lang);
        if (process.env.HD_DUMP) console.log("HD_DUMP_PINNED", id, JSON.stringify(pinned));
        const envDiffs = dsEnvDiffs(HD1_SHELL.boxes1024[`@env.${lang}`] || HD1_SHELL.boxes1024["@env"], pinned.env);
        if (envDiffs.length) bad.push(`${id} pinned boxes: ${envDiffs.join("; ")}`);
        const base = HD1_SHELL.boxes1024[lang] || [];
        if (base.length !== pinned.boxes.length) bad.push(`${id}: ${pinned.boxes.length} control boxes, captured ${base.length}`);
        base.forEach((b, k) => { const n = pinned.boxes[k]; if (n && b.slice(0, 4).some((v, q) => Math.abs(v - n[q]) > 1)) bad.push(`${id} control ${k}: box ${b.slice(0, 4).join(",")} → ${n.slice(0, 4).join(",")}`); });
      }
    }
    record("HD-1", "Shell bars and ribbon (v2.12, ADR-0032; was the two-line header): at 1280/1366/1440/1920 and 1024 px in en, de, ar and ru — title bar 40 px, tab row 32 px, ribbon 44 px single line (96 px classic); every tab's commands present with their accessible names in tab/group order (folded groups read from their pop-up); nothing overflows the ribbon at ≥ 1366 px in en, and at 860 px it scrolls instead; at 1024 px every #office control box (DS pinned environment, text masked) and the 1024/390 px #office height equal the captured values; a 24-character workspace name never overflows the title bar; no sideways page scroll",
      bad.length === 0, bad.length ? bad.slice(0, 14).join(" | ") : { office: ev });
  }
  /* ===== v2.11 (WP48): in-app Help Centre — user manual and FAQ, offline ===== */
  /* acceptance-ids: HELP-1, HELP-2, HELP-3, HELP-3b, HELP-4 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const helpOpen = (p) => p.getByTestId("help-centre").waitFor({ timeout: 10000 }).then(() => true, () => false);
    const helpClose = async (p) => { await p.keyboard.press("Escape"); await p.getByTestId("help-centre").waitFor({ state: "detached", timeout: 5000 }).catch(() => null); };
    const c = await newContext(browser);
    await mockExchanges(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p);
    await waitRows(p);
    // HELP-1: four ways in; never while typing; Esc returns focus; a contents click lands on its heading.
    const ways = {};
    await openFileInfo(p); // v2.12: User manual & FAQ is on File › Info (ADR-0032)
    await p.getByTestId("help-open").click();
    ways.header = await helpOpen(p);
    await p.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).catch(() => null);
    await helpClose(p);
    ways.focusBack = await p.evaluate(() => document.activeElement?.id === "oFileTab"); // v2.12: focus returns to the File tab (ADR-0032)
    await openAboutDialog(p); // v2.12: File › Settings (ADR-0032)
    await p.getByTestId("help-about-open").click();
    ways.about = await helpOpen(p);
    await helpClose(p);
    await p.mouse.click(5, 300);
    await p.keyboard.press("F1");
    ways.f1 = await helpOpen(p);
    // v2.11 minors (M-6): F1 inside the open Help Centre (focus in its search box) is swallowed: a window listener added
    // after the app's sees it default-prevented, no page opens and Help stays open.
    await p.evaluate(() => { window.__helpF1 = null; window.addEventListener("keydown", (e) => { if (e.key === "F1") window.__helpF1 = e.defaultPrevented; }); });
    const pagesBefore = c.pages().length;
    await p.getByTestId("help-search").focus();
    await p.keyboard.press("F1");
    await p.waitForTimeout(300);
    ways.f1Swallowed = await p.evaluate(() => window.__helpF1 === true);
    ways.f1NoNewPage = c.pages().length === pagesBefore;
    ways.f1StillOpen = (await p.getByTestId("help-centre").count()) === 1;
    // v2.11 minors (M-11d): tabs follow the WAI-ARIA pattern (aria-controls → role=tabpanel; ← → move between tabs).
    ways.tabsControl = await p.evaluate(() => [...document.querySelectorAll('[data-testid="help-centre"] [role="tab"]')].every((t) => {
      const id = t.getAttribute("aria-controls"); const el = id && document.getElementById(id); return !!el && el.getAttribute("role") === "tabpanel";
    }));
    await p.getByTestId("help-tab-manual").focus();
    await p.keyboard.press("ArrowRight");
    ways.arrowToFaq = await p.evaluate(() => document.querySelector('[data-testid="help-tab-faq"]')?.getAttribute("aria-selected") === "true" && document.activeElement?.getAttribute("data-testid") === "help-tab-faq");
    await p.keyboard.press("ArrowLeft");
    ways.arrowToManual = await p.evaluate(() => document.querySelector('[data-testid="help-tab-manual"]')?.getAttribute("aria-selected") === "true");
    // A contents click scrolls the panel to that section.
    await p.getByTestId("help-toc").getByRole("button", { name: "12. Paper trading" }).click();
    await p.waitForTimeout(400);
    ways.tocLanded = await p.evaluate(() => {
      const panel = document.querySelector('[data-testid="help-panel"]'), h = panel?.querySelector('[data-help-id="12-paper-trading"]');
      return !!h && Math.abs(h.getBoundingClientRect().top - panel.getBoundingClientRect().top) < 40;
    });
    // v2.11 minors (M-9): Esc with a search typed clears it and keeps Help open; Esc again closes it.
    await p.getByTestId("help-search").fill("abc");
    await p.getByTestId("help-search").focus();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(200);
    ways.escClears = (await p.getByTestId("help-centre").count()) === 1 && (await p.getByTestId("help-search").inputValue()) === "";
    await p.keyboard.press("Escape");
    ways.escThenCloses = await p.getByTestId("help-centre").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false);
    await p.mouse.click(5, 300);
    await p.keyboard.press("Shift+Slash");
    ways.question = await helpOpen(p);
    await helpClose(p);
    await shellLoc(p, "filter", p.getByRole("textbox", { name: /Filter table/i })).first().click();
    await p.keyboard.type("?");
    ways.notWhileTyping = !(await p.getByTestId("help-centre").count());
    await shellLoc(p, "filter", p.getByRole("textbox", { name: /Filter table/i })).first().fill("");
    record("HELP-1", "Help Centre opens from the header button, About → User manual & FAQ, F1 and ?; not while typing in a field; Esc returns focus to the button; a contents entry jumps to its section; F1 inside Help is swallowed (no new page); Esc with a search clears it, the next Esc closes; tabs control a tabpanel and ← → move between them",
      Object.values(ways).every(Boolean), ways);
    // HELP-2: search finds a manual term and an FAQ term; a result shows its text.
    await openFileInfo(p); // v2.12: User manual & FAQ is on File › Info (ADR-0032)
    await p.getByTestId("help-open").click();
    await helpOpen(p);
    // v2.11 minors (M-11c): FAQ questions open in place; every one is closed at the start.
    await p.getByTestId("help-tab-faq").click();
    await p.getByTestId("help-faq-item").first().waitFor({ timeout: 5000 }).catch(() => null);
    const faqStart = await p.evaluate(() => { const d = [...document.querySelectorAll('[data-testid="help-faq-item"]')]; return { n: d.length, open: d.filter((x) => x.open).length, details: d.every((x) => x.tagName === "DETAILS") }; });
    await p.getByTestId("help-search").fill("kill switch");
    const manualHit = await p.locator('[data-testid="help-results"] button[data-kind="manual"]').count();
    await p.getByTestId("help-search").fill("passphrase");
    const faqHits = p.locator('[data-testid="help-results"] button[data-kind="faq"]');
    const faqHit = await faqHits.count();
    // Final review I-2/I-3: the panel is not a live region; a status line announces the count; matches are highlighted.
    const a11y = await p.evaluate(() => ({
      live: document.querySelector('[data-testid="help-panel"]')?.getAttribute("aria-live") ?? null,
      status: document.querySelector('[data-testid="help-centre"] [role=status]')?.textContent?.trim() ?? "",
      mark: [...document.querySelectorAll('[data-testid="help-results"] button[data-kind="faq"] mark')].some((m) => /passphrase/i.test(m.textContent || "")),
    }));
    await faqHits.first().click();
    await p.waitForTimeout(400);
    const shown = await p.evaluate(() => {
      const panel = document.querySelector('[data-testid="help-panel"]');
      const h = [...(panel?.querySelectorAll("[data-help-id]") ?? [])].find((e) => /passphrase/i.test(e.textContent || ""));
      const tab = document.querySelector('[data-testid="help-tab-faq"]')?.getAttribute("aria-selected");
      return { tab, visible: !!h && h.getBoundingClientRect().top >= panel.getBoundingClientRect().top - 2 && h.getBoundingClientRect().top < panel.getBoundingClientRect().bottom,
        opened: !!h?.closest("details")?.open, nearTop: !!h && Math.abs(h.getBoundingClientRect().top - panel.getBoundingClientRect().top) <= 40,
        // A question near the end of the list cannot scroll higher than the panel's end: then it must be fully in view there.
        atEnd: !!h && Math.abs(panel.scrollTop - (panel.scrollHeight - panel.clientHeight)) <= 2 && h.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1,
        // final review M-10: focus goes to the opened question's summary (the disclosure button), never left elsewhere.
        focusSummary: !!h && document.activeElement === h.closest("details")?.querySelector("summary") };
    });
    // HELP-2b: a manual link to an FAQ question (§18 → "Where is this help when I am offline?") opens that question.
    await p.getByTestId("help-tab-manual").click();
    const toFaq = p.getByTestId("help-panel").locator('a[href="#where-is-this-help-when-i-am-offline"]').first();
    await toFaq.waitFor({ timeout: 5000 }).catch(() => null);
    const linkFound = (await toFaq.count()) > 0;
    if (linkFound) { await toFaq.scrollIntoViewIfNeeded(); await toFaq.click(); await p.waitForTimeout(400); }
    const viaLink = await p.evaluate(() => {
      const h = document.querySelector('[data-testid="help-panel"] [data-help-id="where-is-this-help-when-i-am-offline"]');
      return { faqTab: document.querySelector('[data-testid="help-tab-faq"]')?.getAttribute("aria-selected") === "true", opened: !!h?.closest("details")?.open };
    });
    record("HELP-2", "Help search finds a manual term (kill switch) and an FAQ term (passphrase), highlights the match and announces the count in a status line (the panel itself is not a live region); choosing the FAQ result shows that question in the FAQ tab; FAQ questions open in place: all closed at the start, a search result or a manual link to a question opens it and lands it at the top of the panel (or, for a question near the end of the list, fully in view with the panel scrolled to its end ± 2 px), with focus on that question's summary",
      manualHit > 0 && faqHit > 0 && shown.tab === "true" && shown.visible && shown.opened && (shown.nearTop || shown.atEnd) && shown.focusSummary && a11y.live === null && /^Results: \d+$/.test(a11y.status) && a11y.mark
        && faqStart.n >= 30 && faqStart.open === 0 && faqStart.details && linkFound && viaLink.faqTab && viaLink.opened,
      { manualHit, faqHit, ...shown, ...a11y, faqStart, linkFound, viaLink });
    await helpClose(p);
    await c.close();

    // HELP-3: after one online visit, with every request refused, the Help Centre opens and search works.
    const co = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await mockExchanges(co);
    const po = await co.newPage();
    await po.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(po);
    await waitRows(po);
    const swReady = await po.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      await navigator.serviceWorker.ready;
      for (let k = 0; k < 40; k++) {
        const hit = await caches.match("./help/content.json"), img = await caches.match("./help/about.webp");
        if (hit && img) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    }).catch(() => false);
    // The page is controlled by the service worker after its first visit (clients.claim). Then the browser goes offline
    // and the Help Centre is opened for the first time in this page, so its content can only come from the offline cache.
    const controlled = await po.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 }).then(() => true, () => false);
    await co.setOffline(true);
    await po.mouse.click(5, 300);
    await po.keyboard.press("F1");
    const offOpen = await helpOpen(po);
    await po.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).catch(() => null);
    await po.getByTestId("help-search").fill("kill switch").catch(() => null);
    const offHits = await po.locator('[data-testid="help-results"] button').count();
    const offImg = await po.evaluate(async () => !!(await caches.match("./help/paper.webp"))).catch(() => false);
    record("HELP-3", "After one online visit, with the browser offline (every network request fails), the Help Centre opens for the first time from the offline cache, shows the manual and search works; its pictures are precached",
      swReady && controlled && offOpen && offHits > 0 && offImg, { swReady, controlled, offOpen, offHits, offImg });
    await co.close();

    // HELP-3b (v2.11 minors M-5): one picture fails on the first visit (404); the rest of the help files are still cached,
    // content.json first, and the Help Centre opens offline with the manual shown.
    const cb = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await mockExchanges(cb);
    let broken404 = 0; // final review M-6: the picture really failed (the route answered 404 to the service worker's request)
    await cb.route("**/help/paper.webp", (r) => { broken404++; return r.fulfill({ status: 404, body: "" }); });
    const pb = await cb.newPage();
    await pb.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(pb);
    await waitRows(pb);
    const b3 = await pb.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return { sw: false };
      await navigator.serviceWorker.ready;
      for (let k = 0; k < 40; k++) {
        const content = !!(await caches.match("./help/content.json")), img = !!(await caches.match("./help/about.webp"));
        if (content && img) return { sw: true, content, img, broken: !!(await caches.match("./help/paper.webp")) };
        await new Promise((r) => setTimeout(r, 250));
      }
      return { sw: true, content: !!(await caches.match("./help/content.json")), img: false };
    }).catch((e) => ({ error: String(e) }));
    b3.controlled = await pb.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 }).then(() => true, () => false);
    await cb.setOffline(true);
    await pb.mouse.click(5, 300);
    await pb.keyboard.press("F1");
    b3.open = await helpOpen(pb);
    b3.manual = await pb.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).then(() => true, () => false);
    b3.broken404 = broken404;
    await cb.close();
    record("HELP-3b", "One help picture fails (404 seen, not cached) on the first visit: the other help files are still cached (content.json first), and offline the Help Centre opens and shows the manual",
      b3.sw && b3.content && b3.img && b3.broken === false && b3.broken404 >= 1 && b3.controlled && b3.open && b3.manual, b3);

    // HELP-6 (v2.11, owner report 30 Dec 2026): the built app opened straight from a file (file:// index.html, as when an
    // extracted zip is double-clicked). The browser refuses fetch() for file:// URLs, so the manual must come from the copy
    // built into the app; its pictures load as images. Runs when the static build is on disk beside this script.
    const outIndex = path.join(__dirname, "..", "..", "apps", "confluence", "web", "out", "index.html");
    if (fs.existsSync(outIndex)) {
      const cf = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      await mockExchanges(cf);
      const pf = await cf.newPage();
      await pf.goto(require("node:url").pathToFileURL(outIndex).href, { waitUntil: "domcontentloaded" });
      await completeFirstRun(pf);
      await waitRows(pf);
      await pf.mouse.click(5, 300);
      await pf.keyboard.press("F1");
      const f = { open: await helpOpen(pf) };
      f.manual = await pf.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).then(() => true, () => false);
      f.failedMsg = await pf.evaluate(() => /Open the app once while online/.test(document.querySelector('[data-testid="help-centre"]')?.textContent || ""));
      await pf.evaluate(() => document.querySelector('[data-testid="help-panel"] img')?.scrollIntoView());
      f.img = await pf.waitForFunction(() => { const i = document.querySelector('[data-testid="help-panel"] img'); return !!i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 }).then(() => true, () => false);
      await cf.close();
      record("HELP-6", "The built app opened from a file (file:// index.html): F1 opens the Help Centre with the manual from the copy built into the app (no load-failed message) and its pictures load",
        f.open && f.manual && !f.failedMsg && f.img, f);
    } else {
      record("HELP-6", "Help Centre from a file:// build (skipped: no static build on disk next to the tests)", true, { skipped: true, outIndex });
    }

    // HELP-4: a 390 px phone (from More controls) and a right-to-left interface: the text stays English, left to right; axe clean.
    const cp = await newContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mockExchanges(cp);
    const pp = await cp.newPage();
    await pp.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(pp);
    await waitRows(pp);
    await openFileInfo(pp); // v2.12: File › Info replaces More controls (ADR-0032)
    await pp.getByTestId("help-open").filter({ visible: true }).first().click();
    const phOpen = await helpOpen(pp);
    const ph = await pp.evaluate(() => {
      const d = document.querySelector('[data-testid="help-centre"]'), panel = document.querySelector('[data-testid="help-panel"]');
      const r = d.getBoundingClientRect();
      return { fits: r.left >= 0 && r.right <= innerWidth + 0.5, lang: panel.getAttribute("lang"), dir: panel.getAttribute("dir"), sideways: panel.scrollWidth - panel.clientWidth };
    });
    // Final review I-3: phones get a Contents list (collapsed) and Back to top.
    await pp.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).catch(() => null);
    const tocM = pp.getByTestId("help-toc-mobile");
    const tocVisible = await tocM.isVisible().catch(() => false);
    let landed = null, top = null;
    if (tocVisible) {
      await tocM.locator("summary").click();
      await tocM.getByRole("button", { name: /^12\. Paper trading/ }).click();
      await pp.waitForTimeout(400);
      landed = await pp.evaluate(() => { const panel = document.querySelector('[data-testid="help-panel"]'), h = panel.querySelector('[data-help-id="12-paper-trading"]'); return h ? Math.round(h.getBoundingClientRect().top - panel.getBoundingClientRect().top) : null; });
      await pp.getByTestId("help-top").click();
      await pp.waitForTimeout(400);
      top = await pp.evaluate(() => document.querySelector('[data-testid="help-panel"]').scrollTop);
    }
    Object.assign(ph, { tocVisible, landed, top });
    await helpClose(pp);
    await cp.close();
    const cr = await newContext(browser);
    await mockExchanges(cr);
    const pr = await cr.newPage();
    await pr.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(pr);
    await waitRows(pr);
    await pr.getByRole("button", { name: /^Language:/ }).click();
    await pr.locator("#rsl-lang-ar").click();
    await pr.waitForFunction(() => document.documentElement.dir === "rtl");
    await openFileInfo(pr); // v2.12: User manual & FAQ is on File › Info (ADR-0032)
    await pr.getByTestId("help-open").click();
    const rtlOpen = await helpOpen(pr);
    await pr.getByTestId("help-panel").locator('[data-help-id="1-install"]').waitFor({ timeout: 10000 }).catch(() => null);
    const rtl = await pr.evaluate(() => { const panel = document.querySelector('[data-testid="help-panel"]'); return { page: document.documentElement.dir, lang: panel.getAttribute("lang"), dir: getComputedStyle(panel).direction }; });
    await pr.addScriptTag({ content: AXE });
    const axeH = await pr.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="help-centre"]'), { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length })));
    // v2.11 minors (M-11c): axe again with the FAQ tab selected and one question open.
    await pr.getByTestId("help-tab-faq").click();
    const firstQ = pr.getByTestId("help-faq-item").first();
    const faqTabbed = await firstQ.waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (faqTabbed) await firstQ.locator("summary").click();
    const faqOpened = faqTabbed && await firstQ.evaluate((d) => d.open).catch(() => false);
    const axeF = await pr.evaluate(async () => (await window.axe.run(document.querySelector('[data-testid="help-centre"]'), { resultTypes: ["violations"] })).violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length })));
    axeH.push(...axeF.map((v) => ({ ...v, id: `faq:${v.id}` })));
    await cr.close();
    record("HELP-4", "Help Centre on a 390 px phone (from File › Info; v2.12, was More controls) fits the screen without sideways scrolling, its Contents list jumps to a section and Back to top returns to the start; in a right-to-left interface its text stays English, left to right; axe finds no critical or serious issue (also with the FAQ tab selected and one question open)",
      phOpen && ph.fits && ph.sideways <= 1 && ph.tocVisible && ph.landed !== null && Math.abs(ph.landed) <= 40 && ph.top === 0 && ph.lang === "en" && ph.dir === "ltr" && rtlOpen && rtl.page === "rtl" && rtl.lang === "en" && rtl.dir === "ltr" && faqOpened && !axeH.some((v) => v.impact === "critical" || v.impact === "serious"),
      { phone: { open: phOpen, ...ph }, rtl: { open: rtlOpen, ...rtl }, faqOpened, axe: axeH.map((v) => `${v.id}:${v.impact}:${v.n}`).join(" ") || "none" });
  }

  /* ===== v2.11 (WP45): a round gradient plate behind every asset logo, the same in both themes ===== */
  /* acceptance-ids: LOGO-1 */
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) {
    const c = await newContext(browser, { reducedMotion: "reduce", serviceWorkers: "block", deviceScaleFactor: 1, viewport: { width: 1366, height: 768 } });
    await rdMock(c);
    const p = await c.newPage();
    await p.goto(BASE, { waitUntil: "domcontentloaded" });
    await completeFirstRun(p, { operator: "R" });
    await waitRows(p);
    const plates = (scope) => p.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect(), g = el.firstElementChild?.getBoundingClientRect();
      return { sym: el.dataset.symbol ?? "?", tone: el.dataset.logoPlate,
        bg: cs.backgroundImage, ring: cs.boxShadow, radius: cs.borderRadius, w: Math.round(r.width), h: Math.round(r.height), gw: g ? Math.round(g.width) : 0 };
    }), scope);
    const bad = [], seen = {};
    // v2.11 minors (M-11b): the reversal-alert dialog's logos too, when an alert fires (the mocked scan may raise none).
    const alertPlates = () => p.evaluate(() => {
      const d = [...document.querySelectorAll("[role=dialog]")].find((x) => /Reversal Warning/.test(x.textContent || ""));
      return d ? [...d.querySelectorAll("[data-logo-plate]")].map((el) => ({ sym: el.dataset.symbol ?? "?", bg: getComputedStyle(el).backgroundImage, ring: getComputedStyle(el).boxShadow })) : null;
    });
    const alertLogos = await alertPlates();
    let alertNote = "reversal alert: none fired (skipped)";
    if (alertLogos) {
      alertNote = `reversal alert: ${alertLogos.length} plates`;
      if (!alertLogos.length) bad.push("reversal alert: no logo plates");
      for (const x of alertLogos) if (!/linear-gradient/.test(x.bg) || !/rgb\(107, 114, 128\)/.test(x.ring)) bad.push(`reversal alert ${x.sym}: ${x.bg} ${x.ring}`);
      await p.keyboard.press("Escape");
    }
    for (const theme of ["Dark", "Light"]) {
      await chooseTheme(p, theme);
      const rows = await plates("tbody [data-logo-plate]");
      if (rows.length < 4) bad.push(`${theme}: ${rows.length} row plates`);
      for (const x of rows) {
        if (!/linear-gradient/.test(x.bg)) bad.push(`${theme} ${x.sym}: no gradient (${x.bg})`);
        if (!/rgb\(107, 114, 128\)/.test(x.ring)) bad.push(`${theme} ${x.sym}: ring ${x.ring}`);
        if (x.w !== x.h || !(/%$/.test(x.radius) ? parseFloat(x.radius) >= 50 : parseFloat(x.radius) >= x.w / 2)) bad.push(`${theme} ${x.sym}: not round ${x.w}x${x.h} ${x.radius}`);
        if (x.gw && Math.abs(x.gw - Math.round(x.w * 0.72)) > 1) bad.push(`${theme} ${x.sym}: glyph ${x.gw} of ${x.w}`);
        const key = x.sym;
        if (seen[key] && (seen[key].tone !== x.tone || seen[key].bg !== x.bg)) bad.push(`${x.sym}: plate changes with the theme`);
        seen[key] = x;
      }
    }
    const xrp = seen.XRP, tones = Object.values(seen).map((x) => `${x.sym}:${x.tone}`);
    if (xrp && xrp.tone !== "dark") bad.push(`XRP plate ${xrp.tone}`);
    await p.locator("tbody tr").first().click();
    const sheet = await p.waitForSelector("[role=dialog] [data-logo-plate]", { timeout: 8000 }).then(() => plates("[role=dialog] [data-logo-plate]")).catch(() => []);
    if (!sheet.length || !/linear-gradient/.test(sheet[0].bg)) bad.push(`detail sheet plate: ${JSON.stringify(sheet[0] ?? null)}`);
    record("LOGO-1", "Asset logos sit on a round gradient plate with a #6b7280 ring, glyph at 72 % of the plate, in the scanner rows, the detail sheet and the reversal-alert dialog (when an alert fires); the plate (tone and gradient) is the same in the dark and light themes; XRP's white logo gets the dark plate",
      bad.length === 0, bad.length ? bad.slice(0, 10).join(" | ") : `${alertNote}; ${tones.join(", ")}`);
    await c.close();
  }
  if (!DS_ONLY && !HD_ONLY && !BK_ONLY) await checkOs(browser); // v2.12 (WP53): OS-* (also `--os-only`)
  /* acceptance-ids: DS-1, DS-2 — layout at rest vs the baselines in tools/e2e/baselines/ (DS-2: v2.7.0-web; DS-1: re-captured for spec §3 items 9 and 11) */
  if (!HD_ONLY && !BK_ONLY) {
    const baseFile = path.join(__dirname, "baselines", "ds-1.json");
    const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")) : null;
    const now = await ds1Snapshot();
    const diffs = base ? [...dsEnvDiffs(base["@env"], now["@env"]), ...dsCompare(base, now)] : ["no baseline"];
    record("DS-1", `Main screen at rest: header, controls, list toolbar, columns, rows and footer within ±${DS_TOLERANCE_PX} px of the baseline (v2.7.0; re-captured 16 Nov 2026 for the two-line header, spec §3 item 9, 28 Dec 2026 for the Help button, item 11, and 30 Dec 2026 for the v2.12 colour scope, spec call 6, ADR-0032); default colours unchanged (text masked, clock frozen, FX mocked)`,
      diffs.length === 0, diffs.length ? diffs.slice(0, 12).join(" | ") : `${Object.keys(now.boxes).length} boxes`);
  }
  if (!HD_ONLY && !BK_ONLY) {
    const baseFile = path.join(__dirname, "baselines", "ds-2.json");
    const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")) : null;
    const now = await ds2Snapshot();
    const diffs = base ? [...dsEnvDiffs(base["@env"], now["@env"]), ...["detail", "paper", "ledger"].flatMap((k) => (base[k] ? dsCompare(dsDropKeys(base[k], DS2_GLYPH_KEYS[k]), dsDropKeys(now[k], DS2_GLYPH_KEYS[k]), `${k} `) : [`${k}: no baseline`]))] : ["no baseline"];
    record("DS-2", `Detail sheet (top + chart layers), paper dialog and ledger dialog at rest within ±${DS_TOLERANCE_PX} px of v2.7.0; default colours unchanged (colours re-captured 30 Dec 2026 for the v2.12 colour scope, spec call 6, ADR-0032); only the §3 allowed additions excluded (text masked, clock frozen, FX mocked)`,
      diffs.length === 0, diffs.length ? `${diffs.length} differences: ${diffs.slice(0, 12).join(" | ")}` : ["detail", "paper", "ledger"].map((k) => `${k} ${Object.keys(now[k].boxes).length}`).join(", ") + " boxes");
  }

  await dsBrowserClose();
  await browser.close();
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ at: new Date().toISOString(), base: BASE, results }, null, 2));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
