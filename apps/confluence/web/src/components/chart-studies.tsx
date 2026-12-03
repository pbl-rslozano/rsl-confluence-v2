/**
 * chart-studies.tsx — drawing for the four chart studies (ADR-0022): SuperTrend arrows, Darvas boxes, Auto Fibonacci
 * and the Elliott impulse at three swing sizes. Display only: nothing here votes, logs, alerts or changes the score.
 *
 * Every study is computed on the full series of REAL closed candles (also when Heikin-Ashi is on), once per data or
 * toggle change (`computeStudies`), then drawn for the current view. Each study is drawn only from the bar on which
 * it became known, so stepping forward in time never changes anything already drawn. A study that is off renders
 * nothing (no empty group, no clip path), so the chart returns byte for byte to its default.
 */
import type { ReactNode } from "react";
import type { Kline } from "@/lib/indicators";
import { supertrendSeries, type SupertrendSeries } from "@/lib/supertrend";
import { darvasBoxes, type DarvasResult } from "@/lib/darvas";
import { fibGrids, FIB_LEVELS, FIB_PHONE_LEVELS, type FibResult } from "@/lib/fibonacci";
import { elliottAllSizes, ELLIOTT_LABELS, type ElliottCount } from "@/lib/elliott";
import { barInterval, type SwingSize } from "@/lib/swings";
import { bucketPos, spanRect } from "@/lib/chart-geometry";

export const STUDY_IDS = ["supertrend", "darvas", "fib", "elliott"] as const;
export type StudyId = (typeof STUDY_IDS)[number];

export interface Studies {
  st: SupertrendSeries | null;
  dv: DarvasResult | null;
  fib: FibResult | null;
  ew: Record<SwingSize, ElliottCount[]> | null;
}

export const NO_STUDIES: Studies = { st: null, dv: null, fib: null, ew: null };

export function computeStudies(klines: Kline[], on: Record<StudyId, boolean>): Studies {
  if (!on.supertrend && !on.darvas && !on.fib && !on.elliott) return NO_STUDIES;
  const iv = barInterval(klines);
  return {
    st: on.supertrend ? supertrendSeries(klines) : null,
    dv: on.darvas ? darvasBoxes(klines, iv) : null,
    fib: on.fib ? fibGrids(klines, iv) : null,
    ew: on.elliott ? elliottAllSizes(klines, iv) : null,
  };
}

/** Prices the studies add to the visible price range: Darvas box edges and the SuperTrend line in view. */
export function* studyRange(s: Studies, start: number, end: number, total: number): Generator<number> {
  if (s.dv) for (const b of s.dv.boxes) {
    if (b.confirmedAt < end && (b.endedAt ?? total - 1) >= start) { yield b.top; yield b.bottom; }
  }
  if (s.st) for (let g = Math.max(0, start); g < end; g++) if (Number.isFinite(s.st.line[g])) yield s.st.line[g];
}

export interface StudyGeometry {
  klines: Kline[];
  start: number;
  /** Real bars in view (slice length) and bars per drawn candle. */
  n: number;
  k: number;
  ends: number[];
  /** Drawn candles in view (highs and lows of each bucket). */
  bars: { high: number; low: number; time: number }[];
  x: (i: number) => number;
  y: (p: number) => number;
  step: number;
  top: number;
  height: number;
  left: number;
  /** Width of the real-bar plot (ends at the "now" line; projection slots excluded). */
  plotW: number;
}

export interface StudyText {
  t: (key: string) => string;
  formatPrice: (p: number) => string;
  formatTime: (t: number) => string;
  phone: boolean;
}

// Mid-tone colours that read on both the dark and the light theme.
const COLOURS = { up: "#34d399", down: "#fb7185", darvas: "#0ea5e9", fib: "#ca8a04", elliott: "#a855f7", pending: "#a1a1aa" } as const;

/** Screen x of a series bar (fractional outside the view; the clip cuts it). */
function xOf(g: StudyGeometry, idx: number): number {
  return g.x(bucketPos(idx - g.start, g.n, g.k));
}

/** +1 when a higher price is lower on screen (Reflect view), -1 normally: the screen direction of "price up". */
function upward(g: StudyGeometry): number {
  return g.y(1) < g.y(0) ? -1 : 1;
}

function arrow(xc: number, base: number, tip: number): string {
  return `M${xc.toFixed(1)},${tip.toFixed(1)} L${(xc - 4).toFixed(1)},${base.toFixed(1)} L${(xc + 4).toFixed(1)},${base.toFixed(1)} Z`;
}

/** Darvas boxes: drawn under the candles. */
export function darvasLayer(s: Studies, g: StudyGeometry, txt: StudyText, clipId: string): ReactNode {
  if (!s.dv) return null;
  const end = g.start + g.n;
  const last = g.klines.length - 1;
  const up = upward(g);
  const shown = s.dv.boxes.filter((b) => b.confirmedAt < end && (b.endedAt ?? last) >= g.start);
  return (
    <g data-study="darvas" data-from={g.klines[g.start]?.time} clipPath={`url(#${clipId})`}>
      {shown.map((b) => {
        const from = Math.max(b.confirmedAt, g.start), to = Math.min(b.endedAt ?? last, end - 1);
        const x1 = xOf(g, from) - g.step / 2, x2 = xOf(g, to) + g.step / 2;
        const r = spanRect(g.y(b.top), g.y(b.bottom));
        const tip = `${txt.t("chart.dvBox")} · ${txt.formatPrice(b.top)} – ${txt.formatPrice(b.bottom)} · ${txt.formatTime(g.klines[b.confirmedAt].time)}`;
        const ended = b.endedAt !== null && b.endedAt < end && b.endedAt >= g.start && (b.end === "up" || b.end === "down");
        const xe = ended ? xOf(g, b.endedAt!) : 0;
        return (
          <g key={b.confirmedAt} data-box={b.end ?? "active"} data-sig={`dv|${g.klines[b.confirmedAt].time}|${b.top}|${b.bottom}`} data-tend={g.klines[b.endedAt ?? last].time}>
            <rect x={x1} y={r.y} width={Math.max(1, x2 - x1)} height={Math.max(1, r.h)} fill={COLOURS.darvas} fillOpacity={0.08}
              stroke={COLOURS.darvas} strokeOpacity={0.55} strokeWidth={1}>
              <title>{tip}</title>
            </rect>
            {ended && b.end === "up" && (
              <path d={arrow(xe, g.y(b.top) + up * 4, g.y(b.top) + up * 11)} fill={COLOURS.up} role="img" aria-label={txt.t("chart.dvUp")}>
                <title>{`${txt.t("chart.dvUp")} · ${txt.formatTime(g.klines[b.endedAt!].time)}`}</title>
              </path>
            )}
            {ended && b.end === "down" && (
              <path d={arrow(xe, g.y(b.bottom) - up * 4, g.y(b.bottom) - up * 11)} fill={COLOURS.down} role="img" aria-label={txt.t("chart.dvDown")}>
                <title>{`${txt.t("chart.dvDown")} · ${txt.formatTime(g.klines[b.endedAt!].time)}`}</title>
              </path>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** SuperTrend line, Auto Fibonacci and Elliott: drawn over the candles. */
export function overLayers(s: Studies, g: StudyGeometry, txt: StudyText, clipId: string): ReactNode {
  return (
    <>
      {s.fib && fibLayer(s.fib, g, txt, clipId)}
      {s.st && supertrendLayer(s.st, g, txt, clipId)}
      {s.ew && elliottLayer(s.ew, g, txt, clipId)}
    </>
  );
}

function supertrendLayer(st: SupertrendSeries, g: StudyGeometry, txt: StudyText, clipId: string): ReactNode {
  const up = upward(g);
  const segs: { d: string; dir: 1 | -1 }[] = [];
  const marks: ReactNode[] = [];
  let cur: { d: string; dir: 1 | -1 } | null = null;
  let prevEnd = g.start - 1;
  for (let b = 0; b < g.ends.length; b++) {
    const e = g.start + g.ends[b];
    const dir = st.dir[e];
    const val = st.line[e];
    if (dir === 0 || !Number.isFinite(val)) { cur = null; prevEnd = e; continue; }
    // Drawn flips inside this bucket (after warm-up, never the seed).
    let nFlips = 0;
    for (const f of st.flips) if (f.idx > prevEnd && f.idx <= e && f.idx >= st.warmupEnd) nFlips++;
    const before = prevEnd >= 0 ? st.dir[prevEnd] : 0;
    const xb = g.x(b), yv = g.y(val);
    if (!cur || cur.dir !== dir) {
      cur = { d: `M${xb.toFixed(1)},${yv.toFixed(1)}`, dir };
      segs.push(cur);
    } else cur.d += ` L${xb.toFixed(1)},${yv.toFixed(1)}`;
    if (nFlips > 0) {
      const bar = g.bars[b];
      const when = txt.formatTime(g.klines[e].time);
      if (before !== 0 && before !== dir) {
        const label = dir === 1 ? txt.t("chart.stUp") : txt.t("chart.stDown");
        const base = dir === 1 ? g.y(bar.low) - up * 5 : g.y(bar.high) + up * 5;
        const tip = dir === 1 ? base + up * 8 : base - up * 8;
        marks.push(
          <path key={`a${b}`} data-st={dir === 1 ? "up" : "down"} data-sig={g.k === 1 ? `st|${g.klines[e].time}|${dir}` : undefined} data-tend={g.k === 1 ? g.klines[e].time : undefined} d={arrow(xb, base, tip)}
            fill={dir === 1 ? COLOURS.up : COLOURS.down} role="img" aria-label={label}>
            <title>{`${label} · ${when}`}</title>
          </path>,
        );
      } else {
        const label = txt.t("chart.stWhipsaw");
        const yt = g.y(bar.high) + up * 6;
        marks.push(
          <line key={`w${b}`} data-st="whipsaw" x1={xb - 3} x2={xb + 3} y1={yt} y2={yt} stroke={COLOURS.pending} strokeWidth={1.5} role="img" aria-label={label}>
            <title>{`${label} · ${when}`}</title>
          </line>,
        );
      }
    }
    prevEnd = e;
  }
  return (
    <g data-study="supertrend" data-from={g.klines[g.start]?.time} clipPath={`url(#${clipId})`}>
      {segs.map((sg, i) => (
        <path key={`s${i}`} d={sg.d} fill="none" stroke={sg.dir === 1 ? COLOURS.up : COLOURS.down} strokeWidth={1.4} opacity={0.7} />
      ))}
      {marks}
    </g>
  );
}

function fibLayer(fib: FibResult, g: StudyGeometry, txt: StudyText, clipId: string): ReactNode {
  const end = g.start + g.n;
  const levels = txt.phone ? FIB_PHONE_LEVELS : FIB_LEVELS;
  const shown = fib.grids.filter((gr) => gr.from < end && gr.to >= g.start);
  const yTop = g.top, yBot = g.top + g.height;
  const edge: ReactNode[] = [];
  return (
    <g data-study="fib" data-from={g.klines[g.start]?.time} clipPath={`url(#${clipId})`}>
      {shown.map((gr) => {
        const x1 = xOf(g, Math.max(gr.from, g.start)) - g.step / 2;
        const x2 = xOf(g, Math.min(gr.to, end - 1)) + g.step / 2;
        const op = gr.current ? 0.75 : 0.28;
        const legTip = `${txt.t("chart.fibLeg")} · ${txt.formatTime(gr.a.time)} → ${txt.formatTime(gr.b.time)} · ${txt.t("chart.ewConfirmed")} ${txt.formatTime(g.klines[gr.b.confirmedAt].time)}`;
        return (
          <g key={gr.from} data-fib={gr.current ? "current" : "past"} data-sig={`fib|${gr.a.time}|${gr.b.time}|${g.klines[gr.from].time}|${gr.prices.join(",")}`} data-tend={g.klines[gr.to].time}>
            {levels.map((r) => {
              const p = gr.prices[FIB_LEVELS.indexOf(r as (typeof FIB_LEVELS)[number])];
              const yl = g.y(p);
              const pct = (r * 100).toFixed(1).replace(/\.0$/, "");
              if (gr.current && (yl < yTop || yl > yBot)) {
                const above = yl < yTop;
                edge.push(
                  <text key={`e${pct}`} data-fib-edge={pct} x={g.left + g.plotW - 4} y={above ? yTop + 10 : yBot - 3} textAnchor="end" fontSize={9}
                    fill={COLOURS.fib} opacity={0.85} fontFamily="ui-monospace, monospace">{`${above ? "↑" : "↓"} ${pct}`}<title>{`${pct} % · ${txt.formatPrice(p)}`}</title></text>,
                );
                return null;
              }
              return (
                <g key={pct}>
                  <line x1={x1} x2={x2} y1={yl} y2={yl} stroke={COLOURS.fib} strokeWidth={1} opacity={op} strokeDasharray={r === 0 || r === 1 ? undefined : "4 3"}>
                    <title>{`${pct} % · ${txt.formatPrice(p)}`}</title>
                  </line>
                  {gr.current && (
                    <text x={x2 - 3} y={yl - 2} textAnchor="end" fontSize={9} fill={COLOURS.fib} opacity={0.9} fontFamily="ui-monospace, monospace">{pct}</text>
                  )}
                </g>
              );
            })}
            {gr.current && (
              <g data-fib-leg="1">
                <line x1={xOf(g, gr.a.idx)} y1={g.y(gr.a.price)} x2={xOf(g, gr.b.idx)} y2={g.y(gr.b.price)} stroke={COLOURS.fib} strokeWidth={1} opacity={0.5}>
                  <title>{legTip}</title>
                </line>
                <circle cx={xOf(g, gr.a.idx)} cy={g.y(gr.a.price)} r={2.5} fill={COLOURS.fib}><title>{legTip}</title></circle>
                <circle cx={xOf(g, gr.b.idx)} cy={g.y(gr.b.price)} r={2.5} fill={COLOURS.fib}><title>{legTip}</title></circle>
              </g>
            )}
          </g>
        );
      })}
      {fib.pendingLeg && fib.pendingLeg.idx >= g.start && (
        <line data-fib-pending="1" x1={xOf(g, fib.pendingLeg.from.idx)} y1={g.y(fib.pendingLeg.from.price)} x2={xOf(g, fib.pendingLeg.idx)} y2={g.y(fib.pendingLeg.price)}
          stroke={COLOURS.pending} strokeWidth={1} strokeDasharray="2 3" opacity={0.8}>
          <title>{txt.t("chart.pendingLeg")}</title>
        </line>
      )}
      {edge}
    </g>
  );
}

const EW_WIDTH: Record<SwingSize, number> = { small: 1, medium: 1.5, large: 2.2 };
const EW_FONT: Record<SwingSize, number> = { small: 9, medium: 10, large: 11 };

function elliottLayer(ew: Record<SwingSize, ElliottCount[]>, g: StudyGeometry, txt: StudyText, clipId: string): ReactNode {
  const end = g.start + g.n;
  const up = upward(g);
  // Phones and zoomed-out views (several bars per candle) show the medium size only.
  const sizes: SwingSize[] = txt.phone || g.k > 1 ? ["medium"] : ["large", "medium", "small"];
  return (
    <g data-study="elliott" data-from={g.klines[g.start]?.time} clipPath={`url(#${clipId})`}>
      {sizes.flatMap((size) => ew[size]
        .filter((c) => c.points[0].idx < end && c.points[5].idx >= g.start && c.detectedAt < end)
        .map((c) => {
          const pts = c.points.map((p) => ({ x: xOf(g, p.idx), y: g.y(p.price), hi: p.kind === "H" }));
          const tip = `${txt.t("chart.ewTip")} · ${txt.t("chart.ewConfirmed")} ${txt.formatTime(g.klines[c.detectedAt].time)}`;
          return (
            <g key={`${size}${c.detectedAt}`} data-ew={size} data-ew-dir={c.dir} opacity={0.85}
              data-sig={`ew|${size}|${c.points.map((p) => `${p.time}:${p.price}`).join(",")}|${g.klines[c.detectedAt].time}`} data-tend={c.points[5].time}>
              <title>{tip}</title>
              <polyline points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} fill="none" stroke={COLOURS.elliott} strokeWidth={EW_WIDTH[size]} />
              {pts.slice(1).map((p, i) => (
                <text key={i} x={p.x} y={p.hi ? p.y + up * 4 : p.y - up * 11} textAnchor="middle" fontSize={EW_FONT[size]} fill={COLOURS.elliott}
                  fontFamily="ui-monospace, monospace">{ELLIOTT_LABELS[size][i]}</text>
              ))}
            </g>
          );
        }))}
    </g>
  );
}

/** Muted notes under the chart for studies that have nothing to draw yet. */
export function studyNotes(s: Studies, t: (key: string) => string): string[] {
  const out: string[] = [];
  if (s.st && s.st.firstValid < 0) out.push(t("chart.stWarmup"));
  if (s.dv && s.dv.boxes.length === 0 && s.dv.insufficient) out.push(t("chart.dvShort"));
  if (s.fib && s.fib.grids.length === 0) out.push(t("chart.swingsNone"));
  if (s.ew && !s.ew.small.length && !s.ew.medium.length && !s.ew.large.length) out.push(t("chart.ewNone"));
  return out;
}
