"use client";
/**
 * fear-greed.tsx — v2.8 WP29 (Task 2): the collapsed Crypto Fear & Greed widget.
 *
 * Context only: nothing here reaches scoring, the ledger, alerts or any paper-trading rule.
 * The chip (FearGreedToggle) sits at the end of the counts line; the panel (FearGreedPanel) is mounted only while open.
 * Fetch gate: `api.alternative.me` is contacted only by the open panel — the cache shows at once, a fetch follows when
 * there is no cache or it is older than an hour, the panel re-checks every 15 minutes while open but fetches again only when the data
 * is stale AND the last attempt was an hour or more ago (shouldFetch: a failing source is tried at most once an hour), and closing aborts.
 * A collapsed widget makes no request (not even on hover). Alternative.me's terms: the source is named right next to the gauge.
 * Every provider value is rendered as text (no innerHTML). The gauge is not mirrored in right-to-left languages
 * (0 is on the left everywhere, as on Alternative.me); the 31-day history reads oldest -> newest in reading order, so it is.
 * v2.11 (WP49): the panel sits in the context strip (page.tsx) beside the Market dominance card — half the row from 1024 px,
 * stacked under it below — and the strip, not the panel, holds the 15 vh (phone) / 55 vh height limit and the top border.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { getLanguage } from "@rsl/core-kit/core/rsl-i18n.js";
import { useRsl } from "@/rsl/RslContext";
import { labelsToShow, readShowValues, writeShowValues } from "@/lib/fng-labels";
import { FNG_COLORS, FNG_COLORS_LIGHT, fetchFng, fngBand, fngHistoryStats, hasHistory, isFngFresh, loadFngCache, saveFngCache, shouldFetch, type FngBand, type FngData, type FngPort } from "@/lib/fear-greed";

export const FNG_OPEN_KEY = "fng.open";
export const FNG_PAGE_URL = "https://alternative.me/crypto/fear-and-greed-index/";
const RECHECK_MS = 15 * 60_000;
const BANDS: FngBand[] = ["extremeFear", "fear", "neutral", "greed", "extremeGreed"];

let openCache: boolean | null = null;
const openListeners = new Set<() => void>();
const readOpen = (): boolean => { try { return localStorage.getItem(FNG_OPEN_KEY) === "1"; } catch { return false; } };
const openSnapshot = (): boolean => (openCache ??= readOpen());
const subscribeOpen = (l: () => void) => { openListeners.add(l); return () => { openListeners.delete(l); }; };

/**
 * Open state, remembered per device (try/catch: the widget works for the session when storage is blocked). The server snapshot is
 * "closed", so the static page hydrates the same everywhere and then reads the stored choice.
 */
export function useFngOpen(): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(subscribeOpen, openSnapshot, () => false);
  const set = useCallback((next: boolean) => {
    openCache = next;
    try { localStorage.setItem(FNG_OPEN_KEY, next ? "1" : "0"); } catch { /* ignore */ }
    for (const l of [...openListeners]) l();
  }, []);
  return [open, set];
}

/** v2.11 final review (M-9): the chip opens the whole context strip, so its name covers both cards (visible text kept). */
export function FearGreedToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useRsl();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      data-testid="fng-toggle"
      aria-expanded={open}
      aria-controls="context-strip"
      aria-label={t("fng.toggleLabel")}
      title={t("fng.toggleLabel")}
      onClick={onToggle}
      className="relative ms-auto inline-flex h-4 shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-0 text-[10px] tracking-normal after:absolute after:-inset-x-1 after:-inset-y-[5px] after:content-[''] sm:gap-1 sm:px-1 sm:text-[11px] sm:tracking-wider uppercase text-zinc-400 hover:text-zinc-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
    >
      <span>{t("fng.toggle")}</span>
      <Chevron className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
    </button>
  );
}

/** --fng-c is the dark-theme colour, --fng-l the precomputed light-theme one (globals.css picks by theme; no color-mix). */
const css = (b: FngBand) => ({ ["--fng-c" as string]: FNG_COLORS[b], ["--fng-l" as string]: FNG_COLORS_LIGHT[b] }) as React.CSSProperties;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Provenance (WP29): the GCMDSI kit is the owner's own earlier app (rsLozano); no third-party licence applies.
/**
 * Port of the kit's gaugeSvg geometry (arc radius 119, needle 90, pivot 160,155), 0 on the left. The viewBox is 30 px taller than the kit's
 * (320 x 240) so the value, band and date sit below the pivot: in the kit the needle runs through the value for mid-range readings.
 * v2.11 (WP47, owner 27 Dec 2026 "reduce the size"): from sm up the gauge is 160 x 104 px (aspect 320/208 crops the strip under the
 * value, whose baseline is at y 198) and shows only the value (20 px rendered). The band label, "Updated" and the 0 / 100 end labels
 * would render at 7, 5.5 and 5 px there, so they stay hidden at every width: the band and date are HTML text in the title line (sm up)
 * and in the readout (phone), and the gauge's aria-label carries value, band and date.
 */
function Gauge({ value, band, label, updated, ariaLabel }: { value: number; band: FngBand; label: string; updated: string; ariaLabel: string }) {
  const polar = (angle: number, r: number): [number, number] => [160 + r * Math.cos(angle), 155 - r * Math.sin(angle)];
  const stops = [0, 25, 45, 56, 76, 100];
  const needle = polar(Math.PI * (1 - value / 100), 90);
  const txt = (extra: object) => ({ fontFamily: "Arial, sans-serif", textAnchor: "middle" as const, ...extra });
  return (
    <svg data-testid="fng-gauge" role="img" aria-label={ariaLabel} viewBox="0 0 320 240" preserveAspectRatio="xMidYMin slice" className="aspect-[320/180] h-auto w-full max-w-[120px] sm:aspect-[320/208] sm:max-w-[160px]">
      <path d="M 41 155 A 119 119 0 0 1 279 155" fill="none" strokeWidth={16} style={{ stroke: "var(--color-zinc-700)" }} />
      {BANDS.map((b, i) => {
        const p = polar(Math.PI * (1 - stops[i] / 100), 119);
        const q = polar(Math.PI * (1 - stops[i + 1] / 100), 119);
        return <path key={b} className="fng-stroke" style={css(b)} d={`M ${p[0].toFixed(2)} ${p[1].toFixed(2)} A 119 119 0 0 1 ${q[0].toFixed(2)} ${q[1].toFixed(2)}`} fill="none" strokeWidth={15} strokeLinecap="butt" />;
      })}
      <line x1={160} y1={155} x2={needle[0]} y2={needle[1]} strokeWidth={3.5} strokeLinecap="round" style={{ stroke: "var(--color-zinc-100)" }} />
      <circle cx={160} cy={155} r={6.4} style={{ fill: "var(--color-zinc-100)" }} />
      <text x={160} y={198} fontSize={40} fontWeight={700} className="max-sm:hidden" style={txt({ fill: "var(--color-zinc-50)" })}>{value}</text>
      <text x={160} y={216} fontSize={14} fontWeight={700} className="fng-fill hidden" style={{ ...css(band), ...txt({}) }}>{label}</text>
      <text x={38} y={177} fontSize={10} className="hidden" style={txt({ fill: "var(--color-zinc-400)" })}>0</text>
      <text x={280} y={177} fontSize={10} className="hidden" style={txt({ fill: "var(--color-zinc-400)" })}>100</text>
      <text x={160} y={234} fontSize={11} className="hidden" style={txt({ fill: "var(--color-zinc-400)" })}>{updated}</text>
    </svg>
  );
}

/**
 * v2.11 (WP47): each bar's index value (0–100, an integer, never "%") as HTML text in its own row above the bars, so it is not
 * stretched with the bar SVG (preserveAspectRatio="none"). Hidden from screen readers: the chart's text alternative already reads
 * the values. A label's centre is its bar's centre (the same mirrored index in RTL; the outermost labels move inward by at most a few
 * px to stay inside the row); labels are thinned on narrow widths so none
 * overlap, and the newest is always shown (lib/fng-labels.ts). Display only: it never changes a signal.
 */
function ValueRow({ data, rtl }: { data: FngData; rtl: boolean }) {
  const pts = data.points;
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const show = width > 0 ? labelsToShow(pts.length, width) : [];
  return (
    <div ref={ref} data-testid="fng-values" aria-hidden="true" className="relative h-[14px] text-[11px] leading-[14px] tabular-nums text-zinc-300">
      {show.map((i) => {
        const p = pts[i];
        const pos = ((rtl ? pts.length - 1 - i : i) + 0.5) / pts.length;
        const text = String(Math.round(p.value));
        const half = `${(text.length * 3.4 + 1).toFixed(1)}px`; // ≈ half the label's width (11 px tabular digits) + 1 px
        // Centred over its bar; the first and last labels are nudged inward just enough to stay inside the row (no sideways scroll).
        return (
          <span key={p.t} data-day={isoDay(p.t)} className="absolute top-0 -translate-x-1/2 whitespace-nowrap" style={{ left: `clamp(${half}, ${(pos * 100).toFixed(4)}%, calc(100% - ${half}))` }}>
            {text}
          </span>
        );
      })}
    </div>
  );
}

/**
 * v2.11 (WP47): the "Show values" switch. Two copies are rendered with one state (sm up: end of the title line; phone: end of the
 * caption/note row, because the heading is screen-reader-only there); exactly one is displayed at each width. The visible part is
 * 16 px tall and wider than 24 px; the ::after inset adds 5 px above and below (none sideways, so it never widens the panel) for a hit area of at least 24 x 24 CSS px (WCAG 2.2 SC 2.5.8).
 */
function ValuesSwitch({ on, onChange, label, help, className }: { on: boolean; onChange: (on: boolean) => void; label: string; help: string; className: string }) {
  const helpId = useId();
  return (
    <span className={className}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-describedby={helpId}
        data-testid="fng-values-switch"
        title={help}
        onClick={() => onChange(!on)}
        className="relative inline-flex h-4 items-center gap-1.5 whitespace-nowrap rounded text-[11px] text-zinc-300 after:absolute after:inset-x-0 after:-inset-y-[5px] after:content-[''] hover:text-zinc-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400"
      >
        <span aria-hidden="true" className={`relative inline-block h-3 w-6 shrink-0 rounded-full border transition-colors ${on ? "border-cyan-400 bg-cyan-400/30" : "border-zinc-500 bg-transparent"}`}>
          <span className={`absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full transition-[inset-inline-start] ${on ? "bg-cyan-300" : "bg-zinc-400"}`} style={{ insetInlineStart: on ? "13px" : "1px" }} />
        </span>
        <span>{label}</span>
      </button>
      <span id={helpId} className="sr-only">{help}</span>
    </span>
  );
}

/** The last (up to 31) daily values as bars, one per UTC day. In RTL the oldest bar is on the right, so it reads in order. */
function History({ data, rtl, summary, fmt, showValues }: { data: FngData; rtl: boolean; summary: string; fmt: (ms: number) => string; showValues: boolean }) {
  const pts = data.points;
  const W = 310, H = 90, step = W / pts.length, bw = Math.max(2, step - 2);
  return (
    <div>
      {showValues && <ValueRow data={data} rtl={rtl} />}
      <svg data-testid="fng-history" role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-14 w-full sm:h-16">
        <line x1={0} y1={H - 0.5} x2={W} y2={H - 0.5} strokeWidth={1} vectorEffect="non-scaling-stroke" style={{ stroke: "var(--color-zinc-700)" }} />
        {pts.map((p, i) => {
          const h = Math.max(1.5, (p.value / 100) * (H - 2));
          const x = (rtl ? pts.length - 1 - i : i) * step + (step - bw) / 2;
          return (
            <rect key={p.t} data-day={isoDay(p.t)} x={x} y={H - 1 - h} width={bw} height={h} rx={1} className="fng-fill" style={css(p.band)} opacity={i === pts.length - 1 ? 1 : 0.75}>
              <title>{`${fmt(p.t)}: ${p.value}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="mt-0.5 flex justify-between text-[11px] text-zinc-500">
        <span>{fmt(pts[0].t)}</span>
        <span>{fmt(pts[pts.length - 1].t)}</span>
      </div>
    </div>
  );
}

/** Mounted only while the widget is open: mounting is "open", unmounting is "closed" (the effect cleanup aborts the request). */
export function FearGreedPanel({ port }: { port: FngPort }) {
  const rsl = useRsl();
  const { t } = rsl;
  const rtl = getLanguage(rsl.lang)?.dir === "rtl";
  const [data, setData] = useState<FngData | null>(null);
  const [failed, setFailed] = useState(false);
  const [showValues, setShowValues] = useState<boolean>(() => readShowValues());
  const toggleValues = useCallback((on: boolean) => { setShowValues(on); writeShowValues(on); }, []);
  const latest = useRef<FngData | null>(null);
  const lastAttempt = useRef<number | null>(null); // when the last request started (a failing source is retried at most once an hour)
  const [, tick] = useState(0);

  useEffect(() => {
    const ac = new AbortController(); // one per effect run: a strict-mode remount aborts the first run before it can fetch
    const check = async (initial: boolean) => {
      if (initial) {
        const cached = await loadFngCache(port, Date.now());
        if (ac.signal.aborted) return;
        if (cached) { latest.current = cached; setData(cached); }
      }
      const now = Date.now();
      if (!shouldFetch(latest.current, lastAttempt.current, now, initial)) return;
      lastAttempt.current = now;
      try {
        const fresh = await fetchFng(ac.signal);
        if (ac.signal.aborted) return;
        try { await saveFngCache(port, fresh); } catch { /* the value still shows; the next open fetches again */ }
        if (ac.signal.aborted) return;
        latest.current = fresh;
        setData(fresh);
        setFailed(false);
      } catch {
        if (!ac.signal.aborted) setFailed(true);
      }
    };
    void check(true);
    const id = setInterval(() => { tick((n) => n + 1); void check(false); }, RECHECK_MS);
    return () => { ac.abort(); clearInterval(id); };
  }, [port]);

  const fmt = (ms: number) => rsl.i18n.formatDate(ms, { dateStyle: "medium", timeZone: "UTC" }); // an observation day at 00:00 UTC: never the previous day
  const newest = data ? data.points[data.points.length - 1] : null;
  const band = newest ? fngBand(newest.value) : null; // the UI label follows the value, never provider text
  const date = newest ? fmt(newest.t) : "";
  const bandLabel = band ? t(`fng.band.${band}`) : "";
  const stale = !!data && failed && !isFngFresh(data, Date.now());

  return (
    <section
      id="fng-panel"
      data-testid="fng-panel"
      role="region"
      aria-labelledby="fng-title"
      className="min-w-0 py-1 text-xs sm:py-1.5 text-zinc-300"
    >
      {/* From sm up the title line carries the band and date (the gauge shows only the value there) and the Show values switch. */}
      <div className="sm:mb-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-x-2">
        <h2 id="fng-title" className="sr-only text-sm sm:not-sr-only font-semibold text-zinc-100">{t("fng.title")}</h2>
        {data && newest && band && (
          <p data-testid="fng-title-facts" aria-hidden="true" className="hidden text-xs text-zinc-300 sm:inline-flex sm:items-center sm:gap-1.5">
            <svg viewBox="0 0 8 8" className="h-2 w-2 shrink-0"><circle cx={4} cy={4} r={4} className="fng-fill" style={css(band)} /></svg>
            <span>{bandLabel} · {t("fng.updated", { date })}</span>
          </p>
        )}
        {data && newest && band && hasHistory(data) && (
          <ValuesSwitch on={showValues} onChange={toggleValues} label={t("fng.showValues")} help={t("fng.showValuesHelp")} className="hidden sm:ms-auto sm:inline-flex" />
        )}
      </div>
      {!data && !failed && <p role="status" className="text-zinc-400">{t("fng.loading")}</p>}
      {!data && failed && <p role="status" className="text-zinc-400">{t("fng.unavailable")}</p>}
      {data && newest && band && (
        <div className="grid grid-cols-[minmax(0,120px)_minmax(0,1fr)] items-start gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,160px)_minmax(0,1fr)] sm:gap-x-4">
          {/* Left column from sm up (gauge, then the stale notice under its Updated line). On a phone the gauge's own text is hidden (it would render at 5 to 8 px):
              the same facts are one readable line of HTML text under the gauge, then the stale notice. */}
          <div className="contents sm:col-start-1 sm:row-start-1 sm:block sm:min-w-0">
            <div className="col-start-1 row-start-1 min-w-0">
              <Gauge value={newest.value} band={band} label={bandLabel} updated={t("fng.updated", { date })} ariaLabel={t("fng.gaugeLabel", { value: newest.value, label: bandLabel, date })} />
            </div>
            <div className="col-span-2 row-start-2 min-w-0">
              <p data-testid="fng-readout" aria-hidden="true" className="text-xs text-zinc-200 sm:hidden"><span className="font-semibold">{newest.value}</span> · {bandLabel} · {t("fng.updated", { date })}</p>
              {stale && <p role="status" className="text-amber-300 sm:mt-1">{t("fng.stale", { date })}</p>}
            </div>
          </div>
          {/* Right column from sm up (chart, caption, note stacked); on a phone its parts are placed in the grid: chart beside the gauge, note on the last row. */}
          <div className="contents sm:col-start-2 sm:row-start-1 sm:row-span-2 sm:block sm:min-w-0">
            {hasHistory(data) && (
              <div className="col-start-2 row-start-1 min-w-0">
                <History data={data} rtl={rtl} summary={t("fng.historySummary", fngHistoryStats(data))} fmt={fmt} showValues={showValues} />
              </div>
            )}
            <div className="col-span-2 row-start-4 min-w-0">
              {hasHistory(data) && (
                <div className="flex items-center gap-2">
                  <p aria-hidden="true" className="text-[11px] text-zinc-400 sm:mt-1">{t("fng.history", { n: data.points.length })}</p>
                  <ValuesSwitch on={showValues} onChange={toggleValues} label={t("fng.showValues")} help={t("fng.showValuesHelp")} className="ms-auto inline-flex sm:hidden" />
                </div>
              )}
              <p className="text-zinc-400 sm:mt-1">{t("fng.note")}</p>
            </div>
          </div>
          {/* The source sits right under the gauge (full width on a phone so it stays on one line, in the gauge's column from sm up). */}
          <div className="col-span-2 row-start-3 min-w-0 sm:col-span-1 sm:col-start-1 sm:row-start-2">
            <a
              data-testid="fng-attribution"
              href={FNG_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-[11px] text-cyan-300 sm:mt-1 underline-offset-2 hover:underline"
            >{t("fng.attribution")}</a>
          </div>
        </div>
      )}
    </section>
  );
}
