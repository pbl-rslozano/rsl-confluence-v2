/**
 * alert-rules.ts — v2.9 (WP36, ADR-0025): "Alert me" on a saved scan's rules, a strategy's entry (after its forward
 * test passed, or an owner override) and a chart read's regime. One definition, evaluated the same way in the app (in-app
 * inbox, on each scan) and by the recorder (workspace-rules.json v2 → inbox, Telegram or a signed webhook).
 *
 * An alert fires on an edge, on closed bars only: the condition holds on the newest closed bar and did not hold on the
 * bar before (for a regime: the tag differs from the bar before). Never a vote, never an order: the webhook payload says
 * `"execution": "none"` and carries no order field. The live-bot option is reserved (ADR-0025), not built.
 */
import type { Kline } from "./indicators";
import { matchAt, prepare, ruleId, validateRuleSet, type RuleSet, type TfSeries } from "./conditions";
import { tfMs } from "./conditions-tf";
import { hash64, stableStringify } from "./engine-config";
import { htfFromBase, regimeOf, type Regime } from "./rule-scan";
import { strategyId, validateStrategy, type Strategy } from "./strategy";
import { engineSeries } from "./strategy-run";
import type { AssetClass } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";

export const ALERT_KINDS = ["rules", "strategy", "regime"] as const;
export const ALERT_CHANNELS = ["inbox", "telegram", "webhook"] as const;
export const ALERT_MAX = 50;
export const ALERT_SYMBOLS_MAX = 200;
export const ALERT_DISCLAIMER = "analysis only — not financial advice";
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export interface AlertRule {
  v: 1;
  /** rules: the rule id; strategy: the strategy id; regime: a hash of source, timeframe and pair. */
  id: string;
  name: string;
  kind: AlertKind;
  source: string;
  tf: string;
  /** Pairs watched; empty = every pair the scan (or the recorder) scores on this source and timeframe. */
  symbols: string[];
  rules?: RuleSet;
  strategy?: Strategy;
  channel: AlertChannel;
  on: boolean;
  createdAt: number;
  /** Strategy alerts made before the forward test passed: the owner's override time (recorded). */
  earlyOverrideAt?: number | null;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  kind: AlertKind;
  name: string;
  src: string;
  tf: string;
  pair: string;
  barOpen: number;
  barClose: number;
  score: number;
  cfg: string;
  side?: "long" | "short";
  from?: Regime;
  to?: Regime;
}

const PAIR_RE = /^[A-Z0-9]{2,30}$/;
const regimeId = (source: string, tf: string, pair: string) => hash64(stableStringify({ regime: pair, source, tf }));

function idOf(r: Pick<AlertRule, "kind" | "rules" | "strategy" | "source" | "tf" | "symbols">): string {
  if (r.kind === "rules") return ruleId(r.rules!);
  if (r.kind === "strategy") return strategyId(r.strategy!);
  return regimeId(r.source, r.tf, r.symbols[0]);
}

function check(r: Omit<AlertRule, "id" | "v" | "on" | "channel" | "createdAt">): string | null {
  if (!ALERT_KINDS.includes(r.kind)) return "kind";
  if (typeof r.source !== "string" || !r.source || typeof r.tf !== "string" || !tfMs(r.tf)) return "source/tf";
  if (!Array.isArray(r.symbols) || r.symbols.length > ALERT_SYMBOLS_MAX || !r.symbols.every((s) => typeof s === "string" && PAIR_RE.test(s))) return "symbols";
  if (r.kind === "rules" && (!validateRuleSet(r.rules).ok || r.rules!.tfs[0] !== r.tf)) return "rules";
  if (r.kind === "strategy" && (!validateStrategy(r.strategy).ok || r.strategy!.entry.tfs[0] !== r.tf)) return "strategy";
  if (r.kind === "regime" && r.symbols.length !== 1) return "regime";
  return null;
}

export function makeAlertRule(input: {
  kind: AlertKind; name: string; source: string; tf: string; symbols: string[]; rules?: RuleSet; strategy?: Strategy; now: number;
  channel?: AlertChannel; earlyOverrideAt?: number | null;
}): AlertRule {
  const base = { kind: input.kind, name: String(input.name ?? "").trim().slice(0, 60), source: input.source, tf: input.tf, symbols: [...new Set(input.symbols)],
    ...(input.kind === "rules" ? { rules: input.rules } : {}), ...(input.kind === "strategy" ? { strategy: input.strategy } : {}) };
  const bad = check(base);
  if (bad) throw new Error(`invalid alert rule: ${bad}`);
  return {
    v: 1, id: idOf(base), ...base, channel: input.channel ?? "inbox", on: true, createdAt: input.now,
    ...(input.kind === "strategy" ? { earlyOverrideAt: input.earlyOverrideAt ?? null } : {}),
  };
}

/** A stored rule, or null when anything is off (including an id that does not match its definition). */
export function sanitizeAlertRule(x: unknown): AlertRule | null {
  const r = x as Partial<AlertRule> | null;
  if (!r || r.v !== 1 || typeof r.id !== "string" || typeof r.name !== "string" || !ALERT_CHANNELS.includes(r.channel as AlertChannel)
    || typeof r.on !== "boolean" || typeof r.createdAt !== "number") return null;
  const base = { kind: r.kind as AlertKind, name: r.name.slice(0, 60), source: r.source as string, tf: r.tf as string, symbols: r.symbols as string[],
    ...(r.kind === "rules" ? { rules: r.rules } : {}), ...(r.kind === "strategy" ? { strategy: r.strategy } : {}) };
  if (check(base) || idOf(base) !== r.id) return null;
  return {
    v: 1, id: r.id, ...base, channel: r.channel as AlertChannel, on: r.on, createdAt: r.createdAt,
    ...(r.kind === "strategy" ? { earlyOverrideAt: typeof r.earlyOverrideAt === "number" ? r.earlyOverrideAt : null } : {}),
  };
}

export function readAlertRules(v: unknown): AlertRule[] {
  const doc = v as { version?: unknown; items?: unknown } | null;
  if (doc?.version !== 1 || !Array.isArray(doc.items)) return [];
  return doc.items.map(sanitizeAlertRule).filter((x): x is AlertRule => !!x).slice(0, ALERT_MAX);
}

/** The rule's series for one pair: the base candles, higher timeframes built from them when enough, the engine. */
export function alertSeries(rule: AlertRule, k: readonly Kline[], intervalMs: number, assetClass: AssetClass, profile: ScoringProfile | null,
  htf: (tf: string) => readonly Kline[] | undefined = () => undefined): (TfSeries | undefined)[] {
  const tfs = rule.kind === "rules" ? rule.rules!.tfs : rule.kind === "strategy" ? rule.strategy!.entry.tfs : [rule.tf];
  return tfs.map((tf, j) => {
    const ms = j === 0 ? intervalMs : tfMs(tf) ?? 0;
    const s = j === 0 ? k : htfFromBase(k, rule.tf, tf) ?? htf(tf);
    if (!s?.length) return undefined;
    return { k: s, intervalMs: ms, engine: engineSeries(s as Kline[], ms, assetClass, profile) };
  });
}

/** The event this rule raises on the newest closed bar of `pair`, or null (no edge, or not answerable). */
export function alertEdge(rule: AlertRule, pair: string, series: readonly (TfSeries | undefined)[], ctx: { score: number; cfg: string; intervalMs: number }): AlertEvent | null {
  const k = series[0]?.k ?? [];
  const n = k.length;
  if (n < 2) return null;
  const last = k[n - 1];
  const ev = (extra: Partial<AlertEvent>): AlertEvent => ({
    id: `${rule.id}|${rule.kind}|${rule.source}|${rule.tf}|${pair}|${last.time}`, ruleId: rule.id, kind: rule.kind, name: rule.name,
    src: rule.source, tf: rule.tf, pair, barOpen: last.time, barClose: last.time + ctx.intervalMs, score: ctx.score, cfg: ctx.cfg, ...extra,
  });
  if (rule.kind === "regime") {
    const to = regimeOf(k, rule.tf), from = regimeOf(k.slice(0, -1), rule.tf);
    return to && from && to !== from ? ev({ from, to }) : null;
  }
  const rs = rule.kind === "rules" ? rule.rules! : rule.strategy!.entry;
  const p = prepare(rs, series);
  if (matchAt(p, n - 1) !== true || matchAt(p, n - 2) !== false) return null;
  return ev(rule.kind === "strategy" ? { side: rule.strategy!.side } : {});
}

/** workspace-rules.json v2 for the recorder: the switched-on rules (no secret is ever part of it). */
export function alertDeployment(rules: readonly AlertRule[], now: number) {
  return {
    version: 2 as const,
    revision: new Date(now).toISOString(),
    rules: rules.filter((r) => r.on).map((r) => ({
      id: r.id, kind: r.kind, name: r.name, source: r.source, timeframe: r.tf, symbols: r.symbols, channel: r.channel,
      ...(r.rules ? { rules: r.rules } : {}), ...(r.strategy ? { strategy: r.strategy } : {}),
    })),
  };
}

/** Webhook payload schema 1 (the recorder signs the body with HMAC-SHA256). Information only: `execution: "none"`. */
export function webhookPayload(e: AlertEvent) {
  return {
    schema: 1 as const, source: "rsl-confluence-recorder", kind: "rule-alert" as const, alert: e.kind, ruleId: e.ruleId, name: e.name,
    pair: e.pair, src: e.src, tf: e.tf, barOpen: e.barOpen, barClose: e.barClose, score: e.score, engine: e.cfg,
    ...(e.side ? { side: e.side } : {}), ...(e.from ? { regime: { from: e.from, to: e.to } } : {}),
    execution: "none" as const, disclaimer: ALERT_DISCLAIMER,
  };
}
