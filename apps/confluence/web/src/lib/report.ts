/**
 * report.ts — v2.10 (WP39; audit P-22, M-2, M-3; owner decision D4): exportable reports of a forward test and of the
 * paper journal, as JSON (schema `rsl-report` v1, machine-checkable) and as a printable, self-contained A4 HTML page.
 *
 *  - Anonymised by default (D4): no workspace/display name, customer code or device data — neither in the content nor
 *    in the file name (`reportFileName`, unlike the CSV exports' `exportFileName({ customerCode })`). Free text
 *    (strategy and forward-test names, journal notes, pre-trade reasons, setup tags) is left out unless the owner ticks
 *    "Include my notes". Amounts are % of starting equity; pairs, dates and rules are kept.
 *  - The verdict comes first and a FAIL is shown exactly like a PASS (same block, same size; only the colour differs).
 *  - Each JSON carries a SHA-256 checksum of its canonical content (report-hash.ts): an integrity check, not proof.
 *  - The HTML uses no external host (no script, font, image or link), the banner "paper trading · not financial
 *    advice", labels from the UI catalogs, and the untranslated brand and build stamp at the page end only.
 * Pure module: the caller supplies the translator; nothing here reads the identity, the device or the network.
 */
import { BUILD_INFO } from "./build-info";
import { engineConfigId } from "./engine-config";
import { forwardProgress, type ForwardTest } from "./forward-test";
import { simulatePortfolio, summarize, type Trade } from "./strategy";
import { EXIT_REASON_KEYS, journalStats, TOO_FEW_TRADES, type JournalEntry } from "./paper-broker";
import type { RiskSettings } from "./risk-engine";
import type { Condition, Group } from "./conditions";
import { withChecksum } from "./report-hash";
import { APP_ICON_SMALL_SVG } from "./app-icon";
import { cleanStrategy } from "./strategy-import";

export const REPORT_SCHEMA = "rsl-report";
export const REPORT_VERSION = 1;
export const REPORT_DISCLAIMER = "paper trading · not financial advice";
const BRAND = "rsL Confluence Terminal";
const CREDIT = "Created by rsLozano";

type ReportKind = "forward-test" | "paper-journal";
const iso = (ms: number | null | undefined): string | null => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const num = (x: number | null | undefined): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const pct100 = (x: number | null | undefined): number | null => (typeof x === "number" && Number.isFinite(x) ? x * 100 : null);

function header(kind: ReportKind, now: number, notes: boolean) {
  return {
    schema: REPORT_SCHEMA,
    version: REPORT_VERSION,
    kind,
    app: { name: BRAND, version: BUILD_INFO.version, build: String(BUILD_INFO.build) },
    engine: engineConfigId(),
    createdAt: iso(now)!,
    notesIncluded: notes,
    disclaimer: REPORT_DISCLAIMER,
  };
}

export interface ReportOptions { now: number; notes: boolean }

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Forward test
 * ------------------------------------------------------------------------------------------------------------------ */

export function forwardTestReport(ft: ForwardTest, log: readonly Trade[], opts: ReportOptions) {
  const p = forwardProgress(ft, log, opts.now);
  const counted = log.filter((x) => !x.open && x.exitTime < ft.decisionDate);
  const summary = counted.length ? summarize(simulatePortfolio(counted, ft.strategy), 1) : null;
  const decided = p.status === "passed" || p.status === "failed";
  const body = {
    ...header("forward-test", opts.now, opts.notes),
    ...(opts.notes && ft.name.trim() ? { name: ft.name.trim().slice(0, 60) } : {}),
    units: "netPct: % of the position after fees, slippage and funding; returnPct and maxDrawdownPct: % of starting equity",
    config: { source: ft.source, tf: ft.tf, minDays: ft.minDays, paper: ft.paper },
    strategy: { id: ft.id, rules: cleanStrategy(ft.strategy, opts.notes) },
    pairs: [...ft.universe],
    dates: { startedAt: iso(ft.startedAt), decisionDate: iso(ft.decisionDate), stoppedAt: iso(ft.stoppedAt), alertsAllowedEarlyAt: iso(ft.alertOverrideAt), asOf: iso(Math.min(opts.now, ft.decisionDate)) },
    passRule: { minClosedTrades: ft.rule.minTrades, minAvgNetPct: ft.rule.minAvgNet * 100, avgNetMustBeAbove: true, countsTradesClosedBefore: "decisionDate" },
    verdict: {
      status: p.status,
      decided,
      pass: p.status === "passed" ? true : p.status === "failed" ? false : null,
      onTrack: p.onTrack,
      closedTrades: p.closed,
      openTrades: p.open,
      avgNetPct: pct100(p.avgNet),
      checks: {
        minClosedTrades: { need: ft.rule.minTrades, have: p.closed, ok: p.closed >= ft.rule.minTrades },
        avgNet: { needAbovePct: ft.rule.minAvgNet * 100, havePct: pct100(p.avgNet), ok: p.avgNet !== null && p.avgNet > ft.rule.minAvgNet },
      },
    },
    results: {
      // Nothing counted yet → no value (null, shown "—"), not 0 (review M-7).
      returnPct: summary ? summary.totalReturn * 100 : null,
      maxDrawdownPct: summary ? summary.maxDrawdown * 100 : null,
      trades: log.map((x) => ({
        pair: x.pair, side: x.side, entryTime: iso(x.entryTime), exitTime: iso(x.exitTime), entry: x.entry, exit: x.exit, stop: x.stop, target: x.target,
        reason: x.reason, open: x.open, counted: !x.open && x.exitTime < ft.decisionDate, netPct: pct100(x.net), r: num(x.r),
      })),
    },
  };
  return withChecksum(body);
}
export type ForwardTestReport = ReturnType<typeof forwardTestReport>;

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Paper journal
 * ------------------------------------------------------------------------------------------------------------------ */

export interface JournalAccount { startingEquity: number; createdAt: number; settings: RiskSettings }

export function paperJournalReport(journal: readonly JournalEntry[], account: JournalAccount, opts: ReportOptions & { notesById?: Readonly<Record<string, string>> }) {
  const eq = account.startingEquity;
  const ofEquity = (x: number) => (eq > 0 && Number.isFinite(x) ? (x / eq) * 100 : null);
  const list = [...journal].sort((a, b) => a.closedAt - b.closedAt || a.openedAt - b.openedAt);
  const s = journalStats(list, eq, account.createdAt);
  const netPct = ofEquity(s.netPnl) ?? 0;
  const settings: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(account.settings)) if (typeof v === "number" || typeof v === "boolean") settings[k] = v;
  const body = {
    ...header("paper-journal", opts.now, opts.notes),
    units: "pnlPct, feesPct, fundingPct, notionalPct, netPct: % of starting equity; maxDrawdownPct: % of peak equity; r, mae, mfe: multiples of the planned risk; config.settings: the paper account's settings at export time (they may have changed since a trade was taken)",
    config: { settings },
    pairs: [...new Set(list.map((j) => j.pair))].sort(),
    dates: { accountStartedAt: iso(account.createdAt), firstOpenedAt: iso(list.reduce((m, j) => Math.min(m, j.openedAt), Infinity)), lastClosedAt: iso(list.reduce((m, j) => Math.max(m, j.closedAt), -Infinity)) },
    passRule: null,
    verdict: { status: netPct > 0 ? "gain" : netPct < 0 ? "loss" : "flat", netPct, tooFewTrades: s.tooFewTrades, minTrades: TOO_FEW_TRADES },
    summary: {
      trades: s.trades, wins: s.wins, losses: s.losses, winRatePct: pct100(s.winRate), avgR: num(s.avgR), expectancyR: num(s.expectancyR),
      profitFactor: num(s.profitFactor), maxDrawdownPct: pct100(s.maxDrawdownPct), avgMae: num(s.avgMae), avgMfe: num(s.avgMfe),
    },
    trades: list.map((j) => {
      const row: Record<string, unknown> = {
        pair: j.pair, source: j.src, tf: j.tf, side: j.side, openedAt: iso(j.openedAt), closedAt: iso(j.closedAt), entry: j.entry, exit: j.exit, stop: j.stop, target: j.target,
        r: num(j.r), reason: j.reason, configId: j.configId, pnlPct: ofEquity(j.pnl), feesPct: ofEquity(j.fees), fundingPct: ofEquity(j.funding), notionalPct: ofEquity(j.size * j.entry),
        mae: num(j.mae), mfe: num(j.mfe),
      };
      if (opts.notes) {
        if (j.preReason) row.preReason = j.preReason;
        if (j.tag) row.tag = j.tag;
        const note = opts.notesById?.[j.id] ?? j.notes;
        if (note) row.notes = note;
      }
      return row;
    }),
  };
  return withChecksum(body);
}
export type PaperJournalReport = ReturnType<typeof paperJournalReport>;

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Reuse (one report for a JSON and an HTML saved one after the other)
 * ------------------------------------------------------------------------------------------------------------------ */

/** How long the same inputs give the same report (review M-1): a later export gets a fresh "Made" date and checksum. */
export const REPORT_REUSE_MS = 10 * 60_000;

/** The last report and when it was made; `get` returns it for the same key within `ttlMs`, else makes a new one. */
export function createReportCache(ttlMs: number = REPORT_REUSE_MS) {
  let last: { key: string; at: number; report: unknown } | null = null;
  return {
    get<R>(key: string, now: number, make: () => R): R {
      if (last && last.key === key && now - last.at < ttlMs) return last.report as R;
      const report = make();
      last = { key, at: now, report };
      return report;
    },
  };
}

/* ------------------------------------------------------------------------------------------------------------------ *
 *  File name
 * ------------------------------------------------------------------------------------------------------------------ */

/** A neutral file name: app, report kind, optional strategy id (logic hash), local date. Never a customer code or name. */
export function reportFileName(kind: ReportKind, ext: "json" | "html", date: Date, id?: string): string {
  const ymd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  return ["ConfluenceTerminal", `${kind}-report`, id && /^[0-9a-f]{16}$/.test(id) ? id : "", ymd].filter(Boolean).join("_") + "." + ext;
}

/* ------------------------------------------------------------------------------------------------------------------ *
 *  Printable HTML
 * ------------------------------------------------------------------------------------------------------------------ */

type T = (key: string, vars?: Record<string, unknown>) => string;
export interface HtmlOptions {
  t: T;
  lang: string;
  dir: "ltr" | "rtl";
  /** Condition text (the app passes the scanner's chip label); a plain fallback otherwise. */
  describe?: (c: Condition, tfs: readonly string[]) => string;
}

const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const day = (isoText: unknown) => (typeof isoText === "string" && isoText ? `${isoText.slice(0, 10)} ${isoText.slice(11, 16)} UTC` : "—");
const signed = (x: unknown, d = 2) => (typeof x === "number" && Number.isFinite(x) ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)} %` : "—");
const fixed = (x: unknown, d = 2) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "—");

// Print-first styles. Colours only differ between the PASS and FAIL tones; everything else is shared.
const CSS = `
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #fff; color: #111; font: 10.5pt/1.45 system-ui, -apple-system, "Segoe UI", "Noto Sans", Roboto, Arial, sans-serif; }
.page { max-width: 186mm; margin: 0 auto; padding: 8mm 0; }
.banner { margin: 0 0 4mm; padding: 2mm 3mm; border: 1px solid #a16207; background: #fefce8; color: #713f12; font-weight: 600; text-align: center; }
h1 { margin: 0 0 1mm; font-size: 17pt; }
h2 { margin: 6mm 0 2mm; font-size: 12pt; border-bottom: 1px solid #d4d4d8; padding-bottom: 1mm; }
.meta { margin: 0 0 4mm; color: #3f3f46; font-size: 9pt; }
.rule { margin: 0 0 2mm; font-weight: 600; }
.verdict { margin: 4mm 0; padding: 4mm 5mm; border: 3px solid; border-radius: 3mm; break-inside: avoid; }
.verdict-pass { color: #14532d; border-color: #15803d; background: #f0fdf4; }
.verdict-fail { color: #7f1d1d; border-color: #b91c1c; background: #fef2f2; }
.verdict-open { color: #27272a; border-color: #52525b; background: #f4f4f5; }
.verdict-label { display: block; font-size: 9pt; text-transform: uppercase; letter-spacing: 0.06em; }
.verdict-value { display: block; font-size: 26pt; line-height: 1.1; font-weight: 800; }
.verdict-checks { margin: 2mm 0 0; padding: 0; list-style: none; font-size: 10.5pt; }
.verdict-note { margin: 2mm 0 0; font-size: 9pt; }
.mark { display: inline-block; width: 1.4em; font-weight: 700; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 1mm 4mm; margin: 0; }
dt { color: #52525b; }
dd { margin: 0; }
table { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
th, td { border-bottom: 1px solid #e4e4e7; padding: 1mm 1.5mm; text-align: start; vertical-align: top; }
th { background: #f4f4f5; }
td.n { text-align: end; font-variant-numeric: tabular-nums; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.mono { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; word-break: break-all; }
footer { margin-top: 8mm; padding-top: 2mm; border-top: 1px solid #d4d4d8; color: #52525b; font-size: 8.5pt; text-align: center; }
footer svg { width: 12pt; height: 12pt; vertical-align: -3pt; margin-inline-end: 4pt; }
`;

function plainCondition(c: Condition, tfs: readonly string[]): string {
  const params = Object.entries(c.params).map(([k, v]) => `${k} ${v}`).join(", ");
  return `${c.not ? "not " : ""}${c.kind}${params ? ` (${params})` : ""}${(c.within ?? 1) > 1 ? ` within ${c.within}` : ""} · ${tfs[c.tf ?? 0] ?? ""}`;
}

function groupText(g: Group | null | undefined, tfs: readonly string[], o: HtmlOptions): string {
  if (!g || !Array.isArray(g.items) || !g.items.length) return "—";
  const cond = o.describe ?? plainCondition;
  const items = g.items.map((n) => ((n as Group).op !== undefined ? `(${groupText(n as Group, tfs, o)})` : `${cond(n as Condition, tfs)} [${tfs[(n as Condition).tf ?? 0] ?? ""}]`));
  return `${o.t(g.op === "any" ? "rules.any" : "rules.all")}: ${items.join("; ")}`;
}

const row = (label: string, value: string) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`;

function verdictBlock(tone: "pass" | "fail" | "open", status: string, label: string, value: string, checks: { ok: boolean; text: string }[], note: string): string {
  const items = checks.map((c) => `<li class="check check-${c.ok ? "ok" : "no"}"><span class="mark">${c.ok ? "✓" : "✗"}</span>${esc(c.text)}</li>`).join("");
  return `<section class="verdict verdict-${tone}" data-verdict="${esc(status)}" aria-label="${esc(label)}"><span class="verdict-label">${esc(label)}</span><strong class="verdict-value">${esc(value)}</strong><ul class="verdict-checks">${items}</ul><p class="verdict-note">${esc(note)}</p></section>`;
}

function page(o: HtmlOptions, title: string, meta: string, body: string, app: { version: string; build: string }): string {
  return `<!doctype html>
<html lang="${esc(o.lang)}" dir="${o.dir === "rtl" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="page">
<p class="banner">${esc(o.t("rp.banner"))}</p>
<h1>${esc(title)}</h1>
<p class="meta">${esc(meta)}</p>
${body}
<footer>${APP_ICON_SMALL_SVG}${esc(`${BRAND} ${app.version} · build ${app.build} · ${CREDIT}`)}</footer>
</main>
</body>
</html>
`;
}

function checksumSection(o: HtmlOptions, sha: string): string {
  return `<section><h2>${esc(o.t("rp.sec.checksum"))}</h2><p class="mono">SHA-256 ${esc(sha)}</p><p>${esc(o.t("rp.checksumNote"))}</p></section>`;
}

function forwardHtml(r: ForwardTestReport, o: HtmlOptions): string {
  const { t } = o;
  const v = r.verdict;
  const tone = v.status === "passed" ? "pass" : v.status === "failed" ? "fail" : "open";
  const note = v.decided ? t("rp.decidedNote", { date: day(r.dates.decisionDate) }) : v.status === "stopped" ? t("rp.stoppedNote", { date: day(r.dates.stoppedAt) }) : t("rp.notDecided", { date: day(r.dates.decisionDate) });
  const checks = [
    { ok: v.checks.minClosedTrades.ok, text: t("rp.why.trades", { closed: v.checks.minClosedTrades.have, n: v.checks.minClosedTrades.need }) },
    { ok: v.checks.avgNet.ok, text: t("rp.why.avg", { avg: signed(v.checks.avgNet.havePct), pct: signed(v.checks.avgNet.needAbovePct) }) },
  ];
  const s = r.strategy.rules;
  const tfs = s.entry.tfs;
  const meta = [t("rp.created", { date: day(r.createdAt) }), t("rp.engine", { id: r.engine }), t(r.notesIncluded ? "rp.withNotes" : "rp.anon")].join(" · ");
  const rules = [
    ...("name" in r && r.name ? [row(t("lab.name"), String(r.name))] : []),
    row(t("rp.sec.strategy"), t("lab.id", { id: r.strategy.id })),
    row(t("rp.setup"), t("ft.where", { source: r.config.source, tf: r.config.tf, n: r.pairs.length, date: day(r.dates.startedAt) })),
    row(t("rp.pairsLabel"), r.pairs.join(", ")),
    row(t("rp.decisionLabel"), day(r.dates.decisionDate)),
    row(t("lab.side"), t(s.side === "short" ? "lab.short" : "lab.long")),
    row(t("lab.entry"), groupText(s.entry.root, tfs, o)),
    row(t("lab.exit"), groupText(s.exit, tfs, o)),
    row(t("lab.stopAtr"), fixed(s.stopAtr, 1)),
    row(t("lab.target"), s.takeProfitR === null ? "—" : fixed(s.takeProfitR, 1)),
    row(t("lab.maxBars"), s.maxBars === null ? "—" : String(s.maxBars)),
    row(t("lab.riskPct"), fixed(s.riskPct, 1)),
    row(t("lab.maxOpen"), String(s.maxOpen)),
  ].join("");
  const summary = [
    row(t("rp.tradesLabel"), t("ft.trades", { closed: v.closedTrades, open: v.openTrades })),
    row(t("rp.avgLabel"), signed(v.avgNetPct)),
    row(t("rp.returnLabel"), r.results.returnPct === null ? "—" : t("rp.return", { value: signed(r.results.returnPct), pct: fixed(s.riskPct, 1) })),
    row(t("rp.ddLabel"), signed(r.results.maxDrawdownPct)),
  ].join("");
  const trades = r.results.trades.map((x) => `<tr><td>${esc(day(x.entryTime))}</td><td>${esc(x.open ? "—" : day(x.exitTime))}</td><td>${esc(x.pair)}</td><td>${esc(t(x.side === "short" ? "lab.short" : "lab.long"))}</td><td>${esc(x.open ? t("lab.r.end") : t(`lab.r.${x.reason}`))}</td><td class="n">${esc(signed(x.netPct))}</td><td class="n">${esc(fixed(x.r))}</td></tr>`).join("");
  const body = [
    verdictBlock(tone, v.status, t("rp.verdict"), t(`rp.v.${v.status}`), checks, note),
    `<section><h2>${esc(t("rp.sec.rules"))}</h2><p class="rule">${esc(t("rp.rule", { n: r.passRule.minClosedTrades, pct: signed(r.passRule.minAvgNetPct) }))}</p><dl>${rules}</dl></section>`,
    `<section><h2>${esc(t("rp.sec.summary"))}</h2><dl>${summary}</dl></section>`,
    `<section><h2>${esc(t("rp.sec.trades"))}</h2>${trades ? `<table><thead><tr><th>${esc(t("rp.col.opened"))}</th><th>${esc(t("rp.col.closed"))}</th><th>${esc(t("rp.col.pair"))}</th><th>${esc(t("lab.side"))}</th><th>${esc(t("rp.col.reason"))}</th><th>${esc(t("rp.col.net"))}</th><th>R</th></tr></thead><tbody>${trades}</tbody></table>` : `<p>${esc(t("ft.logEmpty"))}</p>`}</section>`,
    checksumSection(o, r.sha256),
  ].join("\n");
  return page(o, t("rp.title.forward"), meta, body, r.app);
}

function journalHtml(r: PaperJournalReport, o: HtmlOptions): string {
  const { t } = o;
  const v = r.verdict;
  // Too few trades to judge: neither the PASS nor the FAIL colour, whatever the sign (review M-2).
  const tone = v.tooFewTrades ? "open" : v.status === "gain" ? "pass" : v.status === "loss" ? "fail" : "open";
  const checks = [{ ok: v.netPct > 0, text: t("rp.j.net", { value: signed(v.netPct) }) }];
  const note = v.tooFewTrades ? t("rp.j.few", { n: v.minTrades }) : t("rp.j.count", { n: r.summary.trades });
  const meta = [t("rp.created", { date: day(r.createdAt) }), t("rp.engine", { id: r.engine }), t(r.notesIncluded ? "rp.withNotes" : "rp.anon")].join(" · ");
  const sm = r.summary;
  const summary = [
    row(t("rp.tradesLabel"), t("rp.j.count", { n: sm.trades })),
    row(t("rp.j.winLabel"), sm.winRatePct === null ? "—" : `${sm.winRatePct.toFixed(1)} %`),
    row(t("rp.j.avgRLabel"), fixed(sm.avgR)),
    row(t("rp.j.pfLabel"), fixed(sm.profitFactor)),
    row(t("rp.ddLabel"), sm.maxDrawdownPct === null ? "—" : `${sm.maxDrawdownPct.toFixed(2)} %`),
    row(t("rp.pairsLabel"), r.pairs.join(", ") || "—"),
  ].join("");
  const settings = Object.entries(r.config.settings).map(([k, val]) => row(t(`paper.set.${k}`), typeof val === "boolean" ? t(val ? "paper.stateOn" : "paper.stateOff") : String(val))).join("");
  const notes = r.notesIncluded;
  const trades = r.trades.map((x) => {
    const reasonKey = EXIT_REASON_KEYS[x.reason as keyof typeof EXIT_REASON_KEYS];
    const own = notes ? [x.preReason, x.tag ? t(`paper.tag.${String(x.tag)}`) : "", x.notes].filter(Boolean).join(" · ") : "";
    return `<tr><td>${esc(day(x.openedAt))}</td><td>${esc(day(x.closedAt))}</td><td>${esc(x.pair)}</td><td>${esc(t(x.side === "short" ? "lab.short" : "lab.long"))}</td><td>${esc(reasonKey ? t(reasonKey) : String(x.reason))}</td><td class="n">${esc(fixed(x.r))}</td><td class="n">${esc(signed(x.pnlPct as number))}</td>${notes ? `<td>${esc(own)}</td>` : ""}</tr>`;
  }).join("");
  const body = [
    verdictBlock(tone, v.status, t("rp.result"), t(`rp.v.${v.status}`), checks, note),
    `<section><h2>${esc(t("rp.sec.summary"))}</h2><dl>${summary}</dl></section>`,
    `<section><h2>${esc(t("rp.sec.rules"))}</h2><p class="rule">${esc(t("rp.j.settingsNote"))}</p><dl>${settings}</dl></section>`,
    `<section><h2>${esc(t("rp.sec.trades"))}</h2>${trades ? `<table><thead><tr><th>${esc(t("rp.col.opened"))}</th><th>${esc(t("rp.col.closed"))}</th><th>${esc(t("rp.col.pair"))}</th><th>${esc(t("lab.side"))}</th><th>${esc(t("rp.col.reason"))}</th><th>R</th><th>${esc(t("rp.col.equity"))}</th>${notes ? `<th>${esc(t("rp.col.notes"))}</th>` : ""}</tr></thead><tbody>${trades}</tbody></table>` : `<p>—</p>`}</section>`,
    checksumSection(o, r.sha256),
  ].join("\n");
  return page(o, t("rp.title.journal"), meta, body, r.app);
}

/** The printable A4 page of a report (self-contained: inline styles only, no external host). */
export function reportHtml(r: ForwardTestReport | PaperJournalReport, o: HtmlOptions): string {
  return r.kind === "forward-test" ? forwardHtml(r as ForwardTestReport, o) : journalHtml(r as PaperJournalReport, o);
}
