// Chart studies (ADR-0022): SuperTrend arrows, Darvas boxes, Auto Fibonacci, Elliott impulse. Display only.
// Run: node scripts/run-engine-tests.mjs chart-studies.test.mjs
import { indSupertrend } from "./indicators.ts";
import { detectReversal } from "./reversal.ts";
import { engineConfigId, fingerprintSeries } from "./engine-config.ts";
import { supertrendSeries, ST_WARMUP_BARS } from "./supertrend.ts";
import { confirmedSwings, barInterval, swingSpan, SWING_SIZES } from "./swings.ts";
import { fibGrids, fibPrice, FIB_LEVELS } from "./fibonacci.ts";
import { elliottCounts, isImpulse } from "./elliott.ts";
import { darvasBoxes, darvasLookback, DARVAS_N } from "./darvas.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const H = 3_600_000, D = 86_400_000;

/** Deterministic random walk with regime changes (hourly bars). */
function walk(n, seed, vol = 0.02, t0 = Date.UTC(2025, 0, 1), step = H) {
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
const fp = fingerprintSeries();
const series = [fp, walk(900, 7), walk(700, 99, 0.04)];

console.log("# engine untouched");
ok("engine config id is still 5c30b5c39f5ba3f2", engineConfigId() === "5c30b5c39f5ba3f2", engineConfigId());

console.log("# SuperTrend");
{
  let mismatch = 0, checked = 0, revMismatch = 0, revChecked = 0;
  for (const k of series) {
    const full = supertrendSeries(k);
    for (let n = 12; n <= k.length; n += 7) {
      const vote = indSupertrend(k.slice(0, n));
      const up = full.voteUp[n - 1];
      if (vote.valid) { checked++; if ((vote.state === "BULLISH") !== up) mismatch++; }
      else if (up !== null) mismatch++;
      const rev = detectReversal(k.slice(0, n));
      if (rev && Array.isArray(rev.signals)) {
        revChecked++;
        const fired = rev.signals.some((s) => s.name === "Supertrend Flip");
        if (fired !== full.flips.some((f) => f.idx === n - 1)) revMismatch++;
      }
    }
  }
  ok("arrows' line equals vote 6 at every cut point", mismatch === 0 && checked > 200, `${mismatch} of ${checked}`);
  ok("flips equal the Reversal 'Supertrend Flip' clue on the last bar", revMismatch === 0 && revChecked > 200, `${revMismatch} of ${revChecked}`);
  let stable = true;
  for (const k of series) {
    const full = supertrendSeries(k);
    for (let n = 15; n < k.length; n += 13) {
      const pre = supertrendSeries(k.slice(0, n));
      if (!same(pre.flips, full.flips.filter((f) => f.idx < n)) || !same(pre.line, full.line.slice(0, n).map((v) => v))) { stable = false; break; }
    }
  }
  ok("prefix-stable: earlier line values and flips never change", stable);
  const s = supertrendSeries(fp);
  ok("no line before the first ATR bar (index 10)", s.firstValid === 10 && s.line.slice(0, 10).every((v) => Number.isNaN(v)));
  ok("warm-up ends 20 bars after the first line value", s.warmupEnd === s.firstValid + ST_WARMUP_BARS);
  ok("the seed is never a flip", s.flips.every((f) => f.idx > s.firstValid));
  ok("fingerprint series has flips both ways", s.flips.some((f) => f.dir === 1) && s.flips.some((f) => f.dir === -1));
  const short = supertrendSeries(fp.slice(0, 8));
  ok("too few bars → no line, no flips", short.firstValid === -1 && short.flips.length === 0 && short.warmupEnd === -1);
  const flat = Array.from({ length: 40 }, (_, i) => ({ time: i * H, open: 5, high: 5, low: 5, close: 5, volume: 1 }));
  const fl = supertrendSeries(flat);
  ok("flat series: close on the line → vote rule (not up) shown, no flips", fl.voteUp[39] === false && fl.flips.length === 0);
}

console.log("# swings");
{
  let stable = true, alternate = true, causal = true, spans = true;
  for (const k of series) {
    const iv = barInterval(k);
    for (const size of SWING_SIZES) {
      const full = confirmedSwings(k, size, iv);
      for (let i = 1; i < full.swings.length; i++) {
        if (full.swings[i].kind === full.swings[i - 1].kind) alternate = false;
        if (full.swings[i].confirmedAt - full.swings[i - 1].idx < swingSpan(size, iv)) spans = false;
      }
      for (const s of full.swings) if (!(s.confirmedAt > s.idx)) causal = false;
      for (let n = 20; n < k.length; n += 11) {
        const pre = confirmedSwings(k.slice(0, n), size, iv);
        if (!same(pre.swings, full.swings.filter((s) => s.confirmedAt < n))) { stable = false; break; }
      }
    }
  }
  ok("prefix-stable at every cut and size: a swing once shown never changes", stable);
  ok("highs and lows alternate", alternate);
  ok("every swing is confirmed after its extreme bar", causal);
  ok("a swing is confirmed at least the minimum span after the previous swing", spans);
  const sm = confirmedSwings(fp, "small").swings.length, md = confirmedSwings(fp, "medium").swings.length, lg = confirmedSwings(fp, "large").swings.length;
  ok("larger sizes give fewer swings", sm > md && md > lg && lg >= 2, `${sm}/${md}/${lg}`);
  ok("anchor prices are wicks", confirmedSwings(fp, "medium").swings.every((s) => s.price === (s.kind === "H" ? fp[s.idx].high : fp[s.idx].low)));
  ok("weekly and monthly charts use shorter spans", swingSpan("medium", 7 * D) === 5 && swingSpan("medium", 30 * D) === 3 && swingSpan("medium", H) === 10);
  ok("empty and tiny inputs are safe", confirmedSwings([], "medium").swings.length === 0 && confirmedSwings(fp.slice(0, 10), "small").swings.length === 0);
  const nan = fp.slice(0, 300).map((c, i) => (i === 150 ? { ...c, high: NaN } : c));
  ok("a bad candle does not throw", Array.isArray(confirmedSwings(nan, "small").swings));
}

console.log("# Auto Fibonacci");
{
  const r = fibGrids(fp);
  const sw = confirmedSwings(fp, "medium").swings;
  ok("one grid per confirmed medium leg", r.grids.length === sw.length - 1 && r.grids.length > 2);
  const g = r.grids[r.grids.length - 1];
  ok("grid starts on the bar that confirmed its newer swing", r.grids.every((x) => x.from === x.b.confirmedAt));
  ok("grids step: each ends the bar before the next starts", r.grids.every((x, i) => i === r.grids.length - 1 ? x.to === fp.length - 1 : x.to === r.grids[i + 1].from - 1));
  ok("seven levels; 0 % at the newer swing, 100 % at the older", g.prices.length === FIB_LEVELS.length && g.prices[0] === g.b.price && g.prices[6] === g.a.price);
  ok("61.8 % level formula", Math.abs(fibPrice(100, 200, 0.618) - 138.2) < 1e-9);
  ok("only the newest grid is current", r.grids.filter((x) => x.current).length === 1 && g.current);
  let stable = true;
  for (let n = 50; n < fp.length; n += 9) {
    const pre = fibGrids(fp.slice(0, n));
    const anchors = (gs) => gs.map((x) => [x.a.idx, x.b.idx, x.from, x.prices]);
    if (!same(anchors(pre.grids), anchors(r.grids.filter((x) => x.from < n)))) { stable = false; break; }
  }
  ok("prefix-stable: grid anchors and levels never change", stable);
  ok("unconfirmed leg starts at the newest swing", r.pendingLeg !== null && same(r.pendingLeg.from, sw[sw.length - 1]) && r.pendingLeg.idx > r.pendingLeg.from.idx);
  ok("no swings → no grids", fibGrids(fp.slice(0, 30)).grids.length === 0);
}

console.log("# Elliott impulse");
{
  const P = (...v) => v.map((price, i) => ({ kind: i % 2 === 0 ? "L" : "H", price }));
  const N = (...v) => v.map((price, i) => ({ kind: i % 2 === 0 ? "H" : "L", price }));
  ok("valid up impulse passes", isImpulse(P(100, 120, 108, 150, 130, 160)) === "up");
  ok("mirrored down impulse passes", isImpulse(N(160, 140, 152, 110, 130, 100)) === "down");
  ok("wave 4 entering wave 1 rejects", isImpulse(P(100, 120, 108, 150, 118, 160)) === null);
  ok("wave 3 shortest rejects", isImpulse(P(100, 130, 110, 135, 125, 160)) === null);
  ok("wave 2 below the start of wave 1 rejects", isImpulse(P(100, 120, 98, 150, 130, 160)) === null);
  ok("wave 3 not passing wave 1 rejects", isImpulse(P(100, 130, 105, 128, 125, 160)) === null);
  ok("truncated fifth is allowed", isImpulse(P(100, 120, 108, 150, 130, 145)) === "up");
  ok("wrong alternation rejects", isImpulse(N(100, 120, 108, 150, 130, 160)) === null);
  let stable = true, disjoint = true, any = 0;
  for (const k of series) {
    for (const size of SWING_SIZES) {
      const full = elliottCounts(k, size);
      any += full.length;
      for (let i = 1; i < full.length; i++) if (full[i].points[0].idx < full[i - 1].points[5].idx) disjoint = false;
      for (let n = 40; n < k.length; n += 10) {
        const pre = elliottCounts(k.slice(0, n), size);
        if (!same(pre, full.filter((c) => c.detectedAt < n))) { stable = false; break; }
      }
    }
  }
  ok("prefix-stable: a count once shown is never relabelled (all sizes, every cut)", stable);
  ok("kept counts share no leg", disjoint);
  ok("detectedAt is the bar that confirmed wave 5", series.every((k) => elliottCounts(k, "small").every((c) => c.detectedAt === c.points[5].confirmedAt)));
  ok("some counts are found on the test series", any > 0, String(any));
}

console.log("# Darvas boxes");
{
  // Hand fixture, lookback 5: rising bars, a top at bar 6, three lower highs, bottom held three bars, close above.
  const c = (i, h, l, cl, v = 100) => ({ time: i * H, open: cl, high: h, low: l, close: cl, volume: v });
  const fx = [c(0, 10, 9, 9.5), c(1, 10.5, 9.5, 10), c(2, 11, 10, 10.5), c(3, 11.5, 10.5, 11), c(4, 12, 11, 11.5), c(5, 12.5, 11.5, 12),
    c(6, 14, 12, 13), c(7, 13.5, 12.5, 13), c(8, 13.8, 12.2, 12.8), c(9, 13.9, 12.6, 13.2), c(10, 13.6, 12.4, 13.0), c(11, 13.7, 12.5, 13.1),
    c(12, 13.9, 12.6, 13.5), c(13, 15, 13.5, 14.8, 900)];
  const r = darvasBoxes(fx, H, 5);
  const b = r.boxes[0];
  ok("box found with top 14 at bar 6", r.boxes.length >= 1 && b.top === 14 && b.topIdx === 6);
  ok("bottom is the lowest low from the top bar (12, bar 6)", b.bottom === 12 && b.bottomIdx === 6);
  ok("confirmed only after N bars hold (bar 9), never at the top bar", b.confirmedAt === 9 && b.confirmedAt >= b.topIdx + DARVAS_N);
  ok("close above the top ends it as an up breakout with volume flag", b.endedAt === 13 && b.end === "up" && b.volumeOk === null);
  const tie = fx.slice(0, 8).concat([c(8, 14, 12.2, 12.8)]);
  const rt = darvasBoxes(tie, H, 5);
  ok("strict tie: an equal high does not replace the top", rt.boxes.length === 0 && darvasBoxes(tie.concat([c(9, 13.9, 12.6, 13.2)]), H, 5).boxes[0]?.topIdx === 6);
  const higher = fx.slice(0, 8).concat([c(8, 13.8, 12.2, 12.8), c(9, 14.5, 12.6, 13.2)]);
  ok("a higher high before confirmation restarts the box", darvasBoxes(higher, H, 5).boxes.length === 0);
  const down = fx.slice(0, 12).concat([c(12, 12.5, 11, 11.5)]);
  const rd = darvasBoxes(down, H, 5);
  ok("close below the bottom ends it as a down breakout", rd.boxes[0].end === "down" && rd.boxes[0].endedAt === 12);
  const gap = fx.slice(0, 11).concat([{ ...c(12, 13.6, 12.4, 13.0), time: 20 * H }]);
  ok("a missing candle ends the box as a gap", darvasBoxes(gap, H, 5).boxes[0].end === "gap");
  const flat = Array.from({ length: 20 }, (_, i) => c(i, i < 6 ? 10 + i * 0.1 : 10.5, i < 6 ? 9 : 10.5, 10.5));
  ok("degenerate (zero-height) box is rejected", darvasBoxes(flat, H, 5).boxes.every((x) => x.top > x.bottom));
  ok("active box has no end yet", darvasBoxes(fx.slice(0, 12), H, 5).boxes[0].endedAt === null);
  ok("lookback by interval: 1w 52, 1d 365, 1h 500, 15m 240", darvasLookback(7 * D) === 52 && darvasLookback(D) === 365 && darvasLookback(H) === 500 && darvasLookback(900_000) === 240);
  const rf = darvasBoxes(fp, H, 60);
  ok("boxes found on the fingerprint series", rf.boxes.length > 3, String(rf.boxes.length));
  ok("every box is drawn from its confirmation bar, after its top bar", rf.boxes.every((x) => x.confirmedAt >= x.topIdx + DARVAS_N && x.top > x.bottom));
  let stable = true;
  for (const k of series) {
    const full = darvasBoxes(k, barInterval(k), 60);
    for (let n = 70; n < k.length; n += 7) {
      const pre = darvasBoxes(k.slice(0, n), barInterval(k), 60);
      const fullAsOf = full.boxes.filter((x) => x.confirmedAt < n).map((x) => (x.endedAt !== null && x.endedAt >= n ? { ...x, endedAt: null, end: null, volumeOk: null } : x));
      if (!same(pre.boxes, fullAsOf)) { stable = false; break; }
    }
  }
  ok("prefix-stable: a box once shown never moves; only its end is added later", stable);
  ok("short history is flagged", darvasBoxes(fp.slice(0, 100), H).insufficient === true);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
