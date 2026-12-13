"use client";
/**
 * strategy-lab.tsx — v2.9 (WP34, ADR-0024): the Strategy Lab workspace. Build a strategy from the same conditions as
 * the scanner (entry, exit, stop, target, time limit, risk per trade, open-position limit) and backtest it on the
 * current scan's assets after fees, slippage and funding. Every run is registered as a trial, so the deflated Sharpe
 * discounts the variants tried. WP35: step 3 starts and follows forward tests (decision date and pass rule fixed at the
 * start, a shadow log, "Paper it"). Past results, not a forecast; paper only — nothing here places or relays an order.
 * v2.10 (WP39): "Import strategy" reads a forward-test report (strict, lib/strategy-import.ts) into the editor only;
 * nothing runs and no trial is registered until the owner runs a backtest.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { RuleChips } from "@/components/filter-bar";
import type { RuleSet } from "@/lib/conditions";
import { tfMs } from "@/lib/conditions-tf";
import type { Kline } from "@/lib/indicators";
import { costsAcross, costsForPair, type AssetClass } from "@/lib/ledger-metrics";
import { defaultStrategy, strategyId, validateStrategy, type BacktestResult, type Strategy } from "@/lib/strategy";
import { runBacktestAsync } from "@/lib/report-runner";
import type { BacktestRequest } from "@/lib/strategy-run";
import { htfFromBase, rebaseRules, venuePaceMs, ruleNeedsFetch } from "@/lib/rule-scan";
import { loadSeries, seriesKey, type SeriesCache } from "@/lib/progressive-load";
import { loadHistoricalSeries, mergeKlines, saveHistoricalSeries } from "@/lib/history-store";
import { contiguousTail, fetchHistory, usesDirectFetch, type DataSource } from "@/lib/market-client";
import type { ScoringProfile } from "@/lib/scoring-profile";
import { ForwardTestList } from "@/components/forward-tests";
import type { ForwardTests } from "@/lib/use-forward-tests";
import { PREREG_MIN_DAYS } from "@/lib/signal-ledger";
import { parseStrategyImport, STRATEGY_IMPORT_MAX_BYTES } from "@/lib/strategy-import";
import { useRsl } from "@/rsl/RslContext";

type T = (key: string, vars?: Record<string, unknown>) => string;
type Port = { get(c: string, id: string): Promise<unknown>; put(c: string, id: string, doc: unknown): Promise<void> };
interface Trials { registerTrial(cfg: string, variant: string, note?: string): Promise<void>; trials(cfg?: string): Promise<{ variant: string }[]> }

/** Assets tested: the scan's first LAB_MAX_ASSETS rows by rank. */
export const LAB_MAX_ASSETS = 20;
/** Candles per asset when "up to 5,000" is ticked. */
export const LAB_LONG_BARS = 5000;

export interface LabRow { pair: string; rank: number; klines: Kline[]; assetClass: AssetClass }
type Saved = { id: string; name: string; strategy: Strategy };

const pct = (x: number, d = 2) => (Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)} %` : "—");

function readSaved(v: unknown): Saved[] {
  const doc = v as { version?: unknown; items?: unknown } | null;
  if (doc?.version !== 1 || !Array.isArray(doc.items)) return [];
  return doc.items.flatMap((x): Saved[] => (x && typeof x.id === "string" && typeof x.name === "string" && validateStrategy(x.strategy).ok ? [x as Saved] : []));
}

function EquityCurve({ points, label }: { points: { t: number; v: number }[]; label: string }) {
  if (points.length < 2) return null;
  const t0 = points[0].t, t1 = points.at(-1)!.t || t0 + 1;
  const vs = points.map((p) => p.v), lo = Math.min(...vs, 1), hi = Math.max(...vs, 1);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * 600;
  const y = (v: number) => 170 - ((v - lo) / Math.max(1e-9, hi - lo)) * 160;
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(i ? points[i - 1].v : p.v).toFixed(1)}${i ? ` L${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}` : ""}`).join(" ");
  return (
    <svg viewBox="0 0 600 180" width="100%" height="180" role="img" aria-label={label} data-testid="lab-equity" className="block">
      <line x1="0" x2="600" y1={y(1)} y2={y(1)} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="4 3" />
      <path d={d} fill="none" stroke="rgb(45 212 191)" strokeWidth="2" />
    </svg>
  );
}

export function StrategyLab({ baseTf, source, sourceLabel, sourceLabelOf, rows, cache, ledger, port, cfg, profile, initial, scannerRules, forward, t, formatDate }: {
  baseTf: string;
  source: DataSource;
  sourceLabel: string;
  sourceLabelOf: (source: string) => string;
  rows: readonly LabRow[];
  cache: SeriesCache;
  ledger: Trials;
  port: Port;
  cfg: string;
  profile: ScoringProfile | null;
  /** A strategy handed over by "Test in Strategy Lab" (chart read); replaces the draft when it changes. */
  initial: Strategy | null;
  scannerRules: RuleSet | null;
  forward: ForwardTests;
  t: T;
  formatDate: (d: Date, o?: Intl.DateTimeFormatOptions) => string;
}) {
  const [step, setStep] = useState<"build" | "backtest" | "forward">("build");
  const [s, setS] = useState<Strategy>(() => initial ?? defaultStrategy([baseTf]));
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<Saved[]>([]);
  const [note, setNote] = useState("");
  const [longHistory, setLongHistory] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [warn, setWarn] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [lastInitial, setLastInitial] = useState<Strategy | null>(initial);
  const { platform } = useRsl();

  // A new hand-over (Test in Strategy Lab) replaces the draft; adjusting state during render is React's pattern for this.
  if (initial !== lastInitial) {
    setLastInitial(initial);
    if (initial) { setS(initial); setStep("build"); setResult(null); }
  }
  // The scan's timeframe is the base: rules on other bases are set aside (the conditions keep their own timeframes).
  const strategy: Strategy = useMemo(() => {
    if (s.entry.tfs[0] === baseTf) return s;
    const entry = rebaseRules(s.entry, baseTf) ?? { v: 1 as const, tfs: [baseTf], root: { op: "all" as const, items: [] } };
    const exit = s.exit ? rebaseRules({ v: 1, tfs: s.entry.tfs, root: s.exit }, baseTf) : null;
    return { ...s, entry, exit: exit && exit.tfs.join() === entry.tfs.join() ? exit.root : null };
  }, [s, baseTf]);

  useEffect(() => {
    let live = true;
    void port.get("preferences", "lab-strategies-v1").then((v) => { if (live) setSaved(readSaved(v)); }).catch(() => undefined);
    return () => { live = false; };
  }, [port]);

  const v = validateStrategy(strategy);
  const noEntry = strategy.entry.root.items.length === 0;
  const universe = useMemo(() => [...rows].sort((a, b) => a.rank - b.rank).slice(0, LAB_MAX_ASSETS), [rows]);
  // v2.10 (F2, WP42 M11): the shown costs follow each asset's quote and class, as the run charges them (costsForPair per
  // asset): one line when they all pay the same, else one entry per group (Upbit KRW markets are cheaper than USDT ones).
  const costGroups = useMemo(() => costsAcross(source, universe), [source, universe]);
  const costs = costGroups.groups[0]?.costs ?? costsForPair(source, "crypto", "");
  const funding = costGroups.groups.some((g) => g.costs.fundingBpsPer8h) ? t("lab.funding") : "";
  const costLine = costGroups.groups.length > 1
    ? t("lab.costsByQuote", { list: costGroups.groups.map((g) => `${g.quotes.join("/")} ${g.costs.feeBps} + ${g.costs.slipBps} bp (${g.n})`).join(" · "), funding })
    : t("lab.costs", { fee: costs.feeBps, slip: costs.slipBps, funding });

  const persist = async (next: Saved[]) => { await port.put("preferences", "lab-strategies-v1", { version: 1, items: next }); setSaved(next); };
  const save = async () => {
    const title = (name || strategy.name || "").trim();
    if (!title || !v.ok) return;
    const id = strategyId(strategy);
    await persist([...saved.filter((x) => x.name.toLowerCase() !== title.toLowerCase()), { id, name: title, strategy: { ...strategy, name: title } }]);
    setNote(t("lab.savedMsg"));
  };

  // v2.10 (WP39): the strategy of a forward-test report goes into the editor; nothing else changes (no run, no trial).
  const importStrategy = async () => {
    setError(""); setNote("");
    const size = `${STRATEGY_IMPORT_MAX_BYTES / (1024 * 1024)} MB`;
    try {
      const f = await platform.openFile({ accept: [".json"], maxBytes: STRATEGY_IMPORT_MAX_BYTES });
      if (!f) return;
      const r = parseStrategyImport(f.bytes);
      if (!r.ok) { setError(t(`rp.err.${r.error}`, { size, reason: r.detail ?? "" })); return; }
      setS(r.strategy);
      setName(r.name ?? t("rp.importedName", { id: strategyId(r.strategy).slice(0, 8) }));
      setResult(null); setWarn([]); setStep("build");
      // A changed or missing checksum is said, not refused: the strategy itself passed the strict checks (review M-5).
      setNote(r.checksum === "changed" ? `${t("rp.imported")} ${t("rp.importedChanged")}` : r.checksum === "missing" ? `${t("rp.imported")} ${t("rp.verify.noChecksum")}` : t("rp.imported"));
    } catch (e) {
      setError(e instanceof Error && /too large/i.test(e.message) ? t("rp.err.tooLarge", { size }) : t("lab.error", { error: e instanceof Error ? e.message : String(e) }));
    }
  };

  const run = useCallback(async () => {
    if (!v.ok || !universe.length) return;
    setError(""); setResult(null); setWarn([]);
    const ac = new AbortController();
    try {
      const tfs = strategy.entry.tfs;
      const assets: BacktestRequest["assets"] = [];
      const missing = new Map<string, number>();
      // Higher timeframes not buildable locally and not cached are fetched within the scanner's budget, never on a
      // venue with a tight limit (the owner runs the scanner or picks another exchange there).
      const canFetch = usesDirectFetch() && venuePaceMs(source) === null;
      let done = 0;
      for (const row of universe) {
        setBusy(t("lab.loading", { done, total: universe.length }));
        let k = row.klines;
        try { k = mergeKlines(await loadHistoricalSeries(source, baseTf, row.pair), row.klines); } catch { /* stored history unavailable */ }
        if (longHistory && canFetch && k.length < LAB_LONG_BARS) {
          try {
            const h = await fetchHistory(source, row.pair, baseTf, LAB_LONG_BARS, Date.now(), ac.signal);
            if (h.klines.length) { k = mergeKlines(k, h.klines); void saveHistoricalSeries(source, baseTf, row.pair, h.klines).catch(() => undefined); }
          } catch { /* keep what we have */ }
        }
        k = contiguousTail(k, tfMs(baseTf) ?? 0);
        const series: BacktestRequest["assets"][number]["series"] = [];
        for (let j = 0; j < tfs.length; j++) {
          if (j === 0) { series.push({ k, intervalMs: tfMs(baseTf) ?? 0 }); continue; }
          let h: Kline[] | null | undefined = htfFromBase(k, baseTf, tfs[j]);
          if (!h) h = cache.get(seriesKey(source, tfs[j], row.pair));
          if (!h && canFetch && ruleNeedsFetch(source, universe.length * (tfs.length - 1)) === "fetch") {
            try { h = await loadSeries(source, tfs[j], row.pair, cache, ac.signal); } catch { h = undefined; }
          }
          if (!h?.length) missing.set(tfs[j], (missing.get(tfs[j]) ?? 0) + 1);
          series.push(h?.length ? { k: h, intervalMs: tfMs(tfs[j]) ?? 0 } : null);
        }
        assets.push({ pair: row.pair, series, costs: costsForPair(source, row.assetClass, row.pair), assetClass: row.assetClass });
        done++;
      }
      setWarn([...missing].map(([tf, n]) => t("lab.htfMissing", { tf, n })));
      setBusy(t("lab.testing"));
      const id = strategyId(strategy);
      await ledger.registerTrial(cfg, `lab|${id}|${source}|${baseTf}|${universe.length}`).catch(() => undefined);
      const trials = (await ledger.trials().catch(() => [])).filter((x) => x.variant.startsWith("lab|")).length;
      setResult(await runBacktestAsync({ strategy, assets, trials: Math.max(1, trials), profile }));
      setStep("backtest");
    } catch (e) {
      setError(t("lab.error", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(null);
    }
  }, [v.ok, universe, strategy, source, baseTf, longHistory, cache, ledger, cfg, profile, t]);

  const num = (key: "stopAtr" | "takeProfitR" | "maxBars" | "riskPct" | "maxOpen", raw: string, optional = false) => {
    const x = raw.trim() === "" && optional ? null : Number(raw);
    setS({ ...s, [key]: x === null ? null : Number.isFinite(x) ? x : s[key] });
  };
  const field = "h-7 w-20 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs text-zinc-100";
  const tab = (on: boolean) => `rounded px-3 py-1 text-xs ${on ? "bg-emerald-600 font-semibold text-white" : "border border-zinc-700 text-zinc-300"}`;
  const reasonName = (r: string) => t(`lab.r.${r}`);
  const fmtDay = (ms: number) => formatDate(new Date(ms), { dateStyle: "medium" });
  const ftRunning = v.ok && forward.tests.some((x) => x.id === strategyId(strategy) && x.source === source && x.tf === baseTf && x.stoppedAt === null);
  const startForward = async () => {
    if (!v.ok || !universe.length) return;
    const title = (name || strategy.name || "").trim();
    await forward.start({ ...strategy, name: title || undefined }, title, universe.map((r) => r.pair));
    setStep("forward");
  };

  return (
    <section aria-label={t("ws.lab")} data-testid="strategy-lab" className="grid gap-3 p-3 text-sm text-zinc-200">
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={t("lab.name")} placeholder={t("lab.name")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 text-sm" />
        {v.ok && <span className="font-mono text-[11px] text-zinc-500" data-testid="lab-id">{t("lab.id", { id: strategyId(strategy) })}</span>}
        <div role="tablist" aria-label={t("ws.lab")} className="flex gap-1">
          <button type="button" role="tab" aria-selected={step === "build"} className={tab(step === "build")} onClick={() => setStep("build")}>{t("lab.build")}</button>
          <button type="button" role="tab" aria-selected={step === "backtest"} className={tab(step === "backtest")} onClick={() => setStep("backtest")}>{t("lab.backtest")}</button>
          <button type="button" role="tab" aria-selected={step === "forward"} data-testid="lab-forward-tab" className={tab(step === "forward")} onClick={() => setStep("forward")}>{t("lab.forward")}</button>
        </div>
      </div>

      {step === "build" && (
        <div className="grid gap-3" data-testid="lab-build">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs">{t("lab.side")}
              <select value={s.side} onChange={(e) => setS({ ...s, side: e.target.value as "long" | "short" })} className="h-7 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs">
                <option value="long">{t("lab.long")}</option>
                <option value="short">{t("lab.short")}</option>
              </select>
            </label>
            <button type="button" disabled={!scannerRules} onClick={() => scannerRules && setS({ ...s, entry: { ...scannerRules, name: undefined } })}
              className="h-7 rounded border border-zinc-700 px-2 text-xs disabled:opacity-50">{t("lab.useScanner")}</button>
            <button type="button" data-testid="lab-import" title={t("rp.importHint")} onClick={() => void importStrategy()}
              className="h-7 rounded border border-zinc-700 px-2 text-xs">{t("rp.import")}</button>
            {saved.length > 0 && (
              <select aria-label={t("lab.saved")} value="" onChange={(e) => { const x = saved.find((y) => y.id === e.target.value); if (x) { setS(x.strategy); setName(x.name); setResult(null); } }}
                className="h-7 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs">
                <option value="">{t("lab.saved")}</option>
                {saved.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </div>
          <fieldset className="grid gap-1 rounded-lg border border-zinc-800 p-2" data-testid="lab-entry">
            <legend className="px-1 text-xs font-semibold text-zinc-300">{t("lab.entry")}</legend>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <RuleChips rules={strategy.entry.root.items.length || strategy.entry.tfs.length > 1 ? strategy.entry : null} baseTf={baseTf} t={t}
                onChange={(r) => setS({ ...s, entry: r ?? { v: 1, tfs: [baseTf], root: { op: "all", items: [] } }, exit: r ? s.exit : null })} />
            </div>
          </fieldset>
          <fieldset className="grid gap-1 rounded-lg border border-zinc-800 p-2" data-testid="lab-exit">
            <legend className="px-1 text-xs font-semibold text-zinc-300">{t("lab.exit")}</legend>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <RuleChips rules={strategy.exit ? { v: 1, tfs: strategy.entry.tfs, root: strategy.exit } : null} baseTf={baseTf} t={t} fixedTfs={strategy.entry.tfs} presets={false} matchDefault="any"
                onChange={(r) => setS({ ...s, exit: r && r.root.items.length ? r.root : null })} />
            </div>
            <p className="text-[11px] text-zinc-500">{t("lab.exitHint")}</p>
          </fieldset>
          <fieldset className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-800 p-2 text-xs" data-testid="lab-risk">
            <legend className="px-1 font-semibold text-zinc-300">{t("lab.risk")}</legend>
            <label className="grid gap-0.5">{t("lab.stopAtr")}<input className={field} type="number" min={0.5} max={10} step={0.5} value={s.stopAtr} onChange={(e) => num("stopAtr", e.target.value)} /></label>
            <label className="grid gap-0.5">{t("lab.target")}<input className={field} type="number" min={0.5} max={20} step={0.5} value={s.takeProfitR ?? ""} onChange={(e) => num("takeProfitR", e.target.value, true)} /></label>
            <label className="grid gap-0.5">{t("lab.maxBars")}<input className={field} type="number" min={1} max={500} step={1} value={s.maxBars ?? ""} onChange={(e) => num("maxBars", e.target.value, true)} /></label>
            <label className="grid gap-0.5">{t("lab.riskPct")}<input className={field} type="number" min={0.1} max={5} step={0.1} value={s.riskPct} onChange={(e) => num("riskPct", e.target.value)} /></label>
            <label className="grid gap-0.5">{t("lab.maxOpen")}<input className={field} type="number" min={1} max={20} step={1} value={s.maxOpen} onChange={(e) => num("maxOpen", e.target.value)} /></label>
          </fieldset>
          {noEntry ? <p className="text-xs text-amber-300">{t("lab.noEntry")}</p> : !v.ok && <p className="text-xs text-amber-300" data-testid="lab-invalid">{t("lab.invalid")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!v.ok || !(name || strategy.name)} onClick={() => void save()} className="h-8 rounded border border-zinc-700 px-3 text-xs disabled:opacity-50">{t("lab.save")}</button>
            {note && <span role="status" data-testid="lab-note" className="text-xs text-zinc-400">{note}</span>}
            <span className="ms-auto text-xs text-zinc-400" data-testid="lab-universe">{universe.length ? t("lab.universe", { n: universe.length, source: sourceLabel, tf: baseTf }) : t("lab.noRows")}</span>
            {usesDirectFetch() && venuePaceMs(source) === null && (
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={longHistory} onChange={(e) => setLongHistory(e.target.checked)} /> {t("lab.more")}</label>
            )}
            <button type="button" disabled={!v.ok || !universe.length || !!busy} onClick={() => void run()}
              className="h-8 rounded bg-emerald-600 px-3 text-xs font-semibold text-white disabled:opacity-50">{t("lab.run")}</button>
          </div>
          {busy && <p role="status" className="text-xs text-zinc-400" data-testid="lab-busy">{busy}</p>}
          {error && <p role="alert" data-testid="lab-error" className="text-xs text-rose-300">{error}</p>}
        </div>
      )}

      {step === "backtest" && (
        <div className="grid gap-3" data-testid="lab-results">
          {!result ? <p className="text-xs text-zinc-400">{busy ?? t("lab.noResult")}</p> : (
            <>
              <h3 className="text-sm font-semibold">{t("lab.result", { from: fmtDay(result.from), to: fmtDay(result.to), n: universe.length, tf: baseTf })}</h3>
              <p className="text-xs text-zinc-400" data-testid="lab-costs" data-groups={costGroups.groups.length}>{costLine}</p>
              <div className="rounded-lg border border-zinc-800 p-2"><EquityCurve points={result.equity} label={t("lab.equity")} /></div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="lab-stats">
                {([
                  ["trades", String(result.summary.trades)],
                  ["win", Number.isFinite(result.summary.winRate) ? `${Math.round(result.summary.winRate * 100)} %` : "—"],
                  ["avg", pct(result.summary.avgNet)],
                  ["dd", Number.isFinite(result.summary.maxDrawdown) ? `${(result.summary.maxDrawdown * 100).toFixed(1)} %` : "—"],
                  ["sharpe", Number.isFinite(result.summary.sharpe.sr) ? result.summary.sharpe.sr.toFixed(2) : "—"],
                  ["dsr", Number.isFinite(result.summary.sharpe.dsr) ? `${Math.round(result.summary.sharpe.dsr * 100)} %` : "—"],
                  ["wf", `${result.walkForward.positive} / ${result.walkForward.periods.length}`],
                  ["total", pct(result.summary.totalReturn, 1)],
                  ["bh", pct(result.buyHold, 1)],
                ] as const).map(([k, val]) => (
                  <div key={k} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2" data-stat={k}>
                    <div className="text-[11px] text-zinc-500">{t(`lab.s.${k}`)}</div>
                    <div className="font-mono text-base">{val}</div>
                  </div>
                ))}
              </div>
              <div className="grid gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-100" data-testid="lab-notes">
                <p>{t("lab.trials", { n: result.summary.trials })}</p>
                {result.summary.trades < 30 && <p>{t("lab.small")}</p>}
                {result.skipped > 0 && <p>{t("lab.skipped", { n: result.skipped })}</p>}
                {warn.map((w) => <p key={w}>{w}</p>)}
                <p>{t("lab.past")}</p>
              </div>
              {result.trades.length > 0 && (
                <div className="text-xs">
                  <h4 className="mb-1 font-semibold text-zinc-300">{t("lab.lastTrades")}</h4>
                  <ul className="grid gap-0.5 font-mono text-zinc-400" data-testid="lab-trades">
                    {result.trades.slice(-10).reverse().map((x, i) => (
                      <li key={i}>{formatDate(new Date(x.entryTime), { dateStyle: "short" })} · {t("lab.trade", { pair: x.pair, reason: reasonName(x.reason), net: pct(x.net) })}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setStep("build")} className="h-8 rounded border border-zinc-700 px-3 text-xs">{t("lab.edit")}</button>
                <button type="button" disabled={!!busy} onClick={() => void run()} className="h-8 rounded border border-zinc-700 px-3 text-xs">{t("lab.rerun")}</button>
                <button type="button" data-testid="lab-ft-start" disabled={ftRunning || result.id !== strategyId(strategy) || !universe.length} onClick={() => void startForward()}
                  className="h-8 rounded bg-emerald-600 px-3 text-xs font-semibold text-white disabled:opacity-50">{ftRunning ? t("ft.running") : t("ft.start")}</button>
              </div>
              {!ftRunning && result.id === strategyId(strategy) && <p className="text-xs text-zinc-400">{t("ft.startNote", { date: fmtDay(forward.now + PREREG_MIN_DAYS * 86_400_000) })}</p>}
            </>
          )}
        </div>
      )}

      {step === "forward" && (
        <div className="grid gap-2" data-testid="lab-forward">
          <p className="text-xs text-zinc-400">{t("ft.note", { source: sourceLabel, tf: baseTf })}</p>
          <ForwardTestList tests={forward.tests} logs={forward.logs} now={forward.now} onAct={(k, a) => void forward.act(k, a)} sourceLabel={sourceLabelOf} t={t} formatDate={formatDate} />
        </div>
      )}
    </section>
  );
}
