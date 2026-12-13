/**
 * rules.mjs — v2.9 (WP33, ADR-0024): explain_rules. Validates and describes, in plain English, a scanner rule set
 * (lib/conditions.ts) or a chart read the app copied with "Copy for Claude" (lib/chart-read.ts). Read-only: it loads the
 * app's own condition library (no copy), reads no file and reaches no network. A rule set never votes, never changes a
 * score and never places an order.
 */
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerTsHooks, DEFAULT_LIB_PATH } from "./lib-loader.mjs";

let cached = null;

/** The app's condition library (validateRuleSet, ruleId, presets), loaded once from the web lib directory. */
export async function loadConditionsLib(libPath = DEFAULT_LIB_PATH) {
  const dir = dirname(libPath);
  if (cached && cached.dir === dir) return cached;
  registerTsHooks(dir);
  const conditions = await import(pathToFileURL(join(dir, "conditions.ts")).href);
  const presets = await import(pathToFileURL(join(dir, "conditions-presets.ts")).href);
  cached = { dir, conditions, presets };
  return cached;
}

const op = (o) => (o === "lte" ? "≤" : "≥");
const pct = (r) => `${Math.round(Number(r) * 1000) / 10} %`;
const LEVEL = { 2: "STRONG BUY", 1: "BUY", 0: "NEUTRAL", "-1": "SELL", "-2": "STRONG SELL" };

/** Plain-English text of one condition (the app shows the same meaning in the owner's language). */
export function describeCondition(c) {
  const p = c.params ?? {};
  let s;
  switch (c.kind) {
    case "signal": s = p.min !== undefined ? `Master Signal ${LEVEL[p.min]} or better` : `Master Signal ${LEVEL[p.max]} or weaker`; break;
    case "score": s = `Score ${op(p.op)} ${p.x}`; break;
    case "vote": s = `The ${String(p.id).toUpperCase()} vote is ${p.state}`; break;
    case "ma": s = `Close ${p.side} ${String(p.type).toUpperCase()} ${p.len}`; break;
    case "maStack": s = p.dir === "down" ? "EMAs stacked down (20 < 50 < 200)" : "EMAs stacked up (20 > 50 > 200)"; break;
    case "supertrend": s = p.event === "flip" ? `SuperTrend turned ${p.dir} on this candle` : `SuperTrend ${p.dir}`; break;
    case "darvas": s = p.state === "breakUp" ? "Closed above a Darvas box on this candle" : p.state === "breakDown" ? "Closed below a Darvas box on this candle" : "Inside an active Darvas box"; break;
    case "fib": s = `Close in the ${pct(p.lo)}–${pct(p.hi)} Fibonacci zone of the current grid`; break;
    case "elliott": s = `Elliott impulse ${p.dir} confirmed on this candle (${p.size ?? "medium"} swings)`; break;
    case "efficiency": s = `Kaufman efficiency ratio (40) ${op(p.op)} ${p.x}`; break;
    case "adx": s = `ADX (14) ${op(p.op)} ${p.x}`; break;
    case "rsi": s = `RSI (14) between ${p.lo} and ${p.hi}`; break;
    case "macd": s = `MACD histogram ${p.side} 0`; break;
    case "squeeze": s = "Bollinger 20/2 inside Keltner EMA 20 ± 1.5 × ATR 20 (squeeze)"; break;
    case "relVolume": s = `Volume ≥ ${p.x} × its average of the 20 candles before`; break;
    case "change": s = `% change over ${p.bars} candles ${op(p.op)} ${p.x} %`; break;
    // v2.10 (D2, ADR-0028): levels from the newest confirmed swing known when the candle opened.
    case "swingLevel": s = p.dir === "down"
      ? `Rejected at the newest confirmed swing high on this candle (high above it, close below; ${p.size ?? "medium"} swings)`
      : `Reclaimed the newest confirmed swing low on this candle (low below it, close above; ${p.size ?? "medium"} swings)`; break;
    default: s = `Unknown condition ${String(c.kind)}`;
  }
  if ((c.within ?? 1) > 1) s += ` (on any of the last ${c.within} closed candles)`;
  return c.not ? `NOT: ${s}` : s;
}

function flatten(node, tfs, path, out) {
  if (node && node.op) {
    node.items.forEach((item, i) => flatten(item, tfs, path === "" ? String(i) : `${path}.${i}`, out));
    return out;
  }
  const lv = node.kind === "swingLevel" && node.params?.levels !== undefined && node.params.levels !== (node.tf ?? 0) ? tfs[node.params.levels] : null;
  out.push({ path, timeframe: tfs[node.tf ?? 0] ?? `#${node.tf}`, text: describeCondition(node) + (lv ? ` — levels from ${lv}` : "") });
  return out;
}

const NOTES = [
  "Filters only choose which rows the scan list shows: they never change a vote, the score, the Master Signal, the ledger or an order.",
  "Closed candles only: a higher-timeframe condition uses the last candle of that timeframe that had closed when the base candle closed.",
  "Each condition answers true, false or unavailable (warm-up, missing data, stale higher timeframe); unavailable is never read as false.",
];

/** Validation and description of a rule set. */
export async function explainRuleSet(rules, libPath) {
  const { conditions } = await loadConditionsLib(libPath);
  const v = conditions.validateRuleSet(rules);
  if (!v.ok) return { valid: false, errors: v.errors, notes: NOTES };
  return {
    valid: true,
    id: conditions.ruleId(rules),
    timeframes: rules.tfs,
    match: rules.root.op === "any" ? "any condition" : "all conditions",
    conditions: flatten(rules.root, rules.tfs, "", []),
    notes: NOTES,
  };
}

const REGIME = { bull: "Bullish trend", bear: "Bearish trend", squeeze: "Squeeze", range: "Sideways range", mixed: "Mixed" };

function readSentence(it) {
  switch (it.id) {
    case "trend": return `SuperTrend ${it.dir}${it.since === null ? " for the whole loaded history" : `, ${it.since} candles since it turned`}.`;
    case "strength": return `Trend strength: ${it.kind} (efficiency ratio ${it.er ?? "—"}, ADX ${it.adx ?? "—"}).`;
    case "darvas": return it.state === "inside" ? "Inside an active Darvas box." : `Closed ${it.state === "brokeUp" ? "above" : "below"} a Darvas box ${it.ago} candles ago.`;
    case "fib": return it.beyond ? `Price is beyond the ${it.beyond} end of the last confirmed swing.` : `Price is in the ${pct(it.lo)}–${pct(it.hi)} zone of the last confirmed swing.`;
    case "elliott": return `Elliott impulse ${it.dir} confirmed (${it.size} swings) ${it.ago} candles ago.`;
    case "htf": return `Higher timeframes: ${it.tags.map((x) => `${x.tf} ${x.regime ? REGIME[x.regime] : "unknown"}`).join(", ")}${it.agree ? ` (${it.agree} with the chart)` : ""}.`;
    case "ledger": return `Owner's ledger: ${it.n} similar setups, mean ${(it.mean * 100).toFixed(2)} % after fees over ${it.h} candles${it.lo !== null && it.hi !== null ? ` (bootstrap 95 % range ${(it.lo * 100).toFixed(2)} … ${(it.hi * 100).toFixed(2)} %)` : " (too few for a range)"}.`;
    default: return `Unknown item ${String(it.id)}.`;
  }
}

/** Description of a chart read (the whole "Copy for Claude" payload, or its `read` object). */
export async function explainChartRead(input, libPath) {
  const read = input && input.read ? input.read : input;
  if (!read || read.v !== 1 || !Array.isArray(read.items) || typeof read.tf !== "string") {
    return { valid: false, errors: ["not a chart read (expected v 1, tf and items from the app's Copy for Claude)"], notes: NOTES };
  }
  const out = {
    valid: true,
    timeframe: read.tf,
    barClose: Number.isFinite(read.bar) ? new Date(read.bar).toISOString() : null,
    regime: read.regime ? REGIME[read.regime] ?? read.regime : "not known yet",
    sentences: read.items.map(readSentence),
    notes: ["Rule-based description of closed candles: display only, not a forecast and never an order.", ...NOTES.slice(1, 2)],
  };
  if (read.preset) {
    const { presets } = await loadConditionsLib(libPath);
    try { out.scanForThisSetup = await explainRuleSet(presets.presetRuleSet(read.preset, [read.tf]), libPath); } catch { /* unknown preset: omitted */ }
  }
  return out;
}
