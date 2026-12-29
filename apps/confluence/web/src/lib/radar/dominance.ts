/**
 * dominance.ts — v2.11 (WP49) market dominance for the card beside Fear & Greed: the top five non-stablecoin assets by
 * share of the whole crypto market cap (CoinGecko's keyless public `/global`), and the top three stablecoins by share of
 * all USD-pegged stablecoin supply (DefiLlama `/stablecoins`, the host the radar already uses).
 *
 * Context only — never a vote: nothing here reaches scoring, the ledger, alerts, paper trading or the recorder.
 * Public data only: GET, no key, no credentials, no redirects (R12, R20; ADR-0003 amendment v2.11 WP49, probe DOM-PROBE-1).
 * Fetched only while the strip is open, at most once an hour per device (the UI task enforces the gate through
 * shouldDomFetch), cached in the existing "meta" collection and re-validated on read. CoinGecko API Terms §6.1: cached
 * figures are never shown once they are 24 hours old; §4.3 "Powered by CoinGecko" is shown by the card.
 *
 * Cooldowns: a CoinGecko 429 pauses that host (Retry-After, at most one hour; 60 s without one), and so does a rejected
 * fetch (a network or CORS error, which is how a 429 without CORS headers reaches a browser). DefiLlama goes through
 * the radar's shared gate and cooldown (stablecoins.ts llamaGet).
 */
import { realClock, type RateClock } from "../rate-gate";
import type { RadarPort } from "./store";
import { LLAMA_BASE, llamaGet, llamaPause } from "./stablecoins";

export const CG_GLOBAL_URL = "https://api.coingecko.com/api/v3/global";
const LLAMA_STABLES_PATH = "/stablecoins?includePrices=false";
export const LLAMA_STABLES_URL = `${LLAMA_BASE}${LLAMA_STABLES_PATH}`;
export const DOM_TTL_MS = 3_600_000;
export const DOM_CACHE_ID = "dominance-cache";
const DOM_COLLECTION = "meta";
/** CoinGecko API Terms §6.1.1: cached data is refreshed at least every 24 hours; older figures are not shown. */
export const DOM_MAX_AGE_MS = 86_400_000;
const TIMEOUT_MS = 10_000;
const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 3_600_000;
const SUPPLY_MAX_USD = 1e13;
const TOTAL_MAX_USD = 1e15;
const TOP_N = 5;
const STABLES_N = 3;

/** Symbols always treated as stablecoins, also when DefiLlama's list has not loaded. */
export const STABLE_FALLBACK: readonly string[] = ["usdt", "usdc", "dai", "usde", "usds", "fdusd", "pyusd", "tusd"];

export interface DomShare { symbol: string; pct: number }
export interface DominanceData {
  /** When this result was put together (ms). */
  asOf: number;
  /** When the CoinGecko part was fetched (ms); null when there is none. */
  cgAsOf: number | null;
  /** When the DefiLlama part was fetched (ms); null when there is none. */
  llamaAsOf: number | null;
  totalUsd: number | null;
  top: DomShare[];
  stables: DomShare[];
  stableTotalUsd: number | null;
  /** Whether each source answered on the fetch that produced `asOf`. */
  sources: { cg: boolean; llama: boolean };
}

let clock: RateClock = realClock;
let cgCooldownUntil = 0;
/** Test hook: the clock for cooldowns and times (null = the real clock); clears the CoinGecko cooldown. */
export function setDomClockForTests(c: RateClock | null): void {
  clock = c ?? realClock;
  cgCooldownUntil = 0;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SYMBOL = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const round1 = (x: number) => Math.round(x * 10) / 10;

/** CoinGecko `/global` → total market cap (USD), the share map (0–100 %, invalid entries dropped) and its update time. */
export function parseGlobal(json: unknown): { totalUsd: number; pct: Record<string, number>; updatedAt: number } | null {
  if (!isObj(json) || !isObj(json.data)) return null;
  const d = json.data;
  const total = isObj(d.total_market_cap) ? d.total_market_cap.usd : undefined;
  if (typeof total !== "number" || !Number.isFinite(total) || total <= 0 || total > TOTAL_MAX_USD) return null;
  if (!isObj(d.market_cap_percentage)) return null;
  const pct: Record<string, number> = {};
  for (const [k, v] of Object.entries(d.market_cap_percentage)) {
    const key = k.toLowerCase();
    if (!SYMBOL.test(key) || typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) continue;
    pct[key] = v;
  }
  if (!Object.keys(pct).length) return null;
  const upd = typeof d.updated_at === "number" && Number.isFinite(d.updated_at) && d.updated_at > 0 ? d.updated_at * 1000 : 0;
  return { totalUsd: total, pct, updatedAt: upd };
}

/** DefiLlama `/stablecoins` → USD-pegged supply per symbol (lower case, summed per symbol, largest first) and the total. */
export function parseStables(json: unknown): { total: number; bySymbol: { symbol: string; usd: number }[] } | null {
  if (!isObj(json) || !Array.isArray(json.peggedAssets)) return null;
  const by = new Map<string, number>();
  for (const a of json.peggedAssets) {
    if (!isObj(a) || typeof a.symbol !== "string" || a.pegType !== "peggedUSD" || !isObj(a.circulating)) continue;
    const sym = a.symbol.toLowerCase();
    const usd = a.circulating.peggedUSD;
    if (!SYMBOL.test(sym) || typeof usd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > SUPPLY_MAX_USD) continue;
    by.set(sym, (by.get(sym) ?? 0) + usd);
  }
  const bySymbol = [...by.entries()].map(([symbol, usd]) => ({ symbol, usd })).sort((a, b) => b.usd - a.usd);
  const total = bySymbol.reduce((t, x) => t + x.usd, 0);
  return bySymbol.length && total > 0 ? { total, bySymbol } : null;
}

/** The card's figures: top five non-stablecoins by share (stable = listed by DefiLlama or in the fallback list), top three stablecoins. */
export function buildDominance(
  g: { totalUsd: number; pct: Record<string, number>; updatedAt: number } | null,
  s: { total: number; bySymbol: { symbol: string; usd: number }[] } | null,
  now: number,
): DominanceData {
  const stable = new Set([...STABLE_FALLBACK, ...(s?.bySymbol.map((x) => x.symbol) ?? [])]);
  const top = g
    ? Object.entries(g.pct).filter(([k]) => !stable.has(k)).sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map(([symbol, pct]) => ({ symbol, pct: round1(pct) }))
    : [];
  const stables = s ? s.bySymbol.slice(0, STABLES_N).map((x) => ({ symbol: x.symbol, pct: round1((x.usd / s.total) * 100) })) : [];
  return {
    asOf: now, cgAsOf: g ? now : null, llamaAsOf: s ? now : null, totalUsd: g ? g.totalUsd : null, top, stables,
    stableTotalUsd: s ? s.total : null, sources: { cg: !!g, llama: !!s },
  };
}

/** A timeout (covering the body read) plus the caller's signal; resolves the race even if the fetcher ignores the signal. */
async function guarded<T>(work: (signal: AbortSignal) => Promise<T>, caller: AbortSignal | undefined, timeoutMs: number): Promise<T> {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  const id = setTimeout(abort, timeoutMs);
  if (caller) { if (caller.aborted) ctl.abort(); else caller.addEventListener("abort", abort, { once: true }); }
  const stop = new Promise<never>((_, reject) => {
    const fail = () => reject(new DOMException("Request cancelled", "AbortError"));
    if (ctl.signal.aborted) fail(); else ctl.signal.addEventListener("abort", fail, { once: true });
  });
  stop.catch(() => undefined);
  try {
    return await Promise.race([work(ctl.signal), stop]);
  } finally {
    clearTimeout(id);
    caller?.removeEventListener("abort", abort);
  }
}

const isNetworkError = (e: unknown) => e instanceof TypeError;

async function getGlobal(signal: AbortSignal | undefined, fetcher: typeof fetch, timeoutMs: number) {
  if (cgCooldownUntil > clock.now()) return null;
  try {
    return await guarded(async (sig) => {
      const res = await fetcher(CG_GLOBAL_URL, { cache: "no-store", credentials: "omit", redirect: "error", signal: sig, headers: { accept: "application/json" } });
      if (res.status === 429) {
        const header = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, MAX_COOLDOWN_MS) : DEFAULT_COOLDOWN_MS;
        cgCooldownUntil = Math.max(cgCooldownUntil, clock.now() + wait);
        return null;
      }
      if (!res.ok) return null;
      return parseGlobal(await res.json());
    }, signal, timeoutMs);
  } catch (e) {
    if (isNetworkError(e)) cgCooldownUntil = Math.max(cgCooldownUntil, clock.now() + DEFAULT_COOLDOWN_MS);
    return null;
  }
}

async function getStables(signal: AbortSignal | undefined, fetcher: typeof fetch, timeoutMs: number) {
  try {
    return await guarded(async (sig) => {
      const res = await llamaGet(LLAMA_STABLES_PATH, sig, fetcher);
      if (!res.ok) return null;
      return parseStables(await res.json());
    }, signal, timeoutMs);
  } catch (e) {
    if (isNetworkError(e)) llamaPause(DEFAULT_COOLDOWN_MS);
    return null; // RateLimitError (cooldown), timeout, abort, bad body: this part is missing
  }
}

/** Both sources at once; one failing still returns the other's part with its `sources` flag false. Never throws. */
export async function fetchDominance(signal?: AbortSignal, fetcher: typeof fetch = fetch, opts: { timeoutMs?: number } = {}): Promise<DominanceData> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const [g, s] = await Promise.all([getGlobal(signal, fetcher, timeoutMs), getStables(signal, fetcher, timeoutMs)]);
  return buildDominance(g, s, clock.now());
}

const young = (t: number | null, now: number): t is number => t !== null && t <= now && now - t < DOM_MAX_AGE_MS;

/** A partial result keeps the previous result's part for the source that failed, with that part's own time (≤ 24 h). */
export function mergeDominance(next: DominanceData, prev: DominanceData | null, now: number): DominanceData {
  const out: DominanceData = { ...next, sources: { ...next.sources } };
  if (!next.sources.cg && prev && prev.top.length && young(prev.cgAsOf, now)) {
    Object.assign(out, { top: prev.top, totalUsd: prev.totalUsd, cgAsOf: prev.cgAsOf });
  }
  if (!next.sources.llama && prev && prev.stables.length && young(prev.llamaAsOf, now)) {
    Object.assign(out, { stables: prev.stables, stableTotalUsd: prev.stableTotalUsd, llamaAsOf: prev.llamaAsOf });
  }
  return out;
}

/* ---------- per-device cache (meta store) ---------- */

const num = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const time = (v: unknown, now: number): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= now ? v : null);
function shares(v: unknown, n: number): DomShare[] {
  if (!Array.isArray(v)) return [];
  const out: DomShare[] = [];
  for (const x of v) {
    if (!isObj(x) || typeof x.symbol !== "string" || !SYMBOL.test(x.symbol)) continue;
    const pct = num(x.pct, 100);
    if (pct !== null) out.push({ symbol: x.symbol, pct });
  }
  return out.slice(0, n);
}

/** A stored doc is never trusted: every field is checked again; a part older than 24 hours is dropped (null when nothing is left). */
export async function loadDomCache(port: RadarPort, now: number): Promise<DominanceData | null> {
  try {
    const doc = await port.get(DOM_COLLECTION, DOM_CACHE_ID);
    if (!isObj(doc)) return null;
    const asOf = time(doc.asOf, now);
    if (asOf === null) return null;
    let cgAsOf = time(doc.cgAsOf, now), llamaAsOf = time(doc.llamaAsOf, now);
    let top = shares(doc.top, TOP_N), stables = shares(doc.stables, STABLES_N);
    let totalUsd = num(doc.totalUsd, TOTAL_MAX_USD), stableTotalUsd = num(doc.stableTotalUsd, SUPPLY_MAX_USD * 100);
    if (!young(cgAsOf, now) || !top.length) { cgAsOf = null; top = []; totalUsd = null; }
    if (!young(llamaAsOf, now) || !stables.length) { llamaAsOf = null; stables = []; stableTotalUsd = null; }
    if (!top.length && !stables.length) return null;
    const src = isObj(doc.sources) ? doc.sources : {};
    return { asOf, cgAsOf, llamaAsOf, totalUsd, top, stables, stableTotalUsd, sources: { cg: src.cg === true && !!top.length, llama: src.llama === true && !!stables.length } };
  } catch {
    return null;
  }
}

export async function saveDomCache(port: RadarPort, data: DominanceData): Promise<void> {
  await port.put(DOM_COLLECTION, DOM_CACHE_ID, {
    asOf: data.asOf, cgAsOf: data.cgAsOf, llamaAsOf: data.llamaAsOf, totalUsd: data.totalUsd, top: data.top,
    stables: data.stables, stableTotalUsd: data.stableTotalUsd, sources: data.sources,
  });
}

/** Fresh when put together at or before `now` and less than an hour ago. */
export function isDomFresh(data: DominanceData, now: number): boolean {
  return Number.isFinite(data.asOf) && data.asOf <= now && now - data.asOf < DOM_TTL_MS;
}

/** Same rule as fear-greed shouldFetch: on open when absent or stale; on the 15-minute re-check only when stale and no attempt in the last hour. */
export function shouldDomFetch(data: DominanceData | null, lastAttempt: number | null, now: number, initial: boolean): boolean {
  const stale = !data || !isDomFresh(data, now);
  if (initial) return stale;
  return stale && (lastAttempt === null || now - lastAttempt >= DOM_TTL_MS);
}
