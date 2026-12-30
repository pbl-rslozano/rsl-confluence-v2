// v2.11 (WP49): market dominance — CoinGecko global market-cap shares and DefiLlama stablecoin supply. Context only.
// Run: npm run test:dominance   (node scripts/run-engine-tests.mjs dominance.test.mjs)
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  CG_GLOBAL_URL, LLAMA_STABLES_URL, DOM_TTL_MS, DOM_CACHE_ID, STABLE_FALLBACK,
  parseGlobal, parseStables, buildDominance, fetchDominance, mergeDominance,
  loadDomCache, saveDomCache, isDomFresh, shouldDomFetch, setDomClockForTests,
  domNeeds, visibleDominance, domStatus,
} from "./radar/dominance.ts";
import { setLlamaClockForTests } from "./radar/stablecoins.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const J = (x) => JSON.stringify(x);
const HOUR = 3_600_000, DAY = 86_400_000;
const fakeClock = (t0 = 1_800_000_000_000) => { const c = { t: t0, now: () => c.t, sleep: async (ms) => { c.t += ms; } }; return c; };
const fresh = () => { const c = fakeClock(); setDomClockForTests(c); setLlamaClockForTests(c); return c; };

// The CoinGecko docs sample (btc 57.9539…, eth 9.5822…, usdt 7.2232…) extended with sol, bnb, xrp, usdc, doge.
const GLOBAL = { data: { total_market_cap: { usd: 3.2e12 }, updated_at: 1_798_489_392,
  market_cap_percentage: { btc: 57.95390905, eth: 9.58223, usdt: 7.22322, xrp: 4.1, bnb: 3.5, usdc: 2.6, sol: 2.4, doge: 1.1 } } };
const STABLES = { peggedAssets: [
  { symbol: "USDT", pegType: "peggedUSD", circulating: { peggedUSD: 188.2e9 } },
  { symbol: "USDC", pegType: "peggedUSD", circulating: { peggedUSD: 77.6e9 } },
  { symbol: "USDe", pegType: "peggedUSD", circulating: { peggedUSD: 6.0e9 } },
  { symbol: "DAI", pegType: "peggedUSD", circulating: { peggedUSD: 4.0e9 } },
  { symbol: "EURC", pegType: "peggedEUR", circulating: { peggedEUR: 0.2e9 } },
  { symbol: "SMALL", pegType: "peggedUSD", circulating: { peggedUSD: 3.0e9 } },
] };
const res = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body });
const fetcherFor = (handlers, calls) => async (url, init) => {
  calls.push(String(url));
  if (String(url) === CG_GLOBAL_URL) return handlers.cg(init);
  if (String(url) === LLAMA_STABLES_URL) return handlers.llama(init);
  throw new Error("unexpected " + url);
};
const memPort = () => { const m = new Map(); return { m, get: async (c, id) => m.get(`${c}/${id}`), put: async (c, id, doc) => { m.set(`${c}/${id}`, JSON.parse(JSON.stringify(doc))); } }; };

try {
  ok("URLs and constants", CG_GLOBAL_URL === "https://api.coingecko.com/api/v3/global" && LLAMA_STABLES_URL === "https://stablecoins.llama.fi/stablecoins?includePrices=false" && DOM_TTL_MS === HOUR && DOM_CACHE_ID === "dominance-cache");

  /* ---------- parse ---------- */
  const g = parseGlobal(GLOBAL);
  ok("parseGlobal reads total and percentages", g && g.totalUsd === 3.2e12 && g.pct.btc === 57.95390905 && g.pct.doge === 1.1 && g.updatedAt === 1_798_489_392_000, J(g));
  const gBad = parseGlobal({ data: { total_market_cap: { usd: 1e12 }, updated_at: 1, market_cap_percentage: { btc: 50, nan: "x", inf: Infinity, neg: -1, big: 101 } } });
  ok("parseGlobal rejects non-finite, negative, > 100 % values", gBad && J(Object.keys(gBad.pct)) === J(["btc"]), J(gBad));
  ok("parseGlobal: no total or no shares → null", parseGlobal({ data: { market_cap_percentage: { btc: 50 } } }) === null && parseGlobal({ data: { total_market_cap: { usd: 1e12 }, market_cap_percentage: {} } }) === null && parseGlobal(null) === null && parseGlobal("x") === null);
  const s = parseStables(STABLES);
  ok("parseStables: USD-pegged only, sorted, lower-case symbols", s && J(s.bySymbol.map((x) => x.symbol)) === J(["usdt", "usdc", "usde", "dai", "small"]) && s.total === 278.8e9, J(s));
  ok("parseStables: junk → null", parseStables({}) === null && parseStables({ peggedAssets: [{ symbol: "X", circulating: { peggedUSD: -1 } }] }) === null);

  /* ---------- build ---------- */
  const now = 1_800_000_000_000;
  const d = buildDominance(g, s, now);
  ok("top five excludes stablecoins", J(d.top.map((x) => x.symbol)) === J(["btc", "eth", "xrp", "bnb", "sol"]) && !d.top.some((x) => /usd/.test(x.symbol)), J(d.top));
  ok("top shares rounded to 1 decimal", d.top[0].pct === 58 && d.top[1].pct === 9.6, J(d.top.slice(0, 2)));
  ok("stable shares of all stablecoin supply", J(d.stables.map((x) => x.symbol)) === J(["usdt", "usdc", "usde"]) && d.stables[0].pct === 67.5 && d.stableTotalUsd === 278.8e9, J(d.stables));
  ok("built data carries times and sources", d.asOf === now && d.cgAsOf === now && d.llamaAsOf === now && d.totalUsd === 3.2e12 && d.sources.cg && d.sources.llama);
  const fb = buildDominance(g, null, now);
  ok("fallback stable list when DefiLlama is not loaded", STABLE_FALLBACK.includes("usdt") && STABLE_FALLBACK.includes("usdc") && !fb.top.some((x) => x.symbol === "usdt" || x.symbol === "usdc") && fb.stables.length === 0 && fb.stableTotalUsd === null && fb.sources.llama === false, J(fb.top));
  const few = buildDominance({ totalUsd: 1e12, pct: { btc: 60, eth: 10, usdt: 5, sol: 3 }, updatedAt: 0 }, s, now);
  ok("fewer than five", few.top.length === 3, J(few.top));

  /* ---------- fetch ---------- */
  let c = fresh(), calls = [];
  const both = await fetchDominance(undefined, fetcherFor({ cg: () => res(200, GLOBAL), llama: () => res(200, STABLES) }, calls));
  ok("fetch: both sources", both.top.length === 5 && both.stables.length === 3 && both.sources.cg && both.sources.llama && calls.length === 2, J({ calls }));
  let init = null;
  c = fresh(); calls = [];
  await fetchDominance(undefined, async (url, i) => { calls.push(url); if (url === CG_GLOBAL_URL) init = i; return url === CG_GLOBAL_URL ? res(200, GLOBAL) : res(200, STABLES); });
  ok("fetch: no-store, no credentials, no redirects", init && init.cache === "no-store" && init.credentials === "omit" && init.redirect === "error" && !("headers" in init && init.headers && JSON.stringify(init.headers).match(/key|auth/i)), J(init));

  c = fresh(); calls = [];
  const down = await fetchDominance(undefined, fetcherFor({ cg: () => { throw new Error("boom"); }, llama: () => res(200, STABLES) }, calls));
  ok("one source down", down.top.length === 0 && down.stables.length === 3 && down.sources.cg === false && down.sources.llama === true && down.cgAsOf === null, J(down));

  c = fresh(); calls = [];
  const f429 = fetcherFor({ cg: () => res(429, {}, {}), llama: () => res(200, STABLES) }, calls);
  const r1 = await fetchDominance(undefined, f429);
  c.t += 30_000;
  const before = calls.filter((u) => u === CG_GLOBAL_URL).length;
  await fetchDominance(undefined, f429);
  ok("cooldown after 429", r1.sources.cg === false && before === 1 && calls.filter((u) => u === CG_GLOBAL_URL).length === 1, J(calls));
  c.t += 31_000;
  await fetchDominance(undefined, f429);
  ok("cooldown after 429 ends after 60 s", calls.filter((u) => u === CG_GLOBAL_URL).length === 2, J(calls));
  c = fresh(); calls = [];
  const f429h = fetcherFor({ cg: () => res(429, {}, { "retry-after": "999999" }), llama: () => res(200, STABLES) }, calls);
  await fetchDominance(undefined, f429h);
  c.t += HOUR - 1;
  await fetchDominance(undefined, f429h);
  ok("Retry-After is capped at one hour", calls.filter((u) => u === CG_GLOBAL_URL).length === 1);
  c.t += 2;
  await fetchDominance(undefined, f429h);
  ok("Retry-After is capped at one hour (then retried)", calls.filter((u) => u === CG_GLOBAL_URL).length === 2);

  c = fresh(); calls = [];
  const fNet = fetcherFor({ cg: () => { throw new TypeError("Failed to fetch"); }, llama: () => res(200, STABLES) }, calls);
  await fetchDominance(undefined, fNet);
  c.t += 59_000;
  await fetchDominance(undefined, fNet);
  ok("network error starts cooldown", calls.filter((u) => u === CG_GLOBAL_URL).length === 1, J(calls));

  c = fresh(); calls = [];
  const hung = await fetchDominance(undefined, fetcherFor({ cg: () => new Promise(() => {}), llama: () => res(200, STABLES) }, calls), { timeoutMs: 50 });
  ok("timeout → that source false", hung.sources.cg === false && hung.sources.llama === true, J(hung.sources)); // a hang would never reach this line

  /* ---------- cache ---------- */
  const port = memPort();
  await saveDomCache(port, d);
  const back = await loadDomCache(port, now + 2 * HOUR);
  ok("stale keeps asOf", back && back.asOf === now && J(back.top) === J(d.top) && !isDomFresh(back, now + 2 * HOUR) && isDomFresh(back, now + HOUR - 1), J(back));
  const old = await loadDomCache(port, now + DAY);
  ok("CoinGecko part older than 24 h is not returned", old === null || (old.top.length === 0 && old.cgAsOf === null && old.totalUsd === null), J(old));
  ok("cache: future asOf not trusted", (await loadDomCache(port, now - 1)) === null);
  const portBad = memPort(); await portBad.put("meta", DOM_CACHE_ID, { asOf: now, top: [{ symbol: "<b>", pct: 500 }], stables: "x" });
  const bad = await loadDomCache(portBad, now);
  ok("cache is re-validated on read", bad === null || (bad.top.length === 0 && bad.stables.length === 0), J(bad));

  /* ---------- merge (partial failure) ---------- */
  const later = now + 2 * HOUR;
  const partial = buildDominance(null, s, later);
  const merged = mergeDominance(partial, d, later);
  ok("partial failure keeps cached CoinGecko part with its cgAsOf", J(merged.top) === J(d.top) && merged.cgAsOf === now && merged.totalUsd === d.totalUsd && merged.llamaAsOf === later && merged.asOf === later && merged.sources.cg === false, J(merged));
  const tooOld = mergeDominance(buildDominance(null, s, now + DAY), d, now + DAY);
  ok("merge drops a cached CoinGecko part older than 24 h", tooOld.top.length === 0 && tooOld.cgAsOf === null, J(tooOld));
  const llamaDown = mergeDominance(buildDominance(g, null, later), d, later);
  ok("partial failure keeps cached stablecoin part with its llamaAsOf", J(llamaDown.stables) === J(d.stables) && llamaDown.llamaAsOf === now && llamaDown.stableTotalUsd === d.stableTotalUsd, J(llamaDown));

  /* ---------- when to fetch ---------- */
  ok("fetch on open when nothing cached or stale", shouldDomFetch(null, null, now, true) && shouldDomFetch(d, null, now + HOUR, true) && !shouldDomFetch(d, null, now + 1, true));
  // Final review M-1: a failed part is retried once its cooldown (60 s, or Retry-After) has passed; a good part keeps its hour.
  ok("re-check after a failure waits for the cooldown, not an hour", !shouldDomFetch(null, now, now + 30_000, false) && shouldDomFetch(null, now, now + 60_000, false) && !shouldDomFetch(d, null, now + 15 * 60_000, false));
  const half = buildDominance(null, s, now);
  ok("domNeeds: only the missing or stale part", J(domNeeds(half, now + 1)) === J({ cg: true, llama: false }) && J(domNeeds(d, now + 1)) === J({ cg: false, llama: false }) && J(domNeeds(d, now + HOUR)) === J({ cg: true, llama: true }) && J(domNeeds(null, now)) === J({ cg: true, llama: true }));
  ok("a partial result is not fresh", !isDomFresh(half, now + 1) && shouldDomFetch(half, now, now + 1, true));
  {
    const c1 = fresh(); const calls1 = [];
    let cgDown = true;
    const f = fetcherFor({ cg: () => (cgDown ? res(503, {}) : res(200, GLOBAL)), llama: () => res(200, STABLES) }, calls1);
    const first = await fetchDominance(undefined, f);
    c1.t += 30_000;
    const early = await fetchDominance(undefined, f, { need: domNeeds(first, c1.t) });
    const cgEarly = calls1.filter((u) => u === CG_GLOBAL_URL).length, llamaEarly = calls1.filter((u) => u === LLAMA_STABLES_URL).length;
    cgDown = false;
    c1.t += 31_000;
    const later = await fetchDominance(undefined, f, { need: domNeeds(mergeDominance(early, first, c1.t), c1.t) });
    const merged2 = mergeDominance(later, mergeDominance(early, first, c1.t - 31_000), c1.t);
    ok("partial result: missing CoinGecko part is retried on the next open after the cooldown", first.top.length === 0 && cgEarly === 1 && calls1.filter((u) => u === CG_GLOBAL_URL).length === 2 && merged2.top.length === 5, J(calls1));
    ok("the good part keeps its hour (DefiLlama not asked again)", llamaEarly === 1 && calls1.filter((u) => u === LLAMA_STABLES_URL).length === 1 && merged2.llamaAsOf === first.llamaAsOf && merged2.cgAsOf === c1.t, J({ calls1, l: merged2.llamaAsOf, f: first.llamaAsOf }));
  }
  {
    const c2 = fresh(); const calls2 = [];
    const ac = new AbortController();
    const f = fetcherFor({ cg: () => new Promise(() => {}), llama: () => res(200, STABLES) }, calls2);
    const p1 = fetchDominance(ac.signal, f, { timeoutMs: 5000 });
    ac.abort();
    await p1;
    await fetchDominance(undefined, f, { timeoutMs: 30 });
    c2.t += 1000;
    await fetchDominance(undefined, f, { timeoutMs: 30 });
    ok("closing (caller abort) starts no cooldown; a timeout does", calls2.filter((u) => u === CG_GLOBAL_URL).length === 2, J(calls2));
  }

  /* ---------- final review M-2: nothing older than 24 h is shown ---------- */
  const vis1 = visibleDominance(d, now + DAY - 1), vis2 = visibleDominance(d, now + DAY);
  ok("visibleDominance keeps parts younger than 24 h", vis1 && vis1.top.length === 5 && vis1.stables.length === 3, J(vis1));
  ok("visibleDominance drops parts at 24 h", vis2 === null, J(vis2));
  const mixed = { ...d, cgAsOf: now - DAY, llamaAsOf: now };
  const vis3 = visibleDominance(mixed, now);
  ok("visibleDominance drops only the expired part", vis3 && vis3.top.length === 0 && vis3.totalUsd === null && vis3.stables.length === 3, J(vis3));

  /* ---------- final review M-3, M-4, USDe, M-12 ---------- */
  const odd = parseStables({ peggedAssets: [
    { symbol: "USDT", pegType: "peggedUSD", circulating: { peggedUSD: 180e9 } },
    { symbol: "USDC", pegType: "peggedUSD", circulating: { peggedUSD: 75e9 } },
    { symbol: "USD+", pegType: "peggedUSD", circulating: { peggedUSD: 15e9 } },
  ] });
  const oddD = buildDominance(g, odd, now);
  ok("stables total includes assets with odd symbols", odd.total === 270e9 && oddD.stables[0].pct === 66.7 && oddD.stableTotalUsd === 270e9, J({ total: odd.total, st: oddD.stables }));
  ok("stable labels keep DefiLlama's spelling", d.stables[2].symbol === "usde" && d.stables[2].label === "USDe" && d.stables[0].label === "USDT", J(d.stables));
  const tiny = parseStables({ peggedAssets: [...STABLES.peggedAssets, { symbol: "XRP", pegType: "peggedUSD", circulating: { peggedUSD: 1e6 } }] });
  ok("tiny pegged asset sharing a top coin's symbol does not exclude it", buildDominance(g, tiny, now).top.some((x) => x.symbol === "xrp"), J(buildDominance(g, tiny, now).top));
  const g1 = { ...g, pct: { ...g.pct, usd1: 3.0 } }; // implied 3 % × 3.2 T = 96 bn
  const big = parseStables({ peggedAssets: [...STABLES.peggedAssets, { symbol: "USD1", pegType: "peggedUSD", circulating: { peggedUSD: 60e9 } }] });
  const small = parseStables({ peggedAssets: [...STABLES.peggedAssets, { symbol: "USD1", pegType: "peggedUSD", circulating: { peggedUSD: 40e9 } }] });
  ok("material pegged asset (≥ 50 % of its implied cap) is excluded", !buildDominance(g1, big, now).top.some((x) => x.symbol === "usd1"), J(buildDominance(g1, big, now).top));
  ok("immaterial pegged asset (< 50 % of its implied cap) is kept", buildDominance(g1, small, now).top.some((x) => x.symbol === "usd1"), J(buildDominance(g1, small, now).top));
  const noUsdc = parseStables({ peggedAssets: STABLES.peggedAssets.filter((a) => a.symbol !== "USDC") });
  ok("a fallback-list stablecoin is excluded even when DefiLlama lacks it", !buildDominance(g, noUsdc, now).top.some((x) => x.symbol === "usdc"));
  ok("cgUpdatedAt from CoinGecko's updated_at", d.cgUpdatedAt === 1_798_489_392_000 && buildDominance({ ...g, updatedAt: now + HOUR }, s, now).cgUpdatedAt === null && buildDominance({ ...g, updatedAt: 0 }, s, now).cgUpdatedAt === null, String(d.cgUpdatedAt));
  const st1 = domStatus(d, now + 60_000);
  ok("domStatus: current, timed by CoinGecko's own update", st1.current === true && st1.at === 1_798_489_392_000, J(st1));
  const st2 = domStatus({ ...d, cgUpdatedAt: null }, now + 2 * HOUR);
  ok("domStatus: stale after an hour, timed by the oldest shown part", st2.current === false && st2.at === now, J(st2));
  const st3 = domStatus(buildDominance(null, s, now), now + 1);
  ok("domStatus: stablecoin part alone uses its fetch time", st3.current === true && st3.at === now, J(st3));
  await saveDomCache(port, d);
  const back2 = await loadDomCache(port, now + 1);
  ok("cache keeps labels and cgUpdatedAt", back2 && back2.stables[2].label === "USDe" && back2.cgUpdatedAt === d.cgUpdatedAt, J(back2));
  const portLab = memPort(); await portLab.put("meta", DOM_CACHE_ID, { ...d, stables: [{ symbol: "usdt", pct: 60, label: "\u0000evil" }], cgUpdatedAt: now + DAY });
  const lab = await loadDomCache(portLab, now);
  ok("cache: a bad label or a future cgUpdatedAt is not trusted", lab && lab.stables[0].label === undefined && lab.cgUpdatedAt === null, J(lab));

  /* ---------- never a vote ---------- */
  const ROOT = join(process.cwd(), "..", "..", "..");
  const lib = join(process.cwd(), "src", "lib");
  const scanned = readdirSync(lib).filter((f) => /^(engine.*|confluence-v2.*|paper.*)\.ts$/.test(f)).map((f) => join(lib, f));
  const rec = join(ROOT, "apps", "confluence", "recorder");
  const walk = (dir) => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "node_modules" ? [] : walk(join(dir, e.name))) : /\.(ts|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : []) : [];
  const files = [...scanned, ...walk(rec)];
  const users = files.filter((f) => /dominance/.test(readFileSync(f, "utf8")));
  ok("no engine, scoring, paper, ledger or recorder source imports dominance", files.length > 5 && users.length === 0, users.join(", "));
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`dominance: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
