"use client";
/**
 * forward-tests.tsx — v2.9 (WP35): the forward-test list (Strategy Lab step 3; reused by the Paper & Alerts workspace).
 * Each test shows its fixed decision date and pass rule, progress, the shadow log, "Paper it", Stop and the alerts
 * state ("Alert me" unlocks when the test passes; an early override is recorded). Paper only — no order is placed.
 * v2.10 (WP39): each test exports a report (JSON or printable HTML, anonymised unless "Include my notes"); the list
 * offers "Verify a report".
 */
import { useState } from "react";
import { forwardProgress, FT_MIN_TRADES, type ForwardTest } from "@/lib/forward-test";
import { forwardKey } from "@/lib/forward-run";
import type { Trade } from "@/lib/strategy";
import type { ForwardAction } from "@/lib/use-forward-tests";
import { ReportBar, useReports } from "@/components/report-tools";

type T = (key: string, vars?: Record<string, unknown>) => string;
const pct = (x: number | null, d = 2) => (x !== null && Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)} %` : "—");

function Confirm({ text, label, onYes, t, testid }: { text: string; label: string; onYes: () => void; t: T; testid: string }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" data-testid={testid} onClick={() => setAsking(true)} className="h-7 rounded border border-zinc-700 px-2 text-xs">{label}</button>;
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs" role="group" aria-label={label}>
      <span className="text-amber-200">{text}</span>
      <button type="button" data-testid={`${testid}-yes`} onClick={() => { setAsking(false); onYes(); }} className="h-7 rounded bg-amber-600 px-2 font-semibold text-white">{t("ft.confirm")}</button>
      <button type="button" onClick={() => setAsking(false)} className="h-7 rounded border border-zinc-700 px-2">{t("ft.cancel")}</button>
    </span>
  );
}

export function ForwardTestList({ tests, logs, now, onAct, onAlert, sourceLabel, t, formatDate }: {
  tests: readonly ForwardTest[];
  logs: Readonly<Record<string, readonly Trade[]>>;
  now: number;
  onAct: (key: string, action: ForwardAction) => void;
  /** v2.9 (WP36): "Alert me" on the strategy — enabled once the test passed or alerts were allowed early (recorded). */
  onAlert?: (ft: ForwardTest) => void;
  sourceLabel: (source: string) => string;
  t: T;
  formatDate: (d: Date, o?: Intl.DateTimeFormatOptions) => string;
}) {
  const day = (ms: number) => formatDate(new Date(ms), { dateStyle: "medium" });
  const reports = useReports();
  if (!tests.length) return (
    <div className="grid gap-2">
      <p className="text-xs text-zinc-400" data-testid="ft-none">{t("ft.none")}</p>
      <ReportBar reports={reports} testid="ft-report-bar" />
    </div>
  );
  return (
    <div className="grid gap-2">
    <ReportBar reports={reports} testid="ft-report-bar" />
    <ul className="grid gap-2" data-testid="ft-list">
      {[...tests].reverse().map((ft) => {
        const key = forwardKey(ft);
        const log = logs[key] ?? [];
        const p = forwardProgress(ft, log, now);
        const shown = p.status === "running" && p.onTrack ? "onTrack" : p.status;
        const tone = shown === "passed" || shown === "onTrack" ? "border-emerald-500/50 text-emerald-300" : shown === "failed" ? "border-rose-500/50 text-rose-300" : "border-zinc-600 text-zinc-300";
        return (
          <li key={key} className="grid gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2 text-xs" data-testid="ft-item" data-status={p.status}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-zinc-100">{ft.name || ft.id}</span>
              <span className={`rounded border px-1.5 py-0.5 text-[11px] ${tone}`} data-testid="ft-status">{t(`ft.status.${shown}`)}</span>
              <span className="text-zinc-400">{t("ft.where", { source: sourceLabel(ft.source), tf: ft.tf, n: ft.universe.length, date: day(ft.startedAt) })}</span>
              <span className="ms-auto font-mono text-[11px] text-zinc-500">{ft.id}</span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-zinc-300">
              <span data-testid="ft-day">{t("ft.day", { day: p.day, days: p.days })}</span>
              <span data-testid="ft-decision">{t("ft.decision", { date: day(ft.decisionDate) })}</span>
              <span data-testid="ft-trades">{t("ft.trades", { closed: p.closed, open: p.open })}</span>
              <span>{t("ft.avg", { avg: pct(p.avgNet) })}</span>
            </div>
            <p className="text-zinc-400">{t("ft.rule", { n: FT_MIN_TRADES })}</p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1" title={t("ft.paperHint")}>
                <input type="checkbox" data-testid="ft-paper" checked={ft.paper} disabled={p.status === "stopped" || p.status === "failed"}
                  onChange={(e) => onAct(key, e.target.checked ? "paper-on" : "paper-off")} /> {t("ft.paper")}
              </label>
              {p.status === "running" && <Confirm testid="ft-stop" label={t("ft.stop")} text={t("ft.stopConfirm")} onYes={() => onAct(key, "stop")} t={t} />}
              <span className="ms-auto text-zinc-400" data-testid="ft-alerts">
                {p.status === "passed" ? t("ft.alertsPassed") : ft.alertOverrideAt !== null ? t("ft.alertsEarly", { date: day(ft.alertOverrideAt) }) : t("ft.alertsLocked")}
              </span>
              {onAlert && (
                <button type="button" data-testid="ft-alert" disabled={!p.alertsAllowed || p.status === "stopped"} onClick={() => onAlert(ft)}
                  title={p.alertsAllowed ? undefined : t("ft.alertsLocked")} className="h-7 rounded border border-zinc-700 px-2 text-xs disabled:opacity-50">{t("ft.alertMe")}</button>
              )}
              {p.status !== "passed" && ft.alertOverrideAt === null && p.status !== "stopped" && (
                <Confirm testid="ft-alerts-early" label={t("ft.allowEarly")} text={t("ft.allowConfirm")} onYes={() => onAct(key, "alerts-early")} t={t} />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" data-testid="ft-report-json" onClick={() => void reports.exportForward(ft, log, "json")} className="h-7 rounded border border-zinc-700 px-2 text-xs">{t("rp.json")}</button>
              <button type="button" data-testid="ft-report-html" onClick={() => void reports.exportForward(ft, log, "html")} className="h-7 rounded border border-zinc-700 px-2 text-xs">{t("rp.html")}</button>
            </div>
            {ft.paper && <p className="text-zinc-500">{t("ft.paperHint")}</p>}
            <details>
              <summary className="cursor-pointer text-zinc-300">{t("ft.log", { n: log.length })}</summary>
              {log.length === 0 ? <p className="mt-1 text-zinc-500">{t("ft.logEmpty")}</p> : (
                <ul className="mt-1 grid gap-0.5 font-mono text-zinc-400" data-testid="ft-log">
                  {log.slice(-20).reverse().map((x) => (
                    <li key={`${x.pair}|${x.entryTime}`}>{formatDate(new Date(x.entryTime), { dateStyle: "short", timeStyle: "short" })} · {x.pair} · {x.open ? t("ft.open") : t(`lab.r.${x.reason}`)} · {pct(x.net)}</li>
                  ))}
                </ul>
              )}
            </details>
          </li>
        );
      })}
    </ul>
    </div>
  );
}
