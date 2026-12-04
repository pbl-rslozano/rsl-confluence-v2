"use client";
/**
 * chart-read.tsx — v2.9 (WP33, ADR-0024): the collapsed "Chart read" section under the price chart. Its summary line
 * carries the regime badge; opened, it lists rule-based sentences from lib/chart-read (SuperTrend, strength, Darvas,
 * Fibonacci, Elliott, higher timeframes) and the owner's own ledger for the same setup, with "Scan for this setup" and
 * "Copy for Claude". Display only: never a vote, never a forecast, never an order.
 */
import { useMemo, useState } from "react";
import { chartRead, higherReadTfs, knownHtfSeries, ledgerSummary, type ChartRead, type LedgerSummary, type ReadItem } from "@/lib/chart-read";
import { presetRuleSet } from "@/lib/conditions-presets";
import type { RuleSet } from "@/lib/conditions";
import type { Regime } from "@/lib/rule-scan";
import type { ConfluenceResult, Kline } from "@/lib/indicators";
import { costsFor, measureOutcome, type AssetClass, type LedgerRow } from "@/lib/ledger-metrics";
import { loadHistoricalSeries, mergeKlines } from "@/lib/history-store";
import { tfMs } from "@/lib/conditions-tf";

type T = (key: string, vars?: Record<string, unknown>) => string;

/** Horizon (bars) of the ledger line: the ledger dialog's default. */
export const READ_LEDGER_H = 6;

export interface ChartReadAsset {
  pair: string;
  src: string;
  tf: string;
  klines: Kline[];
  confluence: Pick<ConfluenceResult, "master" | "strength" | "suppressed">;
  assetClass: AssetClass;
}

const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)} %`;
const num = (x: number | null, d = 2) => (x === null ? "—" : x.toFixed(d));
const lvl = (r: number) => `${Math.round(r * 1000) / 10}`;

function regimeName(r: Regime, t: T): string {
  return r === "bull" ? t("rules.preset.bullTrend") : r === "bear" ? t("rules.preset.bearTrend") : r === "range" ? t("rules.preset.sideways") : t(`rules.rg.${r}`);
}

function signalName(c: ChartReadAsset["confluence"], t: T): string {
  if (c.master === "NEUTRAL") return t("sig.neutral");
  const side = c.master === "BULLISH" ? t("sig.buy") : t("sig.sell");
  return c.strength === "STRONG" ? `${t("sig.strong")} ${side}` : side;
}

/** One sentence per read item. */
export function readSentence(it: ReadItem, t: T, signal: string): string {
  switch (it.id) {
    case "trend": return it.since === null ? t(it.dir === "up" ? "read.trendUpAll" : "read.trendDownAll") : t(it.dir === "up" ? "read.trendUp" : "read.trendDown", { n: it.since });
    case "strength": return t(it.kind === "trending" ? "read.strTrending" : it.kind === "ranging" ? "read.strRanging" : "read.strMixed", { er: num(it.er), adx: num(it.adx, 1) });
    case "darvas": return it.state === "inside" ? t("read.dvInside") : t(it.state === "brokeUp" ? "read.dvUp" : "read.dvDown", { n: it.ago });
    case "fib": return "beyond" in it ? t(it.beyond === "newer" ? "read.fibNewer" : "read.fibOlder") : t("read.fibZone", { lo: lvl(it.lo), hi: lvl(it.hi) });
    case "elliott": return t(it.dir === "up" ? "read.ewUp" : "read.ewDown", { size: t(`rules.size.${it.size}`), n: it.ago });
    case "htf": {
      const tags = it.tags.map((x) => `${x.tf} ${x.regime ? t(`rules.rg.${x.regime}`) : "·"}`).join(" · ");
      return t(it.agree === "agree" ? "read.htfAgree" : it.agree === "disagree" ? "read.htfDisagree" : it.agree === "mixed" ? "read.htfMixed" : "read.htfNone", { tags });
    }
    case "ledger":
      return it.lo === null || it.hi === null
        ? t("read.ledgerFew", { n: it.n, signal, h: it.h, mean: pct(it.mean) })
        : t("read.ledger", { n: it.n, signal, h: it.h, mean: pct(it.mean), lo: pct(it.lo), hi: pct(it.hi) });
  }
}

/** Net outcomes (after fees, READ_LEDGER_H bars) of the owner's rows for the same engine, source, timeframe, pair and signal. */
async function ledgerFor(asset: ChartReadAsset, rows: readonly LedgerRow[], cfg: string): Promise<LedgerSummary | null> {
  const m = asset.confluence.master === "BULLISH" ? 1 : asset.confluence.master === "BEARISH" ? -1 : 0;
  const st = asset.confluence.strength === "STRONG" ? 2 : asset.confluence.strength === "MODERATE" ? 1 : 0;
  const mine = rows.filter((r) => r.cfg === cfg && r.src === asset.src && r.tf === asset.tf && r.pair === asset.pair && r.m === m && r.st === st && !r.sup && !r.uc);
  if (!mine.length) return null;
  let saved: Kline[] = [];
  try { saved = await loadHistoricalSeries(asset.src as never, asset.tf, asset.pair); } catch { /* history unavailable */ }
  const k = mergeKlines(saved, asset.klines);
  const costs = costsFor(asset.src, asset.assetClass);
  const ms = tfMs(asset.tf) ?? 0;
  const nets = mine.map((r) => measureOutcome(r, k, READ_LEDGER_H, costs, ms)?.net).filter((x): x is number => typeof x === "number");
  return ledgerSummary(nets, READ_LEDGER_H);
}

export function ChartReadSection({ asset, cachedSeries, ledgerRows, cfg, onScan, onTestLab, onAlert, t }: {
  asset: ChartReadAsset;
  /** A session-cached series of the same source and pair on `tf`, if any. */
  cachedSeries: (tf: string) => Kline[] | undefined;
  ledgerRows: () => Promise<readonly LedgerRow[]>;
  cfg: string;
  onScan: (rules: RuleSet) => void;
  /** v2.9 (WP34): open the Strategy Lab with this setup as the entry. */
  onTestLab?: (rules: RuleSet) => void;
  /** v2.9 (WP36): "Alert me on regime change" for this pair, source and timeframe; returns whether it was added. */
  onAlert?: () => Promise<boolean>;
  t: T;
}) {
  const [ledger, setLedger] = useState<{ key: string; value: LedgerSummary | null } | null>(null);
  const [copy, setCopy] = useState<"" | "ok" | "fail">("");
  const [alerted, setAlerted] = useState<"" | "ok" | "full">("");
  const key = `${cfg}|${asset.src}|${asset.tf}|${asset.pair}|${asset.klines.at(-1)?.time ?? 0}`;
  const htf = useMemo(() => higherReadTfs(asset.tf).flatMap((tf) => {
    const k = knownHtfSeries(asset.klines, asset.tf, tf, cachedSeries(tf));
    return k ? [{ tf, k }] : [];
  }), [asset.klines, asset.tf, cachedSeries]);
  const known = ledger && ledger.key === key ? ledger.value : null;
  const read: ChartRead = useMemo(() => chartRead(asset.klines, asset.tf, { htf, ledger: known }), [asset.klines, asset.tf, htf, known]);
  const signal = signalName(asset.confluence, t);
  const loadLedger = () => {
    if (ledger?.key === key) return;
    void ledgerRows().then((rows) => ledgerFor(asset, rows, cfg)).then((value) => setLedger({ key, value }), () => setLedger({ key, value: null }));
  };
  const copyForClaude = async () => {
    const payload = {
      app: "rsL Confluence Terminal", kind: "chart-read", v: 1,
      pair: asset.pair, source: asset.src, timeframe: asset.tf, engine: cfg,
      barClose: new Date(read.bar).toISOString(), signal: { master: asset.confluence.master, strength: asset.confluence.strength },
      read,
      note: "Display only: a rule-based description of closed candles. Not a forecast, not advice and never an order.",
    };
    try { await navigator.clipboard.writeText(JSON.stringify(payload, null, 1)); setCopy("ok"); } catch { setCopy("fail"); }
  };
  const badge = read.regime ? t("read.badge", { name: regimeName(read.regime, t) }) : t("read.regimeUnknown");
  const tone = read.regime === "bull" ? "border-emerald-500/40 text-emerald-300" : read.regime === "bear" ? "border-rose-500/40 text-rose-300"
    : read.regime === "squeeze" ? "border-amber-500/40 text-amber-300" : "border-zinc-600 text-zinc-300";
  return (
    <details data-testid="chart-read" className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/40 text-sm"
      onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) loadLedger(); }}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2">
        <span className="font-semibold text-zinc-200">{t("read.title")}</span>
        <span data-testid="regime-badge" data-regime={read.regime ?? "none"} className={`rounded-full border px-2 py-0.5 text-xs ${tone}`}>{badge}</span>
        <span className="text-xs text-zinc-500">{t("read.note")}</span>
      </summary>
      <div className="grid gap-2 border-t border-zinc-800 px-3 py-2">
        <ul className="list-disc space-y-1 ps-5 text-zinc-300" data-testid="chart-read-items">
          {read.items.filter((x) => x.id !== "ledger").map((it, i) => <li key={i} data-item={it.id}>{readSentence(it, t, signal)}</li>)}
          <li data-item="ledger">{ledger?.key !== key ? t("read.ledgerLoading")
            : known ? readSentence({ id: "ledger", ...known }, t, signal) : t("read.ledgerNone", { signal })}</li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={!read.preset} onClick={() => read.preset && onScan(presetRuleSet(read.preset, [asset.tf]))}
            className="rounded border border-zinc-700 px-2 py-1 text-xs disabled:opacity-50">{t("read.scan")}</button>
          {onTestLab && (
            <button type="button" disabled={!read.preset} onClick={() => read.preset && onTestLab(presetRuleSet(read.preset, [asset.tf]))}
              className="rounded border border-emerald-600/60 px-2 py-1 text-xs text-emerald-200 disabled:opacity-50">{t("read.lab")}</button>
          )}
          {onAlert && (
            <button type="button" data-testid="read-alert" onClick={() => void onAlert().then((ok) => setAlerted(ok ? "ok" : "full"))}
              className="rounded border border-zinc-700 px-2 py-1 text-xs">{t("read.alert")}</button>
          )}
          {alerted && <span role="status" className="text-xs text-zinc-400">{t(alerted === "ok" ? "al.added" : "al.full")}</span>}
          <button type="button" onClick={() => void copyForClaude()} className="rounded border border-zinc-700 px-2 py-1 text-xs">{t("read.copy")}</button>
          {copy && <span role="status" className="text-xs text-zinc-400">{t(copy === "ok" ? "read.copied" : "read.copyFailed")}</span>}
        </div>
      </div>
    </details>
  );
}
