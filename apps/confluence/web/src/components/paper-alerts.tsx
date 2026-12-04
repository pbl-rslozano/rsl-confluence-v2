"use client";
/**
 * paper-alerts.tsx — v2.9 (WP36, ADR-0025): the Paper & Alerts workspace. The owner's alert rules (channel, on/off, the
 * recorder file), recent alerts, the paper account at a glance (equity, positions, locks), forward tests and the ledger.
 * Alerts are information only: the app writes them to its inbox; Telegram and signed webhooks are sent only by the
 * recorder with its own environment settings. Nothing here places or relays an order (live bots: reserved, not built).
 */
import { useEffect, useState } from "react";
import { ALERT_CHANNELS, alertDeployment, type AlertChannel, type AlertRule } from "@/lib/alert-rules";
import type { AlertRules } from "@/lib/use-alert-rules";
import type { ForwardTests } from "@/lib/use-forward-tests";
import type { ForwardTest } from "@/lib/forward-test";
import { ForwardTestList } from "@/components/forward-tests";
import { bookEquity, lockState, type PaperBook } from "@/lib/paper-broker";
import type { PaperStore } from "@/lib/paper-store";
import { tfMs } from "@/lib/conditions-tf";

type T = (key: string, vars?: Record<string, unknown>) => string;
const money = (v: number) => (Number.isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");

export function PaperAlerts({ alerts, forward, paperStore, source, tf, onOpenPaper, onOpenLedger, onAlertStrategy, sourceLabelOf, t, formatDate }: {
  alerts: AlertRules;
  forward: ForwardTests;
  paperStore: PaperStore | null;
  source: string;
  tf: string;
  onOpenPaper: () => void;
  onOpenLedger: () => void;
  onAlertStrategy: (ft: ForwardTest) => void;
  sourceLabelOf: (s: string) => string;
  t: T;
  formatDate: (d: Date, o?: Intl.DateTimeFormatOptions) => string;
}) {
  const [book, setBook] = useState<PaperBook | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    let live = true;
    void paperStore?.load().then((b) => { if (live) setBook(b); }).catch(() => undefined);
    return () => { live = false; };
  }, [paperStore]);

  const exportRules = () => {
    const doc = alertDeployment(alerts.rules, Date.now());
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "workspace-rules.json"; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote(t("al.exported", { n: doc.rules.length }));
  };
  const kindLabel = (r: AlertRule) => t(`al.kind.${r.kind}`);
  const when = (ms: number) => formatDate(new Date(ms), { dateStyle: "short", timeStyle: "short" });
  const locks = book ? lockState(book, source, tf, tfMs(tf) ?? 0, forward.now) : null;
  const active = locks ? (["kill", "daily", "weekly", "drawdown"] as const).filter((k) => locks[k]) : [];
  const section = "grid gap-2 rounded-lg border border-zinc-800 p-3";
  const h = "text-sm font-semibold text-zinc-200";

  return (
    <section aria-label={t("ws.alerts")} data-testid="paper-alerts" className="grid gap-3 p-3 text-sm text-zinc-200">
      <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-100" data-testid="al-banner">{t("al.banner")}</p>

      <section className={section} aria-labelledby="al-rules-h" data-testid="al-rules">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="al-rules-h" className={h}>{t("al.rules")}</h3>
          <button type="button" data-testid="al-export" disabled={!alerts.rules.some((r) => r.on)} onClick={exportRules}
            className="ms-auto h-7 rounded border border-zinc-700 px-2 text-xs disabled:opacity-50">{t("al.export")}</button>
        </div>
        {note && <p role="status" className="text-xs text-zinc-400">{note}</p>}
        {alerts.rules.length === 0 ? <p className="text-xs text-zinc-400" data-testid="al-none">{t("al.none")}</p> : (
          <ul className="grid gap-1.5">
            {alerts.rules.map((r) => (
              <li key={`${r.kind}|${r.id}|${r.source}|${r.tf}`} data-testid="al-rule" data-kind={r.kind} className="flex flex-wrap items-center gap-2 rounded border border-zinc-800 bg-zinc-950/40 p-2 text-xs">
                <label className="flex items-center gap-1"><input type="checkbox" data-testid="al-on" checked={r.on} onChange={(e) => void alerts.update(r, { on: e.target.checked })} /> {t("al.on")}</label>
                <span className="font-semibold text-zinc-100">{r.name || r.id}</span>
                <span className="rounded border border-zinc-700 px-1.5 py-0.5 text-[11px] text-zinc-300">{kindLabel(r)}</span>
                <span className="text-zinc-400">{t("al.where", { source: sourceLabelOf(r.source), tf: r.tf })} · {r.symbols.length ? t("al.pairs", { n: r.symbols.length }) : t("al.allPairs")}</span>
                {r.kind === "strategy" && r.earlyOverrideAt ? <span className="text-amber-300">{t("al.early", { date: formatDate(new Date(r.earlyOverrideAt), { dateStyle: "medium" }) })}</span> : null}
                <label className="ms-auto flex items-center gap-1">{t("al.channel")}
                  <select data-testid="al-channel" value={r.channel} onChange={(e) => void alerts.update(r, { channel: e.target.value as AlertChannel })}
                    className="h-7 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs">
                    {ALERT_CHANNELS.map((c) => <option key={c} value={c}>{t(`al.ch.${c}`)}</option>)}
                  </select>
                </label>
                <button type="button" data-testid="al-remove" onClick={() => void alerts.remove(r)} className="h-7 rounded border border-zinc-700 px-2">{t("al.remove")}</button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-zinc-500">{t("al.channelsNote")}</p>
      </section>

      <section className={section} aria-labelledby="al-recent-h" data-testid="al-recent">
        <h3 id="al-recent-h" className={h}>{t("al.recent")}</h3>
        {alerts.recent.length === 0 ? <p className="text-xs text-zinc-400">{t("al.noRecent")}</p> : (
          <ul className="grid gap-0.5 font-mono text-xs text-zinc-400">
            {alerts.recent.slice(0, 20).map((e) => (
              <li key={e.id} data-testid="al-event">
                {when(e.barOpen)} · {e.pair} · {e.src} · {e.tf} · {e.name ? `${e.name} · ` : ""}
                {e.kind === "regime" && e.from ? t("al.regimeEvent", { from: t(`rules.rg.${e.from}`), to: t(`rules.rg.${e.to}`) })
                  : e.kind === "strategy" ? t("al.strategyEvent", { side: t(e.side === "short" ? "lab.short" : "lab.long") })
                  : e.kind === "rules" ? t("al.rulesEvent") : t("al.scoreEvent", { score: e.score })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={section} aria-labelledby="al-paper-h" data-testid="al-paper">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="al-paper-h" className={h}>{t("al.paper")}</h3>
          <button type="button" onClick={onOpenPaper} className="ms-auto h-7 rounded border border-zinc-700 px-2 text-xs">{t("al.openPaper")}</button>
        </div>
        {book ? (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-300">
            <span data-testid="al-equity">{t("al.equity", { value: money(bookEquity(book)) })}</span>
            <span>{t("al.positions", { n: book.positions.length })}</span>
            <span>{t("al.closedTrades", { n: book.journal.length })}</span>
            <span data-testid="al-locks">{active.length ? t("al.locks", { list: active.map((k) => t(`al.lock.${k}`)).join(", ") }) : t("al.noLocks")}</span>
          </div>
        ) : <p className="text-xs text-zinc-400">{t("al.paperNone")}</p>}
      </section>

      <section className={section} aria-labelledby="al-ft-h" data-testid="al-forward">
        <h3 id="al-ft-h" className={h}>{t("al.forward")}</h3>
        <ForwardTestList tests={forward.tests} logs={forward.logs} now={forward.now} onAct={(k, a) => void forward.act(k, a)} onAlert={onAlertStrategy}
          sourceLabel={sourceLabelOf} t={t} formatDate={formatDate} />
      </section>

      <section className={section} aria-labelledby="al-ledger-h" data-testid="al-ledger">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="al-ledger-h" className={h}>{t("al.ledger")}</h3>
          <button type="button" onClick={onOpenLedger} className="ms-auto h-7 rounded border border-zinc-700 px-2 text-xs">{t("al.openLedger")}</button>
        </div>
        <p className="text-xs text-zinc-400">{t("al.ledgerNote")}</p>
      </section>
    </section>
  );
}
