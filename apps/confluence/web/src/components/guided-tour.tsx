"use client";
/**
 * guided-tour.tsx — v2.10 (WP40, plan rev 2 item 3, D5, audit M-5 / L-5 / P-29…P-33): the optional guided first run.
 *
 * Offered once after the first-run wizard (lib/tour-state, per browser) and reachable later from About → "Take the
 * tour". Closable at every step (Esc, Close, Skip tour); a closed or declined tour is never offered again unasked.
 * Five steps, each computed on the data the app holds now — never scripted:
 *   1. a multi-timeframe scan (the `mtfBullTrend` preset on the scan timeframe + its higher timeframe) through the
 *      scanner's own rule pass (`useRuleScan`: candles only, the same request budget and rate-limit prompt);
 *   2. the chart read of a pair from that scan;
 *   3. two proposed strategies (trend, mean reversion) backtested after costs with `runBacktestAsync`, `trials: 1` —
 *      not the Strategy Lab path, so no trial is registered;
 *   4. a replay of a forward test's rule on past candles, labelled "replay, not a forward test", with its real verdict;
 *   5. Paper & Alerts: "the bot stays off" (ADR-0025).
 * Nothing is saved, paper-traded or alerted; no new network host. Display only: never a vote, never an order.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { readSentence } from "@/components/chart-read";
import { chartRead, higherReadTfs, knownHtfSeries } from "@/lib/chart-read";
import { tfMs } from "@/lib/conditions-tf";
import type { EngineView } from "@/lib/conditions";
import type { Kline } from "@/lib/indicators";
import { costsForPair, type AssetClass } from "@/lib/ledger-metrics";
import { seriesKey, type SeriesCache } from "@/lib/progressive-load";
import { runBacktestAsync } from "@/lib/report-runner";
import type { Regime } from "@/lib/rule-scan";
import type { ScoringProfile } from "@/lib/scoring-profile";
import type { SourceHealthState } from "@/lib/source-health";
import type { BacktestResult } from "@/lib/strategy";
import type { BacktestRequest } from "@/lib/strategy-run";
import { replayForwardRule, runTourLab, tourHigherTf, tourScanRuleSet, tourStrategies, tourSupport, type ReplayVerdict, type TourStrategyKind } from "@/lib/tour";
import { onTourRequest, readTourState, writeTourState } from "@/lib/tour-state";
import { useRuleScan } from "@/lib/use-rule-scan";
import { contiguousTail, type DataSource } from "@/lib/market-client";
import { FT_MIN_TRADES } from "@/lib/forward-test";
import { PREREG_MIN_DAYS } from "@/lib/signal-ledger";
import { LAB_MAX_ASSETS } from "@/components/strategy-lab";

type T = (key: string, vars?: Record<string, unknown>) => string;

/** Pairs the tour's Lab and replay use: the scan's first rows by rank, as many as the Strategy Lab tests. */
const TOUR_MAX_ASSETS = LAB_MAX_ASSETS;
const STEPS = 5;

export interface TourRow { pair: string; rank: number; klines: Kline[]; confluence: EngineView; assetClass: AssetClass }

const pct = (x: number | null, d = 2) => (x !== null && Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)} %` : "—");

function regimeName(r: Regime, t: T): string {
  return r === "bull" ? t("rules.preset.bullTrend") : r === "bear" ? t("rules.preset.bearTrend") : r === "range" ? t("rules.preset.sideways") : t(`rules.rg.${r}`);
}

export function GuidedTour(props: {
  rows: readonly TourRow[];
  source: DataSource;
  sourceLabel: string;
  tf: string;
  cache: SeriesCache;
  profile: ScoringProfile | null;
  /** The scan venue's health (rate-limited / blocked …), or null when unknown. */
  venueState: SourceHealthState | null;
  alertRules: number;
  forwardTests: number;
  t: T;
  formatDate: (d: Date, o?: Intl.DateTimeFormatOptions) => string;
}) {
  const { t } = props;
  const [offer, setOffer] = useState(() => readTourState() === "offer");
  const [open, setOpen] = useState(false);
  const [returnTo, setReturnTo] = useState<HTMLElement | null>(null);
  useEffect(() => onTourRequest((el) => { setReturnTo(el); setOffer(false); setOpen(true); }), []);

  const answerOffer = (start: boolean) => {
    // Answered either way: the offer never comes back unasked (a started tour is "done" only when finished).
    writeTourState("dismissed");
    setOffer(false);
    if (start) { setReturnTo(null); setOpen(true); }
  };

  return (
    <>
      <Dialog open={offer} onOpenChange={(o) => { if (!o) answerOffer(false); }}>
        <DialogContent data-testid="tour-offer" showCloseButton={false} className="w-[min(100vw-1.5rem,30rem)] max-w-[min(100vw-1.5rem,30rem)] border-zinc-800 bg-zinc-900 text-zinc-100">
          <DialogTitle>{t("tour.offer.title")}</DialogTitle>
          <DialogDescription className="text-sm text-zinc-300">{t("tour.offer.body")}</DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" data-testid="tour-offer-later" onClick={() => answerOffer(false)} className="h-11 rounded-md border border-zinc-700 px-4 text-sm text-zinc-200 hover:bg-zinc-800">{t("tour.offer.later")}</button>
            <button type="button" data-testid="tour-offer-start" onClick={() => answerOffer(true)} className="h-11 rounded-md bg-gradient-to-r from-[#0755F5] to-[#7524F4] px-4 text-sm font-semibold text-white">{t("tour.offer.start")}</button>
          </div>
        </DialogContent>
      </Dialog>
      {open && <TourDialog {...props} returnTo={returnTo} onClose={(finished) => { writeTourState(finished ? "done" : "dismissed"); setOpen(false); }} />}
    </>
  );
}

type LabState = { status: "idle" | "running" } | { status: "done"; n: number; runs: { kind: TourStrategyKind; result: BacktestResult }[] } | { status: "error"; error: string };
export type ReplayState = { status: "done"; n: number; runs: { kind: TourStrategyKind; v: ReplayVerdict }[] } | { status: "error"; error: string };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function TourDialog({ rows, source, sourceLabel, tf, cache, profile, venueState, alertRules, forwardTests, t, formatDate, returnTo, onClose }: Parameters<typeof GuidedTour>[0] & { returnTo: HTMLElement | null; onClose: (finished: boolean) => void }) {
  const [step, setStep] = useState(1);
  const [pick, setPick] = useState<string | null>(null);
  const [lab, setLab] = useState<LabState>({ status: "idle" });
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  // Focus goes back where it was (the control that opened About, when the tour came from there).
  const [focusBack] = useState<HTMLElement | null>(() => returnTo ?? (typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));

  // Step 1: the scanner's own rule pass on the current rows (no filter of the user's is changed).
  const rules = useMemo(() => tourScanRuleSet(tf), [tf]);
  const scan = useRuleScan({ rows, rules, source, baseTf: tf, cache, profile });
  const ranked = useMemo(() => [...rows].sort((a, b) => a.rank - b.rank), [rows]);
  const matched = useMemo(() => ranked.filter((r) => scan.results.get(r.pair)?.value === true), [ranked, scan.results]);
  const chartRow = ranked.find((r) => r.pair === pick) ?? matched[0] ?? ranked[0] ?? null;
  const universe = useMemo(() => ranked.slice(0, TOUR_MAX_ASSETS), [ranked]);
  const strategies = useMemo(() => tourStrategies(tf), [tf]);
  // Review I-1: steps a timeframe cannot support say so (Monthly: rule sets know no calendar month).
  const support = useMemo(() => tourSupport(tf), [tf]);
  const ms = tfMs(tf) ?? 0;

  // Focus moves to the step's heading on every step (and into the dialog when it opens).
  useEffect(() => { titleRef.current?.focus(); }, [step]);

  // Closing the tour (unmount) stops its work: the Lab's worker is terminated and no result is applied afterwards.
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    stop.current = ac;
    return () => ac.abort();
  }, []);

  // Step 3: run once when first reached (results kept while the tour is open). The same candles as the Strategy Lab
  // uses for the scan's rows (contiguous run only); every failure ends in a message, never an endless "Calculating…".
  const labStarted = useRef(false);
  useEffect(() => {
    if (step !== 3 || labStarted.current || !universe.length || support.lab !== "ok") return;
    const signal = stop.current?.signal;
    if (!signal || signal.aborted) return;
    labStarted.current = true;
    const assets: BacktestRequest["assets"] = universe.map((r) => ({ pair: r.pair, series: [{ k: contiguousTail(r.klines, ms), intervalMs: ms }], costs: costsForPair(source, r.assetClass, r.pair), assetClass: r.assetClass }));
    const timer = window.setTimeout(() => {
      if (signal.aborted) return;
      setLab({ status: "running" });
      runTourLab({ strategies, assets, profile, backtest: runBacktestAsync, signal })
        .then((runs) => { if (!signal.aborted) setLab({ status: "done", n: assets.length, runs: runs.map((x) => ({ kind: x.kind, result: x.result })) }); })
        .catch((e) => { if (!signal.aborted) setLab({ status: "error", error: errText(e) }); });
    }, 0);
    signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  }, [step, universe, strategies, source, ms, profile, support.lab]);

  // Step 4: the replay, once when first reached (errors shown, never an endless "Calculating…").
  const replay = useTourReplay({ enabled: step === 4, rows: universe, source, tf, profile });

  const close = (finished: boolean) => onClose(finished);
  const box = "grid gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3";
  const titles = ["tour.s1.title", "tour.s2.title", "tour.s3.title", "tour.s4.title", "tour.s5.title"];
  const venueNote = venueState === "rate-limited" ? t("tour.venue.rateLimited", { source: sourceLabel })
    : venueState === "blocked" || venueState === "network-blocked" ? t("tour.venue.offline", { source: sourceLabel }) : null;
  const noRows = !rows.length ? <p data-testid="tour-no-rows" className="text-sm text-amber-200">{t("tour.noRows", { source: sourceLabel })}</p> : null;
  const unsupported = <p data-testid="tour-unsupported" className="text-sm text-amber-200">{t("tour.unsupportedTf", { tf })}</p>;
  const verdictKey = (v: ReplayVerdict) => (v.status === "passed" ? "tour.s4.passed" : v.status === "failed" ? "tour.s4.failed" : "tour.s4.short");
  const kindKey = (k: TourStrategyKind) => (k === "trend" ? "tour.s3.trend" : "tour.s3.meanRev");
  // Review Minor 9: one live region, always present, tells screen readers what each step is doing or found.
  const live = step === 1 ? (support.scan !== "ok" || !rows.length ? "" : scan.checking ? t("tour.s1.checking", { tf: tourHigherTf(tf), done: scan.checking.done, total: scan.checking.total }) : t("tour.s1.result", { n: scan.matched, total: rows.length, count: scan.unknown }))
    : step === 3 ? (support.lab !== "ok" || !rows.length ? "" : lab.status === "done" ? t("tour.ready") : lab.status === "error" ? t("tour.s3.error", { error: lab.error }) : t("tour.s3.running"))
    : step === 4 ? (support.lab !== "ok" || !rows.length ? "" : !replay ? t("tour.s3.running") : replay.status === "error" ? t("tour.s4.error", { error: replay.error }) : `${t("tour.ready")} ${replay.runs.map((r) => `${t(kindKey(r.kind))}: ${t(verdictKey(r.v))}`).join(" · ")}`)
    : "";

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(false); }}>
      <DialogContent data-testid="tour" showCloseButton={false} data-step={step}
        onOpenAutoFocus={(e) => { e.preventDefault(); titleRef.current?.focus(); }}
        onCloseAutoFocus={(e) => { if (focusBack?.isConnected) { e.preventDefault(); focusBack.focus(); } }}
        className="max-h-[92dvh] w-[min(100vw-1.5rem,40rem)] max-w-[min(100vw-1.5rem,40rem)] overflow-y-auto border-zinc-800 bg-zinc-900 text-sm text-zinc-100">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-zinc-400">{t("tour.title")} · <span data-testid="tour-step">{t("tour.step", { n: step, total: STEPS })}</span></span>
          <button type="button" data-testid="tour-close" onClick={() => close(false)} aria-label={t("tour.close")} title={t("tour.close")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800">×</button>
        </div>
        <ol className="flex gap-1" aria-hidden="true">
          {Array.from({ length: STEPS }, (_, i) => <li key={i} className={`h-1 flex-1 rounded ${i < step ? "bg-gradient-to-r from-[#0755F5] to-[#7524F4]" : "bg-zinc-800"}`} />)}
        </ol>
        <DialogTitle asChild>
          <h2 ref={titleRef} tabIndex={-1} data-testid="tour-title" className="text-base font-semibold outline-none">{t(titles[step - 1])}</h2>
        </DialogTitle>
        <DialogDescription className="sr-only">{t("tour.offer.body")}</DialogDescription>
        {venueNote && <p data-testid="tour-venue" className="text-xs text-amber-200">{venueNote}</p>}
        <p role="status" aria-live="polite" data-testid="tour-live" className="sr-only">{live}</p>

        {step === 1 && (
          <section className="grid gap-2" data-testid="tour-scan">
            {support.scan === "unsupportedTf" ? unsupported : !rules ? <p data-testid="tour-unsupported">{t("tour.s1.noHigher", { tf })}</p> : (
              <>
                <p className="text-zinc-300">{t("tour.s1.what", { tf, tfs: `${tf} + ${tourHigherTf(tf)}` })}</p>
                {noRows ?? (
                  <div className={box}>
                    <p data-testid="tour-scan-result" className="font-medium">{t("tour.s1.result", { n: scan.matched, total: rows.length, count: scan.unknown })}</p>
                    {scan.checking && <p className="text-xs text-zinc-400">{t("tour.s1.checking", { tf: tourHigherTf(tf), done: scan.checking.done, total: scan.checking.total })}</p>}
                    {scan.prompt && (
                      <div className="flex flex-wrap items-center gap-2 text-xs text-amber-200">
                        <span>{t("tour.s1.ask", { source: sourceLabel, n: scan.prompt.pairs, tf: scan.prompt.tfs.join(", ") })}</span>
                        <button type="button" onClick={scan.approve} className="h-8 rounded border border-amber-500/40 px-2">{t("tour.s1.askBtn")}</button>
                      </div>
                    )}
                    {!scan.checking && !scan.prompt && scan.matched === 0 && <p className="text-xs text-zinc-400">{t("tour.s1.none")}</p>}
                    {matched.length > 0 && (
                      <fieldset className="grid gap-1">
                        <legend className="text-xs text-zinc-400">{t("tour.s1.pick")}</legend>
                        <div className="flex flex-wrap gap-1" data-testid="tour-matches">
                          {matched.slice(0, 8).map((r) => (
                            <button key={r.pair} type="button" aria-pressed={chartRow?.pair === r.pair} onClick={() => setPick(r.pair)}
                              className={`h-8 rounded border px-2 font-mono text-xs ${chartRow?.pair === r.pair ? "border-emerald-500 text-emerald-300" : "border-zinc-700 text-zinc-300"}`}><bdi>{r.pair}</bdi></button>
                          ))}
                        </div>
                      </fieldset>
                    )}
                  </div>
                )}
                <p className="text-xs text-zinc-400">{t("tour.s1.note")}</p>
              </>
            )}
          </section>
        )}

        {step === 2 && (
          <section className="grid gap-2" data-testid="tour-chart">
            {noRows ?? (chartRow && <TourChartRead row={chartRow} tf={tf} source={source} cache={cache} fallback={!matched.some((r) => r.pair === chartRow.pair)} t={t} />)}
          </section>
        )}

        {step === 3 && (
          <section className="grid gap-2" data-testid="tour-lab">
            {support.lab !== "ok" ? unsupported : noRows ?? (
              <>
                <p className="text-zinc-300">{t("tour.s3.intro", { n: lab.status === "done" ? lab.n : Math.min(universe.length, TOUR_MAX_ASSETS) })}</p>
                {(lab.status === "idle" || lab.status === "running") && <p data-testid="tour-calculating" className="text-xs text-zinc-400">{t("tour.s3.running")}</p>}
                {lab.status === "error" && <p data-testid="tour-error" className="text-xs text-rose-300">{t("tour.s3.error", { error: lab.error })}</p>}
                {lab.status === "done" && lab.runs.map(({ kind, result }) => {
                  const costs = costsForPair(source, universe[0]?.assetClass ?? "crypto", universe[0]?.pair ?? "");
                  return (
                    <div key={kind} className={box} data-testid={`tour-lab-${kind}`}>
                      <h3 className="font-semibold">{t(kindKey(kind))}</h3>
                      <p className="text-xs text-zinc-400">{t(kind === "trend" ? "tour.s3.trendRule" : "tour.s3.meanRevRule")}</p>
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-3">
                        {([
                          ["trades", String(result.summary.trades)],
                          ["win", Number.isFinite(result.summary.winRate) ? `${Math.round(result.summary.winRate * 100)} %` : "—"],
                          ["avg", pct(result.summary.avgNet)],
                          ["total", pct(result.summary.totalReturn, 1)],
                          ["dd", Number.isFinite(result.summary.maxDrawdown) ? `${(result.summary.maxDrawdown * 100).toFixed(1)} %` : "—"],
                          ["bh", pct(result.buyHold, 1)],
                        ] as const).map(([k, val]) => (
                          <div key={k} data-stat={k}><dt className="text-zinc-500">{t(`lab.s.${k}`)}</dt><dd className="font-mono text-sm">{val}</dd></div>
                        ))}
                      </dl>
                      <p className="text-[11px] text-zinc-500">{t("lab.costs", { fee: costs.feeBps, slip: costs.slipBps, funding: costs.fundingBpsPer8h ? t("lab.funding") : "" })}</p>
                    </div>
                  );
                })}
                <p className="text-xs text-zinc-400">{t("lab.past")} {t("tour.s3.noTrial")}</p>
              </>
            )}
          </section>
        )}

        {step === 4 && (
          <section className="grid gap-2" data-testid="tour-replay">
            <ReplayResults replay={replay} n={Math.min(universe.length, TOUR_MAX_ASSETS)} supported={support.lab === "ok"} hasRows={rows.length > 0}
              tf={tf} sourceLabel={sourceLabel} t={t} formatDate={formatDate} />
          </section>
        )}

        {step === 5 && (
          <section className="grid gap-2" data-testid="tour-paper">
            <p className="text-zinc-300">{t("tour.s5.body")}</p>
            <p data-testid="tour-bot" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 text-emerald-200">{t("tour.s5.bot")}</p>
            <p className="text-xs text-zinc-400">{t("tour.s5.counts", { n: alertRules, count: forwardTests })}</p>
            <p className="text-xs text-zinc-400">{t("tour.s5.again")}</p>
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {step < STEPS
            ? <button type="button" data-testid="tour-skip" onClick={() => close(false)} className="h-11 rounded-md px-3 text-sm text-zinc-400 hover:text-zinc-200">{t("tour.skip")}</button>
            : <span />}
          <div className="flex gap-2">
            {step > 1 && <button type="button" data-testid="tour-back" onClick={() => setStep(step - 1)} className="h-11 rounded-md border border-zinc-700 px-4 text-sm">{t("tour.back")}</button>}
            {step < STEPS
              ? <button type="button" data-testid="tour-next" onClick={() => setStep(step + 1)} className="h-11 rounded-md bg-gradient-to-r from-[#0755F5] to-[#7524F4] px-5 text-sm font-semibold text-white">{t("tour.next")}</button>
              : <button type="button" data-testid="tour-finish" onClick={() => close(true)} className="h-11 rounded-md bg-gradient-to-r from-[#0755F5] to-[#7524F4] px-5 text-sm font-semibold text-white">{t("tour.finish")}</button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Step 2: the rule-based chart read of one pair (higher timeframes only when already known — no request). */
function TourChartRead({ row, tf, source, cache, fallback, t }: { row: TourRow; tf: string; source: string; cache: SeriesCache; fallback: boolean; t: T }) {
  const read = useMemo(() => {
    const htf = higherReadTfs(tf).flatMap((x) => {
      const k = knownHtfSeries(row.klines, tf, x, cache.get(seriesKey(source, x, row.pair)));
      return k ? [{ tf: x, k }] : [];
    });
    return chartRead(row.klines, tf, { htf });
  }, [row, tf, source, cache]);
  return (
    <>
      <p className="font-medium" data-testid="tour-chart-pair">{t("tour.s2.pair", { pair: row.pair, tf })}</p>
      {fallback && <p className="text-xs text-zinc-400">{t("tour.s2.fallback")}</p>}
      <p className="text-zinc-200" data-testid="tour-chart-regime">{read.regime ? t("read.badge", { name: regimeName(read.regime, t) }) : t("read.regimeUnknown")}</p>
      <ul className="list-disc ps-5 text-zinc-300" data-testid="tour-chart-items">
        {read.items.map((it, i) => <li key={i}>{readSentence(it, t, "")}</li>)}
      </ul>
      <p className="text-xs text-zinc-400">{t("read.note")}</p>
    </>
  );
}

/** The pairs the tour's Lab and replay use (also the "How scoring works" replay): the scan's first rows by rank. */
export function tourUniverse<R extends TourRow>(rows: readonly R[]): R[] {
  return [...rows].sort((a, b) => a.rank - b.rank).slice(0, TOUR_MAX_ASSETS);
}

/**
 * Step 4's replay of a forward test's rule on past candles (v2.10 WP37: shared with "How scoring works", one code path).
 * Runs once when first `enabled` and keeps its result while mounted; errors end in a message, never an endless
 * "Calculating…". Reads only the rows' candles: no trial, nothing saved, paper-traded or alerted.
 */
export function useTourReplay({ enabled, rows, source, tf, profile }: { enabled: boolean; rows: readonly TourRow[]; source: DataSource; tf: string; profile: ScoringProfile | null }): ReplayState | null {
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const strategies = useMemo(() => tourStrategies(tf), [tf]);
  const supported = useMemo(() => tourSupport(tf).lab === "ok", [tf]);
  const ms = tfMs(tf) ?? 0;
  useEffect(() => {
    if (!enabled || replay || !rows.length || !supported) return;
    const timer = window.setTimeout(() => {
      try {
        const assets = rows.map((r) => ({ pair: r.pair, klines: contiguousTail(r.klines, ms), costs: costsForPair(source, r.assetClass, r.pair), assetClass: r.assetClass }));
        setReplay({ status: "done", n: assets.length, runs: strategies.map((s) => ({ kind: s.kind, v: replayForwardRule(s.strategy, assets, { tf, source, profile }) })) });
      } catch (e) {
        setReplay({ status: "error", error: errText(e) });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [enabled, replay, rows, strategies, source, tf, ms, profile, supported]);
  return replay;
}

/** Step 4's view: "replay, not a forward test", the pass rule and each strategy's real verdict (PASS / FAIL / NOT DECIDED). */
export function ReplayResults({ replay, n, supported, hasRows, tf, sourceLabel, t, formatDate, heading: H = "h3" }: {
  replay: ReplayState | null; n: number; supported: boolean; hasRows: boolean; tf: string; sourceLabel: string; t: T;
  /** Level of each strategy's heading: h3 in the tour, h4 where the replay sits under an h3 section (WP37 review m-9). */
  heading?: "h3" | "h4";
  formatDate: (d: Date, o?: Intl.DateTimeFormatOptions) => string;
}) {
  const fmtDay = (ms: number) => formatDate(new Date(ms), { dateStyle: "medium" });
  const box = "grid gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3";
  const verdictKey = (v: ReplayVerdict) => (v.status === "passed" ? "tour.s4.passed" : v.status === "failed" ? "tour.s4.failed" : "tour.s4.short");
  const kindKey = (k: TourStrategyKind) => (k === "trend" ? "tour.s3.trend" : "tour.s3.meanRev");
  return (
    <>
      <p><span data-testid="tour-replay-label" className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-xs font-semibold text-amber-200">{t("tour.s4.label")}</span></p>
      <p className="text-zinc-300">{t("tour.s4.intro", { days: PREREG_MIN_DAYS, n: replay?.status === "done" ? replay.n : n })}</p>
      <p className="text-xs text-zinc-400" data-testid="tour-replay-rule">{t("tour.s4.rule", { n: FT_MIN_TRADES, days: PREREG_MIN_DAYS })}</p>
      {!supported ? <p data-testid="tour-unsupported" className="text-sm text-amber-200">{t("tour.unsupportedTf", { tf })}</p>
        : !hasRows ? <p data-testid="tour-no-rows" className="text-sm text-amber-200">{t("tour.noRows", { source: sourceLabel })}</p>
        : !replay ? <p data-testid="tour-calculating" className="text-xs text-zinc-400">{t("tour.s3.running")}</p>
        : replay.status === "error" ? <p data-testid="tour-error" className="text-xs text-rose-300">{t("tour.s4.error", { error: replay.error })}</p>
        : replay.runs.map(({ kind, v }) => (
          <div key={kind} className={box} data-testid={`tour-replay-${kind}`} data-verdict={v.status}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <H className="font-semibold">{t(kindKey(kind))}</H>
              <span data-testid="tour-verdict" className={`rounded px-2 py-0.5 text-xs font-bold ${v.status === "passed" ? "bg-emerald-600 text-white" : v.status === "failed" ? "bg-rose-600 text-white" : "bg-zinc-700 text-zinc-100"}`}>
                {t(verdictKey(v))}
              </span>
            </div>
            {v.status === "passed" || v.status === "failed"
              ? <p className="text-xs text-zinc-300">{t("tour.s4.stats", { closed: v.closed, avg: pct(v.avgNet), count: v.pairs, from: fmtDay(v.from), to: fmtDay(v.to) })}</p>
              : v.status === "short" ? <p className="text-xs text-zinc-300">{t("tour.s4.shortWhy", { days: v.days, n: v.haveDays })}</p>
              : <p className="text-xs text-zinc-300">{t("tour.unsupportedTf", { tf })}</p>}
            {v.left > 0 && (v.status === "passed" || v.status === "failed") && <p className="text-[11px] text-zinc-500">{t("tour.s4.left", { n: v.left })}</p>}
          </div>
        ))}
    </>
  );
}
