"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Kline } from "@/lib/indicators";
import { ema, macdHistogram, sma, rollingStdDev } from "@/lib/indicators";
import {
  type ChartView, type ViewLink, clampHover, clampView, initialView, linkedView, panView, pinchZoomFactor, viewLinkOf, viewMoved, wheelZoomFactor, zoomView,
} from "@/lib/chart-view";
import { shellFullscreen } from "@/lib/shell-fullscreen";
import { formatAxisTicks } from "@/lib/money";
import { useRsl } from "@/rsl/RslContext";
import { clearChartOptIn, useChartOptIn } from "@/lib/chart-optin";
import { OPTIN_IDS } from "@/lib/chart-optin-store";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { computeStudies, darvasLayer, overLayers, studyNotes, studyRange, type StudyGeometry } from "./chart-studies";
import {
  type ChartProjection, type PlayAction, type PlayState, SC_PLAY_MS,
  bandsAtSlots, bucketBars, bucketForward, heikinAshi, initialTab, playLabel, playReducer, plotFrac, plotSpan, priceY, projectionSlots, spanRect,
} from "@/lib/chart-geometry";
import type { Scenario } from "@/lib/scenarios";
import { disagreement, ribbonStyle } from "@/lib/fund-trend";
import { bandSpan, bucketOf, closeTimeAt, detectInterval, formingSpan, indexContaining, indexOfOpen, firstIndexAtOrAfter } from "@/lib/chart-links";

/**
 * PriceChart — custom SVG candlestick chart with indicator overlays.
 *
 * Overlays: SMA(200) · EMA(20) · EMA(50) · Bollinger(20,2) · VWAP (visible range),
 * plus MACD histogram and volume panels, a crosshair and an OHLCV readout.
 *
 * v2.7 (plan WP14):
 *   - a view window over ALL loaded candles: zoom (buttons, + / −, Ctrl/⌘+wheel,
 *     trackpad pinch, two-finger pinch) anchored at the cursor / pinch centre, pan
 *     (drag, one-finger horizontal drag, Shift+wheel, Shift+←/→), reset (0, double
 *     click / double tap). The depth menu sets the starting window.
 *   - full screen: the Fullscreen API where the platform supports it, otherwise a
 *     Focus view (fixed overlay over the viewport); desktop app also makes the window
 *     full screen, phones hide the status bar (shell-fullscreen.ts).
 *   - indicators are computed on the full series and then sliced, so the first bars
 *     of a view keep their Bollinger band; the inspected candle is clamped to the view
 *     (v2.6 crashed when the depth shrank under it).
 *   - `formatPrice` lets the page show prices in the display currency (WP13).
 */

const BASE_W = 760; // logical viewBox width (normal mode)
const BASE_PRICE_H = 360;
const HIST_H = 86;
const VOL_H = 78;
const PAD_L = 8;
const PAD_R = 64;
const PAD_T = 12;
const PAD_B = 24;

interface Props {
  klines: Kline[];
  visible?: number;
  /** Price formatter (display currency). Defaults to plain numbers. */
  formatPrice?: (p: number) => string;
  /** Short axis-label formatter. When omitted, labels are made distinct on tight ranges (review v2.7 #9). */
  formatAxis?: (p: number) => string;
  /** Display-currency conversion applied to axis labels (WP13); the candles stay in the market's currency. */
  convertPrice?: (p: number) => number;
  /** v2.8 (WP21): Fund trend per candle, aligned to `klines` (null = no value). Drawn only when the opt-in ribbon is on. */
  fundTrend?: (number | null)[];
  /** v2.8 (WP21): short muted line shown with the ribbon when there is nothing to draw (n/a class, not enough history). */
  fundTrendNote?: string;
  /** v2.8 (WP21): Fund size (% of capital, 0..200) per candle, aligned to `klines`. Drawn in the opt-in panel only. */
  fundSize?: (number | null)[];
  /** v2.8 (WP21): Confluence score by candle open time (null = no full engine window). Drawn in the opt-in panel only. */
  panelScores?: ReadonlyMap<number, number | null>;
  /** v2.8 (WP21): short muted note under the panel ("Score shown for N of M bars ..."). */
  panelNote?: string;
  /** v2.8 (WP21): "Fund rank {rank} of {n}", shown in the panel header. */
  fundRankLabel?: string;
  /** v2.8 (WP21): index range [from, to) of the candles in view, reported while the panel is on (the page scores those bars). */
  onPanelRange?: (from: number, to: number) => void;
  /**
   * v2.8 (WP22): simulated scenarios drawn after the newest bar. Display only; drawn while the view includes the newest bar.
   * The caller must memoise this object: a new object (same content or not) resets the tab and the Play state.
   */
  projection?: ChartProjection;
  /**
   * v2.11 (WP46): the chart puts its "enter full screen" action here, so the Scenarios "Show on chart" click can call it
   * synchronously inside the user's click (the Fullscreen API needs that). Does nothing while already full screen.
   */
  enterFullRef?: React.MutableRefObject<(() => void) | null>;
  /** v2.11 (WP46): rendered at the top of the chart only while it is full screen (the scenarios bar). */
  fsBar?: React.ReactNode;
  /* WP41 (linked panes). All optional; with none of them the chart renders and behaves exactly as before. Display only. */
  /** A bar CLOSE time from another pane: draws a vertical guide on the candle that contains (hoverTime - 1 ms). */
  hoverTime?: number | null;
  /** This pane's hovered candle CLOSE time (open + interval); null on leave. */
  onHoverTime?: (closeTime: number | null) => void;
  /** Shade from the first candle with open >= this time to the right edge (a higher-timeframe candle still forming). */
  formingFrom?: number | null;
  /** Text of the small "forming" label (the caller passes the translated word). */
  formingLabel?: string;
  /**
   * Dashed horizontal segments from `fromTime` (drawn from that time's candle edge, i.e. the close of the candle before)
   * to the right edge. `nearest` marks the nearest support / resistance (drawn stronger, labelled with `nearestLabels`).
   */
  levels?: { price: number; fromTime: number; kind: "H" | "L"; nearest?: "support" | "resistance" }[];
  /** Translated words for the nearest support / resistance labels. */
  nearestLabels?: { support: string; resistance: string };
  /** Shaded time band with a marker line at `to` and a text label. */
  band?: { from: number; to: number; label: string } | null;
  /** Triangles (flip) and diamonds (level) at the candle with that open time. */
  markers?: { time: number; kind: "flip" | "level"; dir: "up" | "down" }[];
  /** No MACD / volume / fund sub-panels and no secondary toolbar controls; same price pane. */
  compact?: boolean;
  /**
   * Fill the parent's height (the parent must give the chart a definite height): the price pane takes what the
   * toolbar and the readout leave, sized to the measured box as in full screen; tighter chrome, no indicator legend.
   * For linked panes laid out in a grid (the Multi-timeframe workspace on desktop). Off = unchanged.
   */
  fill?: boolean;
  /**
   * v2.10 (WP42, D8): synced zoom with other panes. `link` (a ViewLink from another pane, see chart-view.ts; null = none
   * yet) puts this pane's right edge on the candle containing its time — or on the newest candle while the link is
   * "following" (endTime null) — and divides its own starting count by the factor; a new `resetKey` resets it to the
   * starting window. Without it the chart behaves exactly as before.
   */
  viewSync?: { link: ViewLink | null; resetKey: number } | null;
  /** v2.10 (WP42): the owner panned or zoomed this pane (not called for synced or data-driven changes). */
  onViewChange?: (link: ViewLink) => void;
  /** v2.10 (WP42): the owner reset this pane's view (Reset, 0, double click / double tap). */
  onViewReset?: () => void;
  /** data-testid prefix for the link overlays and the root svg ("<prefix>-guide", "-forming", "-level", "-band", "-marker-flip", "-marker-level", "-svg"). */
  testIdPrefix?: string;
}

/*
 * Link overlay colours (WP41). Text, lines and markers use the theme tokens the rest of the UI switches for the light
 * theme (globals.css darkens the -300 accents there for WCAG AA); the hex after the comma is the dark-theme value when a
 * token is not emitted. The 10 % shades keep a fixed hue (`*Fill`), which reads on both surfaces.
 */
const LINK_COLOURS = {
  guide: "var(--color-zinc-400)",
  forming: "var(--color-amber-300, #fcd34d)", formingFill: "#fbbf24",
  H: "var(--color-rose-300, #fda4af)", L: "var(--color-emerald-300, #6ee7b7)",
  band: "var(--color-cyan-300, #67e8f9)", bandFill: "#22d3ee",
  flip: "var(--color-emerald-300, #6ee7b7)", flipDown: "var(--color-rose-300, #fda4af)", level: "var(--color-amber-300, #fcd34d)",
} as const;
/** A halo in the chart's background colour behind link labels, so they stay legible over candles and level lines. */
const HALO = { stroke: "var(--color-zinc-950)", strokeWidth: 3, strokeLinejoin: "round", paintOrder: "stroke" } as const;

const PANEL_H = 96; // v2.8 (WP21): opt-in Fund trend pane below volume
const PANEL_COLOURS = { score: "#60a5fa", trend: "#f472b6", size: "#a1a1aa" } as const;
const RIBBON_H = 6;
const RIBBON_COLOURS = { up: "#34d399", down: "#fb7185", grey: "#71717a" } as const;

/** Indicators-menu labels of the opt-in rows. */
const OPTIN_LABELS = {
  "fund-ribbon": "chart.fundRibbon", "fund-panel": "chart.fundPanel", "heikin-ashi": "chart.heikinAshi", reflect: "chart.reflect",
  supertrend: "chart.supertrend", darvas: "chart.darvas", fib: "chart.fib", elliott: "chart.elliott",
} as const;

const LAYERS = {
  "ema-fast": "Fast EMA",
  "ema-slow": "Slow EMA",
  "sma-long": "SMA",
  bollinger: "Bollinger Bands",
  vwap: "VWAP",
  macd: "MACD histogram",
  volume: "Volume",
} as const;
const DEFAULT_PERIODS = { "ema-fast": 20, "ema-slow": 50, "sma-long": 200 } as const;
type Layer = keyof typeof LAYERS;
type Average = keyof typeof DEFAULT_PERIODS;
const LAYER_IDS = Object.keys(LAYERS) as Layer[];
const STORAGE_KEY = "ct-chart-indicators-v1";
type ChartSettings = { hidden: Layer[]; periods: Record<Average, number> };
const DEFAULT_SETTINGS: ChartSettings = { hidden: [], periods: DEFAULT_PERIODS };
type FullMode = "off" | "native" | "focus";

function validPeriod(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readSettings(): ChartSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (!saved) return DEFAULT_SETTINGS;
    const periods = { ...DEFAULT_SETTINGS.periods };
    for (const id of Object.keys(DEFAULT_PERIODS) as Average[]) {
      const value = saved.periods?.[id];
      if (validPeriod(value)) periods[id] = value;
    }
    return { periods, hidden: LAYER_IDS.filter((id) => Array.isArray(saved.hidden) && saved.hidden.includes(id)) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Largest/smallest finite value without spreading huge arrays into Math.max (stack limit). */
function extent(values: Iterable<number>): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

interface Series {
  id: Layer;
  values: number[];
  color: string;
  label: string;
  dashed?: boolean;
}

/** Element fullscreen is used only in plain browsers that support it on non-video elements. */
function canUseNativeFullscreen(el: HTMLElement | null): boolean {
  if (!el || typeof document === "undefined") return false;
  if (shellFullscreen()) return false; // Tauri / Capacitor: Focus view + shell help
  return Boolean(document.fullscreenEnabled && typeof el.requestFullscreen === "function");
}

export function PriceChart({ klines, visible = 60, formatPrice = fmtNum, formatAxis, convertPrice, fundTrend, fundTrendNote, fundSize, panelScores, panelNote, fundRankLabel, onPanelRange, projection, enterFullRef, fsBar, hoverTime, onHoverTime, formingFrom, formingLabel, levels, nearestLabels, band, markers, compact, fill, testIdPrefix, viewSync, onViewChange, onViewReset }: Props) {
  // M7: the hatch pattern id is unique per chart (two charts mounted at once, e.g. fullscreen plus sheet, must not share it).
  const hatchId = `ft-hatch-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const { t } = useRsl();
  const optIns = useChartOptIn();
  const showRibbon = optIns.has("fund-ribbon");
  const showPanel = optIns.has("fund-panel") && !compact;
  const showHa = optIns.has("heikin-ashi");
  const reflect = optIns.has("reflect");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  // v2.8.1 (ADR-0022): chart studies, display only. Computed on the full series of real closed candles, once per data
  // or toggle change (not on every pan), and drawn only from the bar on which each became known.
  const isPhone = useMediaQuery(PHONE_QUERY);
  const showSt = optIns.has("supertrend");
  const showDv = optIns.has("darvas");
  const showFib = optIns.has("fib");
  const showEw = optIns.has("elliott");
  const studies = useMemo(() => computeStudies(klines, { supertrend: showSt, darvas: showDv, fib: showFib, elliott: showEw }), [klines, showSt, showDv, showFib, showEw]);
  const anyStudy = showSt || showDv || showFib || showEw;
  const clipId = `st-clip-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const total = klines.length;
  const [view, setView] = useState<ChartView>(() => initialView(total, visible));
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [settings, setSettings] = useState(readSettings);
  const [menuOpen, setMenuOpen] = useState(false);
  const [full, setFull] = useState<FullMode>("off");
  const [tab, setTab] = useState<Scenario | null>(null);
  const [play, setPlay] = useState<PlayState>(() => ({ count: projection?.horizon ?? 0, playing: false, started: false }));
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const shellFsRef = useRef(false); // true only while THIS chart asked the shell for full screen
  const svgRef = useRef<SVGSVGElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const { hidden, periods } = settings;
  const showBollinger = !hidden.includes("bollinger");
  const showMacd = !hidden.includes("macd") && !compact;
  const showVolume = !hidden.includes("volume") && !compact;

  // Depth menu → new starting window; new candles: a view that was following the newest bar keeps
  // following it. Adjusted while rendering (React's "state from props" pattern), not in an effect.
  const firstTime = klines[0]?.time ?? 0;
  const [seen, setSeen] = useState({ visible, total, firstTime });
  if (seen.visible !== visible || seen.total !== total || seen.firstTime !== firstTime) {
    if (seen.visible !== visible) { setView(initialView(total, visible)); setHoverIdx(null); }
    else {
      // Older bars loaded in front (Load 5K older): keep showing the same bars (review v2.7 #4).
      const prepended = seen.total > 0 && firstTime < seen.firstTime ? Math.max(0, total - seen.total) : 0;
      setView((cur) => {
        const showingAll = cur.count >= seen.total;
        if (prepended) return clampView({ end: cur.end + prepended, count: showingAll ? total : cur.count }, total);
        const following = cur.end >= seen.total;
        return clampView(following ? { end: total, count: showingAll ? total : cur.count } : cur, total);
      });
    }
    setSeen({ visible, total, firstTime });
  }

  // v2.10 (WP42): synced zoom from linked panes, applied while rendering like the data update above (also on mount, so a
  // pane that appears later joins the shared view). A new resetKey resets to the starting window. New candles re-apply
  // the link: a following link (endTime null, review I-1) keeps every pane on its newest candle; a fixed time stays put.
  const times = useMemo(() => klines.map((c) => c.time), [klines]);
  const linkInterval = useMemo(() => detectInterval(times), [times]);
  const syncLink = viewSync?.link ?? null;
  const syncSig = viewSync ? `${viewSync.resetKey}|${syncLink ? `${syncLink.endTime}|${syncLink.factor}` : "-"}|${total}|${firstTime}|${visible}` : "";
  const [seenSync, setSeenSync] = useState(() => ({ sig: "", resetKey: viewSync?.resetKey ?? 0 }));
  if (seenSync.sig !== syncSig) {
    if (viewSync) {
      if (viewSync.resetKey !== seenSync.resetKey) { setView(initialView(total, visible)); setHoverIdx(null); }
      else if (syncLink) setView(linkedView(times, syncLink, visible));
    }
    setSeenSync({ sig: syncSig, resetKey: viewSync?.resetKey ?? seenSync.resetKey });
  }

  function updateSettings(next: ChartSettings) {
    setSettings(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // The controls still work for this chart if browser storage is unavailable.
    }
  }

  /* ---------------- full screen ---------------- */
  const exitFull = useCallback(() => {
    setFull((mode) => {
      if (mode === "native" && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      if (mode !== "off" && shellFsRef.current) { shellFsRef.current = false; void shellFullscreen()?.set(false).catch(() => {}); }
      return "off";
    });
  }, []);
  const enterFull = useCallback(async () => {
    const el = frameRef.current;
    if (canUseNativeFullscreen(el)) {
      try {
        await el!.requestFullscreen({ navigationUI: "hide" });
        setFull("native");
        return;
      } catch {
        // fall through to the Focus view (e.g. iPhone Safari, permission refused)
      }
    }
    setFull("focus");
    const shell = shellFullscreen();
    if (shell) { shellFsRef.current = true; void shell.set(true).catch(() => {}); }
  }, []);
  // v2.11 (WP46): expose enter-full-screen to the page (Scenarios "Show on chart"); requestFullscreen runs before any await.
  const fullNow = useRef(full);
  useEffect(() => { fullNow.current = full; }, [full]);
  useEffect(() => {
    if (!enterFullRef) return;
    const enter = () => { if (fullNow.current === "off") void enterFull(); };
    enterFullRef.current = enter;
    return () => { if (enterFullRef.current === enter) enterFullRef.current = null; };
  }, [enterFullRef, enterFull]);
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setFull((m) => (m === "native" ? "off" : m)); };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  // Focus view: Esc (and Android Back, which dispatches Esc) leaves full screen first and
  // must not reach the detail sheet, whose Radix layer closes on Esc. Window capture runs
  // before Radix's document listener.
  useEffect(() => {
    // Native full screen: browsers normally consume Esc themselves; if one is delivered anyway it
    // must leave full screen, not close the sheet underneath.
    if (full === "off") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      e.preventDefault();
      exitFull();
    };
    window.addEventListener("keydown", onKey, true);
    const prevOverflow = document.body.style.overflow;
    if (full === "focus") document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey, true); document.body.style.overflow = prevOverflow; };
  }, [full, exitFull]);
  // Leaving with the sheet: undo only the window full screen this chart turned on (review v2.7 #10).
  useEffect(() => () => { if (shellFsRef.current) { shellFsRef.current = false; void shellFullscreen()?.set(false).catch(() => {}); } }, []);
  // Focus view (review v2.7 #1): a fixed overlay is positioned against the nearest ancestor with a transform,
  // translate, filter or containment — the detail sheet is one. Neutralise them while the view is open.
  useEffect(() => {
    if (full !== "focus") return;
    const saved: { el: HTMLElement; css: string }[] = [];
    for (let el = frameRef.current?.parentElement ?? null; el && el !== document.documentElement; el = el.parentElement) {
      const cs = getComputedStyle(el);
      const contains = cs.transform !== "none" || (cs.translate && cs.translate !== "none") || cs.filter !== "none" ||
        (cs.backdropFilter && cs.backdropFilter !== "none") || /paint|layout|strict|content/.test(cs.contain) || /transform|filter/.test(cs.willChange) || cs.perspective !== "none";
      if (!contains) continue;
      saved.push({ el, css: el.style.cssText });
      el.style.setProperty("transform", "none", "important");
      el.style.setProperty("translate", "none", "important");
      el.style.setProperty("filter", "none", "important");
      el.style.setProperty("backdrop-filter", "none", "important");
      el.style.setProperty("contain", "none", "important");
      el.style.setProperty("will-change", "auto", "important");
      el.style.setProperty("perspective", "none", "important");
    }
    return () => { for (const { el, css } of saved) el.style.cssText = css; };
  }, [full]);
  // Measured plot size in full screen, so candles use the whole screen.
  useEffect(() => {
    const el = plotRef.current;
    if ((full === "off" && !fill) || !el || typeof ResizeObserver === "undefined") { setSize(null); return; }
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ w: Math.round(width), h: Math.round(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [full, fill]);

  /* ---------------- geometry ---------------- */
  const viewW = size ? Math.max(320, size.w) : BASE_W;
  const panelsH = (showMacd ? HIST_H : 0) + (showVolume ? VOL_H : 0) + (showPanel ? PANEL_H : 0) + PAD_T + PAD_B;
  // A filled pane (WP41) may be shorter than full screen: its price pane keeps at least 60 units.
  const priceH = size ? Math.max(fill && full === "off" ? 60 : 160, size.h - panelsH) : BASE_PRICE_H;
  const chartW = viewW - PAD_L - PAD_R;

  const v = clampView(view, total);
  const start = v.end - v.count;
  useEffect(() => { if (showPanel || showRibbon) onPanelRange?.(start, v.end); }, [showPanel, showRibbon, start, v.end, onPanelRange]);

  const model = useMemo(() => {
    const slice = klines.slice(start, v.end);
    if (slice.length < 2) return null;
    // Indicators on the full series, then sliced to the view (v2.6 computed bands on the slice only).
    const allCloses = klines.map((c) => c.close);
    const mid = sma(allCloses, 20);
    const sd = rollingStdDev(allCloses, 20);
    const bbUpper = mid.slice(start, v.end).map((m, i) => m + 2 * sd[start + i]);
    const bbLower = mid.slice(start, v.end).map((m, i) => m - 2 * sd[start + i]);
    // VWAP anchored at the first visible bar ("visible range").
    let cumPV = 0, cumV = 0;
    const vwap: number[] = [];
    for (const c of slice) {
      const tp = (c.high + c.low + c.close) / 3;
      cumPV += tp * c.volume;
      cumV += c.volume;
      vwap.push(cumV === 0 ? c.close : cumPV / cumV);
    }

    const series: Series[] = [];
    for (const [id, color] of [["ema-fast", "#f59e0b"], ["ema-slow", "#a78bfa"], ["sma-long", "#94a3b8"]] as const) {
      const period = periods[id];
      if (hidden.includes(id) || period > klines.length) continue;
      const isSma = id === "sma-long";
      const values = (isSma ? sma : ema)(allCloses, period).slice(start, v.end);
      series.push({ id, values, color, label: `${isSma ? "SMA" : "EMA"} ${period}` });
    }
    if (!hidden.includes("vwap")) series.push({ id: "vwap", values: vwap, color: "#22d3ee", label: "VWAP (visible)", dashed: true });

    // Review #6: never draw more than one candle per 1.5 px. Buckets of k bars become one OHLC
    // candle (volume summed); overlays and MACD are sampled at each bucket's last bar.
    const k = Math.max(1, Math.ceil(slice.length / Math.max(40, Math.floor(chartW / 1.5))));

    // v2.8 (WP22): Heikin-Ashi (opt-in, display only) runs on the full series, then is sliced and bucketed like the real bars.
    const haAll = showHa ? heikinAshi(klines) : null;
    const haSlice = haAll ? haAll.slice(start, v.end) : null;
    // v2.8 (WP22): the projection is drawn only while the view includes the newest bar.
    const simOn = !!projection && v.end === total && projection.horizon > 0;
    const lastHa = haAll ? haAll[haAll.length - 1] : undefined;
    const simPaths = simOn
      ? projection.paths.map((p) => ({ id: p.id, label: p.label, candles: showHa && p.candles.length ? heikinAshi(p.candles, lastHa) : p.candles }))
      : null;

    let [lo, hi] = extent((function* () { for (const c of slice) { yield c.low; yield c.high; } })());
    const [olo, ohi] = extent((function* () {
      if (showBollinger) { yield* bbUpper; yield* bbLower; }
      for (const s of series) yield* s.values;
      if (haSlice) for (const c of haSlice) { yield c.low; yield c.high; }
      yield* studyRange(studies, start, v.end, klines.length);
      if (simOn) {
        for (const b of projection.bands.slice(0, projection.horizon)) { yield b.p025; yield b.p975; }
        for (const p of simPaths!) for (const c of p.candles) { yield c.low; yield c.high; }
      }
    })());
    lo = Math.min(lo, olo);
    hi = Math.max(hi, ohi);
    const pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.06 || 1;
    lo -= pad;
    hi += pad;
    const y = (price: number) => priceY(price, { lo, hi, top: PAD_T, height: priceH, reflect });

    const fullHist = macdHistogram(klines).slice(start, v.end);
    const { bars, ends: bucketEnds } = bucketBars(slice, k);
    // Heikin-Ashi candles at each drawn bar (same buckets as the real bars; volume/time are carried only to reuse bucketBars).
    const haBars = haSlice ? bucketBars(haSlice.map((c, i) => ({ ...c, time: slice[i].time, volume: slice[i].volume })), k).bars : null;
    const sample = (arr: number[]) => (k === 1 ? arr : bucketEnds.map((e) => arr[e]));
    const bbU = sample(bbUpper), bbL = sample(bbLower);
    for (const s2 of series) s2.values = sample(s2.values);
    const histogram = k === 1 ? fullHist : bucketEnds.map((e) => fullHist[e]);
    // v2.8 (WP21): Fund trend at each drawn bar (the bucket's last bar when bars are grouped).
    const ribbon = showRibbon && fundTrend && fundTrend.length === klines.length
      ? bucketEnds.map((e) => fundTrend[start + e] ?? null)
      : null;

    // v2.8 (WP21): panel series at each drawn bar (the bucket's last bar when bars are grouped).
    const panel = showPanel ? {
      trend: bucketEnds.map((e) => (fundTrend && fundTrend.length === klines.length ? fundTrend[start + e] : null) ?? null),
      size: bucketEnds.map((e) => (fundSize && fundSize.length === klines.length ? fundSize[start + e] : null) ?? null),
      score: bucketEnds.map((e) => panelScores?.get(klines[start + e].time) ?? null),
    } : null;

    // v2.8 (WP21): disagreement per drawn bar (score at that bar vs Fund trend), with the ribbon or the panel on.
    // A bar with no score or no Fund trend never counts. The marks show on the bars where the two disagree.
    const marks = (showRibbon || showPanel) && fundTrend && fundTrend.length === klines.length && panelScores
      ? bucketEnds.map((e) => {
        const sc = panelScores.get(klines[start + e].time);
        return sc == null ? 0 : disagreement(sc, fundTrend[start + e] ?? null);
      })
      : null;

    const slots = simOn ? projectionSlots(projection.horizon, k) : 0;
    const step = chartW / (bars.length + slots);
    const x = (i: number) => PAD_L + i * step + step / 2;
    const bodyW = Math.max(1, step * 0.62);

    const histTop = PAD_T + priceH;
    const histZero = histTop + HIST_H / 2;
    const [, maxAbs] = extent(histogram.map((p) => Math.abs(p.histogram)));
    const maxHist = Math.max(maxAbs, 1e-9);
    const histY = (val: number) => histZero - (val / maxHist) * (HIST_H * 0.42);

    const [, maxV] = extent(bars.map((c) => c.volume));
    const maxVol = Math.max(maxV, 1);
    const volTop = histTop + (showMacd ? HIST_H : 0);
    const volY = (val: number) => volTop + VOL_H - (val / maxVol) * (VOL_H - 8);

    const tickPrices = [0, 1, 2, 3, 4].map((i) => lo + ((hi - lo) * i) / 4);
    const shown = convertPrice ? tickPrices.map(convertPrice) : tickPrices;
    const tickLabels = formatAxis ? shown.map(formatAxis) : formatAxisTicks(shown);
    const ticks = tickPrices.map((price, i) => ({ y: y(price), label: tickLabels[i] }));
    const nTimeTicks = Math.max(3, Math.min(9, Math.round(chartW / 150)));
    const timeTicks: { x: number; label: string }[] = [];
    for (let i = 0; i < nTimeTicks; i++) {
      const idx = Math.floor((i / (nTimeTicks - 1)) * (bars.length - 1));
      timeTicks.push({ x: x(idx), label: fmtTime(bars[idx].time) });
    }
    const sim = simOn ? { slots, paths: simPaths!, bands: bandsAtSlots(projection.bands.slice(0, projection.horizon), k), anchor: bars[bars.length - 1].close } : null;
    return { slice: bars, ha: haBars, sim, perBar: k, ends: bucketEnds, n: slice.length, x, y, bodyW, step, bbUpper: bbU, bbLower: bbL, histogram, histTop, histZero, histY, volY, volTop, ticks, timeTicks, series, ribbon, panel, marks };
  }, [klines, start, v.end, hidden, periods, showBollinger, showMacd, priceH, chartW, formatAxis, convertPrice, showRibbon, fundTrend, showPanel, fundSize, panelScores, showHa, projection, reflect, studies]);

  /* Static layers are memoised: moving the pointer re-renders only the crosshair and readout (review #6). */
  const layers = useMemo(() => {
    if (!model) return null;
    const { slice, ha, x, y, bodyW, step, bbUpper, bbLower, histogram, histTop, histZero, histY, volY, volTop, ticks, timeTicks, series, ribbon, panel, marks } = model;
    const panelTop = volTop + (showVolume ? VOL_H : 0);
    // v2.8.1 (ADR-0022): chart studies. Nothing is emitted (no group, no clip path) while every study is off.
    const sg: StudyGeometry | null = anyStudy ? {
      klines, start, n: model.n, k: model.perBar, ends: model.ends, bars: slice, x, y, step,
      top: PAD_T, height: priceH, left: PAD_L, plotW: slice.length * step,
    } : null;
    const stText = { t: (key: string) => t(key), formatPrice, formatTime: fmtTime, phone: isPhone };
    const viewH = panelTop + (panel ? PANEL_H : 0) + PAD_B;
    let bandPath = "";
    let firstUp = true;
    for (let i = 0; i < slice.length; i++) {
      if (isNaN(bbUpper[i])) continue;
      bandPath += `${firstUp ? "M" : "L"}${x(i).toFixed(1)},${y(bbUpper[i]).toFixed(1)} `;
      firstUp = false;
    }
    for (let i = slice.length - 1; i >= 0; i--) {
      if (isNaN(bbLower[i])) continue;
      bandPath += `L${x(i).toFixed(1)},${y(bbLower[i]).toFixed(1)} `;
    }
    bandPath = firstUp ? "" : bandPath + "Z";
    return (
      <>
          {ticks.map((t, i) => (
            <g key={`g${i}`}>
              <line x1={PAD_L} y1={t.y} x2={PAD_L + chartW} y2={t.y} stroke="var(--color-zinc-800)" strokeWidth={1} />
              <text x={viewW - PAD_R + 6} y={t.y + 3} fill="var(--color-zinc-500)" fontSize={10} fontFamily="ui-monospace, monospace">
                {t.label}
              </text>
            </g>
          ))}

          {showBollinger && bandPath && (
            <g data-indicator="bollinger">
              <path d={bandPath} fill="#10b981" opacity={0.07} />
              <polyline
                points={slice.map((_, i) => isNaN(bbUpper[i]) ? "" : `${x(i).toFixed(1)},${y(bbUpper[i]).toFixed(1)}`).filter(Boolean).join(" ")}
                fill="none" stroke="#10b981" strokeWidth={1} opacity={0.35} strokeDasharray="3 3"
              />
              <polyline
                points={slice.map((_, i) => isNaN(bbLower[i]) ? "" : `${x(i).toFixed(1)},${y(bbLower[i]).toFixed(1)}`).filter(Boolean).join(" ")}
                fill="none" stroke="#10b981" strokeWidth={1} opacity={0.35} strokeDasharray="3 3"
              />
            </g>
          )}

          {series.map((s) => (
            <polyline
              key={s.id}
              data-indicator={s.id}
              points={slice.map((_, i) => isNaN(s.values[i]) ? "" : `${x(i).toFixed(1)},${y(s.values[i]).toFixed(1)}`).filter(Boolean).join(" ")}
              fill="none"
              stroke={s.color}
              strokeWidth={1.5}
              strokeDasharray={s.dashed ? "5 3" : undefined}
              opacity={0.9}
            />
          ))}

          {showMacd && <g data-indicator="macd">
            <line x1={PAD_L} y1={histTop} x2={PAD_L + chartW} y2={histTop} stroke="var(--color-zinc-700)" strokeWidth={1} />
            <line x1={PAD_L} y1={histZero} x2={PAD_L + chartW} y2={histZero} stroke="var(--color-zinc-800)" strokeWidth={1} strokeDasharray="3 3" />
            <text x={PAD_L + 4} y={histTop + 12} fill="var(--color-zinc-500)" fontSize={10} fontFamily="ui-monospace, monospace">
              MACD histogram
            </text>
            {histogram.map((p, i) => {
              if (isNaN(p.histogram)) return null;
              const top = Math.min(histZero, histY(p.histogram));
              const h = Math.abs(histY(p.histogram) - histZero);
              return (
                <rect key={`h${i}`} x={x(i) - bodyW / 2} y={top} width={bodyW} height={Math.max(0.5, h)}
                  fill={p.histogram >= 0 ? "#34d399" : "#fb7185"} opacity={0.55} />
              );
            })}
          </g>}
          {showVolume && <g data-indicator="volume">
            {slice.map((c, i) => {
              const h = (volTop + VOL_H) - volY(c.volume);
              return (
                <rect key={`v${i}`} x={x(i) - bodyW / 2} y={volY(c.volume)} width={bodyW} height={Math.max(0.5, h)}
                  fill={c.close >= c.open ? "#34d399" : "#fb7185"} opacity={0.35} />
              );
            })}
            <line x1={PAD_L} y1={volTop} x2={PAD_L + chartW} y2={volTop} stroke="var(--color-zinc-700)" strokeWidth={1} />
            <text x={PAD_L + 4} y={volTop + 12} fill="var(--color-zinc-500)" fontSize={10} fontFamily="ui-monospace, monospace">
              Volume
            </text>
          </g>}
          {sg && (
            <defs>
              <clipPath id={clipId}><rect x={PAD_L} y={PAD_T} width={sg.plotW} height={priceH} /></clipPath>
            </defs>
          )}
          {sg && darvasLayer(studies, sg, stText, clipId)}
          <g data-testid="price-candles" data-ha={ha ? "1" : undefined}>
            {(ha ?? slice).map((c, i) => {
              const color = c.close >= c.open ? "#34d399" : "#fb7185";
              const wickX = x(i);
              const body = spanRect(y(c.open), y(c.close));
              return (
                <g key={`c${i}`}>
                  <line x1={wickX} y1={y(c.high)} x2={wickX} y2={y(c.low)} stroke={color} strokeWidth={1} />
                  <rect x={wickX - bodyW / 2} y={body.y} width={bodyW} height={Math.max(1, body.h)}
                    fill={color} opacity={0.85} />
                </g>
              );
            })}
          </g>
          {sg && overLayers(studies, sg, stText, clipId)}
          {ribbon && <g data-fund="ribbon">
            {ribbon.map((val, i) => {
              const st = ribbonStyle(val);
              if (st.colour === "none") return null;
              return (
                <rect key={`r${i}`} data-ft={(val as number).toFixed(2)} data-ft-colour={st.colour}
                  x={x(i) - step / 2} y={PAD_T + priceH - RIBBON_H} width={step} height={RIBBON_H}
                  fill={RIBBON_COLOURS[st.colour]} opacity={st.alpha} />
              );
            })}
          </g>}
          {marks && marks.some((m) => m !== 0) && <g data-fund="disagree">
            <defs>
              <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="6" stroke="#fbbf24" strokeWidth="1.5" />
              </pattern>
            </defs>
            {marks.map((m, i) => m === 0 ? null : (
              <g key={`d${i}`} data-disagree={m}>
                <rect x={x(i) - step / 2} y={PAD_T} width={step} height={priceH} fill={`url(#${hatchId})`} opacity={0.3} pointerEvents="none" />
                <path d={`M${x(i)},${PAD_T + 1} l4,4.5 l-4,4.5 l-4,-4.5 z`} fill="#fbbf24" role="img" aria-label={t("ft.disagree")}>
                  <title>{t("ft.disagree")}</title>
                </path>
              </g>
            ))}
          </g>}
          {panel && (() => {
            const inTop = panelTop + 18, inBot = panelTop + PANEL_H - 6, span = inBot - inTop;
            const yScore = (val: number) => { const f = ((Math.max(-100, Math.min(100, val)) + 100) / 200) * span; return reflect ? inTop + f : inBot - f; };
            const ySize = (val: number) => { const f = (Math.max(0, Math.min(200, val)) / 200) * span; return reflect ? inTop + f : inBot - f; };
            const yBase = reflect ? inTop : inBot; // the size area's baseline (0 %)
            // Runs of consecutive non-null values; a lone point is drawn as a dot.
            const runs = (vals: (number | null)[], f: (n: number) => number) => {
              let d = "";
              let open = false;
              let single = false;
              for (let i = 0; i <= vals.length; i++) {
                const val = i < vals.length ? vals[i] : null;
                if (val == null || !Number.isFinite(val)) {
                  if (open && single) d += "h0.01";
                  open = false;
                  continue;
                }
                d += `${open ? "L" : "M"}${x(i).toFixed(1)},${f(val).toFixed(1)}`;
                single = !open;
                open = true;
              }
              return d;
            };
            const lastOf = (vals: (number | null)[]) => { for (let i = vals.length - 1; i >= 0; i--) { const val = vals[i]; if (val != null && Number.isFinite(val)) return val; } return null; };
            const scoreLast = lastOf(panel.score), trendLast = lastOf(panel.trend);
            const scoreD = runs(panel.score, yScore);
            const trendD = runs(panel.trend, yScore);
            let areaD = "";
            for (let i = 0; i <= panel.size.length; i++) {
              const a = i < panel.size.length ? panel.size[i] : null;
              if (a != null && Number.isFinite(a)) {
                let j = i;
                while (j + 1 < panel.size.length && panel.size[j + 1] != null && Number.isFinite(panel.size[j + 1] as number)) j++;
                const x0 = x(i) - step / 2, x1 = x(j) + step / 2;
                areaD += `M${x0.toFixed(1)},${yBase.toFixed(1)}`;
                for (let q = i; q <= j; q++) areaD += `L${(q === i ? x0 : x(q)).toFixed(1)},${ySize(panel.size[q] as number).toFixed(1)}L${(q === j ? x1 : x(q)).toFixed(1)},${ySize(panel.size[q] as number).toFixed(1)}`;
                areaD += `L${x1.toFixed(1)},${yBase.toFixed(1)}Z`;
                i = j;
              }
            }
            const mono = "ui-monospace, monospace";
            return (
              <g data-fund="panel" data-testid="fund-panel">
                <line x1={PAD_L} y1={panelTop} x2={PAD_L + chartW} y2={panelTop} stroke="var(--color-zinc-700)" strokeWidth={1} />
                <line x1={PAD_L} y1={yScore(0)} x2={PAD_L + chartW} y2={yScore(0)} stroke="var(--color-zinc-800)" strokeWidth={1} strokeDasharray="3 3" />
                {areaD && <path data-fund-area="size" d={areaD} fill={PANEL_COLOURS.size} opacity={0.2} />}
                {scoreD && <path data-fund-line="score" data-n={panel.score.filter((q) => q != null).length} data-last={scoreLast ?? undefined} d={scoreD} fill="none" stroke={PANEL_COLOURS.score} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />}
                {trendD && <path data-fund-line="trend" data-last={trendLast?.toFixed(2)} d={trendD} fill="none" stroke={PANEL_COLOURS.trend} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />}
                <text x={PAD_L + 4} y={panelTop + 12} fontSize={10} fontFamily={mono}>
                  <tspan fill={PANEL_COLOURS.score}>{t("ft.panelScore")}</tspan>
                  <tspan fill="var(--color-zinc-500)" dx={8}>·</tspan>
                  <tspan fill={PANEL_COLOURS.trend} dx={8}>{t("ft.panelTrend")}</tspan>
                  <tspan fill="var(--color-zinc-500)" dx={8}>·</tspan>
                  <tspan fill={PANEL_COLOURS.size} dx={8}>{t("ft.panelSize")}</tspan>
                </text>
                {fundRankLabel && (
                  <text data-testid="fund-rank" x={PAD_L + chartW - 4} y={panelTop + 12} textAnchor="end" fill="var(--color-zinc-300)" fontSize={10} fontFamily={mono}>{fundRankLabel}</text>
                )}
                {[100, 0, -100].map((tick) => (
                  <text key={tick} x={viewW - PAD_R + 6} y={yScore(tick) + 3} fill="var(--color-zinc-500)" fontSize={10} fontFamily={mono}>{tick > 0 ? "+" : tick < 0 ? "−" : ""}{Math.abs(tick)}</text>
                ))}
                <text x={PAD_L + 4} y={reflect ? ySize(200) - 2 : inTop + 9} fill={PANEL_COLOURS.size} opacity={0.8} fontSize={9} fontFamily={mono}>200 %</text>
                <text data-fund-label="size0" x={PAD_L + 4} y={reflect ? ySize(0) + 9 : inBot - 2} fill={PANEL_COLOURS.size} opacity={0.8} fontSize={9} fontFamily={mono}>0 %</text>
              </g>
            );
          })()}
          {timeTicks.map((t, i) => (
            <text key={`t${i}`} x={t.x} y={viewH - 6} fill="var(--color-zinc-500)" fontSize={10} fontFamily="ui-monospace, monospace" textAnchor="middle">
              {t.label}
            </text>
          ))}
      </>
    );
  }, [model, showBollinger, showMacd, showVolume, viewW, chartW, t, fundRankLabel, reflect, anyStudy, klines, start, priceH, studies, clipId, isPhone, formatPrice]);

  /* v2.8 (WP22): projection. Static part (area, bands, median, "now", label) is memoised apart from the
     candles, which change with the tab and the Play state only. */
  const simStatic = useMemo(() => {
    if (!model || !model.sim) return null;
    const { slice, x, y } = model;
    const { bands, anchor } = model.sim;
    const n = slice.length;
    const x0 = x(n - 1), y0 = y(anchor);
    const pt = (px: number, py: number) => `${px.toFixed(1)},${py.toFixed(1)}`;
    const poly = (lo: (b: (typeof bands)[number]) => number, hi: (b: (typeof bands)[number]) => number) => {
      let d = `M${pt(x0, y0)}`;
      bands.forEach((b, j) => { d += ` L${pt(x(n + j), y(hi(b)))}`; });
      for (let j = bands.length - 1; j >= 0; j--) d += ` L${pt(x(n + j), y(lo(bands[j])))}`;
      return d + " Z";
    };
    const median = [pt(x0, y0), ...bands.map((b, j) => pt(x(n + j), y(b.p50)))].join(" ");
    const nowX = PAD_L + n * model.step;
    const labelX = PAD_L + (n + model.sim.slots / 2) * model.step;
    return (
      <g data-sim="area" pointerEvents="none">
        <path data-sim="band" data-band="95" d={poly((b) => b.p025, (b) => b.p975)} fill="#22d3ee" opacity={0.1} pointerEvents="none" />
        <path data-sim="band" data-band="68" d={poly((b) => b.p16, (b) => b.p84)} fill="#22d3ee" opacity={0.18} pointerEvents="none" />
        <polyline data-sim="median" points={median} fill="none" stroke="#22d3ee" strokeWidth={1.5} strokeDasharray="1 3" strokeLinecap="round" pointerEvents="none" />
        <line data-sim="now" x1={nowX} y1={PAD_T} x2={nowX} y2={PAD_T + priceH} stroke="var(--color-zinc-500)" strokeWidth={1} strokeDasharray="4 3" pointerEvents="none" />
        <text x={nowX - 4} y={PAD_T + priceH - 4} textAnchor="end" fill="var(--color-zinc-400)" fontSize={10} fontFamily="ui-monospace, monospace" pointerEvents="none">{t("sc.now")}</text>
        <text data-sim="label" x={labelX} y={PAD_T + 12} textAnchor="middle" fill="#22d3ee" opacity={0.85} fontSize={10} fontFamily="ui-monospace, monospace" pointerEvents="none">{t("sc.simulated")}</text>
      </g>
    );
  }, [model, priceH, t]);

  /* ---------------- WP41: linked-pane overlays (display only) ---------------- */
  const interval = useMemo(() => detectInterval(klines.map((c) => c.time)), [klines]);
  const rawTimes = useMemo(() => (model ? klines.slice(start, v.end).map((c) => c.time) : []), [model, klines, start, v.end]);
  const tid = (name: string) => (testIdPrefix ? `${testIdPrefix}-${name}` : undefined);

  // This pane's hovered candle close time, reported only when it changes (no per-candle listeners).
  const onHoverTimeRef = useRef(onHoverTime);
  const lastHoverTime = useRef<number | null>(null);
  useEffect(() => { onHoverTimeRef.current = onHoverTime; });
  useEffect(() => {
    const cb = onHoverTimeRef.current;
    if (!cb) return;
    let ct: number | null = null;
    if (model && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < model.ends.length) ct = closeTimeAt(rawTimes, interval, model.ends[hoverIdx]);
    if (ct === lastHoverTime.current) return;
    lastHoverTime.current = ct;
    cb(ct);
  }, [hoverIdx, model, rawTimes, interval]);

  // Static link overlays: forming shade, levels, band, markers.
  const linkStatic = useMemo(() => {
    if (!model || !(formingFrom != null || (levels && levels.length) || band || (markers && markers.length))) return null;
    const { slice, x, y, step, ends } = model;
    const right = PAD_L + slice.length * step;
    const bucket = (rawIdx: number) => bucketOf(ends, rawIdx);
    let forming: React.ReactNode = null;
    if (formingFrom != null) {
      const sp = formingSpan(rawTimes, formingFrom);
      const b0 = sp ? bucket(sp.i0) : -1;
      if (sp && b0 >= 0) {
        const x0 = x(b0) - step / 2;
        forming = (
          <g data-testid={tid("forming")} pointerEvents="none">
            <rect x={x0} y={PAD_T} width={Math.max(0, right - x0)} height={priceH} fill={LINK_COLOURS.formingFill} opacity={0.1} />
            <line x1={x0} y1={PAD_T} x2={x0} y2={PAD_T + priceH} stroke={LINK_COLOURS.forming} strokeWidth={1} opacity={0.6} />
            {formingLabel && <text x={x0 + 4} y={PAD_T + 11} fill={LINK_COLOURS.forming} fontSize={10} fontFamily="ui-monospace, monospace" {...HALO}>{formingLabel}</text>}
          </g>
        );
      }
    }
    const levelEls = (levels ?? []).map((lv, i) => {
      if (!Number.isFinite(lv.price)) return null;
      const ly = y(lv.price);
      if (ly < PAD_T || ly > PAD_T + priceH) return null;
      const i0 = firstIndexAtOrAfter(rawTimes, lv.fromTime);
      if (i0 >= rawTimes.length) return null;
      const b0 = bucket(i0);
      if (b0 < 0) return null;
      // The level exists from `fromTime` (the close of the candle that confirmed it): drawn from that candle edge.
      const x0 = lv.fromTime < rawTimes[0] ? PAD_L : x(b0) - step / 2;
      const col = lv.kind === "H" ? LINK_COLOURS.H : LINK_COLOURS.L;
      const word = lv.nearest && nearestLabels ? nearestLabels[lv.nearest] : null;
      return (
        <g key={`lv${i}`} data-testid={tid("level")} data-kind={testIdPrefix ? lv.kind : undefined} data-from={testIdPrefix ? lv.fromTime : undefined} data-price={testIdPrefix ? lv.price : undefined}
          data-nearest={testIdPrefix && lv.nearest ? lv.nearest : undefined} pointerEvents="none">
          <line x1={x0} y1={ly} x2={right} y2={ly} stroke={col} strokeWidth={lv.nearest ? 1.6 : 1} strokeDasharray={lv.nearest ? "8 3" : "5 3"} opacity={lv.nearest ? 1 : 0.85} />
          <text x={right - 3} y={ly - 3} textAnchor="end" fill={col} fontSize={9} fontWeight={lv.nearest ? 700 : undefined} fontFamily="ui-monospace, monospace" {...HALO}>{word ? `${word} · ${lv.kind}` : lv.kind}</text>
        </g>
      );
    });
    let bandEl: React.ReactNode = null;
    if (band) {
      const sp = bandSpan(rawTimes, interval, band.from, band.to);
      const b0 = sp ? bucket(sp.i0) : -1, b1 = sp ? bucket(sp.i1) : -1;
      if (sp && b0 >= 0 && b1 >= 0) {
        const x0 = x(b0) - step / 2, x1 = x(b1) + step / 2;
        bandEl = (
          <g data-testid={tid("band")} pointerEvents="none">
            <rect x={x0} y={PAD_T} width={Math.max(1, x1 - x0)} height={priceH} fill={LINK_COLOURS.bandFill} opacity={0.1} />
            <line x1={x1} y1={PAD_T} x2={x1} y2={PAD_T + priceH} stroke={LINK_COLOURS.band} strokeWidth={1.5} opacity={0.8} />
            {/* On the second line (the first holds "forming"), ending at the marker when it fits on its left; else from the band's start. */}
            {x1 - PAD_L - 3 >= band.label.length * 6.2
              ? <text x={x1 - 3} y={PAD_T + 23} textAnchor="end" fill={LINK_COLOURS.band} fontSize={10} fontFamily="ui-monospace, monospace" {...HALO}>{band.label}</text>
              : <text x={Math.max(PAD_L + 2, x0 + 3)} y={PAD_T + 23} fill={LINK_COLOURS.band} fontSize={10} fontFamily="ui-monospace, monospace" {...HALO}>{band.label}</text>}
          </g>
        );
      }
    }
    const markerEls = (markers ?? []).map((m, i) => {
      const i0 = indexOfOpen(rawTimes, m.time);
      if (i0 < 0) return null;
      const b = bucket(i0);
      if (b < 0) return null;
      const bar = slice[b];
      const cx = x(b), up = m.dir === "up";
      if (m.kind === "flip") {
        const y0 = up ? y(bar.low) + 3 : y(bar.high) - 3;
        return <path key={`mk${i}`} data-testid={tid("marker-flip")} data-time={testIdPrefix ? m.time : undefined} data-dir={testIdPrefix ? m.dir : undefined}
          d={up ? `M${cx},${y0} l-4,7 h8 z` : `M${cx},${y0} l-4,-7 h8 z`} fill={up ? LINK_COLOURS.flip : LINK_COLOURS.flipDown} pointerEvents="none" />;
      }
      const cy = up ? y(bar.low) + 9 : y(bar.high) - 9;
      return <path key={`mk${i}`} data-testid={tid("marker-level")} data-time={testIdPrefix ? m.time : undefined} data-dir={testIdPrefix ? m.dir : undefined}
        d={`M${cx},${cy - 4} l4,4 l-4,4 l-4,-4 z`} fill={LINK_COLOURS.level} pointerEvents="none" />;
    });
    // Levels and markers first, so the band and "forming" labels (with their halo) stay on top of the level lines.
    // With a test id prefix, the group also lists every level it was given (drawn or off the price range), so linked panes
    // can be compared (MTF-3: the entry pane's levels are the structure pane's, from the same series).
    const levelSet = testIdPrefix && levels?.length ? levels.map((lv) => `${lv.kind}:${lv.price}:${lv.fromTime}`).join(" ") : undefined;
    return <g data-link="static" data-testid={levelSet ? tid("levels") : undefined} data-levels={levelSet}>{levelEls}{markerEls}{bandEl}{forming}</g>;
  }, [model, rawTimes, interval, formingFrom, formingLabel, levels, nearestLabels, band, markers, priceH, testIdPrefix]);

  // Guide for the hover of ANOTHER pane: the candle that contains (hoverTime - 1 ms).
  const linkGuide = useMemo(() => {
    if (!model || hoverTime == null) return null;
    const raw = indexContaining(rawTimes, interval, hoverTime - 1);
    const b = raw < 0 ? -1 : bucketOf(model.ends, raw);
    if (b < 0) return null;
    const gx = model.x(b);
    return <line data-testid={tid("guide")} x1={gx} y1={PAD_T} x2={gx} y2={PAD_T + priceH} stroke={LINK_COLOURS.guide} strokeWidth={1} strokeDasharray="2 3" pointerEvents="none" />;
  }, [model, rawTimes, interval, hoverTime, priceH, testIdPrefix]);

  const activeTab: Scenario | null = projection ? (tab ?? initialTab(projection)) : null;
  const simCandles = useMemo(() => {
    if (!model || !model.sim) return null;
    const path = model.sim.paths.find((p) => p.id === activeTab);
    if (!path || path.candles.length === 0) return null;
    const { x, y, bodyW, slice, perBar, ha } = model;
    const drawn = bucketForward(path.candles.slice(0, play.count), perBar);
    return (
      <g data-sim="candles" data-ha={ha ? "1" : undefined} pointerEvents="none">
        {drawn.map((c, j) => {
          const up = c.close >= c.open;
          const color = up ? "#34d399" : "#fb7185";
          const cx = x(slice.length + j);
          const body = spanRect(y(c.open), y(c.close));
          return (
            <g key={j} data-sim="candle" data-i={j} pointerEvents="none">
              <line x1={cx} y1={y(c.high)} x2={cx} y2={y(c.low)} stroke={color} strokeWidth={1} strokeDasharray="2 2" />
              <rect x={cx - bodyW / 2} y={body.y} width={bodyW} height={Math.max(1, body.h)} fill="none" stroke={color} strokeWidth={1} strokeDasharray="3 2" />
            </g>
          );
        })}
      </g>
    );
  }, [model, activeTab, play.count]);

  // A new projection starts again with every candle shown and the first tab.
  const horizon = projection?.horizon ?? 0;
  const [seenProjection, setSeenProjection] = useState(projection);
  if (seenProjection !== projection) {
    setSeenProjection(projection);
    setTab(null);
    setPlay({ count: horizon, playing: false, started: false });
  }
  const act = useCallback((a: PlayAction) => setPlay((cur) => playReducer(cur, a, horizon, reduced)), [horizon, reduced]);
  useEffect(() => {
    if (!play.playing) return;
    const id = setInterval(() => act("tick"), SC_PLAY_MS);
    return () => clearInterval(id);
  }, [play.playing, act, activeTab, projection]);

  /* ---------------- input ---------------- */
  const viewRef = useRef(v);
  const fullRef = useRef(full);
  // Pixel span of the real bars: the whole plot, or less while the projection takes slots on the right.
  const span = model ? plotSpan(chartW, model.step, model.slice.length, !!model.sim) : chartW;
  const spanRef = useRef(span);
  useEffect(() => { viewRef.current = v; fullRef.current = full; spanRef.current = span; });
  /** Pointer X → fraction across the plot area (0 left … 1 right). */
  const fracAt = useCallback((clientX: number): number => {
    const svg = svgRef.current;
    if (!svg) return 1;
    const rect = svg.getBoundingClientRect();
    const scale = rect.width / viewW;
    return plotFrac((clientX - rect.left) / scale - PAD_L, span);
  }, [viewW, span]);
  // v2.10 (WP42): view changes made by the owner (pan, zoom) are reported to linked panes from the gesture itself, and
  // only when the clamped view changed (review I-2: a no-op gesture must not mark the next synced change as the owner's).
  // Synced and data-driven changes are never reported.
  const setUserView = useCallback((next: ChartView | ((cur: ChartView) => ChartView)) => {
    const cur = viewRef.current;
    const target = clampView(typeof next === "function" ? next(cur) : next, total);
    viewRef.current = target; // the next event of the same gesture chains from here, before the re-render
    setView(target);
    if (onViewChange && viewMoved(cur, target, total)) {
      const link = viewLinkOf(times, linkInterval, target, visible);
      if (link) onViewChange(link);
    }
  }, [total, onViewChange, times, linkInterval, visible]);
  const zoomBy = useCallback((factor: number, frac = 1) => setUserView((cur) => zoomView(cur, total, factor, frac)), [total, setUserView]);
  const resetView = useCallback(() => { setView(initialView(total, visible)); setHoverIdx(null); onViewReset?.(); }, [total, visible, onViewReset]);

  // Wheel needs a non-passive listener so Ctrl+wheel / pinch does not zoom the page.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (e.shiftKey || horizontal) {
        e.preventDefault();
        const d = horizontal ? e.deltaX : e.deltaY;
        const cur = viewRef.current;
        setUserView(panView(cur, total, (d / 100) * Math.max(1, cur.count / 10)));
        return;
      }
      if (e.ctrlKey || e.metaKey || fullRef.current !== "off") {
        e.preventDefault();
        zoomBy(wheelZoomFactor(e.deltaY, e.deltaMode), fracAt(e.clientX));
      }
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [total, zoomBy, fracAt, layers, setUserView]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ kind: "none" | "drag" | "pinch"; startX: number; startY?: number; startView: ChartView; startDist: number; frac: number; moved: boolean }>(
    { kind: "none", startX: 0, startView: v, startDist: 0, frac: 1, moved: false },
  );
  const lastTap = useRef(0);

  function hoverAt(clientX: number) {
    const svg = svgRef.current;
    if (!svg || !model) return;
    const rect = svg.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * viewW;
    const idx = Math.floor((relX - PAD_L) / model.step);
    setHoverIdx(idx >= 0 && idx < model.slice.length ? idx : null);
  }
  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      gesture.current = { kind: "pinch", startX: 0, startView: viewRef.current, startDist: dist, frac: fracAt((pts[0].x + pts[1].x) / 2), moved: true };
    } else if (pts.length === 1 && (e.pointerType !== "mouse" || e.button === 0)) {
      gesture.current = { kind: "drag", startX: e.clientX, startY: e.clientY, startView: viewRef.current, startDist: 0, frac: 1, moved: false };
    }
  }
  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g.kind === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const factor = pinchZoomFactor(g.startDist, Math.hypot(a.x - b.x, a.y - b.y));
      setUserView(zoomView(g.startView, total, factor, g.frac));
      return;
    }
    if (g.kind === "drag" && pointers.current.has(e.pointerId)) {
      const dx = e.clientX - g.startX;
      if (!g.moved && Math.abs(dx) < 6) { if (e.pointerType === "mouse") hoverAt(e.clientX); return; }
      g.moved = true;
      const svg = svgRef.current;
      const widthPx = svg ? (svg.getBoundingClientRect().width * spanRef.current) / viewW : spanRef.current;
      setUserView(panView(g.startView, total, -(dx / Math.max(1, widthPx)) * g.startView.count));
      return;
    }
    if (e.pointerType === "mouse") hoverAt(e.clientX);
  }
  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    // A vertical scroll that began on the chart is not a tap (review v2.7 #5).
    if (g.kind === "drag" && !g.moved && Math.abs(e.clientY - (g.startY ?? e.clientY)) < 10) {
      hoverAt(e.clientX); // tap / click inspects a candle
      const now = Date.now();
      if (e.pointerType !== "mouse" && now - lastTap.current < 320) resetView();
      lastTap.current = now;
    }
    if (pointers.current.size === 0) gesture.current = { ...g, kind: "none" };
    else if (g.kind === "pinch") {
      const [rest] = [...pointers.current.values()];
      gesture.current = { kind: "drag", startX: rest.x, startView: viewRef.current, startDist: 0, frac: 1, moved: true };
    }
  }

  if (!model) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950/50 text-sm text-zinc-500">
        Not enough candle data to render chart
      </div>
    );
  }

  const { slice, x, y, histogram, volTop, series, perBar } = model;
  const plotBottom = volTop + (showVolume ? VOL_H : 0) + (showPanel ? PANEL_H : 0);
  const viewH = plotBottom + PAD_B;


  const activeIdx = clampHover(hoverIdx, slice.length) ?? slice.length - 1;
  const hover = slice[activeIdx];
  const isFull = full !== "off";
  const filled = !!fill && !isFull;
  const zoomedOut = v.count >= total;
  const btn = "inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-zinc-600 px-2 py-1 text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 max-sm:min-h-11 max-sm:min-w-11";

  return (
    <div
      ref={frameRef}
      data-testid="price-chart"
      data-fullscreen={full}
      role={full === "focus" ? "dialog" : undefined}
      aria-modal={full === "focus" ? true : undefined}
      aria-label={full === "focus" ? "Chart full screen" : undefined}
      className={
        isFull
          ? "fixed inset-0 z-[200] flex flex-col bg-zinc-950 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))] ps-[max(0.5rem,env(safe-area-inset-left))] pe-[max(0.5rem,env(safe-area-inset-right))]"
          : filled ? "flex h-full min-h-0 flex-col rounded-lg border border-zinc-800 bg-zinc-950/60 p-1"
          : "rounded-lg border border-zinc-800 bg-zinc-950/60 p-2"
      }
      style={isFull ? { height: "100dvh", width: "100vw" } : undefined}
    >
      {isFull && fsBar}
      <div className={filled ? "mb-1 flex shrink-0 flex-wrap items-center gap-1.5" : "mb-2 flex flex-wrap items-center gap-1.5"} role="toolbar" aria-label="Chart controls">
        <button type="button" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}
          className={filled ? "inline-flex min-h-6 items-center justify-center rounded border border-zinc-600 px-1.5 text-xs text-zinc-200 hover:bg-zinc-800" : btn}>
          Indicators
        </button>
        {!compact && <>
        <span className="mx-1 h-5 w-px bg-zinc-700" aria-hidden />
        <button type="button" className={btn} aria-label="Zoom in" title="Zoom in (+)" disabled={v.count <= Math.min(20, total)} onClick={() => zoomBy(1.6)}>+</button>
        <button type="button" className={btn} aria-label="Zoom out" title="Zoom out (−)" disabled={zoomedOut} onClick={() => zoomBy(1 / 1.6)}>−</button>
        <button type="button" className={btn} aria-label="Reset view" title="Reset view (0)" onClick={resetView}>Reset</button>
        <button type="button" className={btn} data-testid="chart-fullscreen"
          aria-label={isFull ? "Exit full screen" : "Full screen"} title={isFull ? "Exit full screen (Esc)" : "Full screen (F)"}
          onClick={() => (isFull ? exitFull() : void enterFull())}>
          {isFull ? "Exit full screen" : "Full screen"}
        </button>
        </>}
        <span className="ms-auto font-mono text-[11px] text-zinc-500" data-testid="chart-bars">{v.count} / {total} bars</span>
      </div>
      {projection && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5" data-testid="projection-controls">
          <div role="tablist" aria-label={t("sc.tabs")} className="flex flex-wrap items-center gap-1.5">
            {projection.paths.map((p) => (
              <button key={p.id} type="button" role="tab" data-tab={p.id} aria-selected={p.id === activeTab}
                disabled={p.candles.length === 0}
                className={`${btn} ${p.id === activeTab ? "border-cyan-400 text-cyan-200" : ""}`}
                onClick={() => { setTab(p.id); act("reset"); }}>{p.label}</button>
            ))}
          </div>
          <button type="button" className={btn} data-testid="projection-play"
            onClick={() => act(play.playing ? "pause" : "play")}>
            {t(playLabel(play, horizon))}
          </button>
        </div>
      )}
      {menuOpen && (
        <fieldset className="mb-2 grid gap-2 rounded border border-zinc-700 p-2 text-sm text-zinc-200 sm:grid-cols-2">
          <legend>Chart indicators</legend>
          {LAYER_IDS.filter((id) => !compact || (id !== "macd" && id !== "volume")).map((id) => {
            const average = id in DEFAULT_PERIODS ? id as Average : null;
            const period = average ? periods[average] : null;
            const enabled = !hidden.includes(id);
            const label = average ? (average === "sma-long" ? "SMA " : "EMA ") + period : LAYERS[id];
            return (
              <div key={id} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={enabled} onChange={(event) => updateSettings({
                    ...settings,
                    hidden: event.target.checked ? hidden.filter((layer) => layer !== id) : [...hidden, id],
                  })} />
                  {label}
                </label>
                {average && (
                  <input key={period} type="number" min={1} step={1} defaultValue={period ?? undefined}
                    aria-label={LAYERS[average] + " period"}
                    className="w-24 rounded border border-zinc-600 bg-zinc-900 px-2 py-1"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                    onBlur={(event) => {
                      const value = event.currentTarget.valueAsNumber;
                      if (validPeriod(value)) {
                        updateSettings({ ...settings, periods: { ...periods, [average]: value } });
                      } else {
                        event.currentTarget.value = String(periods[average]);
                      }
                    }} />
                )}
                {enabled && period !== null && period > klines.length && (
                  <span className="text-xs text-amber-300">Insufficient history</span>
                )}
              </div>
            );
          })}
          {OPTIN_IDS.filter((id) => !compact || (id !== "fund-ribbon" && id !== "fund-panel")).map((id) => (
            <div key={id} className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={optIns.has(id)} onChange={(event) => optIns.set(id, event.target.checked)} />
                {t(OPTIN_LABELS[id])}
              </label>
            </div>
          ))}
          <button type="button" className="justify-self-start rounded border border-zinc-600 px-2 py-1"
            onClick={() => { updateSettings(DEFAULT_SETTINGS); clearChartOptIn(); }}>Reset to defaults</button>
        </fieldset>
      )}
      <div ref={plotRef} className={isFull ? "min-h-0 flex-1" : filled ? "min-h-0 flex-1 overflow-hidden" : undefined}>
      <svg
        ref={svgRef}
        data-testid={tid("svg")}
        data-view-end={slice[slice.length - 1]?.time}
        data-view-count={v.count}
        viewBox={`0 0 ${viewW} ${viewH}`}
        className="w-full select-none"
        data-reflect={reflect ? "1" : undefined}
        style={{
          // v2.11 (WP46): "auto" (not undefined) while sized, so the property never leaves the inline style: leaving full
          // screen then gives back the exact same markup (the browser would otherwise re-add aspect-ratio after touch-action).
          // With a definite width and height, "auto" draws the same as no aspect-ratio.
          aspectRatio: size ? "auto" : `${viewW} / ${viewH}`,
          height: size ? viewH : undefined,
          touchAction: isFull ? "none" : "pan-y",
        }}
        role="img"
        tabIndex={0}
        aria-label={`Interactive candlestick chart with ${slice.length} of ${total} candles. Arrow keys inspect candles, Shift+arrows pan, plus and minus zoom, 0 resets, F toggles full screen, I reflects the price axis.`}
        onKeyDown={(event) => {
          const k = event.key;
          if (k === "ArrowLeft" && event.shiftKey) { event.preventDefault(); setUserView(panView(v, total, -Math.max(1, Math.round(v.count / 10)))); }
          else if (k === "ArrowRight" && event.shiftKey) { event.preventDefault(); setUserView(panView(v, total, Math.max(1, Math.round(v.count / 10)))); }
          else if (k === "ArrowLeft") { event.preventDefault(); setHoverIdx(Math.max(0, activeIdx - 1)); }
          else if (k === "ArrowRight") { event.preventDefault(); setHoverIdx(Math.min(slice.length - 1, activeIdx + 1)); }
          else if (k === "Home") { event.preventDefault(); setHoverIdx(0); }
          else if (k === "End") { event.preventDefault(); setHoverIdx(slice.length - 1); }
          else if (k === "+" || k === "=") { event.preventDefault(); zoomBy(1.25); }
          else if (k === "-" || k === "_") { event.preventDefault(); zoomBy(0.8); }
          else if (k === "0") { event.preventDefault(); resetView(); }
          else if (k === "i" || k === "I") { event.preventDefault(); optIns.set("reflect", !optIns.has("reflect")); }
          else if (k === "f" || k === "F") { event.preventDefault(); if (isFull) exitFull(); else void enterFull(); }
        }}
        onMouseLeave={() => { if (gesture.current.kind === "none") setHoverIdx(null); }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(e) => { pointers.current.delete(e.pointerId); if (pointers.current.size === 0) gesture.current = { ...gesture.current, kind: "none" }; }}
        onDoubleClick={resetView}
      >
        {layers}
        {reflect && (
          <g data-testid="reflect-badge" pointerEvents="none">
            <rect x={PAD_L + 4} y={PAD_T + 4} width={72} height={16} rx={3} fill="var(--color-zinc-900)" stroke="var(--color-zinc-600)" strokeWidth={1} opacity={0.9} />
            <text x={PAD_L + 40} y={PAD_T + 15.5} textAnchor="middle" fill="var(--color-zinc-300)" fontSize={10} fontFamily="ui-monospace, monospace">{t("chart.reflected")}</text>
          </g>
        )}
        {simStatic}
        {simCandles}
        {linkStatic}
        {linkGuide}
        {hover && (
          <g>
            <line x1={x(activeIdx)} y1={PAD_T} x2={x(activeIdx)} y2={plotBottom} stroke="var(--color-zinc-600)" strokeWidth={1} strokeDasharray="3 3" />
            <line x1={PAD_L} y1={y(hover.close)} x2={PAD_L + chartW} y2={y(hover.close)} stroke="var(--color-zinc-600)" strokeWidth={1} strokeDasharray="3 3" />
          </g>
        )}
      </svg>
      </div>
      {(showRibbon || showPanel) && fundTrendNote && <p className="mt-1 px-1 text-[10px] text-zinc-500" data-testid="fund-trend-note">{fundTrendNote}</p>}
      {showPanel && panelNote && <p className="mt-1 px-1 text-[10px] text-zinc-500" data-testid="fund-panel-note">{panelNote}</p>}
      {anyStudy && (
        <p className="mt-1 px-1 text-[10px] text-zinc-500" data-testid="study-notes">
          {[t("chart.studiesNote"), ...studyNotes(studies, (key) => t(key))].join(" · ")}
        </p>
      )}

      <div className={filled ? "mt-0.5 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11px]" : "mt-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11px]"}>
        {!filled && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {series.map((s, i) => (
            <span key={i} className="flex items-center gap-1.5 text-zinc-400">
              <span className="inline-block h-2 w-3 rounded-sm" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
          {showBollinger && <span className="flex items-center gap-1.5 text-zinc-400">
            <span className="inline-block h-2 w-3 rounded-sm border border-emerald-400/50 bg-emerald-400/10" />
            BB 20/2
          </span>}
          {showMacd && <span className="flex items-center gap-1.5 text-zinc-400">
            <span className="inline-block h-2 w-3 rounded-sm bg-emerald-400/70" />
            MACD hist
          </span>}
        </div>}
        {hover && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-zinc-300" aria-live="polite" data-testid="chart-readout">
            <span className="text-zinc-500">{fmtTime(hover.time)}{perBar > 1 ? ` · ${perBar} bars per candle` : ""}</span>
            <span className="text-zinc-500">O</span><span>{formatPrice(hover.open)}</span>
            <span className="text-zinc-500">H</span><span className="text-emerald-400">{formatPrice(hover.high)}</span>
            <span className="text-zinc-500">L</span><span className="text-rose-400">{formatPrice(hover.low)}</span>
            <span className="text-zinc-500">C</span><span>{formatPrice(hover.close)}</span>
            {model.ha && <>
              <span className="text-zinc-500">HA O</span><span>{formatPrice(model.ha[activeIdx].open)}</span>
              <span className="text-zinc-500">H</span><span>{formatPrice(model.ha[activeIdx].high)}</span>
              <span className="text-zinc-500">L</span><span>{formatPrice(model.ha[activeIdx].low)}</span>
              <span className="text-zinc-500">C</span><span>{formatPrice(model.ha[activeIdx].close)}</span>
            </>}
            <span className="text-zinc-500">V</span><span>{fmtVol(hover.volume)}</span>
            {showMacd && <><span className="text-zinc-500">H</span><span className={(histogram[activeIdx]?.histogram ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}>{fmtSigned(histogram[activeIdx]?.histogram)}</span></>}
          </div>
        )}
      </div>
      {!isFull && !compact && (
        <p className="mt-1 px-1 text-[10px] text-zinc-600">
          Tap or hover to inspect · pinch or Ctrl/⌘ + scroll to zoom · drag to pan · double-tap to reset · F for full screen.
        </p>
      )}
    </div>
  );
}

/* ---- tiny formatters ---- */
export function fmtAxis(p: number): string {
  const a = Math.abs(p);
  if (a >= 1000) return (p / 1000).toFixed(1) + "k";
  if (a >= 1) return p.toFixed(2);
  if (a >= 0.01) return p.toFixed(4);
  return p.toExponential(2);
}
export function fmtNum(p: number): string {
  if (p >= 1000) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(4);
  if (p >= 0.01) return p.toFixed(5);
  return p.toExponential(3);
}
function fmtSigned(v: number | undefined): string {
  if (v == null || isNaN(v)) return "--";
  const sign = v >= 0 ? "+" : "";
  if (Math.abs(v) >= 1) return sign + v.toFixed(4);
  if (Math.abs(v) >= 0.01) return sign + v.toFixed(5);
  return sign + v.toExponential(2);
}
function fmtVol(v: number): string {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
  if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(2) + "K";
  return v.toFixed(2);
}
function fmtTime(t: number): string {
  const d = new Date(t);
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}
