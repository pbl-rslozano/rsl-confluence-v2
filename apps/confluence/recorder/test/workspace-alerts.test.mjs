import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateWorkspaceAlerts } from "../src/workspace-alerts.mjs";

test("workspace crossing is written once across recorder restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "confluence-inbox-"));
  try {
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify({ version: 1, rules: [
      { id: "rule-1", source: "binance", timeframe: "4h", symbols: ["BTCUSDT"], threshold: 70 },
    ] }));
    const bar = (t, sc, src = "binance") => ({ row: { src, tf: "4h", pair: "BTCUSDT", t, tc: t + 1, sc, cfg: "fixture" } });
    assert.equal(evaluateWorkspaceAlerts(dir, [bar(1, 60).row], []), 0);
    assert.equal(evaluateWorkspaceAlerts(dir, [], [bar(2, 80, "bybit-perp")]), 0);
    assert.equal(evaluateWorkspaceAlerts(dir, [], [bar(2, 80)]), 1);
    assert.equal(evaluateWorkspaceAlerts(dir, [], [bar(2, 80)]), 0);
    const inbox = JSON.parse(readFileSync(join(dir, "workspace-inbox.json"), "utf8"));
    assert.equal(inbox.events.length, 1);
    assert.equal(inbox.events[0].pair, "BTCUSDT");
    assert.equal(inbox.events[0].barOpen, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rank rise requires consecutive bars and the same ranked universe membership", () => {
  const dir = mkdtempSync(join(tmpdir(), "confluence-rank-"));
  try {
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify({ version: 1, rules: [
      { id: "rank", kind: "rank-rise", source: "binance", timeframe: "4h", symbols: ["BTCUSDT"], threshold: 2 },
    ] }));
    const tick = (t, symbols, complete = true) => evaluateWorkspaceAlerts(dir, [], [
      { row: { src: "binance", tf: "4h", pair: "BTCUSDT", t, tc: t + 10, sc: 60, cfg: "fixture" } },
    ], complete ? { bar: t, intervalMs: 10, symbols } : undefined);
    const low = ["ETHUSDT", "SOLUSDT", "BTCUSDT"];
    const high = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
    assert.equal(tick(10, low), 0);
    assert.equal(tick(20, high, false), 0);
    assert.equal(tick(30, high), 0);
    assert.equal(tick(40, low), 0);
    assert.equal(tick(50, ["BTCUSDT", "ETHUSDT", "XRPUSDT"]), 0);
    assert.equal(tick(60, low), 0);
    assert.equal(tick(70, high), 1);
    assert.equal(tick(70, high), 0);
    const [event] = JSON.parse(readFileSync(join(dir, "workspace-inbox.json"), "utf8")).events;
    assert.deepEqual([event.kind, event.previousRank, event.rank], ["rank-rise", 3, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v2.9 (WP36): workspace-rules v2 — a rule alert on the newest closed bar, once, routed to its channel; forged ids and other pairs ignored", async () => {
  const { makeAlertRule, alertDeployment } = await import("../src/engine.mjs");
  const dir = mkdtempSync(join(tmpdir(), "confluence-v2-"));
  try {
    const IV = 4 * 3_600_000, T0 = Date.UTC(2026, 0, 5);
    const zig = (n) => { let p = 100; return Array.from({ length: n }, (_, i) => { const o = p; p *= (n - 1 - i) % 2 === 0 ? 1.02 : 0.98; return { time: T0 + i * IV, open: o, high: Math.max(o, p) * 1.002, low: Math.min(o, p) * 0.998, close: p, volume: 1000 }; }); };
    const up = { v: 1, tfs: ["4h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }] } };
    const rule = makeAlertRule({ kind: "rules", name: "Up bars", source: "binance", tf: "4h", symbols: [], rules: up, now: T0, channel: "webhook" });
    const inboxOnly = makeAlertRule({ kind: "rules", name: "Only BTC", source: "binance", tf: "4h", symbols: ["ETHUSDT"], rules: { ...up, name: "x" }, now: T0 });
    const deployment = alertDeployment([rule, inboxOnly], T0);
    deployment.rules.push({ ...deployment.rules[0], id: "0000000000000000", name: "forged" });
    deployment.rules.push({ id: "legacy", source: "binance", timeframe: "4h", symbols: ["BTCUSDT"], threshold: 70 });
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify(deployment));
    const k = zig(60);
    const last = k.at(-1);
    const live = (src = "binance") => [{ row: { src, tf: "4h", pair: "BTCUSDT", ac: "crypto", t: last.time, tc: last.time + IV - 1, sc: 50, cfg: "fixture" } }];
    const routed = [];
    const opts = { klinesOf: () => k, intervalMs: IV, profile: null, route: (e, ch) => { routed.push([e.name, ch]); return true; } };
    assert.equal(evaluateWorkspaceAlerts(dir, [], live("okx"), undefined, opts), 0, "another source is not evaluated");
    assert.equal(evaluateWorkspaceAlerts(dir, [], live(), undefined, opts), 1, "one event: the forged rule and the other pair's rule do not fire");
    assert.equal(evaluateWorkspaceAlerts(dir, [], live(), undefined, opts), 0, "never twice for the same bar (restart-safe)");
    const inbox = JSON.parse(readFileSync(join(dir, "workspace-inbox.json"), "utf8"));
    const e = inbox.events.find((x) => x.kind === "rules");
    assert.equal(e.name, "Up bars");
    assert.equal(e.pair, "BTCUSDT");
    assert.equal(e.barOpen, last.time);
    assert.equal(e.score, 50);
    assert.deepEqual(routed, [["Up bars", "webhook"]]);
    // Catch-up rows never alert.
    const dir2 = mkdtempSync(join(tmpdir(), "confluence-v2b-"));
    writeFileSync(join(dir2, "workspace-rules.json"), JSON.stringify(deployment));
    assert.equal(evaluateWorkspaceAlerts(dir2, live().map((x) => x.row), [], undefined, opts), 0);
    rmSync(dir2, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v2.10 (K-Dense MTF H-2): a v2 rule the recorder cannot load is reported once (not every cycle), naming the rule, not silently dropped", async () => {
  const { makeAlertRule, alertDeployment } = await import("../src/engine.mjs");
  const dir = mkdtempSync(join(tmpdir(), "confluence-v2-drop-"));
  try {
    const T0 = Date.UTC(2026, 0, 5);
    const up = { v: 1, tfs: ["4h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }] } };
    const good = makeAlertRule({ kind: "rules", name: "Up bars", source: "binance", tf: "4h", symbols: [], rules: up, now: T0 });
    const deployment = alertDeployment([good], T0);
    // A rule this recorder's validator rejects (5 timeframes) — e.g. written by a newer app.
    deployment.rules.push({ ...deployment.rules[0], id: "abcdef0123456789", name: "Too many timeframes",
      rules: { ...up, tfs: ["15m", "1h", "4h", "1d", "1w"] } });
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify(deployment));
    const warnings = [];
    const opts = { klinesOf: () => [], intervalMs: 4 * 3_600_000, profile: null, route: () => true, warn: (m) => warnings.push(m) };
    evaluateWorkspaceAlerts(dir, [], [], undefined, opts);
    evaluateWorkspaceAlerts(dir, [], [], undefined, opts);
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /Too many timeframes/);
    assert.match(warnings[0], /abcdef0123456789/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ---- v2.10 (WP42, K-Dense audit H-1): higher timeframes the recorder cannot build from its base candles are loaded ---- */
const M15 = 900_000, H1 = 3_600_000, H4 = 4 * H1, D1 = 24 * H1;
const NOW = Date.UTC(2026, 11, 9, 10, 0, 30); // Wed 9 Dec 2026, 30 s after the 10:00 close
/** Closed candles of `ms` ending with the one that closed at or before `end`; `zig` makes the newest bar up, the one before down. */
const candles = (n, ms, end, zig = false) => {
  const last = Math.floor(end / ms) * ms - ms;
  return Array.from({ length: n }, (_, i) => {
    const back = n - 1 - i;
    const up = zig ? back % 2 === 0 : true;
    const o = 100 + (i % 7) * 0.1;
    return { time: last - back * ms, open: o, high: o * 1.01, low: o * 0.99, close: up ? o * 1.004 : o * 0.996, volume: 1000 };
  });
};
// A ladder-A rule (15m entry · 1h · 4h · 1d): an up candle on 15m (the edge) while every higher timeframe has data.
const ladderA = { v: 1, tfs: ["15m", "1h", "4h", "1d"], root: { op: "all", items: [
  { kind: "change", params: { bars: 1, op: "gte", x: 0 } },
  { kind: "change", tf: 1, params: { bars: 1, op: "gte", x: -100 } },
  { kind: "change", tf: 2, params: { bars: 1, op: "gte", x: -100 } },
  { kind: "change", tf: 3, params: { bars: 1, op: "gte", x: -100 } },
] } };
async function ladderSetup(name, symbols = []) {
  const { makeAlertRule, alertDeployment } = await import("../src/engine.mjs");
  const dir = mkdtempSync(join(tmpdir(), "confluence-v2-htf-"));
  const rule = makeAlertRule({ kind: "rules", name, source: "binance", tf: "15m", symbols, rules: ladderA, now: 0 });
  writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify(alertDeployment([rule], 0)));
  return { dir, rule };
}
const liveRow = (pair, k) => ({ row: { src: "binance", tf: "15m", pair, ac: "crypto", t: k.at(-1).time, tc: k.at(-1).time + M15 - 1, sc: 50, cfg: "fixture" } });

test("v2.10 (WP42 a): a ladder-A rule is loaded, not dropped; with 4h and 1d supplied it has four series and fires; without them no edge and one warning", async () => {
  const { resetWorkspaceWarningsForTests } = await import("../src/workspace-alerts.mjs");
  const { alertSeries } = await import("../src/engine.mjs");
  resetWorkspaceWarningsForTests();
  const { dir, rule } = await ladderSetup("Ladder A (a)");
  try {
    const k = candles(1000, M15, NOW, true); // ends on the hour: 250 complete 1h buckets → 1h is built from the base
    const h4 = candles(1000, H4, NOW), d1 = candles(999, D1, NOW);
    const htfOf = (pair, tf) => (tf === "4h" ? h4 : tf === "1d" ? d1 : undefined);
    const series = alertSeries(rule, k, M15, "crypto", null, (tf) => htfOf("BTCUSDT", tf));
    assert.deepEqual(series.map((s) => s?.k.length ?? 0), [1000, 250, 1000, 999], "four series: 1h built, 4h and 1d supplied");
    const warnings = [];
    const base = { klinesOf: () => k, intervalMs: M15, profile: null, route: () => true, warn: (m) => warnings.push(m) };
    // Without an htf source: no edge, and one warning naming the rule and the missing timeframes (not every cycle).
    assert.equal(evaluateWorkspaceAlerts(dir, [], [liveRow("BTCUSDT", k)], undefined, base), 0);
    assert.equal(evaluateWorkspaceAlerts(dir, [], [liveRow("BTCUSDT", k)], undefined, base), 0);
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /Ladder A \(a\)/);
    assert.match(warnings[0], new RegExp(rule.id));
    assert.match(warnings[0], /4h, 1d/);
    assert.doesNotMatch(warnings[0], /cannot load yet/);
    // With it: the edge fires once.
    assert.equal(evaluateWorkspaceAlerts(dir, [], [liveRow("BTCUSDT", k)], undefined, { ...base, htfOf }), 1);
    const inbox = JSON.parse(readFileSync(join(dir, "workspace-inbox.json"), "utf8"));
    assert.equal(inbox.events.at(-1).name, "Ladder A (a)");
    assert.equal(warnings.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v2.10 (WP42 b): 1d comes from the Fund trend feed's cached daily bars even when Fund trend is n/a (300 bars, 'history')", async () => {
  const { loadFundTrends, cachedDailyBars, resetFundTrendFeedForTests } = await import("../src/engine.mjs");
  const { makeHtfOf, planHigherTimeframes, resetWorkspaceWarningsForTests } = await import("../src/workspace-alerts.mjs");
  resetWorkspaceWarningsForTests();
  resetFundTrendFeedForTests();
  const dayStart = Math.floor(NOW / D1) * D1;
  const deps = {
    fetchSeries: async () => candles(301, D1, dayStart + D1), // 300 closed bars + today's, still forming
    load: async () => [], save: async () => undefined, loadDay: async () => null, saveDay: async () => undefined,
  };
  const feed = await loadFundTrends("binance", [{ symbol: "NEWUSDT", ac: "crypto" }], NOW, { deps });
  assert.equal(feed.get("NEWUSDT")?.na, "history", "Fund trend itself is n/a (needs 366 bars)");
  const daily = (pair) => cachedDailyBars("binance", pair);
  assert.equal(daily("NEWUSDT").length, 300);
  const fetched = [];
  const htfOf = makeHtfOf({ source: "binance", daily, feed: { get: (s, tf, p) => { fetched.push(tf); return undefined; } } });
  assert.equal(htfOf("NEWUSDT", "1d")?.length, 300, "1d from the cached daily bars");
  assert.deepEqual(fetched, [], "no feed lookup for 1d");
  // And the plan asks for 4h only (1d is local).
  const { rule } = await ladderSetup("Ladder A (b)");
  const k = candles(1000, M15, NOW, true);
  const plan = planHigherTimeframes([rule], { source: "binance", tf: "15m", klinesOf: () => k, ranked: ["NEWUSDT"], daily, warn: () => {} });
  assert.deepEqual(plan.requests, [{ symbol: "NEWUSDT", tf: "4h" }]);
  resetFundTrendFeedForTests();
});

test("v2.10 (WP42 d): a stale higher series (a missed 4h refresh) answers unavailable: no edge, never the old value", async () => {
  const { resetWorkspaceWarningsForTests } = await import("../src/workspace-alerts.mjs");
  resetWorkspaceWarningsForTests();
  const { dir } = await ladderSetup("Ladder A (d)");
  try {
    const k = candles(1000, M15, NOW, true);
    const h4old = candles(1000, H4, NOW - H4); // newest 4h candle closed 04:00; the one closing 08:00 is missing
    const d1 = candles(999, D1, NOW);
    const opts = { klinesOf: () => k, intervalMs: M15, profile: null, route: () => true, warn: () => {} };
    assert.equal(evaluateWorkspaceAlerts(dir, [], [liveRow("BTCUSDT", k)], undefined, { ...opts, htfOf: (p, tf) => (tf === "4h" ? h4old : tf === "1d" ? d1 : undefined) }), 0);
    assert.equal(evaluateWorkspaceAlerts(dir, [], [liveRow("BTCUSDT", k)], undefined, { ...opts, htfOf: (p, tf) => (tf === "4h" ? candles(1000, H4, NOW) : tf === "1d" ? d1 : undefined) }), 1,
      "the same bar fires once the 4h series is current");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v2.10 (WP42 e): 10 pairs per rule — the 11th pair is reported once and gets no request; a capped pair is not evaluated", async () => {
  const { planHigherTimeframes, resetWorkspaceWarningsForTests, HTF_PAIR_CAP } = await import("../src/workspace-alerts.mjs");
  resetWorkspaceWarningsForTests();
  assert.equal(HTF_PAIR_CAP, 10);
  const pairs = Array.from({ length: 11 }, (_, i) => `P${String(i).padStart(2, "0")}USDT`);
  const { dir, rule } = await ladderSetup("Eleven pairs", pairs);
  try {
    const k = candles(1000, M15, NOW, true);
    const warnings = [];
    const args = { source: "binance", tf: "15m", klinesOf: () => k, ranked: [], daily: () => [], warn: (m) => warnings.push(m) };
    const plan = planHigherTimeframes([rule], args);
    planHigherTimeframes([rule], args); // next cycle: not reported again
    assert.equal(new Set(plan.requests.map((r) => r.symbol)).size, 10);
    assert.ok(!plan.requests.some((r) => r.symbol === "P10USDT"), "no request for the 11th pair");
    assert.deepEqual([...new Set(plan.requests.map((r) => r.tf))].sort(), ["1d", "4h"]);
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /Eleven pairs/);
    assert.match(warnings[0], /P10USDT/);
    assert.doesNotMatch(warnings[0], /P09USDT/);
    // A rule with no pairs of its own takes the recorder's top 10 by quote volume.
    const { rule: all } = await ladderSetup("All pairs");
    const ranked = Array.from({ length: 12 }, (_, i) => `R${String(i).padStart(2, "0")}USDT`);
    const p2 = planHigherTimeframes([all], { ...args, ranked });
    assert.deepEqual([...new Set(p2.requests.map((r) => r.symbol))], ranked.slice(0, 10));
    // The capped pair is skipped quietly at evaluation (it was reported by the plan), the others are evaluated.
    const evalWarnings = [];
    const h4 = candles(1000, H4, NOW), d1 = candles(999, D1, NOW);
    const added = evaluateWorkspaceAlerts(dir, [], [liveRow("P00USDT", k), liveRow("P10USDT", k)], undefined, {
      klinesOf: () => k, intervalMs: M15, profile: null, route: () => true, warn: (m) => evalWarnings.push(m),
      htfOf: (pair, tf) => (pair === "P10USDT" ? undefined : tf === "4h" ? h4 : tf === "1d" ? d1 : undefined),
      htfCapped: (id, pair) => plan.capped.has(`${id}|${pair}`),
    });
    assert.equal(added, 1);
    assert.deepEqual(evalWarnings, []);
    // m-2 (review): a capped pair is not evaluated even when current higher series exist (e.g. it was in the top 10 before).
    const { dir: dir2 } = await ladderSetup("Eleven pairs", pairs);
    const added2 = evaluateWorkspaceAlerts(dir2, [], [liveRow("P10USDT", k)], undefined, {
      klinesOf: () => k, intervalMs: M15, profile: null, route: () => true, warn: () => {},
      htfOf: (pair, tf) => (tf === "4h" ? h4 : tf === "1d" ? d1 : undefined),
      htfCapped: (id, pair) => plan.capped.has(`${id}|${pair}`),
    });
    assert.equal(added2, 0, "capped pair with current 4h and 1d: not evaluated");
    rmSync(dir2, { recursive: true, force: true });
    // m-9 (review): a rule with no pairs of its own on a 300-pair venue: one short warning with the count.
    resetWorkspaceWarningsForTests();
    const many = [];
    const big = Array.from({ length: 300 }, (_, i) => `Q${String(i).padStart(3, "0")}USDT`);
    planHigherTimeframes([all], { ...args, ranked: big, warn: (m) => many.push(m) });
    assert.equal(many.length, 1);
    assert.ok(many[0].length < 300, `${many[0].length} characters`);
    assert.match(many[0], /290 pairs/);
    assert.match(many[0], /Q010USDT/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("v2.10 (WP42 f): cold start — 1,000 15m candles ending :15 give 249 complete 1h buckets; the plan fetches 1h and htfOf supplies it", async () => {
  const { htfFromBase, alertSeries } = await import("../src/engine.mjs");
  const { planHigherTimeframes, makeHtfOf, resetWorkspaceWarningsForTests } = await import("../src/workspace-alerts.mjs");
  resetWorkspaceWarningsForTests();
  const { rule } = await ladderSetup("Cold start");
  const at = NOW + M15; // 10:15:30
  const k = candles(1000, M15, at, true);
  assert.equal(htfFromBase(k, "15m", "1h"), null, "249 buckets: 1h cannot be built yet");
  const plan = planHigherTimeframes([rule], { source: "binance", tf: "15m", klinesOf: () => k, ranked: ["BTCUSDT"], daily: () => [], warn: () => {} });
  assert.deepEqual(plan.requests.map((r) => r.tf).sort(), ["1d", "1h", "4h"]);
  const store = { "1h": candles(1000, H1, at), "4h": candles(1000, H4, at), "1d": candles(999, D1, at) };
  const htfOf = makeHtfOf({ source: "binance", daily: () => [], feed: { get: (s, tf) => store[tf] } });
  const series = alertSeries(rule, k, M15, "crypto", null, (tf) => htfOf("BTCUSDT", tf));
  assert.deepEqual(series.map((s) => s?.k.length ?? 0), [1000, 1000, 1000, 999]);
  // Steady state (1,003 candles): 1h is built from the base again and no longer requested.
  const k2 = candles(1003, M15, at, true);
  const plan2 = planHigherTimeframes([rule], { source: "binance", tf: "15m", klinesOf: () => k2, ranked: ["BTCUSDT"], daily: () => [], warn: () => {} });
  assert.deepEqual(plan2.requests.map((r) => r.tf).sort(), ["1d", "4h"]);
});

test("v2.10 (WP42): a timeframe the recorder can never load (no fixed candle length) still drops the rule, reported once", async () => {
  const { resetWorkspaceWarningsForTests, readWorkspaceRules } = await import("../src/workspace-alerts.mjs");
  resetWorkspaceWarningsForTests();
  const dir = mkdtempSync(join(tmpdir(), "confluence-v2-1m-"));
  try {
    // A regime rule on calendar months: makeAlertRule refuses it (rule sets have no 1M), so it is reported, not evaluated.
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify({ version: 2, rules: [
      { id: "0123456789abcdef", kind: "regime", name: "Monthly", source: "binance", timeframe: "1M", symbols: ["BTCUSDT"], channel: "inbox" },
    ] }));
    const warnings = [];
    assert.deepEqual(readWorkspaceRules(dir, (m) => warnings.push(m)), []);
    readWorkspaceRules(dir, (m) => warnings.push(m));
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /Monthly/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("fix round 2 (N-1): at most 5 higher-timeframe failures are logged per cycle, plus one line naming how many more", async () => {
  const { htfFailureLines } = await import("../src/workspace-alerts.mjs");
  const errors = Array.from({ length: 8 }, (_, i) => ({ symbol: `S${i}USDT`, tf: "4h", message: "HTTP 503", key: `binance:4h:S${i}USDT`, kind: "Error:HTTP #" }));
  const { lines, logged } = htfFailureLines(errors);
  assert.equal(lines.length, 6);
  assert.match(lines[0], /^higher timeframe S0USDT 4h: HTTP 503$/);
  assert.match(lines[5], /3 more higher-timeframe failures/);
  assert.deepEqual(logged.map((e) => e.symbol), ["S0USDT", "S1USDT", "S2USDT", "S3USDT", "S4USDT"], "only the logged ones are marked");
  assert.deepEqual(htfFailureLines(errors.slice(0, 2)).lines.length, 2);
});
