"use client";
/**
 * use-rule-scan.ts — v2.9 (WP32): applies the Scanner's rule set to the scanned rows.
 *
 * Rows are first answered on what is already known: the row's own bars, higher timeframes built from them
 * (rule-scan `htfFromBase`) and fresh series in the session cache. Only rows that stay undecided need a
 * higher-timeframe fetch. Fetching starts by itself up to RULE_FETCH_BUDGET series on a venue without a tight limit;
 * otherwise (Upbit on web/desktop, Coins.ph, or more series) it waits for the owner's "Check anyway" (`approve`).
 * Never a vote: the rows, their scores and the ledger are unchanged; this only decides which rows the list shows.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Kline } from "./indicators";
import type { EngineView, EvalResult, RuleSet } from "./conditions";
import { ruleId } from "./conditions";
import { tfMs } from "./conditions-tf";
import { evaluateRow, fetchEstimate, htfFromBase, missingTfs, regimeOf, ruleNeedsFetch, type Regime } from "./rule-scan";
import { loadSeries, seriesKey, type SeriesCache } from "./progressive-load";
import { scoreSeries } from "./scan-pipeline";
import { usesDirectFetch, type DataSource } from "./market-client";
import type { AssetClass } from "./ledger-metrics";
import type { ScoringProfile } from "./scoring-profile";

export interface RuleScanRow {
  pair: string;
  klines: Kline[];
  confluence: EngineView;
  assetClass?: AssetClass;
}

export interface RulePrompt {
  /** Higher-timeframe series still needed, the requests they take and, on a tight venue, about how long. */
  series: number;
  requests: number;
  ms: number | null;
  tight: boolean;
  tfs: string[];
  pairs: number;
}

export interface RuleScanState {
  /** Answer per pair (absent when no rule set is active). */
  results: Map<string, EvalResult>;
  /** Regime tag per pair, one per rule-set timeframe (null = not known yet). */
  regimes: Map<string, (Regime | null)[]>;
  matched: number;
  unknown: number;
  prompt: RulePrompt | null;
  checking: { done: number; total: number } | null;
  approve: () => void;
}

const ENGINE_KINDS = new Set(["signal", "score", "vote"]);

function engineTfs(rs: RuleSet): Set<number> {
  const out = new Set<number>();
  const walk = (n: RuleSet["root"] | RuleSet["root"]["items"][number]): void => {
    if ("op" in n) n.items.forEach(walk);
    else if (ENGINE_KINDS.has(n.kind)) out.add(n.tf ?? 0);
  };
  walk(rs.root);
  return out;
}

/** A cached higher-timeframe series is usable when its newest bar closed no earlier than one interval before the base close. */
function freshEnough(k: readonly Kline[] | undefined, htfMs: number, baseClose: number): boolean {
  const last = k?.at(-1);
  return !!last && baseClose - (last.time + htfMs) < htfMs;
}

interface Computed {
  results: Map<string, EvalResult>;
  regimes: Map<string, (Regime | null)[]>;
  missing: { pair: string; tf: string }[];
}

/** Answer every row on what is known now; list the higher-timeframe series undecided rows still need. */
function computeRuleScan(
  rows: readonly RuleScanRow[], rules: RuleSet | null, source: DataSource, baseTf: string, cache: SeriesCache,
  profile: ScoringProfile | null, engineMemo: Map<string, EngineView>, failed: Set<string>, regimeMemo: Map<string, Regime | null>,
): Computed {
  const results = new Map<string, EvalResult>();
  const regimes = new Map<string, (Regime | null)[]>();
  const missing: { pair: string; tf: string }[] = [];
  if (!rules) return { results, regimes, missing };
  const baseMs = tfMs(baseTf) ?? 0;
  const needEngine = engineTfs(rules);
  for (const row of rows) {
    if (!row.klines.length) continue;
    const baseClose = row.klines.at(-1)!.time + baseMs;
    const htfSeries = rules.tfs.map((tf, j) => {
      if (j === 0) return row.klines;
      const local = htfFromBase(row.klines, baseTf, tf);
      if (local) return local;
      const cached = cache.get(seriesKey(source, tf, row.pair));
      return freshEnough(cached, tfMs(tf) ?? 0, baseClose) ? cached : undefined;
    });
    const r = evaluateRow(rules, row, (j) => htfSeries[j], {
      engineFor: (j, k) => (needEngine.has(j) ? (i: number) => {
        if (i !== k.length - 1) return null;
        const key = `${source}|${rules.tfs[j]}|${row.pair}|${k.at(-1)!.time}|${k.length}`;
        let v = engineMemo.get(key);
        if (!v) {
          v = scoreSeries(k as Kline[], { intervalMs: tfMs(rules.tfs[j]) ?? 0, volumeAvailable: true, assetClass: row.assetClass, profile }).confluence;
          if (engineMemo.size > 2000) engineMemo.clear();
          engineMemo.set(key, v);
        }
        return v;
      } : undefined),
    });
    results.set(row.pair, r);
    regimes.set(row.pair, rules.tfs.map((tf, j) => {
      const k = htfSeries[j];
      if (!k?.length) return null;
      // Memo per series state: regime tags are recomputed only when a series gains a bar.
      const key = `${source}|${tf}|${row.pair}|${k.at(-1)!.time}|${k.length}`;
      if (!regimeMemo.has(key)) {
        if (regimeMemo.size > 4000) regimeMemo.clear();
        regimeMemo.set(key, regimeOf(k, tf));
      }
      return regimeMemo.get(key)!;
    }));
    for (const j of missingTfs(r)) {
      if (!failed.has(`${source}|${rules.tfs[j]}|${row.pair}`)) missing.push({ pair: row.pair, tf: rules.tfs[j] });
    }
  }
  return { results, regimes, missing };
}

export function useRuleScan({ rows, rules, source, baseTf, cache, profile }: {
  rows: readonly RuleScanRow[];
  rules: RuleSet | null;
  source: DataSource;
  baseTf: string;
  cache: SeriesCache;
  profile: ScoringProfile | null;
}): RuleScanState {
  const [tick, setTick] = useState(0);
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  // Session memos (stable objects): engine results of higher-timeframe series, and series that could not be fetched.
  const [engineMemo] = useState(() => new Map<string, EngineView>());
  const [failed] = useState(() => new Set<string>());
  const [regimeMemo] = useState(() => new Map<string, Regime | null>());

  const id = useMemo(() => (rules ? ruleId(rules) : null), [rules]);

  const computed = useMemo(() => {
    void tick; // re-run when fetched series land in the cache
    return computeRuleScan(rows, rules, source, baseTf, cache, profile, engineMemo, failed, regimeMemo);
  }, [rows, rules, source, baseTf, cache, profile, tick, engineMemo, failed, regimeMemo]);

  const decision = ruleNeedsFetch(source, computed.missing.length);
  const canFetch = usesDirectFetch();
  const approved = approvedKey === `${id}|${source}`;

  // One fetch run per scanned row set, rule set, venue and approval. Progress (missing shrinking as series land) does
  // not restart it; a new scan or a changed rule set does.
  useEffect(() => {
    const todo = computeRuleScan(rows, rules, source, baseTf, cache, profile, engineMemo, failed, regimeMemo).missing;
    const want = ruleNeedsFetch(source, todo.length);
    if (!canFetch || want === "none" || (want === "ask" && !approved)) return;
    const ac = new AbortController();
    let done = 0;
    let flush: number | null = null;
    const bump = () => { if (flush === null) flush = window.setTimeout(() => { flush = null; setTick((x) => x + 1); }, 250); };
    void (async () => {
      setChecking({ done: 0, total: todo.length });
      let next = 0;
      const worker = async () => {
        while (next < todo.length && !ac.signal.aborted) {
          const m = todo[next++];
          try {
            const k = await loadSeries(source, m.tf, m.pair, cache, ac.signal);
            if (!k?.length) failed.add(`${source}|${m.tf}|${m.pair}`);
          } catch {
            if (ac.signal.aborted) return;
            failed.add(`${source}|${m.tf}|${m.pair}`);
          }
          done++;
          if (!ac.signal.aborted) { setChecking({ done, total: todo.length }); bump(); }
        }
      };
      await Promise.all([worker(), worker()]);
      if (!ac.signal.aborted) { setChecking(null); setTick((x) => x + 1); }
    })();
    return () => { ac.abort(); if (flush !== null) window.clearTimeout(flush); setChecking(null); };
  }, [rows, rules, baseTf, profile, approved, canFetch, source, cache, engineMemo, failed, regimeMemo]);

  // A new rule set or venue starts without remembered failures.
  useEffect(() => { failed.clear(); }, [id, source, failed]);

  const approve = useCallback(() => { if (id) setApprovedKey(`${id}|${source}`); }, [id, source]);

  let matched = 0, unknown = 0;
  for (const r of computed.results.values()) { if (r.value === true) matched++; else if (r.value === null) unknown++; }
  const prompt: RulePrompt | null = rules && canFetch && decision === "ask" && !approved ? (() => {
    const est = fetchEstimate(source, computed.missing.length);
    return {
      series: computed.missing.length, requests: est.requests, ms: est.ms, tight: est.tight,
      tfs: [...new Set(computed.missing.map((m) => m.tf))], pairs: new Set(computed.missing.map((m) => m.pair)).size,
    };
  })() : null;

  return { results: computed.results, regimes: computed.regimes, matched, unknown, prompt, checking, approve };
}
