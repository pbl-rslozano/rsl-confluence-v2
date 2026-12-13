/**
 * htf-feed.ts — v2.10 (WP42, K-Dense audit H-1): higher-timeframe candles for the recorder's workspace rules.
 *
 * The recorder builds a rule's higher timeframes from its own base candles when that gives at least HTF_MIN_BARS
 * complete bars (`htfFromBase`); the 1d series of crypto pairs comes from the Fund trend feed's daily bars. Everything
 * else (4h and 1d under a 15m base, 1w under a 1h base, any timeframe on a cold start) is fetched here:
 *
 * - through the same exchange path the scan uses (`fetchSeries`: same hosts, same venue pacing), closed candles only
 *   (`dropUnclosed`), kept in memory per `source:tf:pair`: HTF_FETCH_BARS on the first load, then (review m-1) only the
 *   new candles as a delta from the cached series where the venue supports it (`mergeDelta`; a revised overlap candle
 *   falls back to the full window), so a refresh is about one HTTP request even on paging venues;
 * - again only after a new candle of that timeframe has closed (`due`), so a 4h series is refreshed once per 4 hours;
 * - never on a venue in its rate-limit cooldown (`assertNotCoolingDown`); the first RateLimitError halts the batch;
 * - (review I-3) a series that comes back with no closed candle (a young listing) is asked again only after the next
 *   close of that timeframe; one that fails is retried after `retryMs` (the recorder's base interval), doubling up to
 *   4 × `retryMs`; each failure is reported once until the series loads.
 *
 * A series whose refresh failed is kept as it was: the condition engine answers its missing candle "stale"
 * (unavailable), never an old value. The caller caps the pairs per rule at HTF_PAIR_CAP. No new host; paper only;
 * never a vote, never an order.
 */
import type { Kline } from "./indicators";
import {
  assertNotCoolingDown, barCloseTime, contiguousTail, dropUnclosed, fetchSeries, noteVenueRateLimit, RateLimitError, venueOf, type DataSource,
} from "./market-client";
import { tfMs, WEEK_ANCHOR_MS } from "./conditions-tf";
import { mergeDelta } from "./history-store";
import { HTF_FETCH_BARS, HTF_MIN_BARS } from "./rule-scan";
import { PRIORITY_TOP } from "./progressive-scan";

/** Pairs per rule that may get higher-timeframe requests (D7): the same number as the app's other-timeframe prefetch. */
export const HTF_PAIR_CAP = PRIORITY_TOP;
/** Retry interval after a failed request when the caller gives none (the recorder passes its base interval). */
export const HTF_RETRY_MS = 15 * 60_000;

export interface HtfFeedDeps { fetchSeries: typeof fetchSeries }
export interface HtfRequest { symbol: string; tf: string }
export interface HtfLoadResult {
  /** Series requested (one fetchSeries call each; a paging venue may send several HTTP requests for one). */
  series: number;
  /** Series not requested because the batch was halted by a rate limit. */
  skipped: number;
  /** Failures not reported before (each series' failure is reported once until it loads). */
  errors: { symbol: string; tf: string; message: string }[];
  /** The rate limit that halted the batch (a cooling venue counts), or null. */
  rateLimited: RateLimitError | null;
}

const abortError = () => new DOMException("Higher-timeframe feed aborted", "AbortError");
/** Close of the candle of length `ms` still forming at `now` (weeks from Monday 00:00 UTC). */
const formingClose = (now: number, ms: number) => {
  const a = ms % (7 * 86_400_000) === 0 ? WEEK_ANCHOR_MS : 0;
  return Math.floor((now - a) / ms) * ms + a + ms;
};

export function createHtfFeed(deps: HtfFeedDeps = { fetchSeries }) {
  const memory = new Map<string, Kline[]>();
  const retry = new Map<string, { at: number; fails: number }>();
  const reported = new Map<string, string>(); // key → message already reported
  const keyOf = (source: string, tf: string, symbol: string) => `${source}:${tf}:${symbol.toUpperCase()}`;

  /** True when the series is missing or a newer candle than its newest one has closed by `now` (and no retry is pending). */
  function due(source: string, tf: string, symbol: string, now: number): boolean {
    const ms = tfMs(tf);
    const key = keyOf(source, tf, symbol);
    const r = retry.get(key);
    if (r && now < r.at) return false;
    const k = memory.get(key);
    if (ms === null || !k?.length) return true;
    return barCloseTime(barCloseTime(k[k.length - 1].time, ms), ms) <= now;
  }

  /** Closed candles held for this series (newest last), or undefined when none has been loaded. */
  function get(source: string, tf: string, symbol: string): Kline[] | undefined {
    return memory.get(keyOf(source, tf, symbol));
  }

  /** Refresh the series that are due, in order; halts on the first rate limit. `retryMs`: back-off after a failure. */
  async function load(source: DataSource, requests: readonly HtfRequest[], now: number, signal?: AbortSignal,
    opts: { retryMs?: number } = {}): Promise<HtfLoadResult> {
    const retryMs = opts.retryMs && opts.retryMs > 0 ? opts.retryMs : HTF_RETRY_MS;
    const out: HtfLoadResult = { series: 0, skipped: 0, errors: [], rateLimited: null };
    const seen = new Set<string>();
    const fail = (key: string, symbol: string, tf: string, message: string, at: number) => {
      retry.set(key, { at, fails: (retry.get(key)?.fails ?? 0) + 1 });
      if (reported.get(key) !== message) { reported.set(key, message); out.errors.push({ symbol, tf, message }); }
    };
    for (const { symbol, tf } of requests) {
      if (signal?.aborted) throw abortError();
      const key = keyOf(source, tf, symbol);
      if (seen.has(key)) continue;
      seen.add(key);
      const ms = tfMs(tf);
      if (ms === null) {
        if (reported.get(key) !== "length") { reported.set(key, "length"); out.errors.push({ symbol, tf, message: `${tf} has no fixed candle length` }); }
        continue;
      }
      if (!due(source, tf, symbol, now)) continue;
      if (out.rateLimited) { out.skipped++; continue; }
      const cached = memory.get(key) ?? [];
      try {
        assertNotCoolingDown(source);
        out.series++;
        // m-1: only the candles after the newest cached one (plus that one as the overlap check), when enough is held.
        const last = cached.length ? cached[cached.length - 1].time : NaN;
        const missing = Number.isFinite(last) ? Math.floor((now - last) / ms) - 1 : 0;
        const plan = contiguousTail(cached, ms).length >= HTF_MIN_BARS && missing >= 1 && missing + 1 < HTF_FETCH_BARS
          ? { limit: missing + 1, overlapOpenTime: last } : null;
        const merge = (fresh: Kline[], overlap: number) => mergeDelta(cached, dropUnclosed(fresh, ms, now), overlap);
        const fetched = await deps.fetchSeries(source, tf, symbol, HTF_FETCH_BARS, signal, plan, merge);
        if (signal?.aborted) throw abortError();
        const bars = contiguousTail(dropUnclosed(fetched, ms, now), ms).slice(-HTF_FETCH_BARS);
        if (!bars.length) {
          // A young listing with no closed candle of this timeframe yet: nothing to ask before the next close.
          fail(key, symbol, tf, "no closed candles returned", formingClose(now, ms));
          continue;
        }
        memory.set(key, bars);
        reported.delete(key);
        // The venue has not published the newest closed candle yet: look again after one retry interval, quietly.
        if (due(source, tf, symbol, now)) retry.set(key, { at: now + retryMs, fails: 0 });
        else retry.delete(key);
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
        if (e instanceof RateLimitError) {
          // fetchJson notes the cooldown for most venues; this keeps it set for any venue module that did not.
          if (source !== "coinsph") noteVenueRateLimit(venueOf(source), e);
          out.rateLimited = e;
          continue;
        }
        const fails = retry.get(key)?.fails ?? 0;
        fail(key, symbol, tf, e instanceof Error ? e.message : String(e), now + Math.min(retryMs * 2 ** fails, 4 * retryMs));
      }
    }
    return out;
  }

  return { due, get, load, clear: () => { memory.clear(); retry.clear(); reported.clear(); } };
}
