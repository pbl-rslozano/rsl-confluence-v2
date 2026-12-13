/**
 * htf-feed.ts — v2.10 (WP42, K-Dense audit H-1): higher-timeframe candles for the recorder's workspace rules.
 *
 * The recorder builds a rule's higher timeframes from its own base candles when that gives at least HTF_MIN_BARS
 * complete bars (`htfFromBase`); the 1d series of crypto pairs comes from the Fund trend feed's daily bars. Everything
 * else (4h and 1d under a 15m base, 1w under a 1h base, any timeframe on a cold start) is fetched here:
 *
 * - through the same exchange path the scan uses (`fetchSeries`: same hosts, same venue pacing), closed candles only
 *   (`dropUnclosed`), kept in memory per `source:tf:pair`: HTF_FETCH_BARS on the first load, then (review m-1) only the
 *   new candles as a delta from the cached series where the venue supports it (`deltaSupported`; a revised overlap
 *   candle falls back to the full window), about one HTTP request. Series a venue builds from shorter candles have no
 *   delta and are fetched in full on every refresh: Coinbase 4h and 1w (up to 16 requests each), Gate.io 1w;
 * - again only after a new candle of that timeframe has closed (`due`), so a 4h series is refreshed once per 4 hours;
 * - never on a venue in its rate-limit cooldown (`assertNotCoolingDown`); the first RateLimitError halts the batch;
 * - (review I-3, fix round 2) a pair with no closed candle of that timeframe yet (the venue fetchers throw
 *   StaleFeedError "no closed candles returned") is asked again only after the next close of that timeframe; other
 *   failures, and a load still missing the newest candle, back off from `retryMs` (doubling, at most 4 × `retryMs`);
 *   each kind of failure is offered to the caller until it logs it (`markReported`), then not again until the series
 *   is current.
 *
 * A series whose refresh failed is kept as it was: the condition engine answers its missing candle "stale"
 * (unavailable), never an old value. The caller caps the pairs per rule at HTF_PAIR_CAP. No new host; paper only;
 * never a vote, never an order.
 */
import type { Kline } from "./indicators";
import {
  assertNotCoolingDown, barCloseTime, contiguousTail, dropUnclosed, fetchSeries, noteVenueRateLimit, RateLimitError, StaleFeedError, venueOf, type DataSource,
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
  /**
   * Failures not reported before. Each kind of failure of a series is offered until the caller logs it
   * (`markReported`), then not again until the series is current (fix round 2, N-1 / N-2).
   */
  errors: { symbol: string; tf: string; message: string; key: string; kind: string }[];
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
  const reported = new Map<string, string>(); // key → kind of failure already logged by the caller
  const keyOf = (source: string, tf: string, symbol: string) => `${source}:${tf}:${symbol.toUpperCase()}`;
  const nextCloseAfter = (openTime: number, ms: number) => barCloseTime(barCloseTime(openTime, ms), ms);

  /** True when the series is missing or a newer candle than its newest one has closed by `now` (and no retry is pending). */
  function due(source: string, tf: string, symbol: string, now: number): boolean {
    const ms = tfMs(tf);
    const key = keyOf(source, tf, symbol);
    const r = retry.get(key);
    if (r && now < r.at) return false;
    const k = memory.get(key);
    if (ms === null || !k?.length) return true;
    return nextCloseAfter(k[k.length - 1].time, ms) <= now;
  }

  /** Closed candles held for this series (newest last), or undefined when none has been loaded. */
  function get(source: string, tf: string, symbol: string): Kline[] | undefined {
    return memory.get(keyOf(source, tf, symbol));
  }

  /** The caller logged these failures: they are not offered again until their series is current (N-1). */
  function markReported(errors: readonly { key: string; kind: string }[]): void {
    for (const e of errors) reported.set(e.key, e.kind);
  }

  /**
   * Refresh the series that are due, in order; halts on the first rate limit. `retryMs`: back-off after a failure.
   * Failure kinds (fix round 2): "empty" — no closed candle at all (the real fetchers throw StaleFeedError for it,
   * `assertFresh`): with nothing held, a young listing, asked again only after the next close of the timeframe; with a
   * series held, a venue glitch, normal back-off. "behind" — the venue's newest closed candle is too old (StaleFeedError)
   * or a load is still missing the newest candle: back-off, reported once it stays behind one full candle of the
   * timeframe. Anything else: back-off (retryMs, doubling, at most 4 × retryMs), keyed by its message without digits.
   */
  async function load(source: DataSource, requests: readonly HtfRequest[], now: number, signal?: AbortSignal,
    opts: { retryMs?: number } = {}): Promise<HtfLoadResult> {
    const retryMs = opts.retryMs && opts.retryMs > 0 ? opts.retryMs : HTF_RETRY_MS;
    const out: HtfLoadResult = { series: 0, skipped: 0, errors: [], rateLimited: null };
    const seen = new Set<string>();
    const backoff = (key: string) => {
      const fails = retry.get(key)?.fails ?? 0;
      return { at: now + Math.min(retryMs * 2 ** fails, 4 * retryMs), fails: fails + 1 };
    };
    const offer = (key: string, symbol: string, tf: string, kind: string, message: string) => {
      if (reported.get(key) !== kind) out.errors.push({ symbol, tf, message, key, kind });
    };
    for (const { symbol, tf } of requests) {
      if (signal?.aborted) throw abortError();
      const key = keyOf(source, tf, symbol);
      if (seen.has(key)) continue;
      seen.add(key);
      const ms = tfMs(tf);
      if (ms === null) { offer(key, symbol, tf, "length", `${tf} has no fixed candle length`); continue; }
      if (!due(source, tf, symbol, now)) continue;
      if (out.rateLimited) { out.skipped++; continue; }
      const cached = memory.get(key) ?? [];
      const empty = () => {
        // Nothing held: a young listing with no closed candle of this timeframe yet — nothing to ask before the next close.
        retry.set(key, cached.length ? backoff(key) : { at: formingClose(now, ms), fails: (retry.get(key)?.fails ?? 0) + 1 });
        offer(key, symbol, tf, "empty", "no closed candles returned");
      };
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
        if (!bars.length) { empty(); continue; }
        memory.set(key, bars);
        const firstMissingClose = nextCloseAfter(bars[bars.length - 1].time, ms);
        if (firstMissingClose > now) { retry.delete(key); reported.delete(key); continue; } // current
        // N-3: loaded, but the venue has not published the newest closed candle yet: back off; name it once it stays
        // behind for one full candle of this timeframe.
        retry.set(key, backoff(key));
        if (now - firstMissingClose >= ms) {
          offer(key, symbol, tf, "behind", `the venue has not published the ${tf} candle closing ${new Date(firstMissingClose).toISOString()}`);
        }
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
        if (e instanceof RateLimitError) {
          // fetchJson notes the cooldown for most venues; this keeps it set for any venue module that did not.
          if (source !== "coinsph") noteVenueRateLimit(venueOf(source), e);
          out.rateLimited = e;
          continue;
        }
        if (e instanceof StaleFeedError && e.kind === "empty") { empty(); continue; }
        retry.set(key, backoff(key));
        const message = e instanceof Error ? e.message : String(e);
        // N-2: a stable kind — the age in a StaleFeedError message changes on every attempt.
        offer(key, symbol, tf, e instanceof StaleFeedError ? "behind" : `${e instanceof Error ? e.name : "Error"}:${message.replace(/\d+/g, "#")}`, message);
      }
    }
    return out;
  }

  return { due, get, load, markReported, clear: () => { memory.clear(); retry.clear(); reported.clear(); } };
}
