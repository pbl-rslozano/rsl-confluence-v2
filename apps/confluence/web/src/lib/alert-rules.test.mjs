// v2.9 (WP36): alert rules — "Alert me" on saved scans, strategies and chart-read regime changes.
// Run: node scripts/run-engine-tests.mjs alert-rules.test.mjs
import { ruleId } from "./conditions.ts";
import { defaultStrategy, strategyId } from "./strategy.ts";
import { regimeOf } from "./rule-scan.ts";
import {
  ALERT_CHANNELS, ALERT_MAX, makeAlertRule, sanitizeAlertRule, alertEdge, alertSeries, alertDeployment, webhookPayload, readAlertRules,
} from "./alert-rules.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H = 3_600_000, T0 = Date.UTC(2025, 0, 6);
function bars(closes, t0 = T0, step = H) {
  return closes.map((c, i) => { const o = i ? closes[i - 1] : c; return { time: t0 + i * step, open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c, volume: 1000 }; });
}
const up = { v: 1, tfs: ["1h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }] } };
/** Zigzag: the newest bar is up, the one before down (an edge for "% change ≥ 0"). */
const zig = (n, lastUp = true) => { const c = []; let p = 100; for (let i = 0; i < n; i++) { const isUp = ((n - 1 - i) % 2 === 0) === lastUp; p *= isUp ? 1.02 : 0.98; c.push(p); } return bars(c); };
const ctx = { score: 42, cfg: "5c30b5c39f5ba3f2", intervalMs: H };

console.log("\n# rules");
{
  const r = makeAlertRule({ kind: "rules", name: "Up bars", source: "binance", tf: "1h", symbols: [], rules: up, now: T0 });
  ok("rules: id = the rule id; inbox and on by default", r.id === ruleId(up) && r.channel === "inbox" && r.on === true && r.kind === "rules" && r.v === 1);
  const s = { ...defaultStrategy(["1h"]), entry: up };
  const st = makeAlertRule({ kind: "strategy", name: "S", source: "binance", tf: "1h", symbols: ["BTCUSDT"], strategy: s, now: T0, earlyOverrideAt: T0 - 1 });
  ok("strategy: id = the strategy id; the early override is carried", st.id === strategyId(s) && st.earlyOverrideAt === T0 - 1);
  const g = makeAlertRule({ kind: "regime", name: "BTC regime", source: "binance", tf: "4h", symbols: ["BTCUSDT"], now: T0 });
  ok("regime: one pair, 16-hex id from source, timeframe and pair", /^[0-9a-f]{16}$/.test(g.id) && g.id !== makeAlertRule({ kind: "regime", name: "x", source: "okx", tf: "4h", symbols: ["BTCUSDT"], now: T0 }).id);
  let threw = 0;
  for (const bad of [
    { kind: "rules", name: "x", source: "binance", tf: "1h", symbols: [], now: T0 },
    { kind: "rules", name: "x", source: "binance", tf: "4h", symbols: [], rules: up, now: T0 },
    { kind: "strategy", name: "x", source: "binance", tf: "1h", symbols: [], strategy: { ...s, stopAtr: 0 }, now: T0 },
    { kind: "regime", name: "x", source: "binance", tf: "4h", symbols: ["A", "B"], now: T0 },
    { kind: "rules", name: "x", source: "binance", tf: "1h", symbols: ["bad pair!"], rules: up, now: T0 },
  ]) { try { makeAlertRule(bad); } catch { threw++; } }
  ok("refused: no rules, rules on another base timeframe, invalid strategy, regime on 2 pairs, bad symbol", threw === 5, String(threw));
  ok("channels inbox, telegram, webhook; at most 50 rules", ALERT_CHANNELS.join() === "inbox,telegram,webhook" && ALERT_MAX === 50);
  ok("sanitize round-trip", JSON.stringify(sanitizeAlertRule(JSON.parse(JSON.stringify(st)))) === JSON.stringify(st));
  ok("sanitize refuses a wrong channel, a forged id, an unknown kind", sanitizeAlertRule({ ...r, channel: "sms" }) === null && sanitizeAlertRule({ ...r, id: "0000000000000000" }) === null && sanitizeAlertRule({ ...r, kind: "order" }) === null);
  ok("readAlertRules: version 1 list, bad items dropped, capped", readAlertRules({ version: 1, items: [r, { x: 1 }, st] }).length === 2 && readAlertRules(null).length === 0 && readAlertRules({ version: 1, items: Array(60).fill(r) }).length === ALERT_MAX);
}

console.log("\n# edges (closed bars only)");
{
  const r = makeAlertRule({ kind: "rules", name: "Up bars", source: "binance", tf: "1h", symbols: [], rules: up, now: T0 });
  const k = zig(60);
  const e = alertEdge(r, "BTCUSDT", [{ k, intervalMs: H }], ctx);
  ok("false → true on the newest closed bar: one event", !!e && e.pair === "BTCUSDT" && e.barOpen === k.at(-1).time && e.barClose === k.at(-1).time + H && e.kind === "rules" && e.ruleId === r.id && e.score === 42 && e.cfg === ctx.cfg && e.name === "Up bars", JSON.stringify(e));
  ok("event id: rule | kind | source | timeframe | pair | bar", e.id === `${r.id}|rules|binance|1h|BTCUSDT|${k.at(-1).time}`);
  ok("true → false: none", alertEdge(r, "BTCUSDT", [{ k: zig(60, false), intervalMs: H }], ctx) === null);
  const allUp = bars(Array.from({ length: 60 }, (_, i) => 100 * 1.01 ** i));
  ok("true → true (still matching): none", alertEdge(r, "BTCUSDT", [{ k: allUp, intervalMs: H }], ctx) === null);
  ok("too few bars: none", alertEdge(r, "BTCUSDT", [{ k: k.slice(0, 1), intervalMs: H }], ctx) === null && alertEdge(r, "BTCUSDT", [], ctx) === null);
  const s = { ...defaultStrategy(["1h"]), side: "short", entry: up };
  const st = makeAlertRule({ kind: "strategy", name: "S", source: "binance", tf: "1h", symbols: ["BTCUSDT"], strategy: s, now: T0 });
  const se = alertEdge(st, "BTCUSDT", [{ k, intervalMs: H }], ctx);
  ok("strategy: the entry rules, with the strategy's side", !!se && se.kind === "strategy" && se.side === "short");
  const g = makeAlertRule({ kind: "regime", name: "BTC", source: "binance", tf: "1h", symbols: ["BTCUSDT"], now: T0 });
  // Find a bar where the regime changes in a long trending-then-falling series.
  const c = [...Array.from({ length: 260 }, (_, i) => 100 * 1.004 ** i), ...Array.from({ length: 140 }, (_, i) => 100 * 1.004 ** 259 * 0.993 ** (i + 1))];
  const kk = bars(c);
  let at = -1;
  for (let n = 220; n <= kk.length; n++) { const a = regimeOf(kk.slice(0, n - 1), "1h"), b = regimeOf(kk.slice(0, n), "1h"); if (a && b && a !== b) { at = n; break; } }
  ok("fixture: the regime changes somewhere", at > 0, String(at));
  const ge = at > 0 ? alertEdge(g, "BTCUSDT", [{ k: kk.slice(0, at), intervalMs: H }], ctx) : null;
  ok("regime change on the newest closed bar: from → to", !!ge && ge.from === regimeOf(kk.slice(0, at - 1), "1h") && ge.to === regimeOf(kk.slice(0, at), "1h") && ge.from !== ge.to, JSON.stringify(ge));
  let same = -1;
  for (let n = 220; n <= kk.length; n++) { const a = regimeOf(kk.slice(0, n - 1), "1h"), b = regimeOf(kk.slice(0, n), "1h"); if (a && b && a === b) { same = n; break; } }
  ok("same regime as the bar before: none", same > 0 && alertEdge(g, "BTCUSDT", [{ k: kk.slice(0, same), intervalMs: H }], ctx) === null, String(same));
  const multi = makeAlertRule({ kind: "rules", name: "m", source: "binance", tf: "1h", symbols: [], rules: { v: 1, tfs: ["1h", "4h"], root: { op: "all", items: [{ kind: "change", params: { bars: 1, op: "gte", x: 0 } }, { kind: "change", params: { bars: 1, op: "gte", x: -100 }, tf: 1 }] } }, now: T0 });
  ok("higher timeframe unknown (too few candles to build) → no event", alertEdge(multi, "BTCUSDT", alertSeries(multi, k, H, "crypto", null), ctx) === null);
  const ser = alertSeries(multi, zig(1200), H, "crypto", null);
  ok("alertSeries builds higher timeframes from the base candles when enough, with the engine", ser.length === 2 && ser[1]?.k.length > 0 && ser[1].intervalMs === 4 * H && typeof ser[0].engine === "function");
}

console.log("\n# recorder deployment and webhook payload");
{
  const r = makeAlertRule({ kind: "rules", name: "Up bars", source: "binance", tf: "1h", symbols: [], rules: up, now: T0 });
  const off = { ...makeAlertRule({ kind: "regime", name: "g", source: "binance", tf: "1h", symbols: ["BTCUSDT"], now: T0 }), on: false };
  const tg = { ...r, channel: "telegram" };
  const d = alertDeployment([tg, off], T0);
  ok("workspace-rules v2: only switched-on rules, kind rules, channel, the rule set", d.version === 2 && d.rules.length === 1 && d.rules[0].kind === "rules" && d.rules[0].channel === "telegram" && d.rules[0].source === "binance" && d.rules[0].timeframe === "1h" && JSON.stringify(d.rules[0].rules) === JSON.stringify(up) && d.revision === new Date(T0).toISOString());
  ok("no secret fields in the deployment", !/token|secret|webhook_url|password|apiKey/i.test(JSON.stringify(d)));
  const e = alertEdge(r, "BTCUSDT", [{ k: zig(60), intervalMs: H }], ctx);
  const p = webhookPayload(e);
  ok("webhook payload schema 1 with execution: none, the event and the disclaimer", p.schema === 1 && p.execution === "none" && p.kind === "rule-alert" && p.alert === "rules" && p.pair === "BTCUSDT" && p.ruleId === r.id && p.engine === ctx.cfg && /not financial advice/.test(p.disclaimer));
  ok("payload has no order fields", !["order", "qty", "quantity", "size", "price", "leverage"].some((f) => f in p));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
