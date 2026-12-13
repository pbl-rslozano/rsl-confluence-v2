import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { alertEdge, alertSeries, canResample, ENGINE_BARS, HTF_MIN_BARS, makeAlertRule, webhookPayload } from "./engine.mjs";

const RULE_KINDS = new Set(["rules", "strategy", "regime"]);

/**
 * v2.9 (WP36): a workspace-rules v2 entry as the app's AlertRule, or null. The rule is rebuilt and validated by the app's
 * own library and its id must match its definition, so an edited file cannot slip a different rule in under an old id.
 */
/**
 * v2.10 (K-Dense MTF H-2): a rule this recorder cannot load is reported (by name and id) instead of dropped silently —
 * once per process for the same rule and reason, so the log is not repeated every cycle. (WP41 I3) That includes a rule
 * whose higher timeframes cannot be built from the recorder's base candles: it is reported and not evaluated.
 */
const reported = new Set();
function v2Rule(entry, warn) {
  const drop = (why) => {
    const key = `${String(entry.id)}|${why}`;
    if (!reported.has(key)) { reported.add(key); warn(`workspace rule "${String(entry.name ?? "")}" (${String(entry.id)}) not loaded: ${why}`); }
    return null;
  };
  try {
    const r = makeAlertRule({ kind: entry.kind, name: entry.name ?? "", source: entry.source, tf: entry.timeframe, symbols: entry.symbols ?? [],
      rules: entry.rules, strategy: entry.strategy, now: 0, channel: ["inbox", "telegram", "webhook"].includes(entry.channel) ? entry.channel : "inbox" });
    if (r.id !== entry.id) return drop("its id does not match its logic (edited or from another engine)");
    // v2.10 (WP41 I3): this recorder builds higher timeframes only from its ENGINE_BARS base candles (htfFromBase, at
    // least HTF_MIN_BARS complete bars each) and does not fetch others yet. A rule needing one it cannot build would
    // never fire, so it is reported and not evaluated.
    const tfs = r.kind === "rules" ? r.rules.tfs : r.kind === "strategy" ? r.strategy.entry.tfs : [r.tf];
    const missing = tfs.slice(1).filter((tf) => !canResample(r.tf, tf, ENGINE_BARS));
    return missing.length
      ? drop(`needs ${missing.join(", ")}, which this recorder cannot load yet (it builds higher timeframes only from its ${ENGINE_BARS} ${r.tf} candles, at least ${HTF_MIN_BARS} complete bars each): this rule will not fire`)
      : r;
  } catch (error) { return drop(error instanceof Error ? error.message : String(error)); }
}

/**
 * `opts` (v2.9, WP36): klinesOf(pair) → the closed candles scored this cycle, intervalMs, profile, and
 * route(event, channel) → hands Telegram/webhook rules to the alerter (inbox rules are only written to the inbox),
 * and (v2.10) warn(message) for rules that cannot be loaded (default: console.warn).
 */
export function evaluateWorkspaceAlerts(outDir, catchUp, live, ranking, opts = null) {
  const deployment = readJson(join(outDir, "workspace-rules.json"), null);
  if ((deployment?.version !== 1 && deployment?.version !== 2) || !Array.isArray(deployment.rules)) return 0;
  const v2 = deployment.version === 2 ? deployment.rules.filter((rule) => rule && RULE_KINDS.has(rule.kind)).map((r) => v2Rule(r, opts?.warn ?? ((m) => console.warn(m)))).filter(Boolean) : [];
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
        const e = alertEdge(rule, row.pair, alertSeries(rule, k, opts.intervalMs, row.ac ?? "crypto", opts.profile ?? null),
          { score: row.sc, cfg: row.cfg, intervalMs: opts.intervalMs });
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
