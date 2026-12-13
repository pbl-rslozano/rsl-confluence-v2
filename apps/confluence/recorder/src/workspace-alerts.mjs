import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { alertEdge, alertSeries, htfFromBase, HTF_MIN_BARS, HTF_PAIR_CAP, makeAlertRule, tfMs, webhookPayload } from "./engine.mjs";

export { HTF_PAIR_CAP };
const RULE_KINDS = new Set(["rules", "strategy", "regime"]);

/**
 * v2.10 (K-Dense MTF H-2, WP41 I3, WP42): what this recorder cannot do with a rule is reported (by name and id) instead of
 * being dropped silently — once per process for the same rule and reason, so the log is not repeated every cycle.
 */
const reported = new Set();
function reportOnce(key, message, warn) {
  if (reported.has(key)) return;
  reported.add(key);
  warn(message);
}
export function resetWorkspaceWarningsForTests() {
  reported.clear();
}
const label = (rule) => `workspace rule "${String(rule.name ?? "")}" (${String(rule.id)})`;
const ruleTfs = (r) => (r.kind === "rules" ? r.rules.tfs : r.kind === "strategy" ? r.strategy.entry.tfs : [r.tf]);

/**
 * v2.9 (WP36): a workspace-rules v2 entry as the app's AlertRule, or null. The rule is rebuilt and validated by the app's
 * own library and its id must match its definition, so an edited file cannot slip a different rule in under an old id.
 * v2.10 (WP42): a rule is no longer dropped because a higher timeframe cannot be built from the base candles — those are
 * fetched (planHigherTimeframes). Only a timeframe with no fixed candle length (no tfMs) can never be loaded.
 */
function v2Rule(entry, warn) {
  const drop = (why) => {
    reportOnce(`${String(entry.id)}|${why}`, `${label(entry)} not loaded: ${why}`, warn);
    return null;
  };
  try {
    const r = makeAlertRule({ kind: entry.kind, name: entry.name ?? "", source: entry.source, tf: entry.timeframe, symbols: entry.symbols ?? [],
      rules: entry.rules, strategy: entry.strategy, now: 0, channel: ["inbox", "telegram", "webhook"].includes(entry.channel) ? entry.channel : "inbox" });
    if (r.id !== entry.id) return drop("its id does not match its logic (edited or from another engine)");
    const never = ruleTfs(r).filter((tf) => tfMs(tf) === null);
    return never.length ? drop(`needs ${never.join(", ")}, which has no fixed candle length: this rule will not fire`) : r;
  } catch (error) { return drop(error instanceof Error ? error.message : String(error)); }
}

/** v2.10 (WP42): the deployed v2 rules this recorder can evaluate ([] for a v1 file or none). */
export function readWorkspaceRules(outDir, warn = (m) => console.warn(m)) {
  const deployment = readJson(join(outDir, "workspace-rules.json"), null);
  if (deployment?.version !== 2 || !Array.isArray(deployment.rules)) return [];
  return deployment.rules.filter((rule) => rule && RULE_KINDS.has(rule.kind)).map((r) => v2Rule(r, warn)).filter(Boolean);
}

/**
 * v2.10 (WP42): a rule's higher-timeframe series for one pair, when it cannot be built from the base candles: 1d from the
 * Fund trend feed's cached daily bars when they hold at least HTF_MIN_BARS (crypto pairs; read with cachedDailyBars, so a
 * pair with 250–365 daily bars, Fund trend "n/a", still counts), anything else from the higher-timeframe feed.
 * `daily(pair)` → cached daily bars; `feed.get(source, tf, pair)` → fetched bars or undefined.
 */
export function makeHtfOf({ source, daily, feed }) {
  return (pair, tf) => {
    if (tf === "1d") {
      const d = daily(pair);
      if (d && d.length >= HTF_MIN_BARS) return d;
    }
    return feed?.get(source, tf, pair);
  };
}

/**
 * v2.10 (WP42): the higher-timeframe series this cycle's rules need and cannot build locally, capped at HTF_PAIR_CAP pairs
 * per rule (the rule's own pairs in their order, else `ranked`: the recorder's pairs by quote volume, highest first). A
 * pair beyond the cap gets no request; it is reported once and its rule is not evaluated for it (`capped`, "ruleId|pair").
 */
export function planHigherTimeframes(rules, { source, tf, klinesOf, ranked, daily, cap = HTF_PAIR_CAP, warn = (m) => console.warn(m) }) {
  const needs = new Map();
  const capped = new Set();
  for (const rule of rules) {
    if (rule.source !== source || rule.tf !== tf) continue;
    const higher = ruleTfs(rule).slice(1);
    if (!higher.length) continue;
    const pairs = rule.symbols.length ? rule.symbols : ranked;
    const over = [];
    pairs.forEach((pair, i) => {
      const k = klinesOf(pair);
      if (!k?.length) return;
      const missing = higher.filter((h) => !htfFromBase(k, rule.tf, h) && !(h === "1d" && (daily(pair)?.length ?? 0) >= HTF_MIN_BARS));
      if (!missing.length) return;
      if (i >= cap) { capped.add(`${rule.id}|${pair}`); over.push(pair); return; }
      for (const h of missing) needs.set(`${pair}|${h}`, { symbol: pair, tf: h });
    });
    const fresh = over.filter((pair) => !reported.has(`${rule.id}|cap|${pair}`));
    if (fresh.length) {
      fresh.forEach((pair) => reported.add(`${rule.id}|cap|${pair}`));
      // Bounded (review m-9): a rule without pairs of its own on a 300-pair venue names the count and the first few.
      const named = fresh.length > 5 ? `${fresh.length} pairs (first: ${fresh.slice(0, 5).join(", ")} …)` : fresh.join(", ");
      warn(`${label(rule)}: higher timeframes are loaded for ${cap} pairs per rule; not evaluated (no request sent) for ${named}`);
    }
  }
  return { requests: [...needs.values()], capped };
}

/**
 * `opts` (v2.9, WP36): klinesOf(pair) → the closed candles scored this cycle, intervalMs, profile, and
 * route(event, channel) → hands Telegram/webhook rules to the alerter (inbox rules are only written to the inbox),
 * and (v2.10) warn(message) for rules that cannot be loaded (default: console.warn); (v2.10, WP42) htfOf(pair, tf) → a
 * higher timeframe's closed candles when they cannot be built from the base, htfCapped(ruleId, pair) → that pair is beyond
 * the rule's cap (reported by planHigherTimeframes, skipped here quietly).
 */
export function evaluateWorkspaceAlerts(outDir, catchUp, live, ranking, opts = null) {
  const deployment = readJson(join(outDir, "workspace-rules.json"), null);
  if ((deployment?.version !== 1 && deployment?.version !== 2) || !Array.isArray(deployment.rules)) return 0;
  const warn = opts?.warn ?? ((m) => console.warn(m));
  const v2 = readWorkspaceRules(outDir, warn);
  const rules = deployment.rules.filter((rule) => rule && /^[\w-]{1,80}$/.test(rule.id) &&
    typeof rule.source === "string" && typeof rule.timeframe === "string" &&
    Array.isArray(rule.symbols) && (rule.kind === "rank-rise"
      ? Number.isInteger(rule.threshold) && rule.threshold >= 1 && rule.threshold < 300
      : (rule.kind === undefined || rule.kind === "score-crossing") && Number.isFinite(rule.threshold) && rule.threshold >= -100 && rule.threshold <= 100));
  const path = join(outDir, "workspace-inbox.json");
  const saved = readJson(path, { version: 1, cursors: {}, events: [] });
  const cursors = {};
  const events = saved.events;
  let added = 0;
  const liveRows = live.map((item) => item.row);
  const ranks = new Map(ranking?.symbols.map((symbol, i) => [symbol, i + 1]));
  const universe = ranking && ranks.size > 1 && ranks.size === ranking.symbols.length
    ? createHash("sha256").update(JSON.stringify([...ranks.keys()].sort())).digest("hex") : null;

  for (const rule of rules) {
    for (const symbol of new Set(rule.symbols)) {
      if (typeof symbol !== "string" || !/^[A-Z0-9]{2,30}$/.test(symbol)) continue;
      const rankRule = rule.kind === "rank-rise";
      const key = [rule.id, rule.source, rule.timeframe, symbol, rule.threshold].join("|") + (rankRule ? "|rank-rise" : "");
      let cursor = saved.cursors[key];
      if (rankRule) {
        const rank = ranks.get(symbol);
        const row = universe && rank && liveRows.find((item) => item.t === ranking.bar && item.src === rule.source &&
          item.tf === rule.timeframe && item.pair === symbol && !item.sup && Number.isFinite(item.sc));
        if (row && (!cursor || row.t > cursor.t)) {
          if (cursor && cursor.universe === universe && cursor.cfg === row.cfg &&
              cursor.t + ranking.intervalMs === row.t && cursor.rank - rank >= rule.threshold) {
            events.push({ id: key + "|" + row.t, ruleId: rule.id, kind: "rank-rise", previousRank: cursor.rank, rank,
              src: row.src, tf: row.tf, pair: row.pair, barOpen: row.t, barClose: row.tc, score: row.sc, cfg: row.cfg });
            added++;
          }
          cursor = { t: row.t, rank, universe, cfg: row.cfg };
        }
        if (cursor) cursors[key] = cursor;
        continue;
      }
      for (const [items, canAlert] of [[catchUp, false], [liveRows, true]]) {
        for (const row of items) {
          if (row.src !== rule.source || row.tf !== rule.timeframe || row.pair !== symbol ||
              row.sup || !Number.isFinite(row.sc) || (cursor && row.t <= cursor.t)) continue;
          if (canAlert && cursor && cursor.cfg === row.cfg && cursor.score < rule.threshold && row.sc >= rule.threshold) {
            events.push({ id: key + "|" + row.t, ruleId: rule.id, src: row.src, tf: row.tf, pair: row.pair,
              barOpen: row.t, barClose: row.tc, score: row.sc, cfg: row.cfg });
            added++;
          }
          cursor = { t: row.t, score: row.sc, cfg: row.cfg };
        }
      }
      if (cursor) cursors[key] = cursor;
    }
  }

  // v2.9 (WP36): rule, strategy and regime edges on the newest closed bar (live rows only; catch-up never alerts).
  if (v2.length && opts?.klinesOf) {
    const seen = new Set(events.map((e) => e.id));
    for (const rule of v2) {
      const only = rule.symbols.length ? new Set(rule.symbols) : null;
      for (const row of liveRows) {
        if (row.src !== rule.source || row.tf !== rule.tf || (only && !only.has(row.pair)) || row.sup) continue;
        const k = opts.klinesOf(row.pair);
        if (!k?.length || k[k.length - 1].time !== row.t) continue;
        // Beyond the rule's cap (review m-2): not evaluated, even if series from an earlier cycle are still held.
        if (opts.htfCapped?.(rule.id, row.pair)) continue;
        // v2.10 (WP42): higher timeframes not built from the base come from `htfOf` (fetched or the daily feed's bars).
        const series = alertSeries(rule, k, opts.intervalMs, row.ac ?? "crypto", opts.profile ?? null, (tf) => opts.htfOf?.(row.pair, tf) ?? undefined);
        const tfs = ruleTfs(rule);
        const gaps = tfs.filter((_, j) => j > 0 && !series[j]);
        if (gaps.length) {
          reportOnce(`${rule.id}|gap|${gaps.join(",")}`, `${label(rule)}: no ${gaps.join(", ")} candles for ${row.pair} this cycle (not loaded yet, or the venue did not answer): not evaluated until they load`, warn);
          continue;
        }
        const e = alertEdge(rule, row.pair, series, { score: row.sc, cfg: row.cfg, intervalMs: opts.intervalMs });
        if (!e || seen.has(e.id)) continue;
        seen.add(e.id);
        events.push(e);
        added++;
        if (rule.channel !== "inbox" && opts.route) opts.route({ ...e, payload: webhookPayload(e) }, rule.channel);
      }
    }
  }

  writeJsonAtomic(path, { version: 1, revision: deployment.revision ?? null, cursors, events: events.slice(-5000) });
  return added;
}

/**
 * v2.10 (WP42 fix round 2, N-1): the heartbeat lines for this cycle's higher-timeframe failures — at most `max`, plus
 * one line saying how many more there are. `logged` are the failures actually written: only those are marked as
 * reported in the feed (`markReported`), so the rest are offered again the next time they fail.
 */
export function htfFailureLines(errors, max = 5) {
  const logged = errors.slice(0, max);
  const lines = logged.map((e) => `higher timeframe ${e.symbol} ${e.tf}: ${e.message}`);
  if (errors.length > max) lines.push(`higher timeframes: ${errors.length - max} more higher-timeframe failures this cycle (logged when they fail again)`);
  return { lines, logged };
}
