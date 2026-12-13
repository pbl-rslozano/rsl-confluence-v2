"use client";
/**
 * use-mtf-view.ts — v2.10 (WP41): loading and scoring for the Multi-timeframe workspace (one asset, four timeframes).
 *
 * Loading: every series goes through `loadSeries` with the scan's SeriesCache (a fresh cached series costs no
 * request; stored history is used before any fetch). The pane whose timeframe is the scan's uses the scan row's own
 * candles and result while that row is current; v2.10 (WP42 M5): when it is stale, that pane loads and scores its own
 * series like the others. Nothing loads while the workspace is closed (the hook lives in the workspace component). On a
 * rate-tight venue (`venuePaceMs`) series that are not fresh in the cache wait for the owner's "Load"; v2.10 (WP42 M6):
 * until then the loader runs with `noFetch` on the clock the decision used, so it can never send a request. A ladder switch
 * loads only the timeframe that is new; the shared panes are kept. Loads are aborted on unmount or asset change.
 * Scoring: each pane's newest closed candle is scored by the scan engine (`runScanJobs`: scan worker, main-thread
 * fallback), exactly as a scan row on that timeframe. Display only: nothing here is recorded, voted or ordered.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ConfluenceResult, Kline } from "./indicators";
import { signalLevel } from "./conditions";
import { engineConfigId } from "./engine-config";
import { ENGINE_BARS } from "./engine-window";
import type { AssetClass } from "./ledger-metrics";
import type { DataSource } from "./market-client";
import { loadSeries, seriesKey, type SeriesCache } from "./progressive-load";
import { newBarDue } from "./progressive-scan";
import { fetchEstimate, regimeOf, venuePaceMs, type Regime } from "./rule-scan";
import { packKlines } from "./scan-jobs";
import { sessionBars } from "./scan-pipeline";
import { runScanJobs } from "./scan-runner";
import type { ScoringProfile } from "./scoring-profile";
import { confirmedSwings, type Swing } from "./swings";
import { tfMs } from "./conditions-tf";
import {
  alignment, costNote, entryTriggers, lastBreak, LADDERS, MIN_SCORE_BARS, nearestLevels, paneSource, projectSwings, ROLES, scanRowCurrent, signalBand, withNearest,
  type Alignment, type BreakDir, type EntryTriggers, type LadderId, type PaneLevel, type PaneState, type ProjectedLevel, type Role,
} from "./mtf-view";
import { underlyingOpenAt } from "./asset-classes";

export interface MtfAssetInput { pair: string; src: DataSource; assetClass: AssetClass }
/** The scan's own row for this asset (its timeframe, candles and result), if the scan holds one. */
export interface MtfScanRow { tf: string; klines: Kline[]; confluence: ConfluenceResult }
export type PaneStatus = "wait" | "loading" | "ok" | "failed";
export interface PaneVerdict { level: number | null; score: number | null; cold: boolean; short: boolean }

export interface MtfPane {
  role: Role;
  tf: string;
  ms: number;
  status: PaneStatus;
  /** Candles the pane draws and reads: session candles for stocks (intraday/daily), else the loaded series. */
  k: Kline[];
  sessionFiltered: boolean;
  verdict: PaneVerdict | null;
  regime: Regime | null;
  /** The newest closed candle is missing (its values show as –). */
  stale: boolean;
}

export interface MtfView {
  panes: MtfPane[]; // bias → entry
  align: Alignment;
  structure: {
    swings: Swing[]; levels: ProjectedLevel[]; brk: { dir: BreakDir; index: number | null }; nearest: { support: number | null; resistance: number | null };
    /** The levels as the structure and entry panes draw them (one array for both), nearest support / resistance flagged. */
    paneLevels: PaneLevel[];
  };
  entry: { up: EntryTriggers; down: EntryTriggers; markers: { time: number; kind: "flip" | "level"; dir: "up" | "down" }[]; cost: { roundTripBps: number; medianRangeBps: number | null }; offSession: boolean };
  /** The signal pane's newest closed candle (marked on the lower panes). */
  band: { from: number; to: number } | null;
  /** Rate-tight venue: series that wait for "Load", with the estimate. */
  ask: { tfs: string[]; requests: number; ms: number | null } | null;
  approve: () => void;
}

type Entry = { k: Kline[] | null; status: PaneStatus };
const NO_TRIGGERS: EntryTriggers = { flip: [], level: [] };
const DAY = 86_400_000;

export function useMtfView({ asset, ladder, cache, scanRow, profile }: {
  asset: MtfAssetInput | null;
  ladder: LadderId;
  cache: SeriesCache;
  scanRow: MtfScanRow | null;
  profile: ScoringProfile | null;
}): MtfView {
  // Session stores (stable objects, like use-rule-scan's memos): loaded series per `src|tf|pair` and verdicts per series state.
  const [store] = useState(() => new Map<string, Entry>());
  const [verdicts] = useState(() => new Map<string, PaneVerdict>());
  const [inflight] = useState(() => new Set<string>());
  // Session candles per loaded series (a stable array per series, so the memos below recompute only on a new series).
  const [sessionMemo] = useState(() => new WeakMap<Kline[], Kline[]>());
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const bump = useCallback(() => setTick((x) => x + 1), []);

  const src = asset?.src ?? null, pair = asset?.pair ?? null, cls = asset?.assetClass ?? "crypto";
  const tfs = LADDERS[ladder];
  const id = (tf: string) => `${src}|${tf}|${pair}`;
  const tight = src !== null && venuePaceMs(src) !== null;
  const askKey = `${src}|${pair}|${ladder}`;
  const approved = approvedKey === askKey;
  const cfg = engineConfigId(profile);
  const scanStamp = scanRow ? `${scanRow.tf}|${scanRow.klines.at(-1)?.time ?? 0}|${scanRow.klines.length}` : "";

  /** Series that are current without any request: the scan row's own, a fresh loaded one, or a fresh cached one. */
  const freshWithoutRequest = (tf: string, at: number): boolean => {
    const ms = tfMs(tf) ?? 0;
    if (scanRowCurrent(scanRow, tf, at)) return true;
    const e = store.get(id(tf));
    if (e?.status === "ok" && e.k?.length && !newBarDue(e.k.at(-1)!.time, ms, at)) return true;
    const c = src && pair ? cache.get(seriesKey(src, tf, pair)) : undefined;
    return !!c?.length && !newBarDue(c.at(-1)!.time, ms, at);
  };
  const needsRequest = (tf: string, at: number) => !freshWithoutRequest(tf, at);
  // M5: re-run the loader when the scan row goes stale while the workspace is open (the minute clock below).
  const scanCurrent = scanRow ? scanRowCurrent(scanRow, scanRow.tf, now) : false;

  // Loading. Re-runs on asset, ladder, approval and each new scan of the asset (which may refresh stale panes).
  useEffect(() => {
    if (!src || !pair) return;
    const ac = new AbortController();
    const at = Date.now();
    // The scan row's own timeframe is read straight from the row while it is current (see `loaded`); the others — and a
    // stale scan row's timeframe (M5) — are loaded unless fresh.
    const todo = tfs.filter((tf) => {
      if (scanRowCurrent(scanRow, tf, at)) return false;
      const e = store.get(id(tf));
      return !(e?.status === "ok" && e.k?.length && !newBarDue(e.k.at(-1)!.time, tfMs(tf) ?? 0, at));
    });
    // A rate-tight venue loads only what costs no request until the owner says "Load" (the rest stays "wait"). M6: the
    // loader is told so (noFetch) and judges freshness on the same clock (`at`), so a candle boundary in between cannot
    // turn a "fresh" series into a request before "Load".
    const offline = tight && !approved;
    const run = offline ? todo.filter((tf) => !needsRequest(tf, at)) : todo;
    // Review m-6: the prompt reads the same clock as this decision (`now` catches up to `at` at once), so a candle that
    // closes between them cannot leave a pane waiting without the Load prompt for up to a minute.
    const clock = offline ? window.setTimeout(() => setNow((n) => Math.max(n, at)), 0) : 0;
    if (!run.length) return () => { ac.abort(); window.clearTimeout(clock); };
    void (async () => {
      for (const tf of run) {
        if (ac.signal.aborted) return;
        const prev = store.get(id(tf));
        store.set(id(tf), { k: prev?.k ?? null, status: prev?.k ? "ok" : "loading" });
        bump();
        try {
          const k = await loadSeries(src, tf, pair, cache, ac.signal, offline ? { noFetch: true, now: at } : {});
          if (ac.signal.aborted) return;
          store.set(id(tf), k?.length ? { k, status: "ok" } : { k: prev?.k ?? null, status: prev?.k ? "ok" : offline ? "wait" : "failed" });
        } catch {
          if (ac.signal.aborted) return;
          store.set(id(tf), { k: prev?.k ?? null, status: prev?.k ? "ok" : "failed" });
        }
        setNow(Date.now());
        bump();
      }
    })();
    return () => {
      ac.abort();
      window.clearTimeout(clock);
      // An aborted load leaves no "loading" mark behind; the next run picks it up again.
      for (const tf of tfs) { const e = store.get(id(tf)); if (e?.status === "loading") store.set(id(tf), { k: null, status: "wait" }); }
    };
  }, [src, pair, ladder, approved, scanStamp, scanCurrent, cache, store]);

  // Stale marks follow the clock while the workspace is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Per-pane series (session candles for stocks), regime and staleness. Recomputed when a series changes.
  const loaded = useMemo(() => {
    void tick;
    return tfs.map((tf, i) => {
      const ms = tfMs(tf) ?? 0;
      // M5: the scan row while it is current; when stale, the pane's own loaded series (the stale row only until then).
      const e: Entry = paneSource(scanRow, store.get(id(tf)), tf, now);
      const raw = e.k ?? [];
      const sessionFiltered = cls === "stock" && ms <= DAY;
      let k = raw;
      if (sessionFiltered) {
        k = sessionMemo.get(raw) ?? sessionBars(raw, cls, ms);
        sessionMemo.set(raw, k);
      }
      return { role: ROLES[i], tf, ms, status: e.status, raw, k, sessionFiltered };
    });
  }, [tick, src, pair, ladder, cls, store, sessionMemo, scanRow, scanCurrent, now]);
  const [regimeMemo] = useState(() => new WeakMap<Kline[], Regime | null>());
  const regimes = useMemo(() => loaded.map((p) => {
    if (!p.k.length) return null;
    if (!regimeMemo.has(p.k)) regimeMemo.set(p.k, regimeOf(p.k, p.tf));
    return regimeMemo.get(p.k)!;
  }), [loaded, regimeMemo]);

  // Scoring in the scan worker (main-thread fallback); the scan row's result is reused for the scan's timeframe.
  const vKey = (p: (typeof loaded)[number]) => `${cfg}|${src}|${p.tf}|${pair}|${p.raw.at(-1)?.time ?? 0}|${p.raw.length}`;
  useEffect(() => {
    if (!src || !pair) return;
    const jobs = loaded.filter((p) => p.status === "ok" && p.raw.length >= MIN_SCORE_BARS && !verdicts.has(vKey(p)) && !inflight.has(vKey(p))
      && !(scanRow && scanRow.tf === p.tf && scanRow.klines === p.raw));
    if (!jobs.length) return;
    const keys = jobs.map(vKey);
    keys.forEach((k) => inflight.add(k));
    void runScanJobs(jobs.map((p) => ({
      key: seriesKey(src, p.tf, pair), packed: packKlines(p.raw), intervalMs: p.ms, volumeAvailable: true, assetClass: cls, profile, displayOnly: true,
    }))).then((res) => {
      jobs.forEach((p, i) => {
        const s = res[i]?.score;
        if (!s) return;
        verdicts.set(keys[i], s.usable
          ? { level: signalLevel(s.confluence), score: s.confluence.score, cold: s.warmBars < ENGINE_BARS, short: false }
          : { level: null, score: null, cold: s.warmBars < ENGINE_BARS, short: false });
      });
      if (verdicts.size > 400) verdicts.delete(verdicts.keys().next().value as string);
      bump(); // also after a newer run started: it skipped these in-flight series
    }, () => undefined).finally(() => keys.forEach((k) => inflight.delete(k)));
  }, [loaded, cfg, profile, verdicts, inflight]);

  const panes: MtfPane[] = loaded.map((p, i) => {
    let verdict: PaneVerdict | null = null;
    if (p.status === "ok") {
      if (p.raw.length < MIN_SCORE_BARS) verdict = { level: null, score: null, cold: false, short: true };
      else if (scanRow && scanRow.tf === p.tf && scanRow.klines === p.raw) {
        const c = scanRow.confluence;
        verdict = c.suppressed ? { level: null, score: null, cold: p.raw.length < ENGINE_BARS, short: false }
          : { level: signalLevel(c), score: c.score, cold: p.raw.length < ENGINE_BARS, short: false };
      } else verdict = verdicts.get(vKey(p)) ?? null;
    }
    const last = p.raw.at(-1);
    return { role: p.role, tf: p.tf, ms: p.ms, status: p.status, k: p.k, sessionFiltered: p.sessionFiltered, verdict, regime: regimes[i], stale: !last || newBarDue(last.time, p.ms, now) };
  });

  // Structure, entry triggers, levels and costs — computed once per series state.
  const [, , st, en] = loaded;
  const structure = useMemo(() => {
    if (st.k.length < 2) return { swings: [] as Swing[], levels: [] as ProjectedLevel[], brk: { dir: null as BreakDir, index: null as number | null } };
    const swings = confirmedSwings(st.k, "medium", st.ms).swings;
    return { swings, levels: projectSwings(swings, st.k, st.ms), brk: lastBreak(st.k, swings) };
  }, [st.k, st.ms]);
  const triggers = useMemo(() => {
    if (en.k.length < 2 || st.k.length < 2) return { up: NO_TRIGGERS, down: NO_TRIGGERS };
    return { up: entryTriggers(en.k, en.tf, st.k, st.tf, "up"), down: entryTriggers(en.k, en.tf, st.k, st.tf, "down") };
  }, [en.k, en.tf, st.k, st.tf]);
  const markers = useMemo(() => [
    ...(["up", "down"] as const).flatMap((dir) => triggers[dir].flip.map((i) => ({ time: en.k[i].time, kind: "flip" as const, dir }))),
    ...(["up", "down"] as const).flatMap((dir) => triggers[dir].level.map((i) => ({ time: en.k[i].time, kind: "level" as const, dir }))),
  ], [triggers, en.k]);
  const enLast = en.k.at(-1);
  const nearAt = enLast ? enLast.time + en.ms : null, nearClose = enLast?.close ?? null;
  const nearest = useMemo(() => (nearAt !== null && nearClose !== null ? nearestLevels(structure.levels, nearClose, nearAt) : { support: null, resistance: null }),
    [structure.levels, nearClose, nearAt]);
  const paneLevels = useMemo(() => withNearest(structure.levels, nearest, nearAt ?? 0), [structure.levels, nearest, nearAt]);
  const cost = useMemo(() => costNote(src ?? "", cls, pair ?? "", en.k), [src, cls, pair, en.k]);
  const offSession = cls === "stock" && !underlyingOpenAt("stock", now);

  const state = (p: MtfPane): PaneState => ({
    level: p.verdict?.level ?? null, regime: p.regime, short: p.verdict?.short ?? false, cold: p.verdict?.cold ?? false,
    // Not loaded (or not scored yet) counts as unavailable: the strip shows – , never an older value.
    stale: p.status !== "ok" || p.stale || (p.verdict === null && p.k.length >= MIN_SCORE_BARS),
  });
  const raw = alignment({
    bias: state(panes[0]),
    signal: state(panes[1]),
    structure: { state: state(panes[2]), brk: structure.brk.dir },
    entry: { state: { ...state(panes[3]), stale: state(panes[3]).stale || offSession }, up: triggers.up, down: triggers.down, n: en.k.length },
  });
  // Plain reasons for the "–" marks the pure function cannot know about: not loaded, loading, entry off-session.
  const align: Alignment = {
    ...raw,
    steps: raw.steps.map((s, i) => {
      if (s.mark !== "na" || s.reason === "mtf.r.waitSignal") return s;
      const p = panes[i];
      if (p.status === "loading" || p.status === "wait") return { ...s, reason: "mtf.r.loading" };
      if (p.status === "failed") return { ...s, reason: "mtf.r.notLoaded" };
      if (i === 3 && offSession) return { ...s, reason: "mtf.r.offSession" };
      if (p.verdict === null && s.reason === "mtf.r.stale" && !p.stale) return { ...s, reason: "mtf.r.loading" };
      return s;
    }),
  };

  const waiting = tight && !approved ? tfs.filter((tf) => store.get(id(tf))?.status !== "loading" && needsRequest(tf, now)) : [];
  const ask = waiting.length && src ? (() => { const e = fetchEstimate(src, waiting.length); return { tfs: [...waiting], requests: e.requests, ms: e.ms }; })() : null;
  const approve = useCallback(() => setApprovedKey(askKey), [askKey]);

  const signalPane = panes[1];
  return {
    panes,
    align,
    structure: { ...structure, nearest, paneLevels },
    entry: { up: triggers.up, down: triggers.down, markers, cost, offSession },
    band: signalPane.status === "ok" ? signalBand(signalPane.k, signalPane.ms) : null,
    ask,
    approve,
  };
}
