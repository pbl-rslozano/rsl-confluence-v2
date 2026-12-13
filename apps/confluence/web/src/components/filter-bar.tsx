"use client";
/**
 * filter-bar.tsx — v2.9 (WP32, ADR-0024): the Scanner's filter bar. Timeframes (up to 4 since v2.10, base first), condition chips
 * with their timeframe, "+ Condition", match all/any, presets and Clear, the match count, and the venue-limit notice
 * with "Check anyway" / "View on …". Filtering only: it never changes a score, a vote or the ledger.
 */
import { useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { MAX_CONDITIONS, MAX_TFS, reindexCondition, validateRuleSet, type Condition, type Group, type RuleSet } from "@/lib/conditions";
import { CONDITION_TFS, tfMs } from "@/lib/conditions-tf";
import { PRESETS, presetRuleSet, type PresetId } from "@/lib/conditions-presets";
import { ALT_VENUES, effectiveLevels, levelsChoices, swingLevelParams, type Regime } from "@/lib/rule-scan";
import type { RulePrompt } from "@/lib/use-rule-scan";
import { VOTING_SLOT_IDS } from "@/lib/indicators";

type T = (key: string, vars?: Record<string, unknown>) => string;

const VOTE_NAMES: Record<string, string> = {
  sma: "SMA", ema: "EMA", macd: "MACD", adx: "ADX", psar: "Parabolic SAR", ichimoku: "Ichimoku", supertrend: "SuperTrend",
  rsi: "RSI", stochastic: "Stochastic", cci: "CCI", williams: "Williams %R", ao: "Awesome Oscillator", mfi: "MFI",
  bollinger: "Bollinger", keltner: "Keltner", vwap: "VWAP", obv: "OBV", cmf: "CMF",
};
const VOTE_IDS = VOTING_SLOT_IDS.filter((x): x is NonNullable<typeof x> => x !== null);

const op = (o: unknown) => (o === "lte" ? "≤" : "≥");
const pct = (r: unknown) => `${Math.round(Number(r) * 1000) / 10}`;

function levelName(level: number, t: T): string {
  if (level === 0) return t("sig.neutral");
  const side = level > 0 ? t("sig.buy") : t("sig.sell");
  return Math.abs(level) === 2 ? `${t("sig.strong")} ${side}` : side;
}

/** The chip text of one condition (without its timeframe tag). */
export function conditionLabel(c: Condition, t: T, tfs?: readonly string[]): string {
  const p = c.params as Record<string, string | number>;
  let s: string;
  switch (c.kind) {
    case "signal": s = p.min !== undefined ? t("rules.k.signalMin", { level: levelName(Number(p.min), t) }) : t("rules.k.signalMax", { level: levelName(Number(p.max), t) }); break;
    case "score": s = t("rules.k.score", { op: op(p.op), x: p.x }); break;
    case "vote": s = t("rules.k.vote", { name: VOTE_NAMES[String(p.id)] ?? String(p.id), state: p.state === "BULLISH" ? t("sig.buy") : p.state === "BEARISH" ? t("sig.sell") : t("sig.neutral") }); break;
    case "ma": s = t(p.side === "below" ? "rules.k.maBelow" : "rules.k.maAbove", { ma: `${String(p.type).toUpperCase()} ${p.len}` }); break;
    case "maStack": s = t(p.dir === "down" ? "rules.k.stackDown" : "rules.k.stackUp"); break;
    case "supertrend": s = t(p.event === "flip" ? (p.dir === "down" ? "rules.k.stFlipDown" : "rules.k.stFlipUp") : (p.dir === "down" ? "rules.k.stDown" : "rules.k.stUp")); break;
    case "darvas": s = t(p.state === "breakUp" ? "rules.k.dvUp" : p.state === "breakDown" ? "rules.k.dvDown" : "rules.k.dvActive"); break;
    case "fib": s = t("rules.k.fib", { lo: pct(p.lo), hi: pct(p.hi) }); break;
    case "elliott": s = t(p.dir === "down" ? "rules.k.ewDown" : "rules.k.ewUp", { size: t(`rules.size.${p.size ?? "medium"}`) }); break;
    case "efficiency": s = t("rules.k.efficiency", { op: op(p.op), x: p.x }); break;
    case "adx": s = t("rules.k.adx", { op: op(p.op), x: p.x }); break;
    case "rsi": s = t("rules.k.rsi", { lo: p.lo, hi: p.hi }); break;
    case "macd": s = t(p.side === "below" ? "rules.k.macdBelow" : "rules.k.macdAbove"); break;
    case "squeeze": s = t("rules.k.squeeze"); break;
    case "relVolume": s = t("rules.k.relVolume", { x: p.x }); break;
    case "change": s = t("rules.k.change", { n: p.bars, op: op(p.op), x: p.x }); break;
    // v2.10 (D2): with the rule's timeframes known, name the levels' timeframe when it is not the condition's own.
    case "swingLevel": {
      s = t(p.dir === "down" ? "rules.k.slDown" : "rules.k.slUp", { size: t(`rules.size.${p.size ?? "medium"}`) });
      const lv = p.levels === undefined ? undefined : tfs?.[Number(p.levels)];
      if (lv && Number(p.levels) !== (c.tf ?? 0)) s = `${s} · ${lv}`;
      break;
    }
  }
  if ((c.within ?? 1) > 1) s = t("rules.within", { label: s, n: c.within });
  return c.not ? t("rules.not", { label: s }) : s;
}

/* -------------------------------------------------------------------- condition editor templates */

type Field = { key: string; label: string; kind: "num" | "select"; options?: { value: string | number; label: string }[]; min?: number; max?: number; step?: number };
interface Template { id: string; kind: Condition["kind"]; fixed: Record<string, string | number>; fields: (t: T, tfs: string[], tf: number) => Field[]; defaults: Record<string, string | number> }

const OPS = [{ value: "gte", label: "≥" }, { value: "lte", label: "≤" }];
const TEMPLATES: Template[] = [
  { id: "signalMin", kind: "signal", fixed: {}, defaults: { min: 1 }, fields: (t) => [{ key: "min", label: t("rules.p.level"), kind: "select", options: [2, 1, 0, -1, -2].map((v) => ({ value: v, label: levelName(v, t) })) }] },
  { id: "signalMax", kind: "signal", fixed: {}, defaults: { max: -1 }, fields: (t) => [{ key: "max", label: t("rules.p.level"), kind: "select", options: [2, 1, 0, -1, -2].map((v) => ({ value: v, label: levelName(v, t) })) }] },
  { id: "score", kind: "score", fixed: {}, defaults: { op: "gte", x: 30 }, fields: (t) => [{ key: "op", label: t("rules.p.op"), kind: "select", options: OPS }, { key: "x", label: t("rules.p.value"), kind: "num", min: -100, max: 100, step: 1 }] },
  { id: "vote", kind: "vote", fixed: {}, defaults: { id: "rsi", state: "BULLISH" }, fields: (t) => [
    { key: "id", label: t("rules.p.indicator"), kind: "select", options: VOTE_IDS.map((v) => ({ value: v, label: VOTE_NAMES[v] })) },
    { key: "state", label: t("rules.p.vote"), kind: "select", options: [{ value: "BULLISH", label: t("sig.buy") }, { value: "NEUTRAL", label: t("sig.neutral") }, { value: "BEARISH", label: t("sig.sell") }] }] },
  { id: "maAbove", kind: "ma", fixed: { side: "above" }, defaults: { type: "ema", len: 200 }, fields: (t) => maFields(t) },
  { id: "maBelow", kind: "ma", fixed: { side: "below" }, defaults: { type: "ema", len: 200 }, fields: (t) => maFields(t) },
  { id: "stackUp", kind: "maStack", fixed: { dir: "up" }, defaults: {}, fields: () => [] },
  { id: "stackDown", kind: "maStack", fixed: { dir: "down" }, defaults: {}, fields: () => [] },
  { id: "stUp", kind: "supertrend", fixed: { dir: "up" }, defaults: {}, fields: () => [] },
  { id: "stDown", kind: "supertrend", fixed: { dir: "down" }, defaults: {}, fields: () => [] },
  { id: "stFlipUp", kind: "supertrend", fixed: { dir: "up", event: "flip" }, defaults: {}, fields: () => [] },
  { id: "stFlipDown", kind: "supertrend", fixed: { dir: "down", event: "flip" }, defaults: {}, fields: () => [] },
  { id: "dvActive", kind: "darvas", fixed: { state: "active" }, defaults: {}, fields: () => [] },
  { id: "dvUp", kind: "darvas", fixed: { state: "breakUp" }, defaults: {}, fields: () => [] },
  { id: "dvDown", kind: "darvas", fixed: { state: "breakDown" }, defaults: {}, fields: () => [] },
  { id: "fib", kind: "fib", fixed: {}, defaults: { lo: 0.5, hi: 0.618 }, fields: (t) => [
    { key: "lo", label: t("rules.p.from"), kind: "select", options: FIB_OPTS }, { key: "hi", label: t("rules.p.to"), kind: "select", options: FIB_OPTS }] },
  { id: "ewUp", kind: "elliott", fixed: { dir: "up" }, defaults: { size: "medium" }, fields: (t) => [sizeField(t)] },
  { id: "ewDown", kind: "elliott", fixed: { dir: "down" }, defaults: { size: "medium" }, fields: (t) => [sizeField(t)] },
  // "Levels from" defaults to the condition's own timeframe (no `levels` in the defaults; see effectiveLevels).
  { id: "slUp", kind: "swingLevel", fixed: { dir: "up" }, defaults: { size: "medium" }, fields: (t, tfs, tf) => [sizeField(t), levelsField(t, tfs, tf)] },
  { id: "slDown", kind: "swingLevel", fixed: { dir: "down" }, defaults: { size: "medium" }, fields: (t, tfs, tf) => [sizeField(t), levelsField(t, tfs, tf)] },
  { id: "efficiency", kind: "efficiency", fixed: {}, defaults: { op: "gte", x: 0.4 }, fields: (t) => [{ key: "op", label: t("rules.p.op"), kind: "select", options: OPS }, { key: "x", label: t("rules.p.value"), kind: "num", min: 0, max: 1, step: 0.05 }] },
  { id: "adx", kind: "adx", fixed: {}, defaults: { op: "gte", x: 25 }, fields: (t) => [{ key: "op", label: t("rules.p.op"), kind: "select", options: OPS }, { key: "x", label: t("rules.p.value"), kind: "num", min: 0, max: 100, step: 1 }] },
  { id: "rsi", kind: "rsi", fixed: {}, defaults: { lo: 40, hi: 60 }, fields: (t) => [{ key: "lo", label: t("rules.p.from"), kind: "num", min: 0, max: 100, step: 1 }, { key: "hi", label: t("rules.p.to"), kind: "num", min: 0, max: 100, step: 1 }] },
  { id: "macdAbove", kind: "macd", fixed: { side: "above" }, defaults: {}, fields: () => [] },
  { id: "macdBelow", kind: "macd", fixed: { side: "below" }, defaults: {}, fields: () => [] },
  { id: "squeeze", kind: "squeeze", fixed: {}, defaults: {}, fields: () => [] },
  { id: "relVolume", kind: "relVolume", fixed: {}, defaults: { x: 1.5 }, fields: (t) => [{ key: "x", label: t("rules.p.value"), kind: "num", min: 0, max: 100, step: 0.1 }] },
  { id: "change", kind: "change", fixed: {}, defaults: { bars: 5, op: "gte", x: 3 }, fields: (t) => [
    { key: "bars", label: t("rules.p.bars"), kind: "num", min: 1, max: 500, step: 1 }, { key: "op", label: t("rules.p.op"), kind: "select", options: OPS }, { key: "x", label: t("rules.p.value"), kind: "num", min: -100, max: 1000, step: 0.5 }] },
];
const FIB_OPTS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].map((v) => ({ value: v, label: `${pct(v)} %` }));
function maFields(t: T): Field[] {
  return [{ key: "type", label: t("rules.p.average"), kind: "select", options: [{ value: "ema", label: "EMA" }, { value: "sma", label: "SMA" }] },
    { key: "len", label: t("rules.p.length"), kind: "select", options: [20, 50, 100, 200].map((v) => ({ value: v, label: String(v) })) }];
}
function sizeField(t: T): Field {
  return { key: "size", label: t("rules.p.size"), kind: "select", options: ["small", "medium", "large"].map((v) => ({ value: v, label: t(`rules.size.${v}`) })) };
}
/**
 * v2.10 (D2): the timeframe whose confirmed swings give a swingLevel's level (index into the rule's timeframes). M3: only
 * the condition's own timeframe and those above it are offered.
 */
function levelsField(t: T, tfs: string[], tf: number): Field {
  return { key: "levels", label: t("rules.p.levels"), kind: "select", options: levelsChoices(tfs.length, tf).map((j) => ({ value: j, label: tfs[j] })) };
}
function templateName(tp: Template, t: T): string {
  return conditionLabel({ kind: tp.kind, params: { ...tp.defaults, ...tp.fixed } }, t);
}

function ConditionEditor({ tfs, t, onAdd, onCancel }: { tfs: string[]; t: T; onAdd: (c: Condition) => void; onCancel: () => void }) {
  const uid = useId();
  const [tplId, setTplId] = useState("maAbove");
  const tpl = TEMPLATES.find((x) => x.id === tplId)!;
  const [vals, setVals] = useState<Record<string, string | number>>(tpl.defaults);
  const [tf, setTf] = useState(0);
  const [within, setWithin] = useState(1);
  const [not, setNot] = useState(false);
  const [err, setErr] = useState("");
  const pick = (id: string) => { const n = TEMPLATES.find((x) => x.id === id)!; setTplId(id); setVals(n.defaults); setErr(""); };
  // M3: "Levels from" shows the condition's own timeframe until a higher one is chosen (and moves up with it).
  const levelsNow = effectiveLevels(vals.levels === undefined || vals.levels === "" ? undefined : Number(vals.levels), tf);
  const valueOf = (key: string) => (key === "levels" ? levelsNow : vals[key]);
  const submit = () => {
    let params: Record<string, string | number> = { ...tpl.fixed };
    for (const f of tpl.fields(t, tfs, tf)) {
      const raw = valueOf(f.key);
      params[f.key] = f.kind === "num" || typeof tpl.defaults[f.key] === "number" || f.key === "levels" ? Number(raw) : String(raw);
    }
    // M3: `levels` equal to the condition's own timeframe is left out (one fingerprint for the same logic).
    if (tpl.kind === "swingLevel") params = swingLevelParams(params, tf) as Record<string, string | number>;
    const cond: Condition = { kind: tpl.kind, params, ...(tf ? { tf } : {}), ...(within > 1 ? { within } : {}), ...(not ? { not: true } : {}) };
    const v = validateRuleSet({ v: 1, tfs, root: { op: "all", items: [cond] } });
    if (!v.ok) { setErr(t("rules.invalid")); return; }
    onAdd(cond);
  };
  const cls = "h-7 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs text-zinc-100";
  return (
    <form data-testid="rule-editor" className="flex w-full flex-wrap items-end gap-2 rounded border border-zinc-700 bg-zinc-900 p-2"
      onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {/* Explicit label/id pairs: an implicit label around a <select> would also announce its options. */}
      <div className="grid gap-0.5"><label htmlFor={`${uid}-kind`}>{t("rules.p.condition")}</label>
        <select id={`${uid}-kind`} className={cls} value={tplId} onChange={(e) => pick(e.target.value)}>
          {TEMPLATES.map((x) => <option key={x.id} value={x.id}>{templateName(x, t)}</option>)}
        </select>
      </div>
      {tpl.fields(t, tfs, tf).map((f) => (
        <div key={f.key} className="grid gap-0.5"><label htmlFor={`${uid}-${f.key}`}>{f.label}</label>
          {f.kind === "select" ? (
            <select id={`${uid}-${f.key}`} className={cls} value={String(valueOf(f.key))} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>
              {f.options!.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
            </select>
          ) : (
            <input id={`${uid}-${f.key}`} className={`${cls} w-20`} type="number" min={f.min} max={f.max} step={f.step} value={vals[f.key]}
              onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
          )}
        </div>
      ))}
      <div className="grid gap-0.5"><label htmlFor={`${uid}-tf`}>{t("rules.p.timeframe")}</label>
        <select id={`${uid}-tf`} className={cls} value={tf} onChange={(e) => setTf(Number(e.target.value))}>
          {tfs.map((x, j) => <option key={x} value={j}>{x}</option>)}
        </select>
      </div>
      <div className="grid gap-0.5"><label htmlFor={`${uid}-w`}>{t("rules.p.within")}</label>
        <input id={`${uid}-w`} className={`${cls} w-16`} type="number" min={1} max={50} step={1} value={within} onChange={(e) => setWithin(Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 1))))} />
      </div>
      <label className="flex h-7 items-center gap-1"><input type="checkbox" checked={not} onChange={(e) => setNot(e.target.checked)} /> {t("rules.p.not")}</label>
      <button type="submit" className="h-7 rounded bg-emerald-600 px-2 font-semibold text-white">{t("rules.addBtn")}</button>
      <button type="button" className="h-7 rounded border border-zinc-700 px-2" onClick={onCancel}>{t("rules.cancel")}</button>
      {err && <p role="alert" className="w-full text-rose-300">{err}</p>}
    </form>
  );
}

/* -------------------------------------------------------------------- the bar */

export interface FilterBarProps {
  rules: RuleSet | null;
  baseTf: string;
  onChange: (rules: RuleSet | null) => void;
  matched: number;
  total: number;
  unknown: number;
  checking: { done: number; total: number } | null;
  prompt: RulePrompt | null;
  sourceLabel: string;
  venueLabel: (id: string) => string;
  currentSource: string;
  onApprove: () => void;
  onViewOn: (venue: string) => void;
  t: T;
}

/** Flat list of the top-level items (the editor builds one level; presets may nest, shown flattened). */
function leaves(g: Group): Condition[] {
  return g.items.flatMap((x) => ("op" in x ? leaves(x) : [x]));
}

/**
 * The rule editor itself (timeframes, match all/any, condition chips, + Condition, presets). Used by the scanner's
 * filter bar and, v2.9 (WP34), by the Strategy Lab for entry and exit rules. `fixedTfs` locks the timeframes (exit
 * rules use the entry's); `presets` shows the preset menu. `children` render after the presets (Clear, status…).
 */
export function RuleChips({ rules, baseTf, onChange, t, fixedTfs, presets = true, matchDefault = "all", children }: {
  rules: RuleSet | null;
  baseTf: string;
  onChange: (rules: RuleSet | null) => void;
  t: T;
  fixedTfs?: string[];
  presets?: boolean;
  matchDefault?: "all" | "any";
  children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const tfs = fixedTfs ?? rules?.tfs ?? [baseTf];
  const items = rules?.root.items ?? [];
  const count = rules ? leaves(rules.root).length : 0;
  const higher = CONDITION_TFS.filter((x) => (tfMs(x) ?? 0) > (tfMs(tfs[tfs.length - 1]) ?? Infinity));
  const set = (next: RuleSet | null) => onChange(next && next.root.items.length ? next : null);
  const base = (): RuleSet => (rules ? { ...rules, tfs } : { v: 1, tfs, root: { op: matchDefault, items: [] } });
  const addTf = (tf: string) => { const r = base(); if (r.tfs.length < MAX_TFS) onChange({ ...r, tfs: [...r.tfs, tf] }); };
  const removeTf = (j: number) => {
    if (!rules || j === 0) return;
    // Conditions on the removed timeframe go with it; later timeframes shift down by one.
    const fix = (n: Condition | Group): (Condition | Group)[] => {
      if ("op" in n) { const it = n.items.flatMap(fix); return it.length ? [{ ...n, items: it }] : []; }
      const r = reindexCondition(n, (x) => (x === j ? -1 : x > j ? x - 1 : x));
      return r ? [r] : [];
    };
    const root = fix(rules.root)[0] as Group | undefined;
    const next = { ...rules, tfs: rules.tfs.filter((_, x) => x !== j), root: root ?? { op: rules.root.op, items: [] } };
    onChange(next.root.items.length || next.tfs.length > 1 ? next : null);
  };
  const removeItem = (i: number) => { if (rules) set({ ...rules, root: { ...rules.root, items: rules.root.items.filter((_, x) => x !== i) } }); };
  const applyPreset = (id: string) => {
    if (!id) return;
    const pr = presetRuleSet(id as PresetId, tfs);
    onChange({ ...pr, name: undefined });
  };
  const chip = "inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5";
  const cls = "h-6 rounded border border-zinc-700 bg-zinc-950 px-1 text-xs text-zinc-100";
  return (
    <>
      {!fixedTfs && (
        <>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">{t("rules.timeframes")}</span>
          {tfs.map((tf, j) => (
            <span key={tf} className={chip} data-testid="rule-tf">
              <span className="font-mono">{tf}</span>
              {j > 0 && <button type="button" aria-label={t("rules.removeTf", { tf })} onClick={() => removeTf(j)} className="text-zinc-500 hover:text-zinc-200"><X className="h-3 w-3" aria-hidden="true" /></button>}
            </span>
          ))}
          {tfs.length < MAX_TFS && higher.length > 0 && (
            <select aria-label={t("rules.addTf")} className={cls} value="" onChange={(e) => e.target.value && addTf(e.target.value)}>
              <option value="">{t("rules.addTf")}</option>
              {higher.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          )}
          <span className="mx-1 text-zinc-700" aria-hidden="true">|</span>
        </>
      )}
      {items.length > 1 && (
        <select aria-label={t("rules.match")} className={cls} value={rules!.root.op} onChange={(e) => onChange({ ...rules!, root: { ...rules!.root, op: e.target.value as "all" | "any" } })}>
          <option value="all">{t("rules.all")}</option>
          <option value="any">{t("rules.any")}</option>
        </select>
      )}
      {items.map((it, i) => (
        <span key={i} className={chip} data-testid="rule-chip">
          {"op" in it ? (
            <span>{leaves(it).map((c) => `${tfs[c.tf ?? 0]} ${conditionLabel(c, t, tfs)}`).join(it.op === "any" ? ` ${t("rules.or")} ` : " · ")}</span>
          ) : (
            <><span className="font-mono text-[10px] text-zinc-500">{tfs[it.tf ?? 0]}</span><span>{conditionLabel(it, t, tfs)}</span></>
          )}
          <button type="button" aria-label={t("rules.remove", { label: "op" in it ? leaves(it).map((c) => conditionLabel(c, t)).join(", ") : conditionLabel(it, t) })}
            onClick={() => removeItem(i)} className="text-zinc-500 hover:text-zinc-200"><X className="h-3 w-3" aria-hidden="true" /></button>
        </span>
      ))}
      {count < MAX_CONDITIONS && !editing && (
        <button type="button" onClick={() => setEditing(true)} className="h-6 rounded border border-dashed border-zinc-600 px-2 text-zinc-300">{t("rules.add")}</button>
      )}
      {presets && (
        <select aria-label={t("rules.preset")} className={cls} value="" onChange={(e) => applyPreset(e.target.value)}>
          <option value="">{t("rules.preset")}</option>
          {PRESETS.map((x) => <option key={x.id} value={x.id}>{t(`rules.preset.${x.id}`)}</option>)}
        </select>
      )}
      {children}
      {editing && <ConditionEditor tfs={tfs} t={t} onCancel={() => setEditing(false)}
        onAdd={(c) => { const r = base(); onChange({ ...r, root: { ...r.root, items: [...r.root.items, c] } }); setEditing(false); }} />}
    </>
  );
}

export function FilterBar(p: FilterBarProps) {
  const { rules, baseTf, onChange, t } = p;
  return (
    <section aria-label={t("rules.region")} data-testid="filter-bar" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800 px-2 py-1 text-xs text-zinc-300">
      <RuleChips rules={rules} baseTf={baseTf} onChange={onChange} t={t}>
        {rules && <button type="button" onClick={() => onChange(null)} className="h-6 rounded border border-zinc-700 px-2">{t("rules.clear")}</button>}
        <span className="ms-auto text-zinc-400" role="status" data-testid="rule-status">
          {p.checking ? t("rules.checking", { done: p.checking.done, total: p.checking.total })
            : rules ? <>{t("rules.count", { n: p.matched, total: p.total })}{p.unknown > 0 && <> · {t("rules.unknown", { n: p.unknown })}</>}</> : t("rules.hint")}
        </span>
      </RuleChips>
      {p.prompt && (
        <div role="region" aria-label={t("rules.limitTitle", { venue: p.sourceLabel })} data-testid="rule-limit"
          className="flex w-full flex-wrap items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-100">
          <span className="w-full sm:w-auto sm:flex-1">
            {p.prompt.tight
              ? t("rules.limitBody", { venue: p.sourceLabel, tfs: p.prompt.tfs.join(", "), n: p.prompt.pairs, req: p.prompt.requests, min: Math.max(1, Math.ceil((p.prompt.ms ?? 0) / 60000)) })
              : t("rules.budgetBody", { tfs: p.prompt.tfs.join(", "), n: p.prompt.pairs, req: p.prompt.requests })}
          </span>
          <button type="button" onClick={p.onApprove} className="h-7 rounded border border-amber-400/60 px-2">{t("rules.limitRun")}</button>
          {p.prompt.tight && ALT_VENUES.filter((v) => v !== p.currentSource).map((v) => (
            <button key={v} type="button" onClick={() => p.onViewOn(v)} className="h-7 rounded bg-zinc-800 px-2 text-zinc-100">{t("rules.limitView", { venue: p.venueLabel(v) })}</button>
          ))}
        </div>
      )}
    </section>
  );
}

const REGIME_STYLE: Record<Regime, string> = {
  bull: "border-emerald-500/40 text-emerald-300", bear: "border-rose-500/40 text-rose-300", squeeze: "border-amber-500/40 text-amber-300",
  range: "border-zinc-600 text-zinc-300", mixed: "border-zinc-700 text-zinc-500",
};

/** The list's Rules cell: the match mark and one regime tag per rule-set timeframe (display only). */
export function RuleCell({ tfs, regimes, value, t }: { tfs: string[]; regimes: (Regime | null)[] | undefined; value: boolean | null | undefined; t: T }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1" data-testid="rule-cell">
      <span className={value === true ? "text-emerald-400" : value === false ? "text-zinc-600" : "text-zinc-500"} title={t(value === true ? "rules.yes" : value === false ? "rules.no" : "rules.maybe")}>
        {value === true ? "✓" : value === false ? "–" : "?"}<span className="sr-only">{t(value === true ? "rules.yes" : value === false ? "rules.no" : "rules.maybe")}</span>
      </span>
      {tfs.map((tf, j) => {
        const r = regimes?.[j] ?? null;
        return (
          <span key={tf} data-regime={r ?? "none"} className={`rounded border px-1 text-[10px] ${r ? REGIME_STYLE[r] : "border-zinc-800 text-zinc-600"}`}>
            {tf} {r ? t(`rules.rg.${r}`) : "·"}
          </span>
        );
      })}
    </span>
  );
}
