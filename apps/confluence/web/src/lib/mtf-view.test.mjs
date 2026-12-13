// v2.10 (WP41): multi-timeframe workspace — pure logic (display only, never a vote).
// Run: node scripts/run-engine-tests.mjs mtf-view.test.mjs
import { confirmedSwings } from "./swings.ts";
import { tfMs } from "./conditions-tf.ts";
import { prepare, matchAt, signalLevel, validateRuleSet } from "./conditions.ts";
import { scoreSeries } from "./scan-pipeline.ts";
import { runScanJob, packKlines } from "./scan-jobs.ts";
import { costsForPair } from "./ledger-metrics.ts";
import { ENGINE_BARS } from "./engine-window.ts";
import { regimeOf } from "./rule-scan.ts";
import {
  ROLES, LADDERS, MTF_SHOWN_BARS, ENTRY_WINDOW, MIN_SCORE_BARS,
  ladderRuleTfs, newTfOnSwitch, containingIndex, projectSwings, entryTriggers, lastBreak, nearestLevels, withNearest,
  alignment, costNote, paneVerdict,
  tfShort, formingFromFor, ladderRuleSet, labHandover, signalBand,
  scanRowCurrent, paneSource, viewOnPair, pickMtfRow,
} from "./mtf-view.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const H = 3_600_000, M15 = 900_000;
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
/** Candles from closes: open = previous close, 1% wicks. */
function fromCloses(cs, t0 = T0, iv = H) {
  return cs.map((c, i) => { const o = i ? cs[i - 1] : c; return { time: t0 + i * iv, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c, volume: 1000 }; });
}

console.log("\n# constants and ladders");
ok("ROLES order", same(ROLES, ["bias", "signal", "structure", "entry"]));
ok("ladder A is 1d 4h 1h 15m, ladder B is 1w 1d 4h 1h", same(LADDERS.A, ["1d", "4h", "1h", "15m"]) && same(LADDERS.B, ["1w", "1d", "4h", "1h"]));
ok("MTF_SHOWN_BARS 300, ENTRY_WINDOW 4, MIN_SCORE_BARS 80", MTF_SHOWN_BARS === 300 && ENTRY_WINDOW === 4 && MIN_SCORE_BARS === 80);
ok("ladderRuleTfs puts the entry first, ascending", same(ladderRuleTfs("A"), ["15m", "1h", "4h", "1d"]) && same(ladderRuleTfs("B"), ["1h", "4h", "1d", "1w"]));
ok("ladderRuleTfs matches tfMs ascending", ["A", "B"].every((l) => { const t = ladderRuleTfs(l).map(tfMs); return t.every((x, i) => x !== null && (i === 0 || x > t[i - 1])); }));
ok("newTfOnSwitch loads only the one new timeframe", same(newTfOnSwitch("A", "B"), ["1w"]) && same(newTfOnSwitch("B", "A"), ["15m"]) && same(newTfOnSwitch("A", "A"), []));

console.log("\n# containingIndex");
{
  const h4 = 4 * H;
  const htf = Array.from({ length: 6 }, (_, i) => ({ time: T0 + i * h4 })); // 00:00 04:00 08:00 12:00 …
  const at = (hh, mm) => T0 + hh * H + mm * 60_000;
  const a = containingIndex(htf, h4, at(10, 15));
  ok("15m candle closing 10:15 -> the 08:00 4h candle, forming", a.index === 2 && a.forming === true, JSON.stringify(a));
  const b = containingIndex(htf, h4, at(11, 45));
  ok("15m candle closing 11:45 -> the 08:00 4h candle, forming", b.index === 2 && b.forming === true, JSON.stringify(b));
  const c = containingIndex(htf, h4, at(12, 0));
  ok("15m candle closing 12:00 -> the 08:00 4h candle, not forming", c.index === 2 && c.forming === false, JSON.stringify(c));
  const d = containingIndex(htf, h4, T0 + 2 * h4 + 1);
  ok("a close 1 ms into a candle belongs to that candle (time <= close - 1)", d.index === 2 && d.forming === true, JSON.stringify(d));
  const e = containingIndex(htf, h4, T0 + 2 * h4);
  ok("a close exactly at a candle's open belongs to the previous candle", e.index === 1 && e.forming === false, JSON.stringify(e));
  ok("before the first candle -> none", same(containingIndex(htf, h4, T0), { index: -1, forming: false }));
  ok("after the last candle's end -> none", same(containingIndex(htf, h4, T0 + 6 * h4 + 1), { index: -1, forming: false }));
  ok("empty series -> none", same(containingIndex([], h4, T0), { index: -1, forming: false }));
}

console.log("\n# projectSwings");
{
  const k = walk(400, 11, 0.03);
  const sw = confirmedSwings(k, "medium", H).swings;
  const pl = projectSwings(sw, k, H);
  ok("fixture has swings", sw.length >= 4, String(sw.length));
  ok("one level per swing, same kind and price", pl.length === sw.length && pl.every((p, i) => p.kind === sw[i].kind && p.price === sw[i].price));
  ok("fromTime = confirming candle's open + one bar (never the extreme's time)", pl.every((p, i) => p.fromTime === k[sw[i].confirmedAt].time + H && p.fromTime > sw[i].time));
  ok("empty swings -> empty", same(projectSwings([], k, H), []));
}

console.log("\n# entryTriggers");
{
  const entry = walk(1400, 1, 0.03, T0, M15);
  const structure = walk(350, 9, 0.03, T0, H);
  const flipRule = { v: 1, tfs: ["15m", "1h"], root: { op: "all", items: [{ kind: "supertrend", params: { dir: "up", event: "flip" } }] } };
  for (const dir of ["up", "down"]) {
    const t = entryTriggers(entry, "15m", structure, "1h", dir);
    const fr = { ...flipRule, root: { op: "all", items: [{ kind: "supertrend", params: { dir, event: "flip" } }] } };
    const lr = { ...flipRule, root: { op: "all", items: [{ kind: "swingLevel", params: { dir, levels: 1 } }] } };
    const S = [{ k: entry }, { k: structure }];
    const pf = prepare(fr, S), pl = prepare(lr, S);
    const wantF = [], wantL = [];
    for (let i = 0; i < entry.length; i++) { if (matchAt(pf, i) === true) wantF.push(i); if (matchAt(pl, i) === true) wantL.push(i); }
    ok(`${dir}: flip indices equal matchAt of the supertrend rule bar by bar`, same(t.flip, wantF) && wantF.length > 0, `${t.flip.length}/${wantF.length}`);
    ok(`${dir}: level indices equal matchAt of the swingLevel rule bar by bar`, same(t.level, wantL) && wantL.length > 0, `${t.level.length}/${wantL.length}`);
    ok(`${dir}: indices ascending and in range`, [t.flip, t.level].every((a) => a.every((x, i) => x >= 0 && x < entry.length && (i === 0 || x > a[i - 1]))));
  }
  const tu = entryTriggers(entry, "15m", structure, "1h", "up"), td = entryTriggers(entry, "15m", structure, "1h", "down");
  ok("up and down flips never share a bar", tu.flip.every((x) => !td.flip.includes(x)));
  const none = entryTriggers(entry.slice(0, 5), "15m", structure, "1h", "up");
  ok("a tiny entry series gives no triggers and no crash", same(none, { flip: [], level: [] }));
}

console.log("\n# lastBreak");
{
  // Up, down, up: swings are confirmed in the zig-zag; the last move closes beyond the newest confirmed high.
  const zig = [];
  const leg = (from, to, n) => { for (let i = 1; i <= n; i++) zig.push(from + ((to - from) * i) / n); };
  zig.push(100); leg(100, 120, 12); leg(120, 108, 8); leg(108, 130, 14);
  const k = fromCloses(zig);
  const sw = confirmedSwings(k, "small", H).swings;
  const b = lastBreak(k, sw);
  ok("close above the newest confirmed swing high -> up", b.dir === "up" && b.index !== null && b.index <= k.length - 1, JSON.stringify(b));
  const dz = [];
  dz.push(130); for (let i = 1; i <= 12; i++) dz.push(130 - (20 * i) / 12); for (let i = 1; i <= 8; i++) dz.push(110 + (12 * i) / 8); for (let i = 1; i <= 14; i++) dz.push(122 - (22 * i) / 14);
  const k2 = fromCloses(dz);
  const b2 = lastBreak(k2, confirmedSwings(k2, "small", H).swings);
  ok("close below the newest confirmed swing low -> down", b2.dir === "down", JSON.stringify(b2));
  ok("no swings -> no break", same(lastBreak(k, []), { dir: null, index: null }));
  // The breaking bar itself must not have confirmed the swing: use the swing list directly.
  const k3 = fromCloses([100, 101, 102, 103, 104, 105]);
  const fake = [{ kind: "H", idx: 2, time: k3[2].time, price: 102.5, confirmedAt: 4 }];
  ok("a swing is only used for bars after the one that confirmed it", same(lastBreak(k3, fake), { dir: "up", index: 5 }), JSON.stringify(lastBreak(k3, fake)));
  const fake2 = [{ kind: "H", idx: 2, time: k3[2].time, price: 102.5, confirmedAt: 5 }];
  ok("a swing confirmed on the newest bar is not yet usable", same(lastBreak(k3, fake2), { dir: null, index: null }), JSON.stringify(lastBreak(k3, fake2)));
}

console.log("\n# nearestLevels");
{
  const lv = [
    { kind: "L", price: 90, fromTime: 100 }, { kind: "L", price: 95, fromTime: 200 }, { kind: "H", price: 110, fromTime: 150 },
    { kind: "H", price: 105, fromTime: 300 }, { kind: "H", price: 100, fromTime: 120 },
  ];
  ok("nearest support below and resistance above among levels known at that time", same(nearestLevels(lv, 98, 250), { support: 95, resistance: 100 }));
  ok("a level not yet known is ignored", same(nearestLevels(lv, 98, 130), { support: 90, resistance: 100 }), JSON.stringify(nearestLevels(lv, 98, 130)));
  ok("none known -> nulls", same(nearestLevels(lv, 98, 50), { support: null, resistance: null }));
  ok("a close above everything has no resistance", same(nearestLevels(lv, 200, 400), { support: 110, resistance: null }), JSON.stringify(nearestLevels(lv, 200, 400)));
}

console.log("\n# withNearest (I2: the structure pane draws its levels and the nearest support / resistance)");
{
  const lv = [
    { kind: "L", price: 90, fromTime: 100 }, { kind: "H", price: 110, fromTime: 200 }, { kind: "L", price: 95, fromTime: 250 },
    { kind: "H", price: 105, fromTime: 300 }, { kind: "H", price: 100, fromTime: 120 }, { kind: "L", price: 95, fromTime: 260 },
  ];
  const near = nearestLevels(lv, 98, 280);
  const out = withNearest(lv, near, 280);
  ok("every level is kept, same order, same prices and fromTimes", out.length === lv.length && out.every((x, i) => x.kind === lv[i].kind && x.price === lv[i].price && x.fromTime === lv[i].fromTime));
  ok("the support level is flagged once (the newest level at that price known by then)", out.filter((x) => x.nearest === "support").length === 1 && out[5].nearest === "support", JSON.stringify(out));
  ok("the resistance level is flagged once", out.filter((x) => x.nearest === "resistance").length === 1 && out[4].nearest === "resistance", JSON.stringify(out));
  ok("a level not yet known at that time is never flagged", out[3].nearest === undefined);
  ok("no nearest -> nothing flagged", withNearest(lv, { support: null, resistance: null }, 280).every((x) => x.nearest === undefined));
  ok("the input is not mutated", lv.every((x) => !("nearest" in x)));
}

console.log("\n# alignment");
{
  const P = (level, regime = null, extra = {}) => ({ level, regime, stale: false, short: false, cold: false, ...extra });
  const NONE = { flip: [], level: [] };
  const ent = (up = NONE, down = NONE, n = 300, state = P(0)) => ({ state, up, down, n });
  const build = (o = {}) => alignment({
    bias: o.bias ?? P(1), signal: o.signal ?? P(1), structure: o.structure ?? { state: P(0), brk: "up" }, entry: o.entry ?? ent({ flip: [299], level: [] }),
  });
  const marks = (a) => a.steps.map((s) => s.mark).join(",");

  const full = build();
  ok("all four agree long -> overall long", full.dir === "up" && full.overall === "long" && marks(full) === "yes,yes,yes,yes", marks(full));
  ok("steps come in role order, each with an i18n key", same(full.steps.map((s) => s.role), ["bias", "signal", "structure", "entry"]) && full.steps.every((s) => /^mtf\.r\./.test(s.reason)));
  const short = build({ bias: P(-1), signal: P(-2), structure: { state: P(0), brk: "down" }, entry: ent(NONE, { flip: [], level: [297] }) });
  ok("all four agree short -> overall short", short.dir === "down" && short.overall === "short" && marks(short) === "yes,yes,yes,yes", marks(short));

  console.log("  -- signal pane");
  for (const lvl of [0, null]) {
    const a = build({ signal: P(lvl) });
    ok(`signal level ${lvl} -> dir null, overall none, others na`, a.dir === null && a.overall === "none" && a.steps[0].mark === "na" && a.steps[2].mark === "na" && a.steps[3].mark === "na");
    ok(`signal level ${lvl} -> signal step ${lvl === 0 ? "no (neutral)" : "na (unavailable)"}`, a.steps[1].mark === (lvl === 0 ? "no" : "na"), a.steps[1].mark);
  }
  ok("a stale signal pane is unavailable, never a direction", (() => { const a = build({ signal: P(2, null, { stale: true }) }); return a.dir === null && a.steps[1].mark === "na" && a.overall === "none"; })());
  ok("a short signal pane is unavailable", (() => { const a = build({ signal: P(null, null, { short: true }) }); return a.dir === null && a.steps[1].mark === "na"; })());

  console.log("  -- bias step");
  ok("bias agrees by level", build({ bias: P(2) }).steps[0].mark === "yes");
  ok("bias level opposite -> no", build({ bias: P(-1) }).steps[0].mark === "no");
  for (const r of ["bull", "squeeze", "range"]) ok(`bias level 0 with regime ${r} supports a long`, build({ bias: P(0, r) }).steps[0].mark === "yes");
  for (const r of ["bear", "mixed"]) ok(`bias level 0 with regime ${r} does not support a long`, build({ bias: P(0, r) }).steps[0].mark === "no");
  for (const r of ["bear", "squeeze", "range"]) ok(`bias level 0 with regime ${r} supports a short`, build({ signal: P(-1), bias: P(0, r), structure: { state: P(0), brk: "down" }, entry: ent(NONE, { flip: [299], level: [] }) }).steps[0].mark === "yes");
  for (const r of ["bull", "mixed"]) ok(`bias level 0 with regime ${r} does not support a short`, build({ signal: P(-1), bias: P(0, r) }).steps[0].mark === "no");
  ok("bias na when level and regime are both null", build({ bias: P(null, null) }).steps[0].mark === "na");
  // I1: a suppressed bias (level null) is "–" even when its regime reads; a Neutral bias whose regime cannot be read yet is "–", never ✗.
  {
    const s = build({ bias: P(null, "bull") }).steps[0];
    ok("bias suppressed (level null) with a regime -> na (no score), not a verdict", s.mark === "na" && s.reason === "mtf.r.noScore", JSON.stringify(s));
    const s2 = build({ signal: P(-1), bias: P(null, "bull") }).steps[0];
    ok("bias suppressed with regime bull under a short signal -> na, not no", s2.mark === "na", JSON.stringify(s2));
    const n0 = build({ bias: P(0, null) }).steps[0];
    ok("bias Neutral with regime unreadable -> na (mtf.r.noRegime), never no", n0.mark === "na" && n0.reason === "mtf.r.noRegime", JSON.stringify(n0));
    const n0s = build({ signal: P(-1), bias: P(0, null), structure: { state: P(0), brk: "down" }, entry: ent(NONE, { flip: [299], level: [] }) });
    ok("same for a short signal; overall stays none", n0s.steps[0].mark === "na" && n0s.steps[0].reason === "mtf.r.noRegime" && n0s.overall === "none", JSON.stringify(n0s.steps[0]));
    ok("a regime-unreadable bias keeps overall none (strip waits, no ✗)", build({ bias: P(0, null) }).overall === "none");
  }
  // I1, ladder B on a pair with ~150 weekly candles: the 1W pane scores Neutral and regimeOf (F1) returns null while
  // its EMA 200 warms up, so the bias step is "–" (end to end through the real scoring and regime code).
  {
    const wk = walk(150, 77, 0.01, T0, 7 * 24 * H);
    const reg = regimeOf(wk, "1w");
    const lvl = 0; // the review's scenario: the 1W pane is Neutral
    const a = build({ bias: P(lvl, reg) });
    ok("~150 weekly candles: regimeOf is null (EMA 200 not warm)", reg === null, String(reg));
    ok("~150 weekly candles, level " + lvl + ", regime null -> bias na", a.steps[0].mark === "na" && a.overall === "none", JSON.stringify(a.steps[0]));
  }
  ok("bias na when stale or short", build({ bias: P(1, null, { stale: true }) }).steps[0].mark === "na" && build({ bias: P(1, null, { short: true }) }).steps[0].mark === "na");
  ok("a bias that is na stops overall from being long", build({ bias: P(1, null, { stale: true }) }).overall === "none");

  console.log("  -- structure step");
  ok("structure break in the direction -> yes", build().steps[2].mark === "yes");
  ok("structure break the other way -> no", build({ structure: { state: P(0), brk: "down" } }).steps[2].mark === "no");
  ok("no structure break -> no", build({ structure: { state: P(0), brk: null } }).steps[2].mark === "no");
  ok("structure na when stale or short", build({ structure: { state: P(0, null, { stale: true }), brk: "up" } }).steps[2].mark === "na" && build({ structure: { state: P(0, null, { short: true }), brk: "up" } }).steps[2].mark === "na");

  console.log("  -- entry step");
  const n = 300;
  const entryAt = (flip, level) => build({ entry: ent({ flip, level }, NONE, n) }).steps[3];
  ok("a trigger on the newest bar counts", entryAt([n - 1], []).mark === "yes");
  ok("a trigger exactly ENTRY_WINDOW bars back counts (index = n - 4)", entryAt([n - ENTRY_WINDOW], []).mark === "yes");
  ok("a trigger one bar older does not count (index = n - 5)", entryAt([n - ENTRY_WINDOW - 1], []).mark === "no");
  ok("flip only -> mtf.r.entryFlip", entryAt([n - 1], []).reason === "mtf.r.entryFlip");
  ok("level only -> mtf.r.entryLevel", entryAt([], [n - 2]).reason === "mtf.r.entryLevel");
  ok("both -> mtf.r.entryBoth", entryAt([n - 1], [n - 3]).reason === "mtf.r.entryBoth");
  ok("only triggers for the signal's direction count", build({ entry: ent(NONE, { flip: [n - 1], level: [] }, n) }).steps[3].mark === "no");
  ok("entry na when stale or short", build({ entry: ent({ flip: [n - 1], level: [] }, NONE, n, P(0, null, { stale: true })) }).steps[3].mark === "na" && build({ entry: ent({ flip: [n - 1], level: [] }, NONE, n, P(0, null, { short: true })) }).steps[3].mark === "na");
  ok("one failing step keeps overall none", build({ entry: ent(NONE, NONE, n) }).overall === "none");
}

console.log("\n# costNote");
{
  const k = walk(300, 3, 0.02);
  const cn = costNote("binance", "crypto", "BTCUSDT", k);
  const c = costsForPair("binance", "crypto", "BTCUSDT");
  ok("roundTripBps = 2 * (fee + slippage)", cn.roundTripBps === 2 * (c.feeBps + c.slipBps), `${cn.roundTripBps}`);
  const last100 = k.slice(-100).map((b) => ((b.high - b.low) / b.close) * 1e4).sort((a, b) => a - b);
  const med = (last100[49] + last100[50]) / 2;
  ok("medianRangeBps = median of (high-low)/close*1e4 over the last 100 candles", Math.abs(cn.medianRangeBps - med) < 1e-9, `${cn.medianRangeBps} vs ${med}`);
  const shifted = costNote("binance", "crypto", "BTCUSDT", [...walk(500, 4, 0.2), ...k]);
  ok("older candles do not enter the median", Math.abs(shifted.medianRangeBps - med) < 1e-9);
  ok("under 20 candles -> null median", costNote("binance", "crypto", "BTCUSDT", k.slice(0, 19)).medianRangeBps === null && costNote("binance", "crypto", "BTCUSDT", k.slice(0, 20)).medianRangeBps !== null);
  const kr = costNote("upbit", "crypto", "BTCKRW", k), ku = costNote("upbit", "crypto", "BTCUSDT", k);
  const ck = costsForPair("upbit", "crypto", "BTCKRW");
  ok("a pair's own quote picks its fee (costsForPair)", kr.roundTripBps === 2 * (ck.feeBps + ck.slipBps) && typeof ku.roundTripBps === "number");
}

console.log("\n# paneVerdict");
{
  const k = walk(1100, 21);
  const v = paneVerdict(k, "1h", "crypto", null);
  const job = runScanJob({ key: "binance:1h:XUSDT", packed: packKlines(k), intervalMs: H, volumeAvailable: true, assetClass: "crypto", profile: null });
  ok("equals runScanJob's master/score on a 1,100-bar fixture", v.level === signalLevel(job.score.confluence) && v.score === job.score.confluence.score && v.score !== null, JSON.stringify(v));
  ok("1,100 bars are warm", v.cold === false && v.short === false);
  ok("900 bars are cold but scored", (() => { const r = paneVerdict(walk(900, 21), "1h", "crypto", null); return r.cold === true && r.short === false && r.score !== null; })());
  ok("exactly ENGINE_BARS bars are warm", paneVerdict(walk(ENGINE_BARS, 21), "1h", "crypto", null).cold === false);
  const s = paneVerdict(walk(MIN_SCORE_BARS - 1, 21), "1h", "crypto", null);
  ok("under 80 bars is short: no level, no score", s.short === true && s.level === null && s.score === null);
  const e = paneVerdict(walk(MIN_SCORE_BARS, 21), "1h", "crypto", null);
  ok("exactly 80 bars is not short", e.short === false);
  const ref = scoreSeries(walk(900, 21), { intervalMs: H, volumeAvailable: true, assetClass: "crypto", profile: null });
  ok("cold is warmBars < ENGINE_BARS", ref.warmBars < ENGINE_BARS);
}

console.log("\n# Task 3 helpers: tfShort, formingFromFor, ladderRuleSet, labHandover, signalBand");
{
  ok("tfShort upper-cases d/h/w and keeps minutes", tfShort("1d") === "1D" && tfShort("4h") === "4H" && tfShort("1w") === "1W" && tfShort("15m") === "15m");
  const h4 = 4 * H;
  const htf = Array.from({ length: 6 }, (_, i) => ({ time: T0 + i * h4 }));
  const at = (hh, mm) => T0 + hh * H + mm * 60_000;
  ok("formingFromFor: a 15m hover at 10:15 shades the 08:00 4h candle", formingFromFor(htf, h4, M15, at(10, 15)) === T0 + 2 * h4);
  ok("formingFromFor: a 15m hover closing at 12:00 shades nothing (closed at the same instant)", formingFromFor(htf, h4, M15, at(12, 0)) === null);
  ok("formingFromFor: never shades a pane that is not higher than the hovered one", formingFromFor(htf, h4, h4, at(10, 15)) === null && formingFromFor(htf, h4, 8 * H, at(10, 15)) === null);
  ok("formingFromFor: null hover -> null; beyond the series -> null", formingFromFor(htf, h4, M15, null) === null && formingFromFor(htf, h4, M15, T0 + 7 * h4 + M15) === null);

  for (const id of ["A", "B"]) for (const dir of ["up", "down"]) {
    const rs = ladderRuleSet(id, dir);
    const v = validateRuleSet(rs);
    ok(`ladderRuleSet ${id} ${dir} passes validateRuleSet`, v.ok, v.errors.join("; "));
    ok(`ladderRuleSet ${id} ${dir}: tfs entry first`, same(rs.tfs, ladderRuleTfs(id)));
    const [entry, sig, bias] = rs.root.items;
    ok(`ladderRuleSet ${id} ${dir}: root all of any(flip, swingLevel levels 1) on tf 0`, rs.root.op === "all" && entry.op === "any"
      && same(entry.items, [{ kind: "supertrend", params: { dir, event: "flip" } }, { kind: "swingLevel", params: { dir, levels: 1 } }]));
    ok(`ladderRuleSet ${id} ${dir}: signal on tf 2 and bias on tf 3`, same(sig, { kind: "signal", tf: 2, params: dir === "up" ? { min: 1 } : { max: -1 } })
      && same(bias, { kind: "signal", tf: 3, params: dir === "up" ? { min: 0 } : { max: 0 } }));
  }
  const okA = labHandover("A", "15m", "15m", "up");
  ok("labHandover: scan on the entry timeframe hands over ladder A", okA.kind === "ok" && same(okA.rules, ladderRuleSet("A", "up")) && same(okA.rules.tfs, ["15m", "1h", "4h", "1d"]));
  const sw = labHandover("A", "4h", "4h", "up");
  ok("labHandover: a 4h scan hands over nothing and offers 15m", sw.kind === "switch" && sw.tf === "15m" && !("rules" in sw));
  ok("labHandover: header on 15m but rows still 4h -> switch (never re-based)", labHandover("A", "4h", "15m", "up").kind === "switch");
  ok("labHandover: ladder B wants a 1h scan", labHandover("B", "1h", "1h", "down").kind === "ok" && labHandover("B", "15m", "15m", "down").kind === "switch");
  ok("labHandover: no direction -> noDir (before the timeframe check)", labHandover("A", "15m", "15m", null).kind === "noDir" && labHandover("A", "4h", "4h", null).kind === "noDir");

  const k4 = Array.from({ length: 3 }, (_, i) => ({ time: T0 + i * h4 }));
  ok("signalBand: the newest closed signal candle, from its open to its close", same(signalBand(k4, h4), { from: T0 + 2 * h4, to: T0 + 3 * h4 }));
  ok("signalBand: empty series -> null", signalBand([], h4) === null);
}

// ---- v2.10 (WP42) M5: the scan's own timeframe pane falls back to its own series when the scan row is stale ----
{
  console.log("# WP42 M5 — scan row freshness");
  const h4 = 4 * 3_600_000, NOW = Date.UTC(2026, 11, 9, 10, 7);
  const bars = (n, lastOpen) => Array.from({ length: n }, (_, i) => ({ time: lastOpen - (n - 1 - i) * h4, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
  const fresh = { tf: "4h", klines: bars(300, Date.UTC(2026, 11, 9, 4)) }; // newest closed 4h candle (04:00–08:00)
  const stale = { tf: "4h", klines: bars(300, Date.UTC(2026, 11, 8, 20)) }; // 00:00 and 04:00 candles missing
  ok("a current scan row is used for its own timeframe", scanRowCurrent(fresh, "4h", NOW) && !scanRowCurrent(fresh, "1h", NOW));
  ok("a stale scan row is not current (a whole candle is missing)", !scanRowCurrent(stale, "4h", NOW));
  ok("no scan row, or no candles: not current", !scanRowCurrent(null, "4h", NOW) && !scanRowCurrent({ tf: "4h", klines: [] }, "4h", NOW));
  const own = { k: bars(1000, Date.UTC(2026, 11, 9, 4)), status: "ok" };
  ok("current scan row → the pane shows it (scored from the scan)", same(paneSource(fresh, own, "4h", NOW), { k: fresh.klines, status: "ok", fromScan: true }));
  const fb = paneSource(stale, own, "4h", NOW);
  ok("stale scan row + own series loaded → the pane shows its own series (scored by itself)", fb.k === own.k && fb.status === "ok" && !fb.fromScan);
  const waiting = paneSource(stale, { k: null, status: "loading" }, "4h", NOW);
  ok("stale scan row while its own series loads → the scan row is drawn meanwhile (marked stale by the pane)", waiting.k === stale.klines && waiting.fromScan && waiting.status === "ok");
  const older = { k: bars(1000, Date.UTC(2026, 11, 8, 16)), status: "ok" };
  ok("an own series older than the stale scan row does not replace it", paneSource(stale, older, "4h", NOW).k === stale.klines);
  ok("other timeframes: the loaded series, else wait", paneSource(fresh, own, "1h", NOW).k === own.k && same(paneSource(fresh, undefined, "1h", NOW), { k: null, status: "wait", fromScan: false }));
}

// ---- v2.10 (WP42) M8: "View on …" maps the pair across venues ----
{
  console.log("# WP42 M8 — View on maps the pair");
  ok("Coins.ph BTCPHP → Binance BTCUSDT", viewOnPair("BTCPHP", "coinsph", "binance") === "BTCUSDT");
  ok("Upbit SOLKRW → OKX SOLUSDT", viewOnPair("SOLKRW", "upbit", "okx") === "SOLUSDT");
  ok("Binance ETHFDUSD → Gate.io ETHUSDT", viewOnPair("ETHFDUSD", "binance", "gate") === "ETHUSDT");
  ok("Coinbase BTCUSD → Bybit BTCUSDT", viewOnPair("BTCUSD", "coinbase", "bybit-spot") === "BTCUSDT");
  const row = (pair, src) => ({ pair, src, symbol: pair.replace(/(USDT|PHP|USDC)$/, "") });
  const binance = [row("ETHUSDT", "binance"), row("BTCUSDT", "binance"), row("BTCUSDC", "binance")];
  ok("the mapped pair on the target venue is picked, not the top row", pickMtfRow(binance, { pair: "BTCUSDT", src: "binance" }).row?.pair === "BTCUSDT");
  ok("same base asset under another quote on the target venue", pickMtfRow([row("ETHUSDT", "binance"), row("BTCUSDC", "binance")], { pair: "BTCUSDT", src: "binance" }).row?.pair === "BTCUSDC");
  const nf = pickMtfRow([row("ETHUSDT", "binance")], { pair: "BTCUSDT", src: "binance" });
  ok("not listed on the target venue → no row, missing (the workspace says so), never the top row", nf.row === null && nf.missing === true);
  const during = pickMtfRow([row("ETHPHP", "coinsph"), row("BTCPHP", "coinsph")], { pair: "BTCUSDT", src: "binance" });
  ok("while the new venue's scan loads, the same asset from the old venue stays", during.row?.pair === "BTCPHP" && !during.missing);
  ok("nothing selected → the top row", pickMtfRow(binance, null).row?.pair === "ETHUSDT");
  ok("no rows → nothing, not missing", same(pickMtfRow([], { pair: "BTCUSDT", src: "binance" }), { row: null, missing: false }));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
