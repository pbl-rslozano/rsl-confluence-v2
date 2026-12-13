/**
 * htf-feed.ts — v2.10 (WP42, K-Dense audit H-1): higher-timeframe candles for the recorder's workspace rules.
 *
 * The recorder builds a rule's higher timeframes from its own base candles when that gives at least HTF_MIN_BARS
 * complete bars (`htfFromBase`); the 1d series of crypto pairs comes from the Fund trend feed's daily bars. Everything
 * else (4h and 1d under a 15m base, 1w under a 1h base, any timeframe on a cold start) is fetched here:
 *
 * - through the same exchange path the scan uses (`fetchSeries`: same hosts, same venue pacing), HTF_FETCH_BARS per
 *   request, closed candles only (`dropUnclosed`), kept in memory per `source:tf:pair`;
 * - again only after a new candle of that timeframe has closed (`due`), so a 4h series costs one request per 4 hours;
 * - never on a venue in its rate-limit cooldown (`assertNotCoolingDown`); the first RateLimitError halts the batch.
 *
 * A series whose refresh failed is kept but `stale`: the condition engine then answers "stale" (unavailable), never an
 * old value. The caller caps the pairs per rule at HTF_PAIR_CAP. No new host; paper only; never a vote, never an order.
 */
import type { Kline } from "./indicators";
import {
  assertNotCoolingDown, barCloseTime, contiguousTail, dropUnclosed, fetchSeries, noteVenueRateLimit, RateLimitError, venueOf, type DataSource,
} from "./market-client";
import { tfMs } from "./conditions-tf";
import { HTF_FETCH_BARS } from "./rule-scan";
import { PRIORITY_TOP } from "./progressive-scan";

/** Pairs per rule that may get higher-timeframe requests (D7): the same number as the app's other-timeframe prefetch. */
export const HTF_PAIR_CAP = PRIORITY_TOP;

export interface HtfFeedDeps { fetchSeries: typeof fetchSeries }
export interface HtfRequest { symbol: string; tf: string }
export interface HtfLoadResult {
  /** Requests sent (one per series refreshed). */
  requests: number;
  /** Series not requested because the batch was halted by a rate limit. */
  skipped: number;
  errors: { symbol: string; tf: string; message: string }[];
  /** The rate limit that halted the batch (a cooling venue counts), or null. */
  rateLimited: RateLimitError | null;
}

const abortError = () => new DOMException("Higher-timeframe feed aborted", "AbortError");

export function createHtfFeed(deps: HtfFeedDeps = { fetchSeries }) {
  const memory = new Map<string, Kline[]>();
  const keyOf = (source: string, tf: string, symbol: string) => `${source}:${tf}:${symbol.toUpperCase()}`;

  /** True when the series is missing or a newer candle than its newest one has closed by `now`. */
  function due(source: string, tf: string, symbol: string, now: number): boolean {
    const ms = tfMs(tf);
    const k = memory.get(keyOf(source, tf, symbol));
    if (ms === null || !k?.length) return true;
    return barCloseTime(barCloseTime(k[k.length - 1].time, ms), ms) <= now;
  }

  /** The newest candle that could have closed by `now` is missing (a refresh was missed): its values are not current. */
  function stale(source: string, tf: string, symbol: string, now: number): boolean {
    return memory.has(keyOf(source, tf, symbol)) && due(source, tf, symbol, now);
  }

  /** Closed candles held for this series (newest last), or undefined when none has been loaded. */
  function get(source: string, tf: string, symbol: string): Kline[] | undefined {
    return memory.get(keyOf(source, tf, symbol));
  }

  /** Refresh the series that are due, one request each, in order; halts on the first rate limit. */
  async function load(source: DataSource, requests: readonly HtfRequest[], now: number, signal?: AbortSignal): Promise<HtfLoadResult> {
    const out: HtfLoadResult = { requests: 0, skipped: 0, errors: [], rateLimited: null };
    const seen = new Set<string>();
    for (const { symbol, tf } of requests) {
      if (signal?.aborted) throw abortError();
      const key = keyOf(source, tf, symbol);
      if (seen.has(key)) continue;
      seen.add(key);
      const ms = tfMs(tf);
      if (ms === null) { out.errors.push({ symbol, tf, message: `${tf} has no fixed candle length` }); continue; }
      if (!due(source, tf, symbol, now)) continue;
      if (out.rateLimited) { out.skipped++; continue; }
      try {
        assertNotCoolingDown(source);
        out.requests++;
        const fetched = await deps.fetchSeries(source, tf, symbol, HTF_FETCH_BARS, signal);
        if (signal?.aborted) throw abortError();
        const bars = contiguousTail(dropUnclosed(fetched, ms, now), ms);
        if (bars.length) memory.set(key, bars);
        else out.errors.push({ symbol, tf, message: "no closed candles returned" });
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
        if (e instanceof RateLimitError) {
          // fetchJson notes the cooldown for most venues; this keeps it set for any venue module that did not.
          if (source !== "coinsph") noteVenueRateLimit(venueOf(source), e);
          out.rateLimited = e;
          continue;
        }
        out.errors.push({ symbol, tf, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }

  return { due, stale, get, load, clear: () => memory.clear() };
}
