// v2.9 (WP31): condition engine — rule sets over closed bars, up to 4 timeframes (v2.10, ADR-0028), never a vote (ADR-0024).
// Run: node scripts/run-engine-tests.mjs conditions.test.mjs
import { indADX, indRSI, efficiencyRatio, VOTING_SLOT_IDS } from "./indicators.ts";
import { engineConfigId } from "./engine-config.ts";
import { INTERVAL_MS } from "./market-client.ts";
import { supertrendSeries } from "./supertrend.ts";
import { darvasBoxes, darvasLookback } from "./darvas.ts";
import { fibGrids, fibPrice } from "./fibonacci.ts";
import { elliottCounts } from "./elliott.ts";
import { confirmedSwings } from "./swings.ts";
import { CONDITION_TFS, tfMs, alignIndex, resample, WEEK_ANCHOR_MS } from "./conditions-tf.ts";
import {
  CONDITION_KINDS, MAX_CONDITIONS, MAX_DEPTH, MAX_WITHIN, MAX_TFS, validateRuleSet, canonicalRuleSet, ruleId,
  prepare, evaluateAt, evaluateLast, matchAt, signalLevel, adxSeries, rsiSeries, erSeries,
} from "./conditions.ts";
import { PRESETS, presetRuleSet } from "./conditions-presets.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const H = 3_600_000, D = 86_400_000;
const T0 = Date.UTC(2025, 0, 6); // a Monday, 00:00 UTC

function walk(n, seed, vol = 0.02, t0 = T0, step = H) {
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 60) * 0.004;
    const o = px;
    px *= 1 + drift + (rnd() - 0.5) * vol;
    out.push({ time: t0 + i * step, open: o, high: Math.max(o, px) * (1 + rnd() * 0.006), low: Math.min(o, px) * (1 - rnd() * 0.006), close: px, volume: 500 + Math.round(rnd() * 1000) });
  }
  return out;
}
/** Straight line: close = start + i * step (step may be negative), tight wicks. */
function line(n, start, step, t0 = T0, iv = H) {
  return Array.from({ length: n }, (_, i) => {
    const c = start + i * step, o = c - step;
    return { time: t0 + i * iv, open: o, high: Math.max(o, c) + Math.abs(step) * 0.1, low: Math.min(o, c) - Math.abs(step) * 0.1, close: c, volume: 1000 };
  });
}
/** Flat zigzag around 100 with constant range r and tiny close changes. */
function flat(n, r = 1, e = 0.01, t0 = T0, iv = H) {
  return Array.from({ length: n }, (_, i) => {
    const c = 100 + (i % 2 ? e : -e);
    return { time: t0 + i * iv, open: 100, high: 100 + r / 2, low: 100 - r / 2, close: c, volume: 1000 };
  });
}
const rs = (root, tfs = ["1h"], name = "t") => ({ v: 1, name, tfs, root: root.op ? root : { op: "all", items: [root] } });
const all = (...items) => ({ op: "all", items });
const any = (...items) => ({ op: "any", items });
const c = (kind, params = {}, extra = {}) => ({ kind, params, ...extra });
const last = (rule, series) => evaluateLast(prepare(rule, series)).value;

console.log("\n# timeframes");
ok("CONDITION_TFS are INTERVAL_MS without the calendar month", same([...CONDITION_TFS].sort(), Object.keys(INTERVAL_MS).filter((t) => t !== "1M").sort()));
ok("tfMs matches INTERVAL_MS for every tf", CONDITION_TFS.every((t) => tfMs(t) === INTERVAL_MS[t]));
ok("tfMs of an unknown tf is null", tfMs("1M") === null && tfMs("3h") === null);
ok("week anchor is a Monday 00:00 UTC", new Date(WEEK_ANCHOR_MS).getUTCDay() === 1 && WEEK_ANCHOR_MS % D === 0);

console.log("\n# resample");
{
  const h = walk(30, 7, 0.02, T0 + 2 * H); // starts 02:00: the first 4h bucket (00–04) is incomplete
  const r = resample(h, H, 4 * H);
  ok("1h→4h drops the incomplete leading bucket", r[0].time === T0 + 4 * H, new Date(r[0].time).toISOString());
  ok("1h→4h buckets sit on UTC 4h boundaries", r.every((b) => b.time % (4 * H) === 0));
  ok("1h→4h keeps complete buckets only (30 bars 02:00…07:00 next day → 7 full buckets)", r.length === 7, r.length);
  ok("an incomplete trailing bucket is dropped", resample(h.slice(0, -1), H, 4 * H).length === 6);
  const src = h.filter((b) => b.time >= r[1].time && b.time < r[1].time + 4 * H);
  ok("OHLCV aggregate: open first, close last, high max, low min, volume sum",
    r[1].open === src[0].open && r[1].close === src[3].close && r[1].high === Math.max(...src.map((b) => b.high)) &&
    r[1].low === Math.min(...src.map((b) => b.low)) && r[1].volume === src.reduce((s, b) => s + b.volume, 0));
  const gap = h.filter((_, i) => i !== 9); // remove 11:00 → the 08–12 bucket is incomplete
  ok("a gap inside a bucket drops that bucket", !resample(gap, H, 4 * H).some((b) => b.time === T0 + 8 * H));
  const d = walk(30, 9, 0.02, T0 + 2 * D, D); // from Wednesday
  const w = resample(d, D, 7 * D);
  ok("1d→1w buckets start on Monday 00:00 UTC", w.length > 0 && w.every((b) => new Date(b.time).getUTCDay() === 1 && b.time % D === 0));
  ok("1d→1w first full week is the next Monday", w[0].time === T0 + 7 * D, new Date(w[0].time).toISOString());
  let threw = false; try { resample(h, H, 90 * 60_000); } catch { threw = true; }
  ok("a target that is not a whole multiple throws", threw);
  ok("same interval returns a copy of complete bars", resample(h, H, H).length === h.length);
}

console.log("\n# alignIndex (no look-ahead)");
{
  const h4 = Array.from({ length: 10 }, (_, i) => ({ time: T0 + i * 4 * H }));
  // base 1h bar opening 03:00 closes 04:00 → the 00:00 4h bar (closes 04:00) is usable
  ok("bar closing with the 4h bar sees it", alignIndex(h4, 4 * H, T0 + 4 * H) === 0);
  ok("bar closing 03:00 cannot see the 00–04 bar", alignIndex(h4, 4 * H, T0 + 3 * H) === -1);
  ok("bar closing 09:00 sees the 04–08 bar", alignIndex(h4, 4 * H, T0 + 9 * H) === 1);
  ok("after the last bar: the last bar", alignIndex(h4, 4 * H, T0 + 100 * H) === 9);
}

console.log("\n# validation");
{
  const good = rs(all(c("ma", { type: "ema", len: 200, side: "above" }), c("supertrend", { dir: "up" }, { tf: 1 })), ["1h", "4h"]);
  ok("valid rule set passes", validateRuleSet(good).ok, validateRuleSet(good).errors.join("; "));
  const bad = (name, r, frag) => { const v = validateRuleSet(r); ok(name, !v.ok && v.errors.some((e) => e.includes(frag)), v.errors.join("; ")); };
  bad("v must be 1", { ...good, v: 2 }, "v");
  bad("at least one timeframe", { ...good, tfs: [] }, "tfs");
  // v2.10 (D3, ADR-0028): up to 4 timeframes (was 3) so a whole multi-timeframe ladder can be one rule set.
  ok("MAX_TFS is 4", MAX_TFS === 4);
  ok("4 timeframes pass (ladder A: 15m entry, 1h, 4h, 1d)", validateRuleSet({ ...good, tfs: ["15m", "1h", "4h", "1d"] }).ok);
  ok("4 timeframes pass (ladder B: 1h entry, 4h, 1d, 1w)", validateRuleSet({ ...good, tfs: ["1h", "4h", "1d", "1w"] }).ok);
  bad("at most 4 timeframes", { ...good, tfs: ["15m", "1h", "4h", "1d", "1w"] }, "tfs");
  bad("timeframes ascend, base first", { ...good, tfs: ["4h", "1h"] }, "ascend");
  bad("unknown timeframe", { ...good, tfs: ["1h", "3h"] }, "3h");
  bad("unknown kind", rs(all(c("moon", {}))), "moon");
  bad("tf index beyond tfs", rs(all(c("ma", { type: "ema", len: 20, side: "above" }, { tf: 2 }))), "tf");
  bad("rsi lo must be below hi", rs(all(c("rsi", { lo: 70, hi: 30 }))), "rsi");
  bad("ma length from the list", rs(all(c("ma", { type: "ema", len: 33, side: "above" }))), "len");
  bad("within is a whole number", rs(all(c("macd", { side: "above" }, { within: 2.5 }))), "within");
  bad("within at most MAX_WITHIN", rs(all(c("macd", { side: "above" }, { within: MAX_WITHIN + 1 }))), "within");
  bad("empty group", rs(all()), "empty");
  bad("nesting deeper than MAX_DEPTH", rs(all(any(all(any(c("macd", { side: "above" })))))), "depth");
  bad("more than MAX_CONDITIONS conditions", rs(all(...Array.from({ length: MAX_CONDITIONS + 1 }, () => c("macd", { side: "above" })))), "conditions");
  bad("vote id must be a voting indicator", rs(all(c("vote", { id: "atr", state: "BULLISH" }))), "vote");
  bad("signal needs min or max", rs(all(c("signal", {}))), "signal");
  bad("unknown param rejected", rs(all(c("macd", { side: "above", extra: 1 }))), "extra");
  ok("every catalogue kind has a validator and an example in the tests", CONDITION_KINDS.length === 17, CONDITION_KINDS.length); // v2.10: + swingLevel
  ok("limits: depth 3, 24 conditions, within 50", MAX_DEPTH === 3 && MAX_CONDITIONS === 24 && MAX_WITHIN === 50);
}

console.log("\n# fingerprint");
{
  const a = rs(all(c("rsi", { lo: 30, hi: 50 }), c("ma", { type: "ema", len: 50, side: "above" })), ["1h"], "first name");
  const b = { root: { items: [{ params: { hi: 50, lo: 30 }, kind: "rsi", tf: 0, not: false, within: 1 }, { kind: "ma", params: { side: "above", len: 50, type: "ema" } }], op: "all" }, tfs: ["1h"], name: "other name", v: 1 };
  ok("ruleId is 16 hex", /^[0-9a-f]{16}$/.test(ruleId(a)));
  ok("key order, defaults and name do not change the id", ruleId(a) === ruleId(b), ruleId(a) + " vs " + ruleId(b));
  ok("a parameter change changes the id", ruleId(a) !== ruleId(rs(all(c("rsi", { lo: 30, hi: 55 }), c("ma", { type: "ema", len: 50, side: "above" })))));
  ok("a timeframe change changes the id", ruleId(a) !== ruleId({ ...a, tfs: ["4h"] }));
  ok("the engine id is part of the rule id", ruleId(a, "0000000000000000") !== ruleId(a));
  ok("canonical form drops name and defaults", !("name" in canonicalRuleSet(a)) && !JSON.stringify(canonicalRuleSet(b)).includes("within"));
  ok("item order matters (all/any keep the user's order for display)", ruleId(a) !== ruleId(rs(all(c("ma", { type: "ema", len: 50, side: "above" }), c("rsi", { lo: 30, hi: 50 })))));
}

console.log("\n# series cross-checks against the engine's own last-bar functions");
{
  const k = walk(400, 11);
  const adx = adxSeries(k), rsi = rsiSeries(k), er = erSeries(k);
  for (const i of [60, 150, 399]) {
    const p = k.slice(0, i + 1);
    ok(`ADX series = indADX at bar ${i}`, near(adx[i], indADX(p).value), adx[i] + " vs " + indADX(p).value);
    ok(`RSI series = indRSI at bar ${i}`, near(rsi[i], indRSI(p).value), rsi[i] + " vs " + indRSI(p).value);
    ok(`ER series = efficiencyRatio at bar ${i}`, near(er[i], efficiencyRatio(p)), er[i] + " vs " + efficiencyRatio(p));
  }
}

console.log("\n# condition kinds");
{
  const up = line(300, 100, 0.5), down = line(300, 300, -0.5), fl = flat(300);
  const S = (k) => [{ k }];
  ok("ma: close above EMA 20 in an uptrend", last(rs(c("ma", { type: "ema", len: 20, side: "above" })), S(up)) === true);
  ok("ma: close below SMA 50 in a downtrend", last(rs(c("ma", { type: "sma", len: 50, side: "below" })), S(down)) === true);
  ok("ma: EMA 200 on 150 bars is unavailable", last(rs(c("ma", { type: "ema", len: 200, side: "above" })), S(up.slice(0, 150))) === null);
  ok("maStack up in an uptrend, not down", last(rs(c("maStack", { dir: "up" })), S(up)) === true && last(rs(c("maStack", { dir: "down" })), S(up)) === false);
  ok("supertrend up in an uptrend", last(rs(c("supertrend", { dir: "up" })), S(up)) === true);
  ok("supertrend down in a downtrend", last(rs(c("supertrend", { dir: "down" })), S(down)) === true);
  const rev = [...up.slice(0, 200), ...line(60, up[199].close, -2, up[199].time + H)];
  const st = supertrendSeries(rev);
  const flip = st.flips.find((f) => f.dir === -1 && f.idx >= 200);
  const p = prepare(rs(c("supertrend", { dir: "down", event: "flip" }, { within: 5 })), S(rev));
  ok("supertrend flip event: true within 5 bars of the flip", flip && matchAt(p, flip.idx) === true && matchAt(p, flip.idx + 4) === true && matchAt(p, flip.idx + 5) === false, flip && flip.idx);
  ok("supertrend flip event false just before the flip", flip && matchAt(p, flip.idx - 1) === false);
  ok("rsi 70..100 in a straight uptrend", last(rs(c("rsi", { lo: 70, hi: 100 })), S(up)) === true);
  ok("rsi 0..30 in a straight downtrend", last(rs(c("rsi", { lo: 0, hi: 30 })), S(down)) === true);
  ok("macd above 0 in an uptrend (histogram ≥ 0 after warm-up)", last(rs(c("macd", { side: "above" })), S(walkUpAccel())) === true);
  ok("efficiency ≥ 0.9 on a straight line", last(rs(c("efficiency", { op: "gte", x: 0.9 })), S(up)) === true);
  ok("efficiency ≤ 0.1 on a flat zigzag", last(rs(c("efficiency", { op: "lte", x: 0.1 })), S(fl)) === true);
  ok("adx ≥ 25 in a straight trend", last(rs(c("adx", { op: "gte", x: 25 })), S(up)) === true);
  ok("squeeze on a flat zigzag (Bollinger inside Keltner)", last(rs(c("squeeze", {})), S(fl)) === true);
  ok("no squeeze in a straight trend", last(rs(c("squeeze", {})), S(up)) === false);
  const vol = up.map((b, i) => (i === up.length - 1 ? { ...b, volume: 3000 } : b));
  ok("relVolume ≥ 2 on a 3× volume bar", last(rs(c("relVolume", { x: 2 })), S(vol)) === true && last(rs(c("relVolume", { x: 2 })), S(up)) === false);
  const ch = (up[299].close / up[294].close - 1) * 100;
  ok("change over 5 bars ≥ its value, not above it", last(rs(c("change", { bars: 5, op: "gte", x: ch - 1e-6 })), S(up)) === true && last(rs(c("change", { bars: 5, op: "gte", x: ch + 0.01 })), S(up)) === false);

  // Studies: the condition answers exactly what the drawn study shows on each bar.
  const k = walk(1500, 3, 0.03);
  const dv = darvasBoxes(k);
  const pd = prepare(rs(c("darvas", { state: "active" })), S(k));
  const pdu = prepare(rs(c("darvas", { state: "breakUp" })), S(k));
  let dOk = dv.boxes.length > 0, upOk = dv.boxes.some((b) => b.end === "up");
  for (let i = 0; i < k.length; i++) {
    const warm = i < darvasLookback(H); // no new lookback-bar high can exist yet: unavailable, not "no box"
    const active = warm ? null : dv.boxes.some((b) => b.confirmedAt <= i && (b.endedAt === null || b.endedAt > i));
    if (matchAt(pd, i) !== active) { dOk = false; break; }
    const brk = warm ? null : dv.boxes.some((b) => b.end === "up" && b.endedAt === i);
    if (matchAt(pdu, i) !== brk) { upOk = false; break; }
  }
  ok("darvas active matches the drawn boxes on every bar", dOk, dv.boxes.length);
  ok("darvas breakUp fires on the breakout bar only", upOk);
  const fg = fibGrids(k).grids;
  const pf = prepare(rs(c("fib", { lo: 0.5, hi: 0.618 })), S(k));
  let fOk = fg.length > 1, fHits = 0;
  for (let i = 0; i < k.length; i++) {
    const g = fg.filter((x) => x.from <= i && i <= x.to).pop();
    const want = g ? (() => { const a = fibPrice(g.a.price, g.b.price, 0.5), b = fibPrice(g.a.price, g.b.price, 0.618); return k[i].close >= Math.min(a, b) && k[i].close <= Math.max(a, b); })() : null;
    if (matchAt(pf, i) !== want) { fOk = false; break; }
    if (want) fHits++;
  }
  ok("fib zone matches the current grid on every bar", fOk && fHits > 0, fHits);
  const ec = elliottCounts(k, "small");
  const pe = prepare(rs(c("elliott", { dir: "up", size: "small" })), S(k));
  let eOk = true;
  for (let i = 0; i < k.length; i++) if (matchAt(pe, i) !== ec.some((x) => x.dir === "up" && x.detectedAt === i)) { eOk = false; break; }
  ok("elliott up fires on the detection bar only", eOk && ec.some((x) => x.dir === "up"), ec.length);
}

function walkUpAccel() { return Array.from({ length: 200 }, (_, i) => { const cl = 100 + i * i * 0.01; return { time: T0 + i * H, open: cl - 0.1, high: cl + 0.2, low: cl - 0.3, close: cl, volume: 1000 }; }); }

console.log("\n# engine-backed conditions (never computed here: supplied by the caller)");
{
  const k = line(120, 100, 0.5);
  const votes = VOTING_SLOT_IDS.map((id) => ({ name: id ?? "info", state: id === "rsi" ? "BEARISH" : "BULLISH", valid: id !== "obv", informational: id === null }));
  const view = (master, strength, score, extra = {}) => () => ({ master, strength, score, suppressed: false, indicators: votes, ...extra });
  const S = (engine) => [{ k, engine }];
  ok("signalLevel: strong buy 2, buy 1, neutral 0, sell −1, strong sell −2, suppressed null",
    signalLevel({ master: "BULLISH", strength: "STRONG", suppressed: false }) === 2 && signalLevel({ master: "BULLISH", strength: "WEAK", suppressed: false }) === 1 &&
    signalLevel({ master: "NEUTRAL", strength: "WEAK", suppressed: false }) === 0 && signalLevel({ master: "BEARISH", strength: "MODERATE", suppressed: false }) === -1 &&
    signalLevel({ master: "BEARISH", strength: "STRONG", suppressed: false }) === -2 && signalLevel({ master: "BULLISH", strength: "STRONG", suppressed: true }) === null);
  ok("signal ≥ buy with a BUY", last(rs(c("signal", { min: 1 })), S(view("BULLISH", "MODERATE", 40))) === true);
  ok("signal ≥ strong buy with a BUY is false", last(rs(c("signal", { min: 2 })), S(view("BULLISH", "MODERATE", 40))) === false);
  ok("signal ≤ sell with a SELL", last(rs(c("signal", { max: -1 })), S(view("BEARISH", "WEAK", -30))) === true);
  ok("score ≥ 30 with 40", last(rs(c("score", { op: "gte", x: 30 })), S(view("BULLISH", "MODERATE", 40))) === true);
  ok("vote rsi BEARISH", last(rs(c("vote", { id: "rsi", state: "BEARISH" })), S(view("BULLISH", "MODERATE", 40))) === true);
  ok("vote of an invalid indicator is unavailable", last(rs(c("vote", { id: "obv", state: "BULLISH" })), S(view("BULLISH", "MODERATE", 40))) === null);
  ok("no engine supplied → unavailable", last(rs(c("score", { op: "gte", x: 0 })), [{ k }]) === null);
  ok("suppressed engine result → unavailable", last(rs(c("signal", { min: 0 })), S(view("NEUTRAL", "WEAK", 0, { suppressed: true }))) === null);
  const r = evaluateLast(prepare(rs(c("score", { op: "gte", x: 0 })), [{ k }]));
  ok("unavailable reports why (noEngine)", r.conditions[0].why === "noEngine", JSON.stringify(r.conditions[0]));
}

console.log("\n# matchAt = evaluateAt, engine read only when needed");
{
  const k = walk(400, 13, 0.03);
  let calls = 0;
  const engine = (i) => { calls++; return { master: i % 3 ? "BULLISH" : "BEARISH", strength: "MODERATE", score: (i % 50) - 25, suppressed: false, indicators: [] }; };
  const rule = rs(any(all(c("score", { op: "gte", x: 0 }), c("rsi", { lo: 40, hi: 60 })), all(c("macd", { side: "above" }), c("signal", { min: 1 }), { ...c("adx", { op: "gte", x: 20 }), not: true })));
  const p = prepare(rule, [{ k, engine }]);
  let same = true;
  for (let i = 0; i < k.length; i++) if (matchAt(p, i) !== evaluateAt(p, i).value) { same = false; break; }
  const full = calls; calls = 0;
  for (let i = 0; i < k.length; i++) matchAt(p, i);
  ok("matchAt gives evaluateAt's answer on every bar of a mixed rule", same);
  ok("matchAt reads the engine on fewer bars (cheap conditions decide first)", calls < full / 2, `${calls} vs ${full}`);
}

console.log("\n# three-valued logic");
{
  const k = line(120, 100, 0.5);
  const T = c("ma", { type: "ema", len: 20, side: "above" });
  const F = c("ma", { type: "ema", len: 20, side: "below" });
  const U = c("ma", { type: "ema", len: 200, side: "above" }); // 120 bars: unavailable
  const v = (root) => last(rs(root), [{ k }]);
  ok("all(T,T)=T, all(T,F)=F, all(T,U)=U, all(F,U)=F", v(all(T, T)) === true && v(all(T, F)) === false && v(all(T, U)) === null && v(all(F, U)) === false);
  ok("any(F,F)=F, any(F,T)=T, any(F,U)=U, any(T,U)=T", v(any(F, F)) === false && v(any(F, T)) === true && v(any(F, U)) === null && v(any(T, U)) === true);
  ok("not flips T/F and keeps U", v({ ...T, not: true }) === false && v({ ...F, not: true }) === true && v({ ...U, not: true }) === null);
  const p = prepare(rs({ ...c("change", { bars: 1, op: "gte", x: 0.4 }), within: 3 }), [{ k: [...line(50, 100, 0.01), ...line(10, 100.5, 1, T0 + 50 * H)] }]);
  // closes: 100.00..100.49 (bars 0–49), then 100.5, 101.5, 102.5 … → the first ≥ 0.4 % one-bar change is bar 51
  ok("within: true if the condition held on any of the last N bars", matchAt(p, 50) === false && matchAt(p, 51) === true && matchAt(p, 53) === true && matchAt(p, 40) === false);
  const r = evaluateAt(p, 5);
  ok("evaluateAt reports each condition with its path and measured value", r.conditions.length === 1 && r.conditions[0].path === "0" && typeof r.conditions[0].val === "number", JSON.stringify(r.conditions[0]));
}

console.log("\n# higher timeframes without look-ahead");
{
  const h1 = walk(2000, 5, 0.025);
  const h4 = resample(h1, H, 4 * H);
  const rule = rs(all(c("supertrend", { dir: "up" }, { tf: 1 }), c("ma", { type: "ema", len: 50, side: "above" }, { tf: 1 }), c("rsi", { lo: 40, hi: 70 })), ["1h", "4h"]);
  const full = prepare(rule, [{ k: h1 }, { k: h4 }]);
  let prefixOk = true, checked = 0, trues = 0;
  for (let i = 400; i < h1.length; i += 7) {
    const close = h1[i].time + H;
    const cut = prepare(rule, [{ k: h1.slice(0, i + 1) }, { k: h4.filter((b) => b.time + 4 * H <= close) }]);
    const a = matchAt(full, i), b = evaluateLast(cut).value;
    if (a !== b) { prefixOk = false; console.log("    differs at", i, a, b); break; }
    checked++; if (a) trues++;
  }
  ok("full-history answer = answer with only bars closed by then (every 7th bar)", prefixOk && checked > 200 && trues > 0, `${checked} bars, ${trues} true`);
  // A sensitive higher-timeframe condition (sign of the last 4h bar) on every bar: any look-ahead shows at once.
  const fast = rs(c("change", { bars: 1, op: "gte", x: 0 }, { tf: 1 }), ["1h", "4h"]);
  const ff = prepare(fast, [{ k: h1 }, { k: h4 }]);
  let fastOk = true, flips = 0, prevV = null;
  for (let i = 1500; i < h1.length; i++) {
    const close = h1[i].time + H;
    const v = evaluateLast(prepare(fast, [{ k: h1.slice(0, i + 1) }, { k: h4.filter((b) => b.time + 4 * H <= close) }])).value;
    if (matchAt(ff, i) !== v) { fastOk = false; console.log("    differs at", i); break; }
    if (prevV !== null && v !== prevV) flips++;
    prevV = v;
  }
  ok("4h bar-sign condition equals the closed-bars-only answer on every 1h bar", fastOk && flips > 10, flips);
  const stale = prepare(rs(c("rsi", { lo: 0, hi: 100 }, { tf: 1 }), ["1h", "4h"]), [{ k: h1 }, { k: h4.slice(0, 100) }]);
  const sr = evaluateLast(stale);
  ok("a higher timeframe that stopped updating is unavailable (stale)", sr.value === null && sr.conditions[0].why === "stale", JSON.stringify(sr.conditions[0]));
  const miss = evaluateLast(prepare(rs(c("rsi", { lo: 0, hi: 100 }, { tf: 1 }), ["1h", "4h"]), [{ k: h1 }]));
  ok("a missing timeframe series is unavailable (noData)", miss.value === null && miss.conditions[0].why === "noData");
}

console.log("\n# whole catalogue is prefix-stable on one series");
{
  const k = walk(900, 21, 0.03);
  const kinds = [
    c("ma", { type: "sma", len: 50, side: "above" }), c("maStack", { dir: "up" }), c("supertrend", { dir: "up", event: "flip" }),
    c("darvas", { state: "active" }), c("darvas", { state: "breakDown" }), c("fib", { lo: 0.382, hi: 0.618 }), c("elliott", { dir: "down", size: "small" }),
    c("efficiency", { op: "gte", x: 0.3 }), c("adx", { op: "gte", x: 20 }), c("rsi", { lo: 30, hi: 60 }), c("macd", { side: "below" }),
    c("squeeze", {}), c("relVolume", { x: 1.2 }), c("change", { bars: 10, op: "lte", x: -1 }),
    c("swingLevel", { dir: "up" }), c("swingLevel", { dir: "down", size: "small" }),
  ];
  let bad = "";
  for (const cond of kinds) {
    const full = prepare(rs(cond), [{ k }]);
    for (let i = 100; i < k.length && !bad; i += 13) if (matchAt(full, i) !== evaluateLast(prepare(rs(cond), [{ k: k.slice(0, i + 1) }])).value) bad = `${cond.kind} at ${i}`;
  }
  ok("each kind answers the same at bar i with or without later bars", bad === "", bad);
}

console.log("\n# presets");
{
  ok("five presets", PRESETS.length === 5 && same(PRESETS.map((p) => p.id), ["bullTrend", "bearTrend", "sideways", "squeezeBreakout", "trendPullback"]));
  ok("every preset validates on 1h", PRESETS.every((p) => validateRuleSet(presetRuleSet(p.id, ["1h"])).ok));
  ok("every preset has a distinct id", new Set(PRESETS.map((p) => ruleId(presetRuleSet(p.id, ["1h"])))).size === 5);
  const up = line(300, 100, 0.5), down = line(300, 300, -0.5), fl = flat(300);
  const pv = (id, k) => last(presetRuleSet(id, ["1h"]), [{ k }]);
  ok("bull trend: uptrend yes, downtrend no", pv("bullTrend", up) === true && pv("bullTrend", down) === false);
  ok("bear trend: downtrend yes, uptrend no", pv("bearTrend", down) === true && pv("bearTrend", up) === false);
  ok("sideways: flat yes, trend no", pv("sideways", fl) === true && pv("sideways", up) === false);
}

console.log("\n# swingLevel: reclaim / rejection of a confirmed swing (v2.10, D2)");
{
  // The 1h structure series and its confirmed medium swings; a level is known from the close of its confirming bar.
  const h1 = walk(600, 7, 0.03);
  const sw = confirmedSwings(h1, "medium", H).swings;
  const known = (s) => h1[s.confirmedAt].time + H;
  const pick = (kind, worse) => {
    const own = sw.filter((s) => s.kind === kind).sort((a, b) => a.confirmedAt - b.confirmedAt);
    for (let x = 1; x < own.length - 1; x++) {
      const s = own[x], prev = own[x - 1], next = own[x + 1];
      if (s.confirmedAt > 100 && next.confirmedAt - s.confirmedAt >= 6 && worse(prev.price, s.price)) return { s, prev };
    }
    return null;
  };
  const M15 = 15 * 60_000;
  /** 15m candles from t0: all at `px` except the given overrides { at: index, low, high, close }. */
  const m15 = (t0, n, px, overrides) => Array.from({ length: n }, (_, i) => {
    const o = overrides.find((x) => x.at === i);
    const b = { time: t0 + i * M15, open: px, high: px * 1.001, low: px * 0.999, close: px, volume: 1000 };
    return o ? { ...b, ...o } : b;
  });
  const valid = (r) => validateRuleSet(r).ok;
  ok("swingLevel is a condition kind", CONDITION_KINDS.includes("swingLevel"));
  ok("swingLevel params validate (dir, optional size and levels)", valid(rs(c("swingLevel", { dir: "up" }))) &&
    valid(rs(c("swingLevel", { dir: "down", size: "large", levels: 1 }), ["15m", "1h"])));
  ok("swingLevel levels must not point below its own timeframe or beyond tfs",
    !valid(rs(c("swingLevel", { dir: "up", levels: 0 }, { tf: 1 }), ["15m", "1h"])) && !valid(rs(c("swingLevel", { dir: "up", levels: 2 }), ["15m", "1h"])));

  // Long: a confirmed 1h swing low, a lower one before it (so the older level cannot trigger by accident).
  const L = pick("L", (prev, cur) => prev < cur * 0.97);
  ok("fixture: a 1h swing low with a lower one before it", L !== null);
  if (L) {
    const lv = L.s.price, t0 = known(L.s) - 4 * M15, px = lv * 1.05;
    const base = m15(t0, 12, px, [
      { at: 2, low: lv * 0.99, close: lv * 1.01, high: lv * 1.012 },  // before the level is known: no trigger
      { at: 3, low: lv * 0.99, close: lv * 1.01, high: lv * 1.012 },  // the level becomes known at this candle's close: still no trigger
      { at: 5, low: lv * 0.99, close: lv * 1.01, high: lv * 1.012 },  // known: reclaim
      { at: 8, low: lv * 0.98, close: lv * 0.985, high: lv * 1.0 },   // closes through: a break, not a trigger
    ]);
    const rule = rs(c("swingLevel", { dir: "up", levels: 1 }), ["15m", "1h"]);
    const p = prepare(rule, [{ k: base }, { k: h1 }]);
    const at = (i) => evaluateAt(p, i).conditions[0];
    ok("reclaim of a known swing low → true, with the level as the value", at(5).value === true && near(at(5).val, lv), JSON.stringify(at(5)));
    ok("the same candle before the level was confirmed → not a reclaim of it", at(2).value !== true || !near(at(2).val, lv), JSON.stringify(at(2)));
    ok("the candle during which the level is confirmed → not a reclaim of it (known only from that close)", at(3).value !== true || !near(at(3).val, lv), JSON.stringify(at(3)));
    ok("a close below the level is a break, not a trigger", at(8).value === false, JSON.stringify(at(8)));
    ok("an ordinary candle above the level → false", at(10).value === false);
    // within 4 = one 1h structure candle of 15m entries
    const w = prepare(rs(c("swingLevel", { dir: "up", levels: 1 }, { within: 4 }), ["15m", "1h"]), [{ k: base }, { k: h1 }]);
    ok("within 4: true on the 3 candles after the reclaim, false 4 candles later", matchAt(w, 6) && matchAt(w, 8) && matchAt(w, 9) === false && matchAt(w, 11) === false);
    // no look-ahead: the answer on base bar i is the same with the structure series cut at that bar's close
    let la = "";
    for (let i = 0; i < base.length && !la; i++) {
      const close = base[i].time + M15;
      const cut = h1.filter((b) => b.time + H <= close);
      if (evaluateAt(p, i).value !== evaluateAt(prepare(rule, [{ k: base.slice(0, i + 1) }, { k: cut }]), i).value) la = String(i);
    }
    ok("no look-ahead: the same answer with the 1h series cut at each 15m close", la === "", la);
    // stale structure data → unavailable, not an old level
    const gap = prepare(rule, [{ k: base }, { k: h1.filter((b) => b.time + H <= t0 - 3 * H) }]);
    ok("structure series that stopped hours earlier → unavailable (stale)", evaluateAt(gap, 5).value === null);
  }

  // Short: rejection of a confirmed swing high on the same timeframe (levels defaults to the condition's own tf).
  const S = pick("H", (prev, cur) => prev > cur * 1.03);
  ok("fixture: a 1h swing high with a higher one before it", S !== null);
  if (S) {
    const lv = S.s.price, j = S.s.confirmedAt + 2;
    const k = h1.slice(0, j + 1).map((b, i) => (i === j ? { ...b, open: lv * 0.99, high: lv * 1.01, low: lv * 0.985, close: lv * 0.99 } : b));
    const v = evaluateLast(prepare(rs(c("swingLevel", { dir: "down" })), [{ k }]));
    ok("rejection of a known swing high (same timeframe) → true", v.value === true && near(v.conditions[0].val, lv), JSON.stringify(v.conditions[0]));
  }
  ok("too few bars for any swing → unavailable", last(rs(c("swingLevel", { dir: "up" })), [{ k: line(10, 100, 1) }]) === null);
}

console.log("\n# WP39 review I-1: parameter keys named after built-in object properties are unknown");
for (const key of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
  // JSON.parse makes each one an OWN key (as in an imported file); `key in spec` used to find it on the prototype.
  const params = JSON.parse(`{"lo": 30, "hi": 70, ${JSON.stringify(key)}: 5}`);
  const r = validateRuleSet({ v: 1, tfs: ["1h"], root: { op: "all", items: [{ kind: "rsi", params }] } });
  ok(`params key "${key}" → rejected as unknown`, !r.ok && r.errors.some((e) => e.includes(`unknown param ${key}`)), JSON.stringify(r.errors));
}
ok("ordinary rsi params still pass", validateRuleSet({ v: 1, tfs: ["1h"], root: { op: "all", items: [{ kind: "rsi", params: { lo: 30, hi: 70 } }] } }).ok);

console.log("\n# engine untouched");
ok("engine config id is still 5c30b5c39f5ba3f2", engineConfigId() === "5c30b5c39f5ba3f2", engineConfigId());

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
