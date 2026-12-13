"use client";
/**
 * report-tools.tsx — v2.10 (WP39): export a forward-test or paper-journal report (JSON or printable HTML) and
 * "Verify a report". Reports are anonymised unless "Include my notes" is ticked (lib/report.ts); files are saved through
 * the platform's saveOrShare (desktop save dialog, mobile share sheet, browser download), so no shell API is used here.
 * The checksum check says whether the file changed since it was made — an integrity check, not proof (report-hash.ts).
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { getLanguage } from "@rsl/core-kit/core/rsl-i18n.js";
import { useRsl } from "@/rsl/RslContext";
import { conditionLabel } from "@/components/filter-bar";
import { forwardTestReport, paperJournalReport, reportFileName, reportHtml, type ForwardTestReport, type JournalAccount, type PaperJournalReport } from "@/lib/report";
import { verifyReport } from "@/lib/report-hash";
import { forwardProgress, type ForwardTest } from "@/lib/forward-test";
import type { Trade } from "@/lib/strategy";
import type { JournalEntry } from "@/lib/paper-broker";

/** Largest file "Verify a report" reads (the platform's own default limit). */
const VERIFY_MAX_BYTES = 25 * 1024 * 1024;

export type ReportFormat = "json" | "html";
export interface ReportMessage { tone: "ok" | "warn" | "err"; text: string }

export interface Reports {
  notes: boolean;
  setNotes: (on: boolean) => void;
  message: ReportMessage | null;
  exportForward: (ft: ForwardTest, log: readonly Trade[], format: ReportFormat) => Promise<void>;
  exportJournal: (journal: readonly JournalEntry[], account: JournalAccount, notesById: Record<string, string>, format: ReportFormat) => Promise<void>;
  verify: () => Promise<void>;
}

export function useReports(): Reports {
  const { t, lang, platform, audit, id, announce } = useRsl();
  const [notes, setNotes] = useState(false);
  const [message, setMessage] = useState<ReportMessage | null>(null);
  const say = useCallback((m: ReportMessage) => { setMessage(m); announce(m.text); }, [announce]);

  const save = useCallback(async (report: ForwardTestReport | PaperJournalReport, format: ReportFormat, strategyId?: string) => {
    try {
      const dir = getLanguage(lang)?.dir === "rtl" ? "rtl" : "ltr";
      const body = format === "json"
        ? JSON.stringify(report, null, 2)
        : reportHtml(report, { t, lang, dir, describe: (c, tfs) => conditionLabel(c, t, tfs) });
      const name = reportFileName(report.kind, format, new Date(), strategyId);
      const res = await platform.saveOrShare(new TextEncoder().encode(body), name, format === "json" ? "application/json" : "text/html");
      if (!res.ok) return;
      void audit.append({ actorId: id.operator.id || "local", event: "report.export", record: report.kind, reason: `${name} · sha256 ${report.sha256.slice(0, 12)}…` }).catch(() => undefined);
      say({ tone: "ok", text: t("rp.saved", { name }) });
    } catch (e) {
      say({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    }
  }, [t, lang, platform, audit, id.operator.id, say]);

  // The same inputs give the same report (same time stamp, same checksum), so a JSON and an HTML saved one after the
  // other describe one report and the checksum printed in the HTML is the one of the JSON file.
  const last = useRef<{ key: string; report: ForwardTestReport | PaperJournalReport } | null>(null);
  const reuse = useCallback(<R extends ForwardTestReport | PaperJournalReport>(key: string, make: () => R): R => {
    if (last.current?.key === key) return last.current.report as R;
    const report = make();
    last.current = { key, report };
    return report;
  }, []);

  const exportForward = useCallback((ft: ForwardTest, log: readonly Trade[], format: ReportFormat) => {
    const now = Date.now();
    const key = JSON.stringify(["forward-test", notes, forwardProgress(ft, log, now).status, ft, log]);
    return save(reuse(key, () => forwardTestReport(ft, log, { now, notes })), format, ft.id);
  }, [save, reuse, notes]);

  const exportJournal = useCallback((journal: readonly JournalEntry[], account: JournalAccount, notesById: Record<string, string>, format: ReportFormat) => {
    const key = JSON.stringify(["paper-journal", notes, journal, account.startingEquity, account.createdAt, account.settings, notes ? notesById : null]);
    return save(reuse(key, () => paperJournalReport(journal, account, { now: Date.now(), notes, notesById })), format);
  }, [save, reuse, notes]);

  const verify = useCallback(async () => {
    try {
      const f = await platform.openFile({ accept: [".json"], maxBytes: VERIFY_MAX_BYTES });
      if (!f) return;
      const v = verifyReport(new TextDecoder().decode(f.bytes));
      if (v.status === "ok") say({ tone: "ok", text: t("rp.verify.ok", { sha: v.expected }) });
      else if (v.status === "changed") say({ tone: "err", text: t("rp.verify.changed") });
      else say({ tone: "warn", text: t(v.status === "noChecksum" ? "rp.verify.noChecksum" : "rp.verify.invalid") });
    } catch (e) {
      const tooLarge = e instanceof Error && /too large/i.test(e.message);
      say({ tone: "err", text: tooLarge ? t("rp.err.tooLarge", { size: "25 MB" }) : e instanceof Error ? e.message : String(e) });
    }
  }, [platform, t, say]);

  return { notes, setNotes, message, exportForward, exportJournal, verify };
}

/** "Include my notes" (off by default), "Verify a report", optional export buttons and the last report message. */
export function ReportBar({ reports, testid, children }: { reports: Reports; testid: string; children?: ReactNode }) {
  const { t } = useRsl();
  const tone = reports.message?.tone === "ok" ? "text-emerald-300" : reports.message?.tone === "warn" ? "text-amber-300" : "text-rose-300";
  return (
    <div className="grid gap-1 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2 text-xs" data-testid={testid}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-zinc-300">{t("rp.reports")}</span>
        {children}
        <label className="flex items-center gap-1">
          <input type="checkbox" data-testid="rp-notes" checked={reports.notes} onChange={(e) => reports.setNotes(e.target.checked)} /> {t("rp.includeNotes")}
        </label>
        <button type="button" data-testid="rp-verify" onClick={() => void reports.verify()} className="h-7 rounded border border-zinc-700 px-2">{t("rp.verify")}</button>
      </div>
      <p className="text-[11px] text-zinc-500">{t("rp.notesHint")}</p>
      <p className="text-[11px] text-zinc-500">{t("rp.checksumNote")}</p>
      {reports.message && <p role="status" data-testid="rp-msg" data-tone={reports.message.tone} className={tone}>{reports.message.text}</p>}
    </div>
  );
}
