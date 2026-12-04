"use client";
/**
 * use-alert-rules.ts — v2.9 (WP36, ADR-0025): the owner's alert rules in the page. Kept in `preferences/alert-rules-v1`;
 * evaluated in the app on every scan of their source and timeframe (closed bars, higher timeframes built from the rows
 * or cached — no request of its own) and written to the scanner inbox (`preferences/workspace-inbox`, the store the
 * recorder's inbox is imported into). Telegram and webhook delivery happen only in the recorder (exported file).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Kline } from "./indicators";
import { alertEdge, alertSeries, ALERT_MAX, readAlertRules, type AlertChannel, type AlertEvent, type AlertRule } from "./alert-rules";
import { tfMs } from "./conditions-tf";
import { seriesKey, type SeriesCache } from "./progressive-load";
import type { AssetClass } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";

export const ALERT_STORE = "alert-rules-v1";
export const INBOX_STORE = "workspace-inbox";
const INBOX_MAX = 5000;

type Port = { get(c: string, id: string): Promise<unknown>; put(c: string, id: string, doc: unknown): Promise<void> };
export interface AlertRow { pair: string; klines: readonly Kline[]; assetClass: AssetClass; confluence: { score: number } }
export type InboxEvent = Partial<AlertEvent> & { id: string; src: string; tf: string; pair: string; barOpen: number; score: number; cfg: string; kind?: string };

function inboxFrom(v: unknown): InboxEvent[] {
  const d = v as { version?: unknown; events?: unknown } | null;
  if (d?.version !== 1 || !Array.isArray(d.events)) return [];
  return d.events.filter((e): e is InboxEvent => !!e && typeof e.id === "string" && typeof e.pair === "string" && Number.isSafeInteger(e.barOpen) && Number.isFinite(e.score));
}

export interface AlertRules {
  rules: AlertRule[];
  recent: InboxEvent[];
  /** Adds a rule (replacing one with the same id, source and timeframe); false when the list is full. */
  add: (rule: AlertRule) => Promise<boolean>;
  update: (rule: AlertRule, patch: { on?: boolean; channel?: AlertChannel }) => Promise<void>;
  remove: (rule: AlertRule) => Promise<void>;
}

const same = (a: AlertRule, b: AlertRule) => a.id === b.id && a.kind === b.kind && a.source === b.source && a.tf === b.tf;

export function useAlertRules({ port, rows, source, tf, cfg, cache, profile }: {
  port: Port; rows: readonly AlertRow[]; source: string; tf: string; cfg: string; cache: SeriesCache; profile: ScoringProfile | null;
}): AlertRules {
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [recent, setRecent] = useState<InboxEvent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const rulesRef = useRef<AlertRule[]>([]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const list = readAlertRules(await port.get("preferences", ALERT_STORE).catch(() => null));
      const inbox = inboxFrom(await port.get("preferences", INBOX_STORE).catch(() => null));
      if (!live) return;
      rulesRef.current = list;
      setRules(list); setRecent(inbox.slice(0, 50)); setLoaded(true);
    })();
    return () => { live = false; };
  }, [port]);

  // Every scan: edges on the newest closed bar of the rules on this source and timeframe → the inbox (once per id).
  useEffect(() => {
    if (!loaded) return;
    const active = rules.filter((r) => r.on && r.source === source && r.tf === tf);
    if (!active.length || !rows.length) return;
    const timer = window.setTimeout(() => {
      const intervalMs = tfMs(tf) ?? 0;
      const found: AlertEvent[] = [];
      for (const rule of active) {
        const only = rule.symbols.length ? new Set(rule.symbols) : null;
        for (const row of rows) {
          if (only && !only.has(row.pair)) continue;
          const htf = (t: string) => cache.get(seriesKey(source, t, row.pair));
          const e = alertEdge(rule, row.pair, alertSeries(rule, row.klines, intervalMs, row.assetClass, profile, htf), { score: row.confluence.score, cfg, intervalMs });
          if (e) found.push(e);
        }
      }
      if (!found.length) return;
      void (async () => {
        const stored = inboxFrom(await port.get("preferences", INBOX_STORE).catch(() => null));
        const ids = new Set(stored.map((e) => e.id));
        const fresh = found.filter((e) => !ids.has(e.id));
        if (!fresh.length) return;
        const merged = [...fresh, ...stored].sort((a, b) => b.barOpen - a.barOpen).slice(0, INBOX_MAX);
        await port.put("preferences", INBOX_STORE, { version: 1, events: merged }).catch(() => undefined);
        setRecent(merged.slice(0, 50));
      })();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [rows, loaded, rules, source, tf, cfg, cache, profile, port]);

  const save = useCallback(async (next: AlertRule[]) => {
    rulesRef.current = next;
    setRules(next);
    await port.put("preferences", ALERT_STORE, { version: 1, items: next }).catch(() => undefined);
  }, [port]);

  const add = useCallback(async (rule: AlertRule) => {
    const rest = rulesRef.current.filter((r) => !same(r, rule));
    if (rest.length >= ALERT_MAX) return false;
    await save([...rest, rule]);
    return true;
  }, [save]);
  const update = useCallback(async (rule: AlertRule, patch: { on?: boolean; channel?: AlertChannel }) => {
    await save(rulesRef.current.map((r) => (same(r, rule) ? { ...r, ...patch } : r)));
  }, [save]);
  const remove = useCallback(async (rule: AlertRule) => {
    await save(rulesRef.current.filter((r) => !same(r, rule)));
  }, [save]);

  return { rules, recent, add, update, remove };
}
