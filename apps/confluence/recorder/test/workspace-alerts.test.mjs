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

test("v2.10 (WP41 I3): a v2 rule whose higher timeframes this recorder cannot build is reported once, naming them, and not evaluated", async () => {
  const { makeAlertRule, alertDeployment } = await import("../src/engine.mjs");
  const dir = mkdtempSync(join(tmpdir(), "confluence-v2-htf-"));
  try {
    const T0 = Date.UTC(2026, 0, 5), M15 = 900_000;
    // Ladder A as a rule: 15m entry, 1h (built from ~1,000 15m candles), 4h and 1d (not buildable: 250 / 41 bars needed vs 1,000).
    const ladderA = { v: 1, tfs: ["15m", "1h", "4h", "1d"], root: { op: "all", items: [
      { kind: "change", params: { bars: 1, op: "gte", x: 0 } },
      { kind: "signal", tf: 2, params: { min: 1 } },
      { kind: "signal", tf: 3, params: { min: 0 } },
    ] } };
    // Buildable: 15m with 1h only.
    const twoTf = { v: 1, tfs: ["15m", "1h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }, { kind: "change", tf: 1, params: { bars: 1, op: "gte", x: 0 } }] } };
    const a = makeAlertRule({ kind: "rules", name: "Ladder A", source: "binance", tf: "15m", symbols: [], rules: ladderA, now: T0 });
    const b = makeAlertRule({ kind: "rules", name: "Two timeframes", source: "binance", tf: "15m", symbols: [], rules: twoTf, now: T0 });
    writeFileSync(join(dir, "workspace-rules.json"), JSON.stringify(alertDeployment([a, b], T0)));
    const warnings = [];
    let asked = 0;
    const k = Array.from({ length: 1000 }, (_, i) => ({ time: T0 + i * M15, open: 100 + (i % 2), high: 102, low: 99, close: 100 + ((i + 1) % 2), volume: 1000 }));
    const opts = { klinesOf: () => { asked++; return k; }, intervalMs: M15, profile: null, route: () => true, warn: (m) => warnings.push(m) };
    const live = [{ row: { src: "binance", tf: "15m", pair: "BTCUSDT", ac: "crypto", t: k.at(-1).time, tc: k.at(-1).time + M15 - 1, sc: 50, cfg: "fixture" } }];
    evaluateWorkspaceAlerts(dir, [], live, undefined, opts);
    evaluateWorkspaceAlerts(dir, [], live, undefined, opts);
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /Ladder A/);
    assert.match(warnings[0], new RegExp(a.id));
    assert.match(warnings[0], /needs 4h, 1d, which this recorder cannot load yet/);
    assert.doesNotMatch(warnings[0], /\b1h\b.*cannot/);
    // Only the buildable rule is evaluated (once per cycle for its one pair): the ladder-A rule never reads candles.
    assert.equal(asked, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
