"use client";

/**
 * Scoring maths — v2.10 (WP38 step 1, "Open the scoring maths").
 *
 * Shows how the Classic score is computed, read from the engine running in this app: the 18 voting and 3
 * informational calculators with their parameters, formula and vote rules (src/lib/scoring-maths.ts, whose every
 * rule is checked verbatim against the engine source), the four voting blocs and their weights, the trend gate,
 * bands, window and the engine id. Formulas stay in English math notation (left to right, also in Arabic and
 * Urdu); labels are translated. Opened from the Scoring profile popover. Display only: it changes nothing.
 */
import { useMemo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { scoringMathsModel, type IndicatorMaths } from "@/lib/scoring-maths";
import { requestHowScoring } from "@/lib/how-scoring-request";

type T = (key: string, vars?: Record<string, string | number>) => string;

function IndicatorCard({ r, t }: { r: IndicatorMaths; t: T }) {
  return (
    <li data-testid="sm-row" data-id={r.id} data-voting={r.voting ? "1" : "0"} className="min-w-0 rounded border border-zinc-800 bg-zinc-900/60 p-2">
      <p className="font-medium text-zinc-100"><bdi>{r.name}</bdi></p>
      <dl className="mt-1 grid gap-1 text-[11px]">
        <div><dt className="inline text-zinc-400">{t("sm.params")}: </dt>
          <dd className="inline" dir="ltr"><code className="break-words">{r.params.map((p) => `${p.name} = ${p.value}`).join(", ")}</code></dd></div>
        <div><dt className="text-zinc-400">{t("sm.formula")}</dt>
          <dd dir="ltr" className="break-words text-start text-zinc-300">{r.formula}</dd></div>
        {r.bull && <div><dt className="inline text-zinc-400">{t("sm.bull")}: </dt><dd className="inline" dir="ltr"><code data-testid="sm-bull">{r.bull.text}</code></dd></div>}
        {r.bear && <div><dt className="inline text-zinc-400">{t("sm.bear")}: </dt><dd className="inline" dir="ltr"><code data-testid="sm-bear">{r.bear.text}</code></dd></div>}
        <div><dt className="inline text-zinc-400">{t("sm.valid")}: </dt><dd className="inline" dir="ltr">{r.valid.text}</dd></div>
      </dl>
      <p className="mt-1 text-[11px] text-zinc-400">{t("sm.warm", { n: r.minBars })}</p>
    </li>
  );
}

export function ScoringMathsDialog({ open, onOpenChange, t, activeId }: {
  open: boolean; onOpenChange: (v: boolean) => void; t: T;
  /** Active engine id (differs from the default id under a custom scoring profile). */
  activeId?: string;
}) {
  // Built only while open: v2ConfigId() runs the v2 fingerprint once.
  const m = useMemo(() => (open ? scoringMathsModel() : null), [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="scoring-maths" className="max-h-[90dvh] max-w-3xl overflow-y-auto border-zinc-800 bg-zinc-950 text-zinc-200 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("sm.title")}</DialogTitle>
          <DialogDescription className="text-zinc-400">
            {m ? t("sm.intro", { version: m.engineVersion, id: m.configId }) : ""}
          </DialogDescription>
        </DialogHeader>
        {m && activeId && activeId !== m.configId && (
          <p data-testid="sm-active" className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-200">{t("sm.active", { id: activeId })}</p>
        )}
        {m && (
          <div className="grid min-w-0 gap-4 text-xs">
            <section aria-labelledby="sm-how" className="grid gap-1">
              <h3 id="sm-how" className="text-sm font-medium text-zinc-100">{t("sm.how")}</h3>
              <ul className="list-disc space-y-1 ps-4">
                <li>{t("sm.closed", { bars: m.engineBars, min: m.minEngineBars })}</li>
                <li>{t("sm.blocs")}</li>
                <li data-testid="sm-gate">{t("sm.gate", { first: m.erGateLow, last: m.erGateHigh, n: m.erPeriod })}</li>
                <li data-testid="sm-bands">{t("sm.bands", { first: m.neutralBand, last: m.strongBand, n: m.minValid, total: m.indicators.filter((r) => r.voting).length })}</li>
                <li>{t("sm.lowvol", { pct: Math.round(m.lowVolatilityPercentile * 100) })}</li>
              </ul>
            </section>
            {m.blocs.map((b) => (
              <section key={b.bloc} aria-labelledby={`sm-bloc-${b.bloc}`} data-testid="sm-bloc" data-bloc={b.bloc} className="grid gap-2">
                <h3 id={`sm-bloc-${b.bloc}`} className="text-sm font-medium text-zinc-100">
                  {t(`sm.bloc.${b.bloc}`)} · {b.members.length} · {t(b.gated ? "sm.weightG" : "sm.weight1")}
                </h3>
                <ul className="grid gap-2 sm:grid-cols-2">{b.members.map((r) => <IndicatorCard key={r.id} r={r} t={t} />)}</ul>
              </section>
            ))}
            <section aria-labelledby="sm-info" className="grid gap-2">
              <h3 id="sm-info" className="text-sm font-medium text-zinc-100">{t("sm.info")}</h3>
              <ul className="grid gap-2 sm:grid-cols-2">{m.indicators.filter((r) => !r.voting).map((r) => <IndicatorCard key={r.id} r={r} t={t} />)}</ul>
            </section>
            <p data-testid="sm-v2" className="rounded border border-zinc-800 p-2 text-zinc-300">{t("sm.v2", { version: m.v2.version, id: m.v2.configId })}</p>
            <p className="break-words">
              <a data-testid="sm-doc" className="text-cyan-300 underline-offset-2 hover:underline" href={m.docUrl} target="_blank" rel="noopener noreferrer">{t("sm.doc")}</a>
              {" "}<code dir="ltr">{m.docPath}</code>
            </p>
            {/* v2.10 (WP37): the plain-language page, with a worked example on a real candle. */}
            <p><button type="button" data-testid="sm-open-hsw" className="h-8 rounded border border-zinc-700 px-2 text-zinc-200 hover:bg-zinc-800"
              onClick={() => { onOpenChange(false); window.setTimeout(() => requestHowScoring(null), 0); }}>{t("hsw.title")}</button></p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
