"use client";
/**
 * mtf-workspace.tsx — v2.10 (WP41, ADR-0028): the "Multi-timeframe" workspace. One asset on four linked charts
 * (bias · signal · structure · entry) for ladder A (1D · 4H · 1H · 15m) or B (1W · 1D · 4H · 1H), with the alignment
 * strip. Desktop: a 2 × 2 grid, bias top-left to entry bottom-right; phone (< 640 px): one pane at a time with four
 * tabs, the strip always visible. Display only: never a vote, never a forecast, never an order. Loading and scoring
 * live in lib/use-mtf-view.ts; the rules in lib/mtf-view.ts.
 */
import { useCallback, useMemo, useState } from "react";
import type { ViewLink } from "@/lib/chart-view";
import { PriceChart } from "./price-chart";
import type { ConfluenceResult, Kline } from "@/lib/indicators";
import type { RuleSet } from "@/lib/conditions";
import type { AssetClass } from "@/lib/ledger-metrics";
import type { DataSource } from "@/lib/market-client";
import type { SeriesCache } from "@/lib/progressive-load";
import type { ScoringProfile } from "@/lib/scoring-profile";
import { ALT_VENUES } from "@/lib/rule-scan";
import { formingFromFor, labHandover, LADDERS, MTF_SHOWN_BARS, pickMtfRow, ROLES, tfShort, viewOnPair, type LadderId, type Role, type StepResult } from "@/lib/mtf-view";
import { useMtfView, type MtfPane } from "@/lib/use-mtf-view";

type T = (key: string, vars?: Record<string, unknown>) => string;

export interface MtfRow {
  pair: string;
  symbol: string;
  src: DataSource;
  tf: string;
  assetClass: AssetClass;
  klines: Kline[];
  confluence: ConfluenceResult;
}

const LADDER_KEY = "rsl-mtf-ladder";
function readLadder(): LadderId {
  try { return localStorage.getItem(LADDER_KEY) === "B" ? "B" : "A"; } catch { return "A"; }
}

// v2.10 (WP42, D8): synced zoom across the four panes, on by default, remembered on this device.
const SYNC_KEY = "rsl-mtf-sync";
function readSync(): boolean {
  try { return localStorage.getItem(SYNC_KEY) !== "0"; } catch { return true; }
}

const MARK: Record<StepResult["mark"], string> = { yes: "✓", no: "✗", na: "–" };
const MARK_TONE: Record<StepResult["mark"], string> = { yes: "text-emerald-300", no: "text-rose-300", na: "text-zinc-500" };

/** "STRONG BUY" … "STRONG SELL" from a signal level (−2…2). */
function levelName(level: number, t: T): string {
  if (level === 0) return t("sig.neutral");
  const side = level > 0 ? t("sig.buy") : t("sig.sell");
  return Math.abs(level) >= 2 ? `${t("sig.strong")} ${side}` : side;
}

function reasonText(s: StepResult, t: T): string {
  const p = s.params ?? {};
  const vars: Record<string, unknown> = { ...p };
  if (typeof p.level === "number") vars.level = levelName(p.level, t);
  if (typeof p.regime === "string") vars.regime = t(`rules.rg.${p.regime}`);
  return t(s.reason, vars);
}

/** UTC month-day hour:minute of a time, e.g. "12-12 08:00" (the strip and the band label say UTC). */
const utcStamp = (ms: number) => new Date(ms).toISOString().slice(5, 16).replace("T", " ");

export function MtfWorkspace(p: {
  rows: readonly MtfRow[];
  /** The asset to show (the last one opened in the detail sheet, or picked here); falls back to the top row. */
  selected: { pair: string; src: string } | null;
  onSelect: (asset: { pair: string; src: DataSource }) => void;
  cache: SeriesCache;
  profile: ScoringProfile | null;
  /** Timeframe of the rows on screen and of the header (the Lab bases rules on the scan's timeframe). */
  scanTf: string;
  headerTf: string;
  onSwitchScan: (tf: string) => void;
  onTestLab: (rs: RuleSet) => void;
  /** v2.10 (WP42 M8): switch the scan to `venue` and show `pair` there (the same asset under that venue's main quote). */
  onViewOn: (venue: string, pair: string) => void;
  sourceLabel: (src: string) => string;
  formatPrice: (x: number) => string;
  /** Candle prices into the display currency (as the detail sheet's chart). */
  convertPrice?: (x: number) => number;
  isPhone: boolean;
  t: T;
}) {
  const { rows, t } = p;
  const [ladder, setLadderState] = useState<LadderId>(readLadder);
  const setLadder = (id: LadderId) => {
    setLadderState(id);
    try { localStorage.setItem(LADDER_KEY, id); } catch { /* remembered for this session only */ }
  };
  const [tab, setTab] = useState<Role>("bias");
  const [syncOn, setSyncOnState] = useState<boolean>(readSync);
  // The pane the owner moved last sets the link; every pane maps it to its own candles (chart-view linkedView).
  const [sync, setSync] = useState<{ link: ViewLink | null; resetKey: number }>({ link: null, resetKey: 0 });
  const setSyncOn = (on: boolean) => {
    setSyncOnState(on);
    setSync((cur) => ({ ...cur, link: null }));
    try { localStorage.setItem(SYNC_KEY, on ? "1" : "0"); } catch { /* remembered for this session only */ }
  };
  const onLink = useCallback((l: ViewLink) => setSync((cur) => ({ link: l, resetKey: cur.resetKey })), []);
  const onResetAll = useCallback(() => setSync((cur) => ({ link: null, resetKey: cur.resetKey + 1 })), []);
  const [hover, setHover] = useState<{ close: number; ms: number } | null>(null);

  // v2.10 (WP42 M8): the selected asset, or nothing when the venue's scan does not list it (said below), never the top row.
  const picked = pickMtfRow(rows, p.selected);
  const row = picked.row;
  // WP42 fix wave (review m-3): another asset or ladder starts every pane at its starting window (the link of the
  // previous asset is not carried over).
  const syncScope = `${row?.src ?? ""}|${row?.pair ?? ""}|${ladder}`;
  const [seenScope, setSeenScope] = useState(syncScope);
  if (seenScope !== syncScope) {
    setSeenScope(syncScope);
    setSync((cur) => ({ link: null, resetKey: cur.resetKey + 1 }));
  }
  const asset = useMemo(() => (row ? { pair: row.pair, src: row.src, assetClass: row.assetClass } : null), [row?.pair, row?.src, row?.assetClass]);
  const scanRow = useMemo(() => (row ? { tf: row.tf, klines: row.klines, confluence: row.confluence } : null), [row?.tf, row?.klines, row?.confluence]);
  const view = useMtfView({ asset, ladder, cache: p.cache, scanRow, profile: p.profile });

  if (!row && picked.missing && p.selected) {
    return (
      <section aria-label={t("mtf.region")} data-testid="mtf-workspace" className="grid gap-2 p-3 text-sm text-zinc-300">
        <p data-testid="mtf-not-listed" data-pair={p.selected.pair} className="text-amber-200">
          {t("mtf.notListed", { pair: p.selected.pair, venue: p.sourceLabel(p.selected.src) })}
        </p>
        <label className="flex items-center gap-1 text-xs">
          <span className="text-zinc-500">{t("mtf.asset")}</span>
          <select data-testid="mtf-asset" value="" onChange={(e) => { const r = rows.find((x) => x.pair === e.target.value); if (r) p.onSelect({ pair: r.pair, src: r.src }); }}
            className="h-7 max-w-[10rem] rounded border border-zinc-700 bg-zinc-900 px-1 text-zinc-100">
            <option value="" disabled>{t("mtf.pickAsset")}</option>
            {rows.map((r) => <option key={`${r.src}|${r.pair}`} value={r.pair}>{r.symbol} · {r.pair}</option>)}
          </select>
        </label>
      </section>
    );
  }
  if (!row) {
    return (
      <section aria-label={t("mtf.region")} data-testid="mtf-workspace" className="p-3 text-sm text-zinc-400">
        <p data-testid="mtf-empty">{t("mtf.noRows")}</p>
      </section>
    );
  }

  const tfs = LADDERS[ladder];
  const nearestLabels = { support: t("mtf.lvSupport"), resistance: t("mtf.lvResistance") };
  const hand = labHandover(ladder, p.scanTf, p.headerTf, view.align.dir);
  const overallKey = view.align.overall === "long" ? "mtf.overall.long" : view.align.overall === "short" ? "mtf.overall.short" : "mtf.overall.none";
  const overallTone = view.align.overall === "long" ? "border-emerald-500/50 text-emerald-200" : view.align.overall === "short" ? "border-rose-500/50 text-rose-200" : "border-zinc-700 text-zinc-300";

  // v2.10 (WP42): desktop: in the toolbar next to the ladder switch; phone: at the end of the tab row (the pill alone, the
  // name for screen readers and the tooltip), so the strip keeps its place on screen.
  const syncSwitch = (
    <button type="button" role="switch" data-testid="mtf-sync" aria-checked={syncOn} onClick={() => setSyncOn(!syncOn)} title={t("mtf.syncZoomHint")}
      className={`rsl-touch flex h-7 items-center gap-1.5 rounded ${p.isPhone ? "px-1" : "px-2"} ${syncOn ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
      <span aria-hidden="true" className={`relative inline-block h-3.5 w-6 rounded-full transition-colors ${syncOn ? "bg-emerald-600" : "bg-zinc-700"}`}>
        <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-zinc-100 transition-all ${syncOn ? "start-3" : "start-0.5"}`} />
      </span>
      <span className={p.isPhone ? "sr-only" : undefined}>{t("mtf.syncZoom")}</span>
    </button>
  );

  const strip = (
    <div data-testid="mtf-strip" role="group" aria-label={t("mtf.strip")} className="flex flex-wrap items-stretch gap-1 border-b border-zinc-800 px-2 py-1.5 text-xs">
      {view.align.steps.map((s, i) => (
        <div key={s.role} data-testid={`mtf-step-${s.role}`} data-mark={s.mark} data-reason={s.reason}
          className="flex min-w-0 flex-1 basis-[10rem] items-start gap-1 rounded border border-zinc-800 bg-zinc-950/40 px-1.5 py-1">
          <span className={`font-bold ${MARK_TONE[s.mark]}`} aria-hidden="true">{MARK[s.mark]}</span>
          <span className="min-w-0">
            <span className="font-semibold text-zinc-200">{tfShort(tfs[i])} {t(`mtf.role.${s.role}`)}</span>
            <span className="sr-only"> {t(`mtf.mark.${s.mark}`)}</span>
            <span className="block text-zinc-400">{reasonText(s, t)}</span>
          </span>
          {i < 3 && <span aria-hidden="true" className="ms-auto self-center text-zinc-600">▸</span>}
        </div>
      ))}
      <div data-testid="mtf-overall" data-overall={view.align.overall} className={`flex items-center rounded border px-2 py-1 font-semibold ${overallTone}`}>
        {t(overallKey)}
      </div>
    </div>
  );

  const paneOf = (pane: MtfPane, i: number) => {
    const lower = i >= 2; // structure and entry sit below the signal timeframe
    const isEntry = pane.role === "entry";
    const v = pane.verdict;
    const hidden = isEntry && view.entry.offSession;
    const sigShown = v && v.level !== null && !pane.stale ? levelName(v.level, t) : "–";
    const scoreShown = v && v.score !== null && !pane.stale ? `${v.score > 0 ? "+" : ""}${v.score}` : "–";
    const formingFrom = hover ? formingFromFor(pane.k, pane.ms, hover.ms, hover.close) : null;
    return (
      <section key={pane.tf} data-testid={`mtf-pane-${pane.tf}`} data-role={pane.role} data-status={pane.status}
        aria-label={`${tfShort(pane.tf)} ${t(`mtf.role.${pane.role}`)}`}
        className={`flex min-w-0 flex-col gap-1 rounded-lg border border-zinc-800 bg-zinc-950/30 p-1.5${p.isPhone ? "" : " min-h-0 overflow-hidden"}`}>
        <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="font-semibold text-zinc-100">{tfShort(pane.tf)} · {t(`mtf.role.${pane.role}`)}</span>
          <span data-testid={`mtf-${pane.tf}-signal`} className="text-zinc-300">{t("mtf.paneSignal", { signal: sigShown, score: scoreShown })}</span>
          <span data-testid={`mtf-${pane.tf}-regime`} data-regime={pane.regime ?? "none"} className="text-zinc-400">
            {t("mtf.paneRegime", { regime: pane.regime && !pane.stale ? t(`rules.rg.${pane.regime}`) : "–" })}
          </span>
          {v?.cold && !v.short && <span data-testid={`mtf-${pane.tf}-cold`} className="rounded border border-amber-500/40 px-1 text-amber-200">{t("mtf.cold")}</span>}
        </header>
        {pane.status === "loading" && <p className="text-xs text-zinc-500" role="status">{t("mtf.loading", { tf: tfShort(pane.tf) })}</p>}
        {pane.status === "wait" && <p className="text-xs text-zinc-500">{t("mtf.waiting", { tf: tfShort(pane.tf) })}</p>}
        {pane.status === "failed" && <p data-testid={`mtf-${pane.tf}-failed`} className="text-xs text-rose-300">{t("mtf.failed", { tf: tfShort(pane.tf) })}</p>}
        {pane.status === "ok" && v?.short && <p data-testid={`mtf-${pane.tf}-short`} className="text-xs text-amber-200">{t("mtf.short", { n: pane.k.length })}</p>}
        {pane.status === "ok" && pane.stale && <p data-testid={`mtf-${pane.tf}-stale`} className="text-xs text-amber-200">{t("mtf.stale")}</p>}
        {pane.sessionFiltered && pane.status === "ok" && <p data-testid={`mtf-${pane.tf}-session`} className="text-xs text-zinc-500">{t("mtf.session")}</p>}
        {pane.role === "structure" && pane.status === "ok" && (
          <p data-testid="mtf-structure-info" data-break={view.structure.brk.dir ?? "none"} data-support={view.structure.nearest.support ?? ""} data-resistance={view.structure.nearest.resistance ?? ""} className="text-xs text-zinc-400">
            {t(view.structure.brk.dir === "up" ? "mtf.brkUp" : view.structure.brk.dir === "down" ? "mtf.brkDown" : "mtf.brkNone")}
            {" · "}
            {t("mtf.nearest", {
              support: view.structure.nearest.support === null ? "–" : p.formatPrice(view.structure.nearest.support),
              resistance: view.structure.nearest.resistance === null ? "–" : p.formatPrice(view.structure.nearest.resistance),
            })}
          </p>
        )}
        {isEntry && !hidden && pane.status === "ok" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-zinc-400">
            <span data-testid="mtf-trig-flip" data-count={view.entry.up.flip.length + view.entry.down.flip.length}>
              <span aria-hidden="true" className="text-emerald-300">▲</span><span aria-hidden="true" className="text-rose-300">▼</span> {t("mtf.trigFlip")}
            </span>
            <span data-testid="mtf-trig-level" data-count={view.entry.up.level.length + view.entry.down.level.length}>
              <span aria-hidden="true" className="text-amber-300">◆</span> {t("mtf.trigLevel")}
            </span>
            <span data-testid="mtf-cost" data-roundtrip={view.entry.cost.roundTripBps} data-range={view.entry.cost.medianRangeBps ?? ""}>
              {view.entry.cost.medianRangeBps === null
                ? t("mtf.costNoRange", { rt: Math.round(view.entry.cost.roundTripBps) })
                : t("mtf.cost", { rt: Math.round(view.entry.cost.roundTripBps), range: Math.round(view.entry.cost.medianRangeBps) })}
            </span>
          </div>
        )}
        {hidden ? (
          <p data-testid="mtf-entry-hidden" className="rounded border border-zinc-800 p-3 text-xs text-zinc-400">{t("mtf.offSession")}</p>
        ) : pane.k.length > 1 ? (
          <div className={p.isPhone ? undefined : "min-h-0 flex-1"}>
          <PriceChart
            klines={pane.k}
            visible={MTF_SHOWN_BARS}
            formatPrice={p.formatPrice}
            convertPrice={p.convertPrice}
            compact
            fill={!p.isPhone}
            testIdPrefix={`mtf-${pane.tf}`}
            hoverTime={hover?.close ?? null}
            onHoverTime={(close) => setHover(close === null ? null : { close, ms: pane.ms })}
            formingFrom={formingFrom}
            formingLabel={t("mtf.forming")}
            levels={lower ? view.structure.paneLevels : undefined}
            nearestLabels={lower ? nearestLabels : undefined}
            band={lower && view.band ? { ...view.band, label: t("mtf.signalKnown", { time: utcStamp(view.band.to) }) } : null}
            markers={isEntry ? view.entry.markers : undefined}
            viewSync={syncOn ? sync : null}
            onViewChange={syncOn ? onLink : undefined}
            onViewReset={syncOn ? onResetAll : undefined}
          />
          </div>
        ) : pane.status === "ok" ? (
          <p className="rounded border border-zinc-800 p-3 text-xs text-zinc-500">{t("mtf.noCandles")}</p>
        ) : null}
      </section>
    );
  };

  return (
    // Desktop: the workspace takes the list's height and the 2 × 2 grid shares what the toolbar, strip and note leave
    // (rows never below 12rem; a shorter window scrolls). Phone: unchanged (one pane at its own height).
    <section aria-label={t("mtf.region")} data-testid="mtf-workspace" data-ladder={ladder} className={p.isPhone ? "flex min-h-0 flex-col" : "flex h-full min-h-0 flex-col"}>
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-2 py-1.5 text-xs text-zinc-300">
        <label className="flex items-center gap-1">
          <span className="text-zinc-500">{t("mtf.asset")}</span>
          <select data-testid="mtf-asset" value={row.pair} onChange={(e) => { const r = rows.find((x) => x.pair === e.target.value); if (r) p.onSelect({ pair: r.pair, src: r.src }); }}
            className="h-7 max-w-[10rem] rounded border border-zinc-700 bg-zinc-900 px-1 text-zinc-100">
            {rows.map((r) => <option key={`${r.src}|${r.pair}`} value={r.pair}>{r.symbol} · {r.pair}</option>)}
          </select>
        </label>
        <span className="text-zinc-500">{p.sourceLabel(row.src)}</span>
        <div role="group" aria-label={t("mtf.ladder")} className="flex gap-0.5">
          {(["A", "B"] as const).map((id) => (
            <button key={id} type="button" data-testid={`mtf-ladder-${id}`} aria-pressed={ladder === id} onClick={() => setLadder(id)}
              className={`rsl-touch h-7 rounded px-2 ${ladder === id ? "bg-zinc-800 font-semibold text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
              {t(id === "A" ? "mtf.ladderA" : "mtf.ladderB")} <span className="font-mono text-[10px] text-zinc-500">{LADDERS[id].map(tfShort).join(" ")}</span>
            </button>
          ))}
        </div>
        {!p.isPhone && syncSwitch}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <button type="button" data-testid="mtf-test-lab" disabled={hand.kind !== "ok"} onClick={() => { if (hand.kind === "ok") p.onTestLab(hand.rules); }}
            className="rsl-touch h-7 rounded border border-emerald-600/60 px-2 text-emerald-200 disabled:opacity-50">{t("read.lab")}</button>
          {hand.kind === "switch" && (
            <span data-testid="mtf-lab-switch" className="flex flex-wrap items-center gap-1 text-zinc-400">
              {t("mtf.switchNote", { tf: tfShort(hand.tf) })}
              <button type="button" data-testid="mtf-switch-scan" onClick={() => p.onSwitchScan(hand.tf)}
                className="rsl-touch h-7 rounded border border-zinc-700 px-2 text-zinc-200">{t("mtf.switchScan", { tf: tfShort(hand.tf) })}</button>
            </span>
          )}
          {hand.kind === "noDir" && <span data-testid="mtf-lab-nodir" className="text-zinc-500">{t("mtf.labNoDir")}</span>}
        </div>
      </div>
      {view.ask && (
        <div role="region" aria-label={t("mtf.rateTitle", { venue: p.sourceLabel(row.src) })} data-testid="mtf-rate-prompt" data-requests={view.ask.requests}
          className="flex flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-100">
          <span className="w-full sm:w-auto sm:flex-1">
            {t("mtf.rateBody", { venue: p.sourceLabel(row.src), tfs: view.ask.tfs.map(tfShort).join(", "), req: view.ask.requests, min: Math.max(1, Math.ceil((view.ask.ms ?? 0) / 60000)) })}
          </span>
          <button type="button" data-testid="mtf-load" onClick={view.approve} className="h-7 rounded border border-amber-400/60 px-2">{t("mtf.load")}</button>
          {ALT_VENUES.filter((v) => v !== row.src).map((v) => (
            <button key={v} type="button" data-testid={`mtf-view-${v}`} onClick={() => p.onViewOn(v, viewOnPair(row.pair, row.src, v))} className="h-7 rounded bg-zinc-800 px-2 text-zinc-100">
              {t("rules.limitView", { venue: p.sourceLabel(v) })}
            </button>
          ))}
        </div>
      )}
      {/* Phone: the strip and the tabs stay pinned while the chart scrolls. */}
      <div className={p.isPhone ? "sticky top-0 z-10 bg-zinc-900" : ""}>
      {strip}
      {p.isPhone && (
        <div className="flex items-center gap-1 border-b border-zinc-800 px-2 py-1">
        <div role="tablist" aria-label={t("mtf.tabs")} className="flex min-w-0 flex-1 gap-0.5">
          {ROLES.map((role, i) => (
            <button key={role} type="button" role="tab" data-testid={`mtf-tab-${role}`} aria-selected={tab === role} onClick={() => setTab(role)}
              className={`rsl-touch h-7 flex-1 rounded px-1 text-xs ${tab === role ? "bg-zinc-800 font-semibold text-zinc-100" : "text-zinc-400"}`}>
              {tfShort(tfs[i])} {t(`mtf.role.${role}`)}
            </button>
          ))}
        </div>
        {syncSwitch}
        </div>
      )}
      </div>
      <div className={p.isPhone ? "p-1.5" : "grid min-h-0 flex-1 grid-cols-2 gap-1.5 p-1.5"} style={p.isPhone ? undefined : { gridTemplateRows: "repeat(2, minmax(12rem, 1fr))" }}>
        {view.panes.map((pane, i) => (!p.isPhone || pane.role === tab ? paneOf(pane, i) : null))}
      </div>
      <p data-testid="mtf-note" className="shrink-0 px-2 pb-2 text-[11px] text-zinc-500">{t("mtf.displayOnly")}</p>
    </section>
  );
}
