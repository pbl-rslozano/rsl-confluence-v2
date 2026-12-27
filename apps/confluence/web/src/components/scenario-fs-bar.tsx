"use client";
/**
 * scenario-fs-bar.tsx — v2.11 (WP46) the slim scenarios bar shown at the top of the full-screen price chart while the
 * Scenarios projection is on: the 6 / 24 bars choice (its own test id, so it never clashes with the panel's), the three
 * odds for the chosen horizon, "Possible scenarios from past data — not a forecast." and "Hide from chart".
 * The horizon is the one shared with the detail sheet's panel (scenario-view.ts). While a new horizon is computed the bar
 * stays and shows the panel's "Simulating…" text; only the drawn paths wait for the result. Display only.
 */
import { RadioPills } from "@/components/ui/radio-pills";
import { SC_HORIZONS, type ScHorizon } from "@/lib/scenarios";
import { useRsl } from "@/rsl/RslContext";

export interface ScenarioFsOdds {
  id: string;
  label: string;
  p: number;
}

export function ScenarioFsBar({ horizon, onHorizon, odds, pending, na = false, onHide }: {
  horizon: ScHorizon;
  onHorizon: (h: ScHorizon) => void;
  odds: ScenarioFsOdds[] | null;
  pending: boolean;
  /** Not enough history for this horizon: the panel's "not enough" text instead of odds. */
  na?: boolean;
  onHide: () => void;
}) {
  const { t } = useRsl();
  return (
    <div data-testid="scenarios-fs-bar" role="region" aria-label={t("sc.title")}
      className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-cyan-900/60 bg-cyan-950/20 px-2 py-1.5 text-xs text-zinc-300">
      <span className="flex items-center gap-1.5">
        <span className="text-zinc-500">{t("sc.horizon")}</span>
        <RadioPills testId="scenarios-h-fs" label={t("sc.horizon")} value={horizon}
          options={SC_HORIZONS.map((h) => ({ value: h as ScHorizon, label: t("sc.h", { h }) }))} onChange={onHorizon} />
      </span>
      <span data-testid="scenarios-fs-odds" aria-live="polite" className="font-mono tabular-nums">
        {na ? <span className="font-sans text-zinc-400">{t("sc.notEnough")}</span>
          : pending || !odds ? <span className="font-sans text-zinc-500">{t("sc.loading")}</span>
          : odds.map((o, i) => (
            <span key={o.id} data-fs-scenario={o.id} data-p={o.p}>
              {i > 0 && <span className="text-zinc-600"> · </span>}
              <span className="font-sans">{o.label}</span> {(o.p * 100).toFixed(1)} %
            </span>
          ))}
      </span>
      <span className="text-zinc-500">{t("sc.header")}</span>
      <button type="button" data-testid="scenarios-fs-hide" onClick={onHide}
        className="rsl-touch ms-auto min-h-8 rounded-md border border-zinc-700 px-2 text-xs text-zinc-200 hover:border-zinc-500">
        {t("sc.hideFromChart")}
      </button>
    </div>
  );
}
