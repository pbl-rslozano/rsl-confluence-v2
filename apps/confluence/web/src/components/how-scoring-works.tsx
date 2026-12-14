"use client";
/**
 * how-scoring-works.tsx — v2.10 (WP37, plan rev 2 item 4, audit P-26 / L-3 / L-4): the "How scoring works" page.
 *
 * A plain-language explainer built from the live engine (lib/how-scoring: indicator lists, blocs, weights, engine id,
 * Confluence v2's version — this file types none of them), a worked example on a real closed candle of the current scan
 * (the scan's own scoring path on the candles the scan holds: no request; the forming candle greyed out, not counted),
 * and WP40's strategy replay (shared hook and view from guided-tour.tsx; "replay, not a forward test", its real
 * verdict). Opened from About → Help and from the scoring profile editor. Nothing is saved, paper-traded or alerted, no
 * Strategy Lab trial is registered and no network host is contacted. Never a vote, never an order.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ReplayResults, tourUniverse, useTourReplay, type TourRow } from "@/components/guided-tour";
import { evidenceFloor, pickExampleRow, scanAgreement, scoringModel, workedExample, type ExampleBloc, type ScoringModel, type Vote, type WorkedExample } from "@/lib/how-scoring";
import { onHowScoringRequest, requestScoringMaths } from "@/lib/how-scoring-request";
import { tourSupport } from "@/lib/tour";
import { engineConfigId } from "@/lib/engine-config";
import { INTERVAL_MS, type DataSource } from "@/lib/market-client";
import type { Kline } from "@/lib/indicators";
import type { ScoringProfile } from "@/lib/scoring-profile";
import { APP } from "@/rsl/app-info";

type T = (key: string, vars?: Record<string, unknown>) => string;
type Fmt = (d: Date, o?: Intl.DateTimeFormatOptions) => string;

/** A scan row: its candles (closed only) and the score the scan shows for it. */
export type HowScoringRow = TourRow;

const BLOC_KEY: Record<string, string> = { trend: "detail.blocTrend", meanReversion: "detail.blocMeanReversion", breakout: "detail.blocBreakout", flow: "detail.blocFlow" };
const VOTE_KEY: Record<Vote, string> = { bull: "hsw.v.bull", bear: "hsw.v.bear", neutral: "hsw.v.neutral", invalid: "hsw.v.invalid", off: "hsw.v.off" };
const VOTE_TONE: Record<Vote, string> = { bull: "text-emerald-300", bear: "text-rose-300", neutral: "text-zinc-300", invalid: "text-zinc-500", off: "text-zinc-500" };
// Signs as the list shows scores ("+76", "-76").
// Review m-9: the sign of the value as shown (a tiny negative rounds to "0.0", not "-0.0").
const signed = (x: number, d: number) => { const r = Number(x.toFixed(d)); return `${r > 0 ? "+" : r < 0 ? "-" : ""}${Math.abs(r).toFixed(d)}`; };
const scoreText = (s: number) => `${s > 0 ? "+" : ""}${s}`;
function fmtPx(p: number): string {
  if (!Number.isFinite(p)) return "—";
  return p >= 1000 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toPrecision(4);
}

export function HowScoringWorks(props: {
  rows: readonly HowScoringRow[];
  source: DataSource;
  sourceLabel: string;
  tf: string;
  profile: ScoringProfile | null;
  /** True while a scan is running (the "Run the scan" offer waits for it). */
  scanning: boolean;
  onRunScan: () => void;
  t: T;
  formatDate: Fmt;
}) {
  const [open, setOpen] = useState(false);
  const [returnTo, setReturnTo] = useState<HTMLElement | null>(null);
  useEffect(() => onHowScoringRequest((el) => { setReturnTo(el); setOpen(true); }), []);
  if (!open) return null;
  return <HowScoringDialog {...props} returnTo={returnTo} onClose={() => setOpen(false)} />;
}

function HowScoringDialog({ rows, source, sourceLabel, tf, profile, scanning, onRunScan, t, formatDate, returnTo, onClose }: Parameters<typeof HowScoringWorks>[0] & { returnTo: HTMLElement | null; onClose: () => void }) {
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [focusBack] = useState<HTMLElement | null>(() => returnTo ?? (typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null));
  const model = useMemo(() => scoringModel(), []);
  const profileId = useMemo(() => (profile ? engineConfigId(profile) : null), [profile]);
  const [selected, setSelected] = useState<string | null>(null);
  const row = useMemo(() => pickExampleRow(rows, selected), [rows, selected]);
  const ms = INTERVAL_MS[tf] ?? 0;
  // Review m-5: "now" moves on when the forming candle closes, so it is never shown as forming after its close.
  const [now, setNow] = useState(() => Date.now());
  const example = useMemo(() => (row && ms > 0 ? workedExample(row.klines, { intervalMs: ms, assetClass: row.assetClass, profile, now }) : null), [row, ms, profile, now]);
  const formingClose = example?.forming?.close ?? null;
  useEffect(() => {
    if (formingClose === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(formingClose - Date.now() + 1000, 1000), 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [formingClose]);
  // Review m-1: the evidence floor for the voters in use (a scoring profile's, or all of them).
  const floor = useMemo(() => evidenceFloor(profile), [profile]);
  const [replayOn, setReplayOn] = useState(false);
  const universe = useMemo(() => tourUniverse(rows), [rows]);
  const replay = useTourReplay({ enabled: replayOn, rows: universe, source, tf, profile });
  const ranked = useMemo(() => [...rows].sort((a, b) => a.rank - b.rank), [rows]);
  const replaySupported = useMemo(() => tourSupport(tf).lab === "ok", [tf]);

  const h3 = "text-base font-semibold";
  const sec = "grid gap-2 border-t border-zinc-800 pt-4";
  const weightText = (w: string) => t(w === "gated" ? "hsw.weight.gated" : w === "equal" ? "hsw.weight.equal" : "hsw.weight.other");

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="hsw" showCloseButton={false}
        onOpenAutoFocus={(e) => { e.preventDefault(); titleRef.current?.focus(); }}
        onCloseAutoFocus={(e) => { if (focusBack?.isConnected) { e.preventDefault(); focusBack.focus(); } }}
        className="max-h-[92dvh] w-[min(100vw-1.5rem,46rem)] max-w-[min(100vw-1.5rem,46rem)] overflow-y-auto overflow-x-hidden border-zinc-800 bg-zinc-900 text-sm text-zinc-100">
        <div className="flex items-start justify-between gap-2">
          <DialogTitle asChild>
            <h2 ref={titleRef} tabIndex={-1} data-testid="hsw-title" className="text-lg font-semibold outline-none">{t("hsw.title")}</h2>
          </DialogTitle>
          <button type="button" data-testid="hsw-close" onClick={onClose} aria-label={t("hsw.close")} title={t("hsw.close")}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800">×</button>
        </div>
        <DialogDescription className="text-zinc-300" data-section="intro">{t("hsw.intro")}</DialogDescription>

        <section className={sec} data-testid="hsw-section" data-section="closed" aria-labelledby="hsw-h-closed">
          <h3 id="hsw-h-closed" className={h3}>{t("hsw.closed.title")}</h3>
          <p className="text-zinc-300">{t("hsw.closed.body", { n: model.engineBars, min: model.minEngineBars })}</p>
        </section>

        <section className={sec} data-testid="hsw-section" data-section="indicators" aria-labelledby="hsw-h-ind">
          <h3 id="hsw-h-ind" className={h3}>{t("hsw.ind.title", { n: model.voting.length, count: model.blocs.length })}</h3>
          <p className="text-zinc-300">{t("hsw.ind.body")}</p>
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="hsw-blocs">
            {model.blocs.map((b) => (
              <li key={b.bloc} data-testid="hsw-bloc" data-bloc={b.bloc} data-size={b.members.length} data-weight={b.weight} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                <p className="font-semibold">{t(BLOC_KEY[b.bloc] ?? b.bloc)} · {b.members.length} · <span className="whitespace-nowrap font-normal text-zinc-300">{weightText(b.weight)}</span></p>
                <ul className="mt-1 flex flex-wrap gap-1 text-xs">
                  {model.voting.filter((v) => v.bloc === b.bloc).map((v) => (
                    <li key={v.id} data-testid="hsw-voter" data-id={v.id} className="rounded border border-zinc-700 px-1.5 py-0.5"><bdi>{v.name}</bdi></li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <p className="text-zinc-300" data-testid="hsw-gate">{t("hsw.gate", { period: model.gate.period, low: model.gate.low.toFixed(2), high: model.gate.high.toFixed(2) })}</p>
          <p className="text-zinc-300" data-testid="hsw-score-rule">{t("hsw.score", { neutral: model.bands.neutral, strong: model.bands.strong, name: model.atrName, pct: model.bands.lowVolPct, min: floor.min, n: floor.n })}</p>
        </section>

        <section className={sec} data-testid="hsw-section" data-section="informational" aria-labelledby="hsw-h-info">
          <h3 id="hsw-h-info" className={h3}>{t("hsw.info.title", { n: model.informational.length })}</h3>
          <ul className="flex flex-wrap gap-1 text-xs">
            {model.informational.map((x) => <li key={x.name} data-testid="hsw-info-ind" className="rounded border border-zinc-700 px-1.5 py-0.5 text-zinc-300"><bdi>{x.name}</bdi></li>)}
          </ul>
          <p className="text-zinc-300">{t("hsw.info.body", { name: model.atrName })}</p>
        </section>

        <section className={sec} data-testid="hsw-section" data-section="engine" aria-labelledby="hsw-h-engine">
          <h3 id="hsw-h-engine" className={h3}>{t("hsw.id.title")}</h3>
          <p className="text-zinc-300">{t("hsw.id.body", { version: model.engineVersion })} <code dir="ltr" data-testid="hsw-engine-id" className="rounded bg-zinc-800 px-1">{model.engineId}</code></p>
          {profileId && <p className="text-zinc-400" data-testid="hsw-profile-id">{t("hsw.id.profile")} <code dir="ltr" className="rounded bg-zinc-800 px-1">{profileId}</code></p>}
          <p className="text-zinc-300" data-testid="hsw-v2">{t("hsw.v2", { version: model.v2.version, id: model.v2.configId })}</p>
          {/* v2.10 (WP38): the formulas, indicator by indicator. */}
          <div><button type="button" data-testid="hsw-open-maths" onClick={() => { onClose(); window.setTimeout(requestScoringMaths, 0); }}
            className="h-9 rounded border border-zinc-700 px-3 text-sm">{t("sm.open")}</button></div>
        </section>

        <section className={sec} data-testid="hsw-section" data-section="example" aria-labelledby="hsw-h-ex">
          <h3 id="hsw-h-ex" className={h3}>{t("hsw.ex.title")}</h3>
          {!row || !example ? (
            <div className="grid gap-2" data-testid="hsw-ex-none">
              <p className="text-amber-200">{t("hsw.ex.none", { source: sourceLabel })}</p>
              <div><button type="button" data-testid="hsw-ex-run" disabled={scanning} onClick={onRunScan}
                className="h-11 rounded-md border border-zinc-700 px-4 text-sm disabled:opacity-60">{scanning ? t("hsw.ex.scanning") : t("hsw.ex.run")}</button></div>
            </div>
          ) : (
            <Example row={row} example={example} model={model} ranked={ranked} onSelect={setSelected} tf={tf} t={t} formatDate={formatDate} />
          )}
        </section>

        <section className={sec} data-testid="hsw-section" data-section="replay" aria-labelledby="hsw-h-replay">
          <h3 id="hsw-h-replay" className={h3}>{t("hsw.replay.title")}</h3>
          <p className="text-zinc-300">{t("hsw.replay.body")}</p>
          {!replayOn ? (
            <div><button type="button" data-testid="hsw-replay-run" onClick={() => setReplayOn(true)}
              className="h-11 rounded-md border border-zinc-700 px-4 text-sm">{t("hsw.replay.run")}</button></div>
          ) : (
            <div className="grid gap-2" data-testid="hsw-replay">
              <ReplayResults heading="h4" replay={replay} n={universe.length} supported={replaySupported} hasRows={rows.length > 0} tf={tf} sourceLabel={sourceLabel} t={t} formatDate={formatDate} />
            </div>
          )}
        </section>

        <section className={sec} data-testid="hsw-section" data-section="never" aria-labelledby="hsw-h-never">
          <h3 id="hsw-h-never" className={h3}>{t("hsw.never.title")}</h3>
          <p className="text-zinc-300" data-testid="hsw-never">{t("hsw.never.body")}</p>
        </section>

        <p dir="ltr" className="border-t border-zinc-800 pt-3 text-xs text-zinc-500" data-testid="hsw-credit">{APP.credit}</p>
      </DialogContent>
    </Dialog>
  );
}

function Example({ row, example: ex, model, ranked, onSelect, tf, t, formatDate }: { row: HowScoringRow; example: WorkedExample; model: ScoringModel; ranked: readonly HowScoringRow[]; onSelect: (pair: string) => void; tf: string; t: T; formatDate: Fmt }) {
  const when = (ms: number) => formatDate(new Date(ms), { dateStyle: "medium", timeStyle: "short" });
  const scan = row.confluence;
  // Review I-3: no score on both sides is agreement (with the engine's reason); only a real difference is a mismatch.
  const agree = scanAgreement(ex, scan);
  const same = agree !== "mismatch";
  const reason = ex.reason;
  const label = ex.master === "BULLISH" ? `${t("sig.buy")} · ${t(ex.strength === "STRONG" ? "sig.strong" : "sig.moderate")}`
    : ex.master === "BEARISH" ? `${t("sig.sell")} · ${t(ex.strength === "STRONG" ? "sig.strong" : "sig.moderate")}` : t("sig.neutral");
  const sum = ex.blocs.reduce((s, b) => s + b.contribution, 0);
  return (
    <div className="grid gap-3" data-testid="hsw-example" data-pair={row.pair}>
      <label className="flex flex-wrap items-center gap-2">
        <span className="text-zinc-400">{t("hsw.ex.pair")}</span>
        <select data-testid="hsw-ex-pair" value={row.pair} onChange={(e) => onSelect(e.target.value)} className="h-9 rounded border border-zinc-700 bg-zinc-900 px-2 font-mono text-xs">
          {ranked.map((r) => <option key={r.pair} value={r.pair}>{r.pair}</option>)}
        </select>
      </label>
      <Candles recent={ex.recent} forming={ex.forming} label={t(ex.forming ? "hsw.ex.chart" : "hsw.ex.chartClosed", { pair: row.pair, tf })} />
      <p data-testid="hsw-ex-candle" className="text-zinc-300">{t("hsw.ex.candle", { pair: row.pair, tf, time: when(ex.last.time), o: fmtPx(ex.last.open), h: fmtPx(ex.last.high), l: fmtPx(ex.last.low), c: fmtPx(ex.last.close), n: ex.windowBars })}</p>
      {ex.stale && <p data-testid="hsw-stale" className="text-amber-200">{t("hsw.ex.stale", { time: when(ex.last.time) })}</p>}
      {ex.forming && (
        <p data-testid="hsw-forming" data-counted="false" className="rounded border border-dashed border-zinc-600 bg-zinc-800/40 p-2 text-zinc-400">
          {t("hsw.ex.forming", { from: when(ex.forming.open), to: when(ex.forming.close) })}
        </p>
      )}
      {!ex.usable ? (
        <div className="grid gap-1" data-testid="hsw-ex-noscore" data-reason={reason?.code ?? ""}>
          <p className="text-amber-200">{t("hsw.ex.noScore", { pair: row.pair })}</p>
          {reason && <p data-testid="hsw-ex-reason" className="text-zinc-300">{reason.code === "history" ? t("hsw.ex.reason.history", { pair: row.pair, have: reason.have, min: reason.min })
            : reason.code === "floor" ? t("hsw.ex.reason.floor", { valid: reason.valid, n: reason.n, min: reason.min })
            : t(reason.code === "split" ? "hsw.ex.reason.split" : "hsw.ex.reason.noWeight")}</p>}
        </div>
      ) : (
        <>
          <h4 className="font-semibold">{t("hsw.ex.votes", { n: ex.votes.length })}</h4>
          <ul className="grid gap-2">
            {ex.blocs.map((b) => <BlocLine key={b.bloc} b={b} t={t} />)}
          </ul>
          <p data-testid="hsw-ex-g" className="text-zinc-300">{t("hsw.ex.g", { er: ex.er === null ? "—" : ex.er.toFixed(2), g: ex.g.toFixed(2), w: (1 - ex.g).toFixed(2) })}</p>
          <p data-testid="hsw-ex-score" data-score={ex.score} className="rounded-lg border border-zinc-700 bg-zinc-950/60 p-2 font-medium">
            {t("hsw.ex.total", { sum: signed(sum, 1), score: scoreText(ex.score), label })}
          </p>
          {/* Review I-2: compressed volatility caps the label (not for FX); the score is unchanged. */}
          {ex.lowVolCap && <p data-testid="hsw-ex-lowvol" data-capped={ex.capped ? "1" : "0"} className="text-amber-200">{t("hsw.ex.lowVol", { name: model.atrName, pct: model.bands.lowVolPct })}</p>}
        </>
      )}
      <p data-testid="hsw-ex-scan" data-match={same ? "1" : "0"} data-agree={agree} className={same ? "text-emerald-300" : "text-amber-200"}>
        {agree === "same" ? t("hsw.ex.same", { pair: row.pair, score: scoreText(scan.score) })
          : agree === "sameNoScore" ? t("hsw.ex.sameNoScore", { pair: row.pair })
          : t("hsw.ex.differs", { pair: row.pair, scan: scan.suppressed ? t("sig.noData") : scoreText(scan.score), score: ex.usable ? scoreText(ex.score) : t("sig.noData") })}
      </p>
    </div>
  );
}

function BlocLine({ b, t }: { b: ExampleBloc; t: T }) {
  return (
    <li data-testid="hsw-ex-bloc" data-bloc={b.bloc} data-contribution={b.contribution.toFixed(6)} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-2">
      <p className="font-semibold">{t(BLOC_KEY[b.bloc] ?? b.bloc)}</p>
      <ul className="mt-1 flex flex-wrap gap-1 text-xs">
        {b.votes.map((v) => (
          <li key={v.id} className="rounded border border-zinc-700 px-1.5 py-0.5"><bdi>{v.name}</bdi>: <span className={VOTE_TONE[v.vote]}>{t(VOTE_KEY[v.vote])}</span></li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-zinc-300">
        {t("hsw.ex.bloc", { bull: b.bull, bear: b.bear, valid: b.valid, score: signed(b.score, 2), weight: b.weight.toFixed(2), points: signed(b.contribution, 1) })}
      </p>
    </li>
  );
}

/** The last closed candles, and the forming one greyed out (dashed, its prices only when the series had them). */
function Candles({ recent, forming, label }: { recent: readonly Kline[]; forming: WorkedExample["forming"]; label: string }) {
  const bars = forming?.bar ? [...recent, forming.bar] : recent;
  const hi = Math.max(...bars.map((b) => b.high));
  const lo = Math.min(...bars.map((b) => b.low));
  const W = 14, H = 90, pad = 4;
  const y = (p: number) => (hi === lo ? H / 2 : pad + ((hi - p) / (hi - lo)) * (H - 2 * pad));
  const slots = recent.length + (forming ? 1 : 0);
  const candle = (b: Kline, i: number, grey: boolean) => {
    const up = b.close >= b.open;
    const color = grey ? "#71717a" : up ? "#34d399" : "#fb7185";
    const top = y(Math.max(b.open, b.close)), bot = y(Math.min(b.open, b.close));
    return (
      <g key={i} opacity={grey ? 0.55 : 1}>
        <line x1={i * W + W / 2} x2={i * W + W / 2} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeDasharray={grey ? "2 2" : undefined} />
        <rect x={i * W + 3} width={W - 6} y={top} height={Math.max(1, bot - top)} fill={grey ? "none" : color} stroke={color} strokeDasharray={grey ? "2 2" : undefined} />
      </g>
    );
  };
  return (
    <svg direction="ltr" role="img" aria-label={label} viewBox={`0 0 ${slots * W} ${H}`} className="h-24 w-full max-w-md" preserveAspectRatio="xMinYMid meet" data-testid="hsw-candles">
      {recent.map((b, i) => candle(b, i, false))}
      {forming && (forming.bar ? <g data-testid="hsw-forming-candle">{candle(forming.bar, recent.length, true)}</g>
        : <rect data-testid="hsw-forming-candle" x={recent.length * W + 2} y={pad} width={W - 4} height={H - 2 * pad} fill="none" stroke="#71717a" strokeDasharray="3 3" opacity={0.55} />)}
    </svg>
  );
}
