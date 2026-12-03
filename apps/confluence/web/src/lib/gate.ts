/**
 * gate.ts — exchange-scan audit of 28 Nov 2026 (owner request): Gate.io spot ("gate") scan source, USDT and USDC
 * markets.
 *
 * Public market data only: keyless, no account, order, wallet or margin endpoint (R12, R20). Gate serves its private
 * endpoints on the same host, so only the four read paths in GATE_READ_PATHS are ever allowed (public-hosts.ts).
 * Gate's CORS has not been probed yet, so — like Upbit — EVERY request goes through `relayGet` (native-relay.ts):
 * the same-origin rewrite `/x/gate/...` on the web, the adapters' native GET in the desktop and phone apps, and a
 * plain fetch in Node (server route, recorder, replay). A refused or missing relay is a GateFeedError ("feed
 * unavailable") and never falls back to a direct browser fetch.
 *
 * API (Gate API v4, https://www.gate.com/docs/developers/apiv4/ — the page refused automated reading on 28 Nov 2026,
 * so every shape below is from the published reference as known before that day and is [not verified by probe]):
 *   - GET /api/v4/spot/currency_pairs → [{id "BTC_USDT", base, quote, trade_status "tradable" | …}];
 *   - GET /api/v4/spot/tickers → [{currency_pair, last, change_percentage (percent), base_volume, quote_volume, …}];
 *   - GET /api/v4/spot/candlesticks?currency_pair=&interval=&from=&to= (unix seconds) → rows
 *     [t (s), quote volume, close, high, low, open, base volume, window_closed]; at most 1,000 points per request;
 *     intervals 10s, 1m, 5m, 15m, 30m, 1h, 4h, 8h, 1d, 7d, 30d (7d and 30d are not Monday weeks or calendar months,
 *     so 1w and 1M are built here from 1d);
 *   - GET /api/v4/spot/order_book?currency_pair=&limit= → {bids: [[price, size]], asks: [[price, size]]};
 *   - public spot endpoints: about 200 requests per 10 s per endpoint per IP.
 * Rows not on their interval's bucket edge are skipped (a change of alignment, e.g. days cut at UTC+8, shows as a
 * feed error, never as misaligned bars). The bar still forming (window_closed false, or a close time in the future)
 * is never kept. Windows overlap by one bar, so an inclusive or exclusive `to` both give a gap-free series.
 *
 * One shared gate (GATE_REQUESTS_PER_S, half of the documented 20/s, because the web relay shares Netlify's IP)
 * covers every Gate request. 429 and 418 → RateLimitError and the venue "gate" cooldown.
 *
 * Import cycle: market-client imports this module and this module imports market-client. Nothing here touches a
 * market-client binding at module load — only inside functions — so either load order works.
 */
import type { Kline } from "./indicators";
import { inClass, type AssetClassFilter } from "./asset-classes";
import { DEFAULT_QUOTE, rememberPairs, type QuoteMode } from "./quotes";
import { venueIdOf, venueSymbol } from "./venue-ids";
import { createRateGate, monotonicClock, type RateClock, type RateGate } from "./rate-gate";
import { RelayError, relayGet } from "./native-relay";
import { GATE_ORIGIN, GATE_PROXY_PREFIX, GATE_READ_PATHS, NATIVE_HOSTS, type NativeHostRule } from "./public-hosts";
import { aggregateCoinbase } from "./coinbase";
import {
  INTERVAL_MS, RateLimitError, SYNTHETIC_DAY_INTERVALS, assertFresh, assertNotCoolingDown, barCloseTime, byUsdDesc, clampLimit,
  contiguousTail, dropUnclosed, filterTickers, noteVenueRateLimit, passesTurnoverFloor, pickQuotes, quoteMapOf, splitLiquidity,
  universeOf, type OrderBook, type TickerSet,
} from "./market-client";

/** Points per candle request (Gate docs: at most 1,000). */
export const GATE_MAX_POINTS = 1000;
/** Candle requests one series may make (1M at 1,000 bars needs 30,000 days and stops here: about 330 bars, cold). */
export const GATE_MAX_REQUESTS_PER_SERIES = 10;
/** Pause between candle batches and between the windows of one series; the shared gate is the hard ceiling. */
export const GATE_PAUSE_MS = 120;
/** Series fetched at once; the shared gate decides how fast their windows actually go. */
export const GATE_CONCURRENCY = 4;
/** Half of Gate's documented ~200 requests per 10 s per endpoint per IP, for the whole host. */
export const GATE_REQUESTS_PER_S = 10;
/** Quotes offered. */
const QUOTES = new Set(["USDT", "USDC"]);

const RULE: NativeHostRule = NATIVE_HOSTS.find((r) => r.origin === GATE_ORIGIN) ?? { origin: GATE_ORIGIN, paths: GATE_READ_PATHS, purpose: "Gate.io" };

/** The Gate feed cannot be reached through the relay (refused path, missing rewrite, unreadable body, network). */
export class GateFeedError extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.name = "GateFeedError";
    this.kind = kind;
  }
}

/* ---------------- intervals ---------------- */

const NATIVE: Record<string, string> = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "8h": "8h", "1d": "1d" };
const AGGREGATED: Record<string, [string, number]> = { "6h": ["1h", 6], "12h": ["4h", 3], "1w": ["1d", 7], "1M": ["1d", 30] };

/**
 * Gate candle interval for an app interval. 6h = 6 × 1h, 12h = 3 × 4h, 1w = Monday weeks and 1M = calendar months
 * from 1d, 2d/4d synthetic days from 1d: those are "aggregated" (`aggregate` set, no delta fetch; 1M's 30 is nominal).
 */
export function gateInterval(interval: string): { upstream: string; aggregate?: number; baseMs: number } | null {
  const native = NATIVE[interval];
  if (native) return { upstream: native, baseMs: INTERVAL_MS[interval] };
  const days = SYNTHETIC_DAY_INTERVALS[interval];
  const agg = days ? (["1d", days] as [string, number]) : AGGREGATED[interval];
  return agg ? { upstream: agg[0], aggregate: agg[1], baseMs: INTERVAL_MS[agg[0]] } : null;
}

/** Monday 5 Jan 1970 00:00 UTC: weekly buckets are anchored here (the epoch itself is a Thursday). */
const WEEK_ANCHOR_MS = 4 * 86_400_000;
/** Open time of the `interval` bucket containing `t` (calendar months for 1M, Monday weeks for 1w, else epoch). */
export function gateBucketStart(interval: string, t: number): number {
  if (interval === "1M") { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
  const ms = INTERVAL_MS[interval];
  const off = interval === "1w" ? WEEK_ANCHOR_MS : 0;
  return Math.floor((t - off) / ms) * ms + off;
}
function bucketsBack(interval: string, start: number, n: number): number {
  if (interval === "1M") { const d = new Date(start); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1); }
  return start - n * INTERVAL_MS[interval];
}

/* ---------------- parsing ---------------- */

/**
 * Candle rows → ascending bars with `open[i]` true when row i is flagged `window_closed` false. Row layout
 * `[t (s), quote volume, close, high, low, open, base volume, window_closed]`; volume = base volume (index 6), or
 * quote volume ÷ close on a 6-field row. Rows with a missing or non-numeric field — or, with `baseMs`, not on that
 * bucket edge — are skipped. A body that is not a row array (an error envelope such as `{label, message}`) throws.
 */
export function parseGateCandles(json: unknown, baseMs?: number): { k: Kline[]; open: boolean[] } {
  if (!Array.isArray(json)) throw new Error("Gate candles: unexpected response (no row array)");
  const out: { bar: Kline; open: boolean }[] = [];
  for (const r of json) {
    if (!Array.isArray(r) || r.length < 6) continue;
    if (r.slice(0, 6).some((v) => (typeof v === "string" ? v.trim() === "" : typeof v !== "number"))) continue;
    const close = Number(r[2]);
    const base = r.length > 6 && String(r[6]).trim() !== "" ? Number(r[6]) : Number(r[1]) / close;
    const bar: Kline = { time: Number(r[0]) * 1000, open: Number(r[5]), high: Number(r[3]), low: Number(r[4]), close, volume: base };
    if (![bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)) continue;
    if (baseMs && bar.time % baseMs !== 0) continue;
    out.push({ bar, open: r.length > 7 && String(r[7]).toLowerCase() === "false" });
  }
  out.sort((a, b) => a.bar.time - b.bar.time);
  return { k: out.map((o) => o.bar), open: out.map((o) => o.open) };
}

/* ---------------- transport, pacing, errors ---------------- */

let clock: RateClock = monotonicClock;
/** One gate for the whole host: every Gate request shares one per-IP budget. */
let gate: RateGate = createRateGate(GATE_REQUESTS_PER_S, 1000, clock);

/** Test hook: use `c` (null = the real monotonic clock) for pacing, with a fresh gate. */
export function setGateClockForTests(c: RateClock | null): void {
  clock = c ?? monotonicClock;
  gate = createRateGate(GATE_REQUESTS_PER_S, 1000, clock);
}
/** Test hook: a fresh gate on the current clock. */
export function resetGateForTests(): void {
  setGateClockForTests(clock === monotonicClock ? null : clock);
}

const feedError = (label: string, kind: string, detail: string) => new GateFeedError(kind, `${label}: Gate.io feed unavailable (${detail}).`);

/**
 * Fail fast on a cooldown, wait for the gate, check the cooldown again, then GET through the relay. 429/418 →
 * RateLimitError + the "gate" cooldown; a relay refusal, a 404 (missing rewrite), any other non-OK status or an
 * unreadable body → GateFeedError. Never a direct browser fetch.
 */
async function gateGet(pathAndQuery: string, label: string, signal?: AbortSignal): Promise<unknown> {
  assertNotCoolingDown("gate");
  await gate.take(signal);
  assertNotCoolingDown("gate");
  let res;
  try {
    res = await relayGet(RULE, GATE_PROXY_PREFIX, pathAndQuery, signal);
  } catch (e) {
    if (e instanceof RelayError) throw feedError(label, e.kind, e.message);
    throw e; // AbortError
  }
  if (res.status === 429 || res.status === 418) {
    const header = Number(res.headers.get("retry-after"));
    const retryAfterMs = Number.isFinite(header) && header > 0 ? header * 1000 : res.status === 418 ? 600_000 : 60_000;
    const err = new RateLimitError(`${label}: rate limited (Gate.io ${res.status}).`, retryAfterMs);
    noteVenueRateLimit("gate", err);
    throw err;
  }
  if (res.status === 404) throw feedError(label, "HTTP_404", "HTTP 404 — the relay route or the pair is missing");
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    if (res.status < 200 || res.status >= 300) throw feedError(label, "HTTP", `HTTP ${res.status}`);
    throw feedError(label, "PARSE", e instanceof Error ? e.message : "unreadable response");
  }
  if (res.status < 200 || res.status >= 300) {
    const tag = body && typeof body === "object" ? String((body as { label?: unknown }).label ?? "") : "";
    if (tag === "TOO_MANY_REQUESTS") {
      const err = new RateLimitError(`${label}: rate limited (Gate.io ${tag}).`, 60_000);
      noteVenueRateLimit("gate", err);
      throw err;
    }
    throw feedError(label, "HTTP", `HTTP ${res.status}${/^[A-Z_]{2,40}$/.test(tag) ? ` ${tag}` : ""}`);
  }
  return body;
}

function pairOrThrow(symbol: string): string {
  const id = venueIdOf("gate", symbol);
  if (!id) throw new Error(`${symbol}: not a Gate.io USDT or USDC pair`);
  return id;
}

/** One candle window: bars opening in [oldest, newest] (ms), as returned (open bars flagged). */
async function candleWindow(pair: string, upstream: string, baseMs: number, oldest: number, newest: number, label: string, signal?: AbortSignal) {
  // `to` = one second before the bar after `newest`: the newest bar is included whether Gate reads `to` as inclusive or
  // exclusive, and the next bar (possibly still forming) never is.
  const q = `/api/v4/spot/candlesticks?currency_pair=${encodeURIComponent(pair)}&interval=${upstream}&from=${Math.floor(oldest / 1000)}&to=${Math.floor((newest + baseMs) / 1000) - 1}`;
  return parseGateCandles(await gateGet(q, label, signal), baseMs);
}

/**
 * Up to `want` bar slots ending at the bar opening at `newest`, in windows of up to 1,000 points walking back, each
 * window overlapping the previous one by one bar, at most GATE_MAX_REQUESTS_PER_SERIES requests. An empty window ends
 * the walk (nothing older). Open bars are never kept. The cooldown is checked before every window.
 */
async function closedWindows(pair: string, upstream: string, baseMs: number, newest: number, want: number, label: string, signal?: AbortSignal): Promise<Kline[]> {
  const byTime = new Map<number, Kline>();
  let end = newest;
  let walked = 0;
  for (let req = 0; req < GATE_MAX_REQUESTS_PER_SERIES && walked < want; req++) {
    if (req > 0) await clock.sleep(GATE_PAUSE_MS, signal);
    const n = Math.min(GATE_MAX_POINTS, want - walked + (req > 0 ? 1 : 0));
    const start = end - (n - 1) * baseMs;
    const { k, open } = await candleWindow(pair, upstream, baseMs, start, end, label, signal);
    if (!k.length) break;
    k.forEach((b, i) => { if (!open[i] && b.time <= newest) byTime.set(b.time, b); });
    walked += req > 0 ? n - 1 : n;
    if (start <= 0) break;
    end = start; // overlap by one bar: correct whether Gate's `to` is inclusive or exclusive
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Closed bars of one Gate series. Native intervals: `bars` (100–1,000; fewer for a delta request). Aggregated
 * intervals: enough base bars for `bars` complete buckets ending at the last closed bucket, within the request cap.
 * Pages merged without duplicates, open bars dropped, the newest contiguous run kept; never padded (scored cold).
 */
export async function fetchGateKlines(symbol: string, interval: string, signal?: AbortSignal, bars = 200, delta = false): Promise<Kline[]> {
  const mapped = gateInterval(interval);
  if (!mapped) throw new Error(`Gate.io has no ${interval} candles`);
  const pair = pairOrThrow(symbol);
  const now = Date.now();
  const forming = gateBucketStart(interval, now);
  const newest = forming - mapped.baseMs;
  const count = mapped.aggregate ? clampLimit(bars) : clampLimit(bars, delta);
  const want = mapped.aggregate
    ? Math.min(GATE_MAX_POINTS * GATE_MAX_REQUESTS_PER_SERIES, Math.round((forming - bucketsBack(interval, forming, count)) / mapped.baseMs))
    : count;
  const raw = await closedWindows(pair, mapped.upstream, mapped.baseMs, newest, want, symbol, signal);
  const closed = contiguousTail(dropUnclosed(raw, mapped.baseMs, now), mapped.baseMs);
  const finalSeries = mapped.aggregate
    ? contiguousTail(aggregateCoinbase(closed, interval, mapped.baseMs), INTERVAL_MS[interval]).slice(-count)
    : closed.slice(-count);
  assertFresh(finalSeries, INTERVAL_MS[interval] ?? mapped.baseMs, symbol);
  return finalSeries;
}

/**
 * One backfill page for fetchHistory / fetchHistoryRange: closed bars opening at or before `endTime`, one window of
 * 1,000. `rows` is the window size whenever any candle came back (a short window means no-trade gaps, not the end of
 * history); only an empty window ends it.
 */
export async function fetchGateHistoryPage(symbol: string, upstream: string, endTime: number, signal?: AbortSignal): Promise<{ bars: Kline[]; rows: number }> {
  const g = INTERVAL_MS[upstream];
  const now = Date.now();
  const pair = pairOrThrow(symbol);
  const newest = Math.min(Math.floor(endTime / g) * g, Math.floor(now / g) * g - g);
  const { k, open } = await candleWindow(pair, upstream, g, newest - (GATE_MAX_POINTS - 1) * g, newest, `Gate.io history ${symbol}`, signal);
  return { bars: k.filter((b, i) => !open[i] && b.time <= endTime && barCloseTime(b.time, g) <= now), rows: k.length ? GATE_MAX_POINTS : 0 };
}

/* ---------------- universe ---------------- */

interface RawGatePair { id?: string; base?: string; quote?: string; trade_status?: string }
interface RawGateTicker { currency_pair?: string; last?: string; change_percentage?: string; quote_volume?: string }
interface GateRow { t: RawGateTicker; symbol: string }

/**
 * The scan list for Gate (same parameter order as fetchBybitTickers). `/spot/currency_pairs` keeps `trade_status
 * "tradable"` USDT and USDC pairs; `/spot/tickers` gives every ticker in one call. USD volume = `quote_volume` (USDC
 * converted at the venue's USDC price by pickQuotes, as on OKX); 24 h change = `change_percentage`.
 */
export async function fetchGateTickers(
  assets?: string[],
  limit = 200,
  signal?: AbortSignal,
  assetClass: AssetClassFilter = "crypto",
  quote: QuoteMode = DEFAULT_QUOTE,
  floorUsd = 0,
): Promise<TickerSet> {
  const pairs = await gateGet("/api/v4/spot/currency_pairs", "Gate.io pairs", signal);
  if (!Array.isArray(pairs)) throw new Error("Gate.io pairs: unexpected response");
  const tickerJson = await gateGet("/api/v4/spot/tickers", "Gate.io ticker upstream", signal);
  if (!Array.isArray(tickerJson)) throw new Error("Gate.io tickers: unexpected response");
  const tradable = new Map<string, { base: string; quote: string }>();
  for (const p of pairs as RawGatePair[]) {
    if (!p || typeof p.id !== "string" || p.trade_status !== "tradable") continue;
    const [b, q] = p.id.toUpperCase().split("_");
    if (!QUOTES.has(q)) continue;
    tradable.set(p.id.toUpperCase(), { base: String(p.base ?? b).toUpperCase(), quote: q });
  }
  const rows: GateRow[] = [];
  const seen = new Set<string>();
  const known: [string, { base: string; quote: string }][] = [];
  for (const t of tickerJson as RawGateTicker[]) {
    if (!t || typeof t.currency_pair !== "string") continue;
    const id = t.currency_pair.toUpperCase();
    const meta = tradable.get(id);
    const symbol = meta ? venueSymbol("gate", id) : null;
    if (!meta || !symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    rows.push({ t, symbol });
    known.push([symbol, meta]);
  }
  rememberPairs("gate", known);
  const lastOf = (r: GateRow) => parseFloat(r.t.last ?? "");
  const qvOf = (r: GateRow) => parseFloat(r.t.quote_volume ?? "") || 0;
  const picked = pickQuotes("gate", rows, (r) => r.symbol, qvOf, lastOf, quote);
  const ranked = picked.rows.sort(byUsdDesc);
  const usd = (r: { qvUsd: number }) => (Number.isFinite(r.qvUsd) ? r.qvUsd : 0);
  const universe = universeOf("gate", ranked.map((r) => ({ symbol: r.symbol, qv: usd(r) })));
  const inCls = ranked.filter((r) => inClass("gate", r.symbol, assetClass));
  const turnover = inCls.filter((r) => passesTurnoverFloor("gate", r.symbol, usd(r)));
  const { kept: floored, thin } = splitLiquidity("gate", turnover, floorUsd, assets, limit);
  const tickers = floored.map(({ t: r, qvUsd }, i) => {
    const pct = parseFloat(r.t.change_percentage ?? "");
    return {
      rank: i + 1,
      symbol: r.symbol,
      lastPrice: r.t.last ?? "0",
      priceChangePercent: (Number.isFinite(pct) ? pct : 0).toFixed(4),
      quoteVolume: String(usd({ qvUsd })),
    };
  });
  return {
    tickers: filterTickers(tickers, assets, limit, "gate"), universe, basis: {}, belowFloor: inCls.length - turnover.length,
    quoteBySymbol: quoteMapOf(floored), quoteCounts: picked.counts, approx: picked.approx, depeg: picked.depeg, thin,
  };
}

/* ---------------- order book ---------------- */

const levels = (rows: unknown): [number, number][] =>
  Array.isArray(rows)
    ? (rows as unknown[][]).map((r) => [Number(r?.[0]), Number(r?.[1])] as [number, number]).filter(([p, q]) => p > 0 && q > 0)
    : [];

/** `/api/v4/spot/order_book?currency_pair=&limit=100` — `{bids, asks}` rows `[price, size]` [not verified by probe]. */
export async function fetchGateOrderBook(symbol: string, signal?: AbortSignal): Promise<OrderBook> {
  const pair = pairOrThrow(symbol);
  const j = (await gateGet(`/api/v4/spot/order_book?currency_pair=${encodeURIComponent(pair)}&limit=100`, `Gate.io depth ${symbol}`, signal)) as { bids?: unknown; asks?: unknown } | null;
  return { bids: levels(j?.bids), asks: levels(j?.asks) };
}
