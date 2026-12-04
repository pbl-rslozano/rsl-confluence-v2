"use client";
/**
 * use-forward-tests.ts — v2.9 (WP35): forward tests in the page. Loads them from preferences, runs the heartbeat on
 * every new scan (forward-run), stores changed logs and exposes the "Paper it" entry signals for the paper dialog.
 * Starting, stopping, "Paper it" and the early-alerts override are the only changes; the decision date and the pass rule
 * are fixed at the start (forward-test `sanitizeForwardTest` rejects edited records). Nothing here places an order.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Kline } from "./indicators";
import type { Strategy, Trade } from "./strategy";
import { sanitizeForwardTest, startForwardTest, type ForwardTest } from "./forward-test";
import { forwardHeartbeat, forwardKey, readLog, type ForwardRow, type StrategyEntry } from "./forward-run";
import { seriesKey, type SeriesCache } from "./progressive-load";
import type { ScoringProfile } from "./scoring-profile";

export const FT_STORE = "forward-tests-v1";
export const FT_MAX = 20;
export const ftLogId = (key: string) => `forward-log-v1|${key}`;

type Port = { get(c: string, id: string): Promise<unknown>; put(c: string, id: string, doc: unknown): Promise<void> };
export type ForwardAction = "stop" | "paper-on" | "paper-off" | "alerts-early";

export interface ForwardTests {
  tests: ForwardTest[];
  logs: Record<string, Trade[]>;
  entries: StrategyEntry[];
  now: number;
  /** Starts a test of `strategy` on the scan's source and timeframe; false when one is already running. */
  start: (strategy: Strategy, name: string, universe: string[]) => Promise<boolean>;
  act: (key: string, action: ForwardAction) => Promise<void>;
}

export function useForwardTests({ port, rows, source, tf, cache, profile }: {
  port: Port; rows: readonly ForwardRow[]; source: string; tf: string; cache: SeriesCache; profile: ScoringProfile | null;
}): ForwardTests {
  const [tests, setTests] = useState<ForwardTest[]>([]);
  const [logs, setLogs] = useState<Record<string, Trade[]>>({});
  const [entries, setEntries] = useState<StrategyEntry[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [loaded, setLoaded] = useState(false);
  const logsRef = useRef<Record<string, Trade[]>>({});
  const testsRef = useRef<ForwardTest[]>([]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const doc = (await port.get("preferences", FT_STORE).catch(() => null)) as { version?: unknown; items?: unknown } | null;
      const list = doc?.version === 1 && Array.isArray(doc.items) ? doc.items.map(sanitizeForwardTest).filter((x): x is ForwardTest => !!x).slice(-FT_MAX) : [];
      const l: Record<string, Trade[]> = {};
      for (const ft of list) l[forwardKey(ft)] = readLog(await port.get("preferences", ftLogId(forwardKey(ft))).catch(() => null));
      if (!live) return;
      logsRef.current = l; testsRef.current = list;
      setLogs(l); setTests(list); setLoaded(true);
    })();
    return () => { live = false; };
  }, [port]);

  // Every new scan is a heartbeat (and a started or changed test runs at once on the current scan).
  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => {
      const at = Date.now();
      setNow(at);
      if (!tests.length) { setEntries([]); return; }
      const htf = (htfTf: string, pair: string): readonly Kline[] | undefined => cache.get(seriesKey(source, htfTf, pair));
      const r = forwardHeartbeat(tests, logsRef.current, rows, { source, tf, now: at, htf, profile });
      if (r.changed.length) {
        logsRef.current = r.logs;
        setLogs(r.logs);
        for (const key of r.changed) void port.put("preferences", ftLogId(key), { version: 1, trades: r.logs[key] }).catch(() => undefined);
      }
      setEntries(r.entries);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [rows, loaded, tests, source, tf, cache, profile, port]);

  const save = useCallback(async (next: ForwardTest[]) => {
    testsRef.current = next;
    setTests(next);
    await port.put("preferences", FT_STORE, { version: 1, items: next }).catch(() => undefined);
  }, [port]);

  const start = useCallback(async (strategy: Strategy, name: string, universe: string[]) => {
    const ft = startForwardTest(strategy, { name: name.trim() || strategy.name || "", source, tf, universe, now: Date.now() });
    if (testsRef.current.some((x) => x.id === ft.id && x.source === source && x.tf === tf && x.stoppedAt === null)) return false;
    await save([...testsRef.current, ft].slice(-FT_MAX));
    return true;
  }, [source, tf, save]);

  const act = useCallback(async (key: string, action: ForwardAction) => {
    const at = Date.now();
    await save(testsRef.current.map((x) => {
      if (forwardKey(x) !== key) return x;
      if (action === "stop") return x.stoppedAt === null ? { ...x, stoppedAt: at, paper: false } : x;
      if (action === "paper-on" || action === "paper-off") return x.stoppedAt === null ? { ...x, paper: action === "paper-on" } : x;
      return x.alertOverrideAt === null ? { ...x, alertOverrideAt: at } : x;
    }));
  }, [save]);

  return { tests, logs, entries, now, start, act };
}
