"use client";

import { useEffect, useRef, useState } from "react";
import { VOTING_INDICATORS, normalizeScoringProfile, type ScoringProfile, type VotingIndicatorId } from "@/lib/scoring-profile";
import { LIQUIDITY_FLOOR_CHOICES } from "@/lib/market-client";
import { floorLabel } from "@/lib/scan-pipeline";
import type { FundPulse } from "@/lib/preferences-store";
import { onScoringMathsRequest, requestHowScoring } from "@/lib/how-scoring-request";
import { ScoringMathsDialog } from "@/components/scoring-maths-dialog";
import { ShellPopover } from "@/components/shell-popover";

type T = (key: string, vars?: Record<string, string | number>) => string;

export function ScoringProfileEditor({ profile, configId, onApply, disabled, liquidityFloorUsd, onLiquidityFloor, fundPulse, onFundPulse, fundRankColumn, onFundRankColumn, recordRadar, onRecordRadar, confluenceV2Line, onConfluenceV2Line, t }: {
  profile: ScoringProfile | null;
  configId: string;
  onApply: (profile: ScoringProfile | null) => Promise<void>;
  disabled: boolean;
  /** v2.8 (WP19): crypto liquidity floor (US$ of 24 h quote volume; 0 = off) — a scan setting, applied on the next scan. */
  liquidityFloorUsd: number;
  onLiquidityFloor: (usd: number) => void;
  /** v2.8 (WP21): disagreement pulse mode and the optional Fund rank column (both display settings). */
  fundPulse: FundPulse;
  onFundPulse: (mode: FundPulse) => void;
  fundRankColumn: boolean;
  onFundRankColumn: (on: boolean) => void;
  /** v2.8 (WP25): log the radar context on new ledger rows (contacts the radar hosts while on). */
  recordRadar: boolean;
  onRecordRadar: (on: boolean) => void;
  confluenceV2Line: boolean;
  onConfluenceV2Line: (on: boolean) => void;
  t: T;
}) {
  const floorChoices = [...new Set<number>([...LIQUIDITY_FLOOR_CHOICES, liquidityFloorUsd])].sort((a, b) => a - b);
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<VotingIndicatorId[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const toggle = useRef<HTMLButtonElement | null>(null);
  const [mathsOpen, setMathsOpen] = useState(false); // v2.10 (WP38): Scoring maths page
  // v2.10 (WP37): "How scoring works" links here.
  useEffect(() => onScoringMathsRequest(() => setMathsOpen(true)), []);
  const draft = () => normalizeScoringProfile({ version: 1, enabled });

  async function apply() {
    setBusy(true);
    try {
      await onApply(draft());
      setMessage("Scoring profile applied.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Profile could not be applied.");
    } finally {
      setBusy(false);
    }
  }

  function exportProfile() {
    const value = draft() ?? { version: 1, enabled: VOTING_INDICATORS.map((indicator) => indicator.id) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "scoring-profile.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="relative">
      <button type="button" ref={toggle} disabled={disabled} aria-expanded={open}
        className="h-8 rounded border border-zinc-700 px-2 text-xs"
        onClick={() => {
          if (!open) {
            setEnabled(profile?.enabled ?? VOTING_INDICATORS.map((indicator) => indicator.id));
            setMessage("");
          }
          setOpen(!open);
        }}>Scoring profile · {profile ? "Custom" : "Default"}</button>
      {/* v2.12 (WP53): drawn in <body> under the toggle (ShellPopover), so the ribbon never clips it. */}
      {open && (<ShellPopover anchor={toggle} onClose={() => setOpen(false)}>
        <section aria-label="Scoring profile editor" className="grid max-h-[calc(100vh-12px)] w-72 gap-2 overflow-auto rounded border border-zinc-700 bg-zinc-900 p-3 text-xs shadow-xl">
          <p>Active engine <code>{configId}</code></p>
          {/* v2.10 (WP37): the plain-language page about the engine, built from it; focus comes back to this toggle. */}
          <button type="button" data-testid="hsw-open-profile" className="h-8 justify-self-start rounded border border-zinc-700 px-2"
            onClick={() => { setOpen(false); requestHowScoring(toggle.current); }}>{t("hsw.title")}</button>
          <button type="button" data-testid="scoring-maths-open" className="h-7 justify-self-start rounded border border-cyan-500/40 bg-cyan-500/10 px-2 text-cyan-200"
            onClick={() => setMathsOpen(true)}>{t("sm.open")}</button>
          <label className="grid gap-1" title={t("liq.help")}>
            <span>{t("liq.floor")}</span>
            <select data-testid="liquidity-floor" value={String(liquidityFloorUsd)} disabled={disabled}
              className="h-7 rounded border border-zinc-700 bg-zinc-900 px-1"
              onChange={(event) => onLiquidityFloor(Number(event.target.value))}>
              {floorChoices.map((usd) => <option key={usd} value={String(usd)}>{usd > 0 ? floorLabel(usd) : t("liq.off")}</option>)}
            </select>
          </label>
          <label className="grid gap-1">
            <span>{t("settings.fundPulse")}</span>
            <select data-testid="fund-pulse" value={fundPulse}
              className="h-7 rounded border border-zinc-700 bg-zinc-900 px-1"
              onChange={(event) => onFundPulse(event.target.value as FundPulse)}>
              {(["three", "off", "keep"] as const).map((m) => <option key={m} value={m}>{t(`settings.fundPulse.${m}`)}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="fund-rank-column" checked={fundRankColumn} onChange={(event) => onFundRankColumn(event.target.checked)} />
            {t("settings.fundRankColumn")}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="record-radar" checked={recordRadar} onChange={(event) => onRecordRadar(event.target.checked)} />
            {t("settings.recordRadar")}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="confluence-v2-setting" checked={confluenceV2Line} onChange={(event) => onConfluenceV2Line(event.target.checked)} />
            {t("settings.confluenceV2")}
          </label>
          <fieldset disabled={busy} className="grid max-h-64 gap-1 overflow-auto">
            <legend>Indicator votes</legend>
            {VOTING_INDICATORS.map((indicator) => <label key={indicator.id} className="flex items-center gap-2">
              <input type="checkbox" checked={enabled.includes(indicator.id)} onChange={(event) => {
                setEnabled(event.target.checked ? [...enabled, indicator.id] : enabled.filter((id) => id !== indicator.id));
              }} />{indicator.name}
            </label>)}
          </fieldset>
          {!enabled.length && <p role="status">No enabled votes. Signals will be suppressed.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void apply()}>Apply scoring profile</button>
            <button type="button" disabled={busy} onClick={() => setEnabled(VOTING_INDICATORS.map((indicator) => indicator.id))}>Reset scoring draft</button>
            <button type="button" disabled={busy} onClick={exportProfile}>Export scoring profile</button>
          </div>
          <label>Import scoring profile
            <input type="file" accept=".json,application/json" disabled={busy} className="w-full" onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              try {
                if (file.size > 16_384) throw new Error("Profile is too large.");
                const imported = normalizeScoringProfile(JSON.parse(await file.text()));
                setEnabled(imported?.enabled ?? VOTING_INDICATORS.map((indicator) => indicator.id));
                setMessage("Profile loaded into the draft.");
              } catch (error) { setMessage(error instanceof Error ? error.message : "Invalid scoring profile."); }
            }} />
          </label>
          {message && <p role="status">{message}</p>}
        </section>
      </ShellPopover>)}
      <ScoringMathsDialog open={mathsOpen} onOpenChange={setMathsOpen} t={t} activeId={configId} />
    </div>
  );
}
