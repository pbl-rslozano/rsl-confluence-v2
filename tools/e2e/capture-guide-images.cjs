// v2.11 (WP48): captures the 26 user-guide screenshots (v2.11 WP49: + market-strip) (docs/user-guide/images/*.webp) from a local static build on the
// acceptance tests' sample data, never real prices. Every image carries a "Sample data" mark. WebP quality 80 is encoded by
// the pinned Chromium itself (canvas), so no image library is added.
// Usage: build static, serve apps/confluence/web/out, then  node tools/e2e/capture-guide-images.cjs <url> [name …]
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { klines, stepOf, mockExchanges } = require("./exchange-mock.cjs");

const BASE = process.argv[2];
const ONLY = new Set(process.argv.slice(3));
const OUT = path.join(__dirname, "..", "..", "docs", "user-guide", "images");
const NOW = Date.UTC(2026, 11, 20, 9, 7, 0);
if (!BASE) { console.error("usage: node tools/e2e/capture-guide-images.cjs <url> [name …]"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

async function context(browser, opts = {}, realClock = false) {
  const now = realClock ? Date.now() : NOW;
  const c = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, reducedMotion: "reduce", serviceWorkers: "block", timezoneId: "UTC", locale: "en-US", colorScheme: "light", ...opts });
  // The tests' sample tickers without USDC: at the sample price of 101 the app would rightly flag USDC as de-pegged.
  const tickers = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "PAXGUSDT", "TSLABUSDT", "EURUSDT"].map((symbol, i) => ({ symbol, openPrice: "100", lastPrice: "101", quoteVolume: String(1e9 - i) }));
  await mockExchanges(c, null, realClock ? { now } : { now, tickers });
  await c.route(/^https:\/\/api\.pro\.coins\.ph\//, (r) => r.abort());
  await c.route(/\/x\/coinsph\/openapi\//, (route) => {
    const u = new URL(route.request().url());
    const json = (b) => route.fulfill({ status: 200, contentType: "text/plain;charset=UTF-8", body: JSON.stringify(b) });
    const pairs = ["BTC", "ETH", "SOL", "DOGE", "XRP", "USDT"];
    if (u.pathname.endsWith("/exchangeInfo")) return json({ timezone: "UTC", serverTime: Date.now(), symbols: pairs.map((b) => ({ symbol: `${b}PHP`, status: "trading", baseAsset: b, quoteAsset: "PHP" })) });
    if (u.pathname.endsWith("/ticker/24hr")) return json(pairs.map((b, i) => ({ symbol: `${b}PHP`, lastPrice: b === "USDT" ? "63" : "101", openPrice: "100", priceChangePercent: "1", quoteVolume: b === "XRP" ? "1000000" : String(9e8 - i) })));
    if (u.pathname.endsWith("/ticker/price")) return json({ symbol: u.searchParams.get("symbol"), price: "101" });
    return json(klines(u.searchParams.get("symbol") || "X", Math.min(1000, Number(u.searchParams.get("limit") || 200)), stepOf(u), now));
  });
  // One sample exchange-rate answer (needed for the PH premium); every other rate source, the radar and the update file are
  // refused, so nothing real appears in a picture (Fear & Greed and market dominance get sample answers, v2.11 WP49).
  const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
  const rates = { PHP: 58.5, EUR: 0.92, GBP: 0.79, JPY: 150, SAR: 3.75 };
  await c.route(/^https:\/\/api\.frankfurter\.dev\/v2\//, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith("/currencies")) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify([...Object.keys(rates), "USD"]) });
    return route.fulfill({ status: 200, headers: cors, body: JSON.stringify(Object.entries(rates).map(([quote, rate]) => ({ date: "2026-12-19", base: "USD", quote, rate }))) });
  });
  await c.route(/^https:\/\/(cdn\.jsdelivr\.net|latest\.currency-api\.pages\.dev|open\.er-api\.com|data-api\.ecb\.europa\.eu|www\.floatrates\.com|fapi\.binance\.com)\//, (r) => r.fulfill({ status: 503, body: "" }));
  // v2.11 (WP49): sample Fear & Greed, CoinGecko /global and DefiLlama /stablecoins answers for the context-strip picture
  // (made-up values in the sources' formats; every other DefiLlama path is refused).
  const DAY_S = 86400, dayS = Math.floor(now / 86400e3) * DAY_S;
  const fng = Array.from({ length: 31 }, (_, i) => { const v = [38, 33, 29, 41, 47, 52, 49, 44, 40, 36][i % 10]; return { value: String(v), value_classification: v < 45 ? "Fear" : "Neutral", timestamp: String(dayS - i * DAY_S) }; });
  await c.route(/^https:\/\/api\.alternative\.me\//, (r) => r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ name: "Fear and Greed Index", data: fng, metadata: { error: null } }) }));
  await c.route(/^https:\/\/api\.coingecko\.com\//, (r) => r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ data: { total_market_cap: { usd: 3.2e12 }, updated_at: Math.floor(now / 1000),
    market_cap_percentage: { btc: 57.95, eth: 9.58, usdt: 7.22, xrp: 4.1, bnb: 3.5, usdc: 2.6, sol: 2.4, doge: 1.1 } } }) }));
  await c.route(/^https:\/\/stablecoins\.llama\.fi\//, (r) => (new URL(r.request().url()).pathname === "/stablecoins"
    ? r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ peggedAssets: [["USDT", 188.2e9], ["USDC", 77.6e9], ["USDe", 6.0e9], ["DAI", 4.0e9]].map(([symbol, usd]) => ({ symbol, pegType: "peggedUSD", circulating: { peggedUSD: usd } })) }) })
    : r.fulfill({ status: 503, body: "" })));
  await c.route("**/updates/latest.json", (r) => r.fulfill({ status: 404, body: "" }));
  const p = await c.newPage();
  // Coins.ph pictures run on the real clock: the app's Coins.ph request pacing waits on elapsed time, which a fixed clock stops.
  if (!realClock) await p.clock.setFixedTime(NOW);
  return { c, p };
}
async function firstRun(p, stopAt) {
  await p.goto(BASE, { waitUntil: "domcontentloaded" });
  await p.waitForSelector("#wiz-title", { timeout: 20000 });
  if (stopAt === "language") return;
  await p.getByRole("button", { name: /^Next$/ }).click();
  const inputs = p.locator("section input:not([type=file])");
  await inputs.nth(0).fill("rsLozano — Personal trading desk");
  await inputs.nth(1).fill("Personal");
  await inputs.nth(2).fill("PERS");
  if (stopAt === "workspace") return;
  await p.getByRole("button", { name: /^Next$/ }).click();
  await p.locator("section input").first().fill("Ronald");
  await p.getByRole("button", { name: /^Finish$/ }).click();
  await p.waitForSelector("#wiz-title", { state: "detached", timeout: 60000 });
  const offer = p.getByTestId("tour-offer");
  if (await offer.waitFor({ timeout: 8000 }).then(() => true, () => false)) await p.getByTestId("tour-offer-later").click();
  await p.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 4, null, { timeout: 30000 });
  await p.waitForTimeout(1500);
}
/* v2.12 (WP53, ADR-0032): the controls sit on ribbon tabs and the File page; the helpers below are the acceptance suite's. */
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
async function theme(p, name) {
  await p.evaluate((n) => { try { localStorage.setItem("rsl-theme", n.toLowerCase()); } catch {} }, name);
  if ((await p.evaluate(() => document.documentElement.dataset.theme)) === name.toLowerCase()) return;
  await ribbonPick(p, "theme", name);
  await p.waitForTimeout(250);
  await p.keyboard.press("Escape").catch(() => {});
}
/** File › <entry>: opens the dialog the entry opens. */
async function fileEntry(p, entry) {
  await p.locator("#oFileTab").click();
  await p.locator("#oFile:not([hidden])").waitFor({ timeout: 10000 });
  await p.locator(`#oFile [data-file="${entry}"]`).click();
  await p.getByRole("dialog").first().waitFor({ timeout: 10000 });
}
async function shot(p, name) {
  await p.mouse.move(1, 1);
  await p.waitForTimeout(400);
  await p.evaluate(() => {
    const b = document.createElement("div");
    b.id = "__guide_mark";
    b.textContent = "Sample data · illustrative, not real prices";
    b.setAttribute("style", "position:fixed;z-index:2147483647;left:8px;bottom:8px;padding:3px 8px;border-radius:6px;font:600 12px system-ui,sans-serif;background:#7c2d12;color:#fff;opacity:.92;pointer-events:none");
    document.body.appendChild(b);
  });
  const png = await p.screenshot({ type: "png" });
  await p.evaluate(() => document.getElementById("__guide_mark")?.remove());
  // Encoded in a blank page: the app's content-security policy (rightly) refuses data: fetches.
  const conv = await p.context().browser().newPage();
  const webp = await conv.evaluate(async (b64) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const cv = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    cv.getContext("2d").drawImage(img, 0, 0);
    return cv.toDataURL("image/webp", 0.8).split(",")[1];
  }, png.toString("base64"));
  await conv.close();
  fs.writeFileSync(path.join(OUT, `${name}.webp`), Buffer.from(webp, "base64"));
  console.log(`  ok   ${name}.webp ${Math.round(Buffer.from(webp, "base64").length / 1024)} KB`);
}
/** A command by its old header name, after showing its ribbon place. */
const openHeader = async (p, key, re) => { const place = await shellShow(p, key); await (SHELL_SLOTS.has(key) ? place.getByRole("button", { name: re }).first() : place).click(); };
const sheetTo = async (p, re) => {
  const el = p.getByRole("dialog").getByText(re).filter({ visible: true }).first();
  await el.waitFor({ timeout: 15000 });
  await el.evaluate((e) => e.scrollIntoView({ block: "start" }));
  await p.waitForTimeout(300);
};
const closeDialogs = async (p) => { for (let k = 0; k < 3 && (await p.locator('[role="dialog"]').count()); k++) { await p.keyboard.press("Escape"); await p.waitForTimeout(300); } };

const SHOTS = [
  ["first-start-language", { fresh: "language" }, async () => {}],
  ["first-start-workspace", { fresh: "workspace" }, async () => {}],
  ["terminal-light", {}, async (p) => theme(p, "Light")],
  ["terminal-dark", {}, async (p) => theme(p, "Dark")],
  ["market-strip", {}, async (p) => { await theme(p, "Dark"); await p.getByTestId("fng-toggle").click(); await p.getByTestId("dom-row").first().waitFor({ timeout: 15000 }); await p.getByTestId("fng-gauge").waitFor({ timeout: 15000 }); await p.waitForTimeout(600); }],
  ["detail-overview", {}, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await p.waitForTimeout(800); }],
  ["detail-analysis", {}, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await sheetTo(p, /Trend (&|and) reversal/i); }],
  ["detail-levels", {}, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await sheetTo(p, /Fair[- ]value gaps|Key levels/i); }],
  ["detail-indicators", {}, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await sheetTo(p, /^Indicator panel/); }],
  ["chart-replay", {}, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await p.getByRole("button", { name: /Replay/i }).first().click(); await p.waitForTimeout(800); }],
  ["source-menu", {}, async (p) => { await (await ribbonCmd(p, "source")).click(); await p.locator("#oMenu:not([hidden])").waitFor({ timeout: 5000 }); await p.waitForTimeout(300); }],
  ["coinsph-scan", { coins: true }, async () => {}],
  ["coinsph-detail", { coins: true }, async (p) => { await p.getByRole("button", { name: /^BTC/ }).first().click(); await p.getByTestId("price-chart").waitFor({ timeout: 15000 }); await p.waitForTimeout(1500); }],
  ["watchlists", {}, async (p) => openHeader(p, "watchlists", /Watchlists/i)],
  ["saved-scans", {}, async (p) => openHeader(p, "saved", /Saved scans/i)],
  ["scoring-profile", {}, async (p) => openHeader(p, "profile", /Scoring profile/i)],
  ["alert-inbox", {}, async (p) => openHeader(p, "inbox", /Alert inbox/i)],
  ["ledger", {}, async (p) => openHeader(p, "ledger")],
  ["ledger-gate", {}, async (p) => { await openHeader(p, "ledger"); await sheetTo(p, /^Not proven yet|^Proven/); }],
  ["paper", {}, async (p) => openHeader(p, "paper")],
  ["paper-settings", {}, async (p) => { await openHeader(p, "paper"); await sheetTo(p, /Risk settings/i); }],
  ["private-api", {}, async (p) => fileEntry(p, "api")],
  ["language-menu", {}, async (p) => p.getByRole("button", { name: /^Language/i }).first().click()],
  ["about", {}, async (p) => fileEntry(p, "settings")],
  ["phone", { phone: true }, async () => {}],
  ["phone-more-controls", { phone: true }, async (p) => { await shellShow(p, "filter"); await p.waitForTimeout(300); }], // v2.12: the Find pop-up (file name kept for the manual's link)
];

(async () => {
  const browser = await chromium.launch();
  let bad = 0;
  for (const [name, o, act] of SHOTS) {
    if (ONLY.size && !ONLY.has(name)) continue;
    const { c, p } = await context(browser, o.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}, !!o.coins);
    try {
      await firstRun(p, o.fresh);
      if (o.coins) {
        await ribbonPick(p, "source", "Coins.ph (PH)");
        await p.waitForFunction(() => /PHP/.test(document.querySelector("tbody tr")?.textContent ?? ""), null, { timeout: 30000 });
        await p.waitForTimeout(1000);
      }
      await act(p);
      await p.waitForTimeout(500);
      await shot(p, name);
    } catch (e) {
      bad++;
      console.log(`  FAIL ${name}: ${String(e.message).split("\n")[0]}`);
    }
    await closeDialogs(p).catch(() => {});
    await c.close();
  }
  await browser.close();
  const files = fs.readdirSync(OUT).filter((f) => f.endsWith(".webp"));
  const total = files.reduce((s, f) => s + fs.statSync(path.join(OUT, f)).size, 0);
  console.log(`${files.length} images, ${(total / 1048576).toFixed(2)} MB${bad ? `, ${bad} failed` : ""}`);
  process.exitCode = bad ? 1 : 0;
})();
