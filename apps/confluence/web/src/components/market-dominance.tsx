"use client";
/**
 * market-dominance.tsx — v2.11 (WP49) the Market dominance card beside the Fear & Greed panel (owner, 28 Dec 2026): the top
 * five non-stablecoin assets by share of the whole crypto market cap as labelled bars, and one line with the top three
 * stablecoins as shares of all stablecoin supply.
 *
 * Context only — not a vote: nothing here reaches scoring, the ledger, alerts or any paper-trading rule.
 * Fetch gate (same pattern as FearGreedPanel): mounted only while the strip is open; the cache shows at once, a fetch follows
 * when a part is missing or older than an hour, the card re-checks every 15 minutes while open (shouldDomFetch), and closing
 * aborts. A source that fails keeps
 * its last good part with its own time for at most 24 hours (CoinGecko API Terms §6.1.1), dated "Last update …", never shown
 * as current. "Powered by CoinGecko" sits right under the bars (API Terms §4.3). Every provider value is rendered as text.
 * Final review (29 Dec 2026): only the missing or stale part is asked for, a failed part again after its host's cooldown
 * (M-1); parts older than 24 hours disappear on the 15-minute tick even when every fetch fails (M-2); a missing stablecoin
 * line says so (M-5); "Updated" is CoinGecko's own update time (M-12); stablecoins keep DefiLlama's spelling (USDe).
 */
import { useEffect, useRef, useState } from "react";
import { useRsl } from "@/rsl/RslContext";
import type { FngPort } from "@/lib/fear-greed";
import { domNeeds, domStatus, fetchDominance, loadDomCache, mergeDominance, saveDomCache, shouldDomFetch, visibleDominance, type DominanceData } from "@/lib/radar/dominance";

const RECHECK_MS = 15 * 60_000;
export const COINGECKO_URL = "https://www.coingecko.com";
const BRAND = "CoinGecko"; // a brand name: never translated, linked inside the translated sources line

/** CoinGecko keys can be long (e.g. tokenised pools): shown upper-cased and cut to 10 characters, the full key as the title. */
const shortSymbol = (s: string) => (s.length > 10 ? `${s.slice(0, 10).toUpperCase()}…` : s.toUpperCase());
const pct = (x: number) => `${x.toFixed(1)} %`;
const usdShort = (x: number) => (x >= 1e12 ? `US$${(x / 1e12).toFixed(2)} T` : `US$${(x / 1e9).toFixed(1)} B`);

export function DominancePanel({ port }: { port: FngPort }) {
  const rsl = useRsl();
  const { t } = rsl;
  const [data, setData] = useState<DominanceData | null>(null);
  const [attempted, setAttempted] = useState(false); // the first check (cache, then a fetch if one was needed) has finished
  const latest = useRef<DominanceData | null>(null);
  const lastAttempt = useRef<number | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    const check = async (initial: boolean) => {
      if (initial) {
        const cached = await loadDomCache(port, Date.now());
        if (ac.signal.aborted) return;
        if (cached) { latest.current = cached; setData(cached); }
      }
      const now = Date.now();
      if (!shouldDomFetch(latest.current, lastAttempt.current, now, initial)) { if (initial) setAttempted(true); return; }
      lastAttempt.current = now;
      const got = await fetchDominance(ac.signal, fetch, { need: domNeeds(latest.current, now) });
      if (ac.signal.aborted) return;
      const merged = mergeDominance(got, latest.current, Date.now());
      if (merged.top.length || merged.stables.length) {
        try { await saveDomCache(port, merged); } catch { /* the figures still show; the next open fetches again */ }
        if (ac.signal.aborted) return;
        latest.current = merged;
        setData(merged);
      }
      setAttempted(true);
    };
    void check(true);
    const id = setInterval(() => { tick((n) => n + 1); void check(false); }, RECHECK_MS);
    return () => { ac.abort(); clearInterval(id); };
  }, [port]);

  const now = Date.now();
  const vis = visibleDominance(data, now); // M-2: never a part older than 24 hours, even while fetches keep failing
  const st = domStatus(vis, now);
  const when = st.at === null ? "" : st.current
    ? t("dom.updated", { value: rsl.i18n.formatDate(st.at, { timeStyle: "short", hour12: false }) })
    : t("dom.stale", { value: rsl.i18n.formatDate(st.at, { dateStyle: "medium", timeStyle: "short", hour12: false }) });
  const sources = t("dom.sources");
  const cut = sources.indexOf(BRAND);

  return (
    <section
      id="dom-panel"
      data-testid="dom-panel"
      role="region"
      aria-labelledby="dom-title"
      className="min-w-0 py-1 text-xs text-zinc-300 sm:py-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center gap-x-2">
        <h2 id="dom-title" className="text-sm font-semibold text-zinc-100">{t("dom.title")}</h2>
        {when && <span data-testid="dom-updated" className="text-[11px] text-zinc-400">{when}</span>}
      </div>
      {!vis && !attempted && <p data-testid="dom-status" role="status" className="text-zinc-400">{t("dom.loading")}</p>}
      {(vis ? !vis.top.length : attempted) && <p data-testid="dom-status" role="status" className="text-zinc-400">{t("dom.unavailable")}</p>}
      {vis && vis.top.length > 0 && (
        <ul aria-label={t("dom.top")} className="space-y-0.5">
          {vis.top.map((r) => (
            <li key={r.symbol} data-testid="dom-row" data-symbol={r.symbol.toUpperCase()} className="grid grid-cols-[4.5rem_minmax(0,1fr)_3.25rem] items-center gap-2 leading-4">
              <span title={r.symbol.toUpperCase()} className="truncate font-medium text-zinc-100">{shortSymbol(r.symbol)}</span>{" "}
              <span aria-hidden="true" className="h-2 overflow-hidden rounded-sm bg-zinc-800">
                <span className="block h-full rounded-sm bg-cyan-500/70" style={{ width: `${Math.max(1, Math.min(100, r.pct))}%` }} />
              </span>
              <span className="text-end tabular-nums text-zinc-200">{pct(r.pct)}</span>
            </li>
          ))}
        </ul>
      )}
      {vis && vis.stables.length > 0 && (
        <p data-testid="dom-stables" className="mt-1 text-zinc-300">
          <span className="font-medium text-zinc-200">{t("dom.stables")}</span>
          {/* DefiLlama's own spelling (USDe), cut to 10 characters like the CoinGecko keys */}
          {vis.stables.map((s) => { const name = s.label ?? s.symbol.toUpperCase(); return <span key={s.symbol} className="tabular-nums"> · <span title={name}>{name.length > 10 ? `${name.slice(0, 10)}…` : name}</span> {pct(s.pct)}</span>; })}
          {vis.stableTotalUsd !== null && <span className="text-zinc-400"> · {t("dom.stableTotal", { value: usdShort(vis.stableTotalUsd) })}</span>}
        </p>
      )}
      {/* M-5: the stablecoin line says when it is missing (the top five are shown, so the card-wide line is not). */}
      {attempted && vis && vis.top.length > 0 && !vis.stables.length && <p data-testid="dom-stables-status" role="status" className="mt-1 text-zinc-400">{t("dom.stablesUnavailable")}</p>}
      <p className="mt-1 text-[11px] text-zinc-400">
        {cut >= 0 ? (
          <>
            {sources.slice(0, cut)}
            <a href={COINGECKO_URL} target="_blank" rel="noopener noreferrer" className="text-cyan-300 underline-offset-2 hover:underline">{BRAND}</a>
            {sources.slice(cut + BRAND.length)}
          </>
        ) : sources}
      </p>
      <p className="text-[11px] text-zinc-400">{t("dom.notVote")}</p>
    </section>
  );
}
