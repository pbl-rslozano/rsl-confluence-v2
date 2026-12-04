// v2.9 (WP33): chart read — rule-based, display only. Run: node scripts/run-engine-tests.mjs chart-read.test.mjs
import { supertrendSeries } from "./supertrend.ts";
import { darvasBoxes, darvasLookback } from "./darvas.ts";
import { fibGrids, FIB_LEVELS } from "./fibonacci.ts";
import { elliottAllSizes } from "./elliott.ts";
import { engineConfigId } from "./engine-config.ts";
import { regimeOf } from "./rule-scan.ts";
import { chartRead, ledgerSummary, presetForRegime, knownHtfSeries, READ_RECENT_BARS, READ_EW_BARS, CHART_READ_TFS, higherReadTfs } from "./chart-read.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H = 3_600_000, T0 = Date.UTC(2025, 0, 6);
function walk(n, seed, vol = 0.03, step = H) {
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const out = []; let px = 100;
  for (let i = 0; i < n; i++) {
    const o = px; px *= 1 + Math.sin(i / 60) * 0.004 + (rnd() - 0.5) * vol;
    out.push({ time: T0 + i * step, open: o, high: Math.max(o, px) * (1 + rnd() * 0.006), low: Math.min(o, px) * (1 - rnd() * 0.006), close: px, volume: 500 + Math.round(rnd() * 1000) });
  }
  return out;
}
const line = (n, start, step) => Array.from({ length: n }, (_, i) => { const c = start + i * step, o = c - step; return { time: T0 + i * H, open: o, high: Math.max(o, c) + Math.abs(step) * 0.1, low: Math.min(o, c) - Math.abs(step) * 0.1, close: c, volume: 1000 }; });
const item = (r, id) => r.items.find((x) => x.id === id);

console.log("\n# header");
{
  const k = line(300, 100, 0.5);
  const r = chartRead(k, "1h");
  ok("v 1, timeframe, newest closed bar's close time", r.v === 1 && r.tf === "1h" && r.bar === k.at(-1).time + H);
  ok("regime = rule-scan regimeOf on the chart's own bars", r.regime === regimeOf(k, "1h") && r.regime === "bull");
  ok("preset follows the regime (bull → bullTrend)", r.preset === "bullTrend");
  ok("presetForRegime: bear, squeeze, range, mixed, null", presetForRegime("bear") === "bearTrend" && presetForRegime("squeeze") === "squeezeBreakout" &&
    presetForRegime("range") === "sideways" && presetForRegime("mixed") === null && presetForRegime(null) === null);
}

console.log("\n# trend and strength");
{
  const rev = [...line(200, 100, 0.5), ...line(60, 199.5, -2).map((b, i) => ({ ...b, time: T0 + (200 + i) * H }))];
  const st = supertrendSeries(rev);
  const flip = st.flips.at(-1);
  const t = item(chartRead(rev, "1h"), "trend");
  ok("trend: SuperTrend direction on the newest bar and bars since its last flip", t && t.dir === "down" && t.since === rev.length - 1 - flip.idx, JSON.stringify(t));
  const t2 = item(chartRead(line(300, 100, 0.5), "1h"), "trend");
  ok("trend without a flip in the series: since null", t2 && t2.dir === "up" && t2.since === null);
  ok("trend omitted during the SuperTrend warm-up", !item(chartRead(line(25, 100, 0.5), "1h"), "trend"));
  const s = item(chartRead(line(300, 100, 0.5), "1h"), "strength");
  ok("strength: straight line is trending (ER 1, ADX high)", s && s.kind === "trending" && s.er === 1 && s.adx > 25, JSON.stringify(s));
}

console.log("\n# studies on a swinging series");
{
  const k = walk(1500, 3);
  const r = chartRead(k, "1h");
  const n = k.length - 1;
  const dv = darvasBoxes(k, H);
  const active = dv.boxes.find((b) => b.confirmedAt <= n && b.endedAt === null);
  const recent = [...dv.boxes].reverse().find((b) => b.endedAt !== null && n - b.endedAt <= READ_RECENT_BARS && (b.end === "up" || b.end === "down"));
  const d = item(r, "darvas");
  const want = active ? { state: "inside" } : recent ? { state: recent.end === "up" ? "brokeUp" : "brokeDown", ago: n - recent.endedAt } : null;
  ok("darvas: inside an active box, or a breakout within READ_RECENT_BARS, else nothing", want ? d && d.state === want.state && (want.ago === undefined || d.ago === want.ago) : !d, JSON.stringify({ d, want }));
  const g = fibGrids(k, H).grids.filter((x) => x.from <= n && n <= x.to).pop();
  const f = item(r, "fib");
  const ratio = g ? (k[n].close - g.b.price) / (g.a.price - g.b.price) : null;
  const zoneOk = !g ? !f : ratio < 0 ? f.beyond === "newer" : ratio > 1 ? f.beyond === "older" : f.lo <= ratio && ratio <= f.hi && FIB_LEVELS.includes(f.lo) && FIB_LEVELS.includes(f.hi);
  ok("fib: the close's zone between two adjacent levels of the current grid (or beyond an end)", zoneOk, JSON.stringify({ f, ratio }));
  const all = elliottAllSizes(k, H);
  const latest = Object.values(all).flat().sort((a, b) => b.detectedAt - a.detectedAt)[0];
  const e = item(r, "elliott");
  ok("elliott: the newest confirmed impulse of any size when within READ_EW_BARS", latest && n - latest.detectedAt <= READ_EW_BARS ? e && e.dir === latest.dir && e.size === latest.size && e.ago === n - latest.detectedAt : !e, JSON.stringify({ e, latest: latest && [latest.size, latest.dir, latest.detectedAt] }));
  // Cut the series where each study has just fired (studies are prefix-stable), so every branch is exercised.
  const ew = Object.values(all).flat().sort((a, b) => a.detectedAt - b.detectedAt).at(-1);
  const ec = item(chartRead(k.slice(0, ew.detectedAt + 4), "1h"), "elliott");
  ok("elliott reported 3 bars after a confirmation", ec && ec.ago === 3 && ec.dir === ew.dir, JSON.stringify({ ec, ew: [ew.size, ew.dir, ew.detectedAt] }));
  const box = dv.boxes.find((b) => b.end === "up" && b.endedAt - b.confirmedAt >= 2);
  const ins = item(chartRead(k.slice(0, box.confirmedAt + 2), "1h"), "darvas");
  const brk = item(chartRead(k.slice(0, box.endedAt + 3), "1h"), "darvas");
  ok("darvas: inside right after confirmation, brokeUp 2 bars after the breakout", ins?.state === "inside" && brk?.state === "brokeUp" && brk.ago === 2, JSON.stringify({ ins, brk }));
  ok("the full fixture carries a fib item", !!f);
  ok("darvas omitted before its look-back", !item(chartRead(k.slice(0, darvasLookback(H) - 1), "1h"), "darvas"));
}

console.log("\n# deterministic");
{
  const k = walk(1200, 9);
  let bad = "";
  for (let i = 600; i < k.length && !bad; i += 37) {
    const a = JSON.stringify(chartRead(k.slice(0, i + 1), "1h"));
    const b = JSON.stringify(chartRead(k.slice(0, i + 1).map((x) => ({ ...x })), "1h"));
    if (a !== b) bad = String(i);
  }
  ok("the same bars always give the same read (no clock, no hidden state)", bad === "", bad);
}

console.log("\n# higher timeframes");
{
  ok("CHART_READ_TFS ascending, from 15m to 1w", CHART_READ_TFS.join(",") === "15m,1h,4h,1d,1w");
  ok("higherReadTfs: the next two above the chart's timeframe", higherReadTfs("1h").join(",") === "4h,1d" && higherReadTfs("1d").join(",") === "1w" && higherReadTfs("1w").length === 0 && higherReadTfs("2d").join(",") === "1w");
  const k = line(1000, 100, 0.2);
  ok("knownHtfSeries builds 4h from 1,000 1h bars", knownHtfSeries(k, "1h", "4h", undefined)?.length === 250);
  const d = line(300, 100, 1).map((b, i) => ({ ...b, time: k.at(-1).time + H - (300 - i) * 864e5 }));
  ok("knownHtfSeries uses a fresh cached 1d series", knownHtfSeries(k, "1h", "1d", d) === d);
  const old = d.map((b) => ({ ...b, time: b.time - 3 * 864e5 }));
  ok("a cached series that stopped updating is not used", knownHtfSeries(k, "1h", "1d", old) === undefined);
  const r = chartRead(line(300, 100, 0.5), "1h", { htf: [{ tf: "4h", k: line(300, 100, 2).map((b, i) => ({ ...b, time: T0 + i * 4 * H })) }] });
  const h = item(r, "htf");
  ok("htf item: one tag per higher timeframe and agreement with the chart's regime", h && h.tags.length === 1 && h.tags[0].tf === "4h" && h.tags[0].regime === "bull" && h.agree === "agree", JSON.stringify(h));
}

console.log("\n# ledger summary");
{
  ok("no rows → null", ledgerSummary([], 6) === null);
  const few = ledgerSummary([0.01, -0.005, 0.002], 6);
  ok("fewer than 5 rows: n and mean, no range", few.n === 3 && Math.abs(few.mean - 0.007 / 3) < 1e-12 && few.lo === null && few.hi === null && few.h === 6);
  const many = ledgerSummary(Array.from({ length: 40 }, (_, i) => (i % 5) * 0.002 - 0.003), 6);
  ok("5 or more: a bootstrap 95 % range around the mean", many.n === 40 && many.lo !== null && many.lo <= many.mean && many.mean <= many.hi, JSON.stringify(many));
  const r = chartRead(line(300, 100, 0.5), "1h", { ledger: many });
  ok("ledger item carried as given", JSON.stringify(item(r, "ledger")) === JSON.stringify({ id: "ledger", ...many }));
}

console.log("\n# engine untouched");
ok("engine config id is still 5c30b5c39f5ba3f2", engineConfigId() === "5c30b5c39f5ba3f2");

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
