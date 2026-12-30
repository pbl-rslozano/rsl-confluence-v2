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
 * Final review (29 Dec 2026): each part has its own age — a part that failed is asked again once its host's cooldown has
 * passed (any failure but closing the strip starts at least 60 s), a good part keeps its hour (M-1); nothing older than
 * 24 hours is shown, even while the strip stays open and fetches keep failing (M-2, visibleDominance); the stablecoin total
 * counts every USD-pegged asset (M-3); a pegged symbol hides a top coin only if its supply is material (M-4); "Updated" uses
 * CoinGecko's own update time (M-12); stablecoins keep DefiLlama's spelling ("USDe").
 */
import { realClock, type RateClock } from "../rate-gate";
import type { RadarPort } from "./store";
import { LLAMA_BASE, llamaGet, llamaPause } from "./stablecoins";
import { RateLimitError } from "../market-client";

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

/** symbol: lower-case key; label: the provider's own spelling, when it differs from the upper-cased key (stablecoins). */
export interface DomShare { symbol: string; pct: number; label?: string }
export interface DominanceData {
  /** When this result was put together (ms). */
  asOf: number;
  /** When the CoinGecko part was fetched (ms); null when there is none. */
  cgAsOf: number | null;
  /** CoinGecko's own `updated_at` for that part (ms), when valid and not in the future; null otherwise. */
  cgUpdatedAt: number | null;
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
/** A display spelling: letters, digits and . _ - + only, at most 20 characters. */
const LABEL = /^[\p{L}\p{N}._+-]{1,20}$/u;
/** M-4: a pegged asset hides a top coin of the same symbol only when its supply is at least this share of the coin's cap. */
const MATERIAL = 0.5;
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
export function parseStables(json: unknown): { total: number; bySymbol: { symbol: string; usd: number; label: string }[] } | null {
  if (!isObj(json) || !Array.isArray(json.peggedAssets)) return null;
  const by = new Map<string, { usd: number; label: string }>();
  let total = 0;
  for (const a of json.peggedAssets) {
    if (!isObj(a) || a.pegType !== "peggedUSD" || !isObj(a.circulating)) continue;
    const usd = a.circulating.peggedUSD;
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0 || usd > SUPPLY_MAX_USD) continue;
    total += usd; // M-3: every USD-pegged asset counts towards "all stablecoin supply", whatever its symbol
    if (typeof a.symbol !== "string") continue;
    const label = a.symbol.trim(), sym = label.toLowerCase();
    if (!SYMBOL.test(sym)) continue;
    const prev = by.get(sym);
    by.set(sym, { usd: (prev?.usd ?? 0) + usd, label: prev?.label ?? (LABEL.test(label) ? label : sym.toUpperCase()) });
  }
  const bySymbol = [...by.entries()].map(([symbol, x]) => ({ symbol, usd: x.usd, label: x.label })).sort((a, b) => b.usd - a.usd);
  return bySymbol.length && total > 0 ? { total, bySymbol } : null;
}

/** The card's figures: top five non-stablecoins by share (stable = listed by DefiLlama or in the fallback list), top three stablecoins. */
export function buildDominance(
  g: { totalUsd: number; pct: Record<string, number>; updatedAt: number } | null,
  s: { total: number; bySymbol: { symbol: string; usd: number; label?: string }[] } | null,
  now: number,
): DominanceData {
  // A fallback-list symbol is always a stablecoin; any other symbol only when DefiLlama lists it as USD-pegged with a supply
  // of at least half the market cap its CoinGecko share implies (M-4: a tiny pegged token named "XRP" never hides XRP).
  const fallback = new Set(STABLE_FALLBACK);
  const pegged = new Map((s?.bySymbol ?? []).map((x) => [x.symbol, x.usd]));
  const isStable = (k: string, pct: number) => fallback.has(k) || (pegged.has(k) && !!g && (pegged.get(k) ?? 0) >= MATERIAL * (pct / 100) * g.totalUsd);
  const top = g
    ? Object.entries(g.pct).filter(([k, v]) => !isStable(k, v)).sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map(([symbol, pct]) => ({ symbol, pct: round1(pct) }))
    : [];
  const stables = s ? s.bySymbol.slice(0, STABLES_N).map((x) => ({ symbol: x.symbol, pct: round1((x.usd / s.total) * 100), ...(x.label ? { label: x.label } : {}) })) : [];
  const upd = g && g.updatedAt > 0 && g.updatedAt <= now ? g.updatedAt : null;
  return {
    asOf: now, cgAsOf: g ? now : null, cgUpdatedAt: upd, llamaAsOf: s ? now : null, totalUsd: g ? g.totalUsd : null, top, stables,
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


const cgPause = (ms: number) => { cgCooldownUntil = Math.max(cgCooldownUntil, clock.now() + ms); };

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
      if (!res.ok) { cgPause(DEFAULT_COOLDOWN_MS); return null; }
      const g = parseGlobal(await res.json());
      if (!g) cgPause(DEFAULT_COOLDOWN_MS);
      return g;
    }, signal, timeoutMs);
  } catch {
    // Network or CORS error, timeout or a bad body: the part is retried after 60 s. Closing the strip (the caller's
    // abort) starts no cooldown.
    if (!signal?.aborted) cgPause(DEFAULT_COOLDOWN_MS);
    return null;
  }
}

async function getStables(signal: AbortSignal | undefined, fetcher: typeof fetch, timeoutMs: number) {
  try {
    return await guarded(async (sig) => {
      const res = await llamaGet(LLAMA_STABLES_PATH, sig, fetcher);
      if (!res.ok) { llamaPause(DEFAULT_COOLDOWN_MS); return null; }
      const s = parseStables(await res.json());
      if (!s) llamaPause(DEFAULT_COOLDOWN_MS);
      return s;
    }, signal, timeoutMs);
  } catch (e) {
    // RateLimitError: the shared cooldown already holds (a 429 or a pause); anything else but closing the strip pauses 60 s.
    if (!(e instanceof RateLimitError) && !signal?.aborted) llamaPause(DEFAULT_COOLDOWN_MS);
    return null;
  }
}

/**
 * The parts asked for (`need`, default both) at once; a part not asked for, cooling down or failing comes back empty with
 * its `sources` flag false (mergeDominance then keeps the previous one). Never throws.
 */
export async function fetchDominance(signal?: AbortSignal, fetcher: typeof fetch = fetch, opts: { timeoutMs?: number; need?: { cg: boolean; llama: boolean } } = {}): Promise<DominanceData> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const need = opts.need ?? { cg: true, llama: true };
  const [g, s] = await Promise.all([need.cg ? getGlobal(signal, fetcher, timeoutMs) : null, need.llama ? getStables(signal, fetcher, timeoutMs) : null]);
  return buildDominance(g, s, clock.now());
}

const young = (t: number | null, now: number): t is number => t !== null && t <= now && now - t < DOM_MAX_AGE_MS;

/** A partial result keeps the previous result's part for the source that failed, with that part's own time (≤ 24 h). */
export function mergeDominance(next: DominanceData, prev: DominanceData | null, now: number): DominanceData {
  const out: DominanceData = { ...next, sources: { ...next.sources } };
  if (!next.sources.cg && prev && prev.top.length && young(prev.cgAsOf, now)) {
    Object.assign(out, { top: prev.top, totalUsd: prev.totalUsd, cgAsOf: prev.cgAsOf, cgUpdatedAt: prev.cgUpdatedAt });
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
    const label = typeof x.label === "string" && LABEL.test(x.label) && x.label.toLowerCase() === x.symbol ? x.label : undefined;
    if (pct !== null) out.push({ symbol: x.symbol, pct, ...(label ? { label } : {}) });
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
    let cgUpdatedAt = time(doc.cgUpdatedAt, now);
    let top = shares(doc.top, TOP_N), stables = shares(doc.stables, STABLES_N);
    let totalUsd = num(doc.totalUsd, TOTAL_MAX_USD), stableTotalUsd = num(doc.stableTotalUsd, SUPPLY_MAX_USD * 100);
    if (!young(cgAsOf, now) || !top.length) { cgAsOf = null; cgUpdatedAt = null; top = []; totalUsd = null; }
    if (!young(llamaAsOf, now) || !stables.length) { llamaAsOf = null; stables = []; stableTotalUsd = null; }
    if (!top.length && !stables.length) return null;
    const src = isObj(doc.sources) ? doc.sources : {};
    return { asOf, cgAsOf, cgUpdatedAt, llamaAsOf, totalUsd, top, stables, stableTotalUsd, sources: { cg: src.cg === true && !!top.length, llama: src.llama === true && !!stables.length } };
  } catch {
    return null;
  }
}

export async function saveDomCache(port: RadarPort, data: DominanceData): Promise<void> {
  await port.put(DOM_COLLECTION, DOM_CACHE_ID, {
    asOf: data.asOf, cgAsOf: data.cgAsOf, cgUpdatedAt: data.cgUpdatedAt, llamaAsOf: data.llamaAsOf, totalUsd: data.totalUsd, top: data.top,
    stables: data.stables, stableTotalUsd: data.stableTotalUsd, sources: data.sources,
  });
}

const partYoung = (t: number | null, now: number, max: number) => t !== null && t <= now && now - t < max;

/** M-1: which parts to ask for — a part that is missing or an hour old or more. */
export function domNeeds(data: DominanceData | null, now: number): { cg: boolean; llama: boolean } {
  return {
    cg: !data || !data.top.length || !partYoung(data.cgAsOf, now, DOM_TTL_MS),
    llama: !data || !data.stables.length || !partYoung(data.llamaAsOf, now, DOM_TTL_MS),
  };
}

/** Fresh when both parts are there and each is less than an hour old (a partial result is not fresh, M-1). */
export function isDomFresh(data: DominanceData, now: number): boolean {
  const n = domNeeds(data, now);
  return !n.cg && !n.llama;
}

/**
 * Whether to ask again. On open: when a part is missing or stale. On the 15-minute re-check: the same, and only when the
 * last attempt is at least 60 s old — the host's own cooldown (60 s, or Retry-After up to an hour) then decides whether a
 * request is really made, so a failed part is retried after its cooldown and a good part keeps its hour.
 */
export function shouldDomFetch(data: DominanceData | null, lastAttempt: number | null, now: number, initial: boolean): boolean {
  const n = domNeeds(data, now);
  if (!n.cg && !n.llama) return false;
  if (initial) return true;
  return lastAttempt === null || now - lastAttempt >= DEFAULT_COOLDOWN_MS;
}

/** M-2: what may be shown at `now` — each part only while younger than 24 hours; null when nothing is left. */
export function visibleDominance(data: DominanceData | null, now: number): DominanceData | null {
  if (!data) return null;
  const cg = data.top.length > 0 && young(data.cgAsOf, now), llama = data.stables.length > 0 && young(data.llamaAsOf, now);
  if (!cg && !llama) return null;
  return {
    ...data,
    ...(cg ? {} : { top: [], totalUsd: null, cgAsOf: null, cgUpdatedAt: null }),
    ...(llama ? {} : { stables: [], stableTotalUsd: null, llamaAsOf: null }),
  };
}

/**
 * The card's time line: `current` when every shown part is less than an hour old ("Updated"), else "Last update"; `at` is
 * the oldest shown part's time — for the top five CoinGecko's own update time when known (M-12), else the fetch time.
 */
export function domStatus(data: DominanceData | null, now: number): { current: boolean; at: number | null } {
  if (!data) return { current: false, at: null };
  const parts: { fetched: number | null; shown: number | null }[] = [];
  if (data.top.length) parts.push({ fetched: data.cgAsOf, shown: data.cgUpdatedAt !== null && data.cgAsOf !== null ? Math.min(data.cgUpdatedAt, data.cgAsOf) : data.cgAsOf });
  if (data.stables.length) parts.push({ fetched: data.llamaAsOf, shown: data.llamaAsOf });
  if (!parts.length) return { current: false, at: null };
  const times = parts.map((p) => p.shown).filter((x): x is number => x !== null);
  return { current: parts.every((p) => partYoung(p.fetched, now, DOM_TTL_MS)), at: times.length ? Math.min(...times) : null };
}
