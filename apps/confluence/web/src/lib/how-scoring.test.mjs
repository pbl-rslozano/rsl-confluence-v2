// v2.10 (WP37): "How scoring works" — the page model is read from the live engine (never a hand-typed copy) and the
// worked example is the engine's own output on a closed candle (the forming candle never votes).
// Run: node scripts/run-engine-tests.mjs how-scoring.test.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INDICATORS, LOW_VOLATILITY_PERCENTILE, MIN_VALID_VOTING_SHARE, NEUTRAL_BAND, STRONG_BAND, VOTING_BLOCS, VOTING_SLOT_IDS, indATR, runConfluence } from "./indicators.ts";
import { VOTING_INDICATORS } from "./scoring-profile.ts";
import { ENGINE_VERSION, engineConfigId, fingerprintSeries } from "./engine-config.ts";
import { ENGINE_BARS } from "./engine-window.ts";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2.ts";
import { scoreSeries } from "./scan-pipeline.ts";
import { LIVE_ENGINE, evidenceFloor, scanAgreement, scoringModel, workedExample, pickExampleRow } from "./how-scoring.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const H = 3_600_000;

console.log("\n# the page model is the live engine");
{
  const m = scoringModel();
  const voterIds = VOTING_SLOT_IDS.filter((x) => x !== null);
  ok("18 voting indicators, in the engine's order", m.voting.length === 18 && JSON.stringify(m.voting.map((v) => v.id)) === JSON.stringify(voterIds), m.voting.map((v) => v.id).join(","));
  ok("their names are the engine's (VOTING_INDICATORS)", m.voting.every((v) => VOTING_INDICATORS.find((x) => x.id === v.id)?.name === v.name));
  const probe = runConfluence(fingerprintSeries(), { volumeAvailable: true, intervalMs: H });
  const infoNames = probe.indicators.filter((_, i) => VOTING_SLOT_IDS[i] === null).map((r) => r.name);
  ok("3 informational indicators, named as the engine names them", m.informational.length === 3 && JSON.stringify(m.informational.map((x) => x.name)) === JSON.stringify(infoNames), JSON.stringify(m.informational));
  ok("21 calculators in all (INDICATORS)", m.voting.length + m.informational.length === INDICATORS.length);
  ok("four voting blocs in the engine's order", JSON.stringify(m.blocs.map((b) => b.bloc)) === JSON.stringify(VOTING_BLOCS));
  const slotOf = (id) => VOTING_SLOT_IDS.indexOf(id);
  ok("each voter's bloc is the bloc its calculator reports", m.voting.every((v) => probe.indicators[slotOf(v.id)].bloc === v.bloc));
  ok("bloc sizes 9 / 4 / 2 / 3 (trend, mean reversion, breakout, flow)", JSON.stringify(m.blocs.map((b) => b.members.length)) === "[9,4,2,3]", JSON.stringify(m.blocs.map((b) => [b.bloc, b.members.length])));
  ok("every bloc weighs 1 except mean reversion, scaled by (1 − g)", m.blocs.every((b) => b.weight === (b.bloc === "meanReversion" ? "gated" : "equal")), JSON.stringify(m.blocs.map((b) => [b.bloc, b.weight])));
  ok("the efficiency-ratio gate's period and band are the engine's", m.gate.period === 40 && m.gate.low === 0.3 && m.gate.high === 0.6);
  ok("engine id is engineConfigId() = 5c30b5c39f5ba3f2", m.engineId === engineConfigId() && m.engineId === "5c30b5c39f5ba3f2", m.engineId);
  ok("engine version and the 1,000-bar window", m.engineVersion === ENGINE_VERSION && m.engineBars === ENGINE_BARS && ENGINE_BARS === 1000);
  ok("Confluence v2 named as a separate score: cv2-1.0.0", m.v2.version === V2_ENGINE_VERSION && m.v2.version === "cv2-1.0.0" && m.v2.configId === v2ConfigId() && m.v2.configId !== m.engineId);
  ok("score bands and the evidence floor are the engine's (55 / 70, 13 of 18)", m.bands.neutral === 55 && m.bands.strong === 70 && m.minValid === 13);
}

console.log("\n# changing the engine changes the page (no copy)");
{
  // Review m-2: voting is what the engine marks as not informational; the slot list must agree with it.
  const cmfSlot = VOTING_SLOT_IDS.indexOf("cmf");
  const infoCmf = (k, o) => { const r = LIVE_ENGINE.run(k, o); return { ...r, indicators: r.indicators.map((x, i) => (i === cmfSlot ? { ...x, informational: true } : x)) }; };
  const fewer = scoringModel({ ...LIVE_ENGINE, run: infoCmf, slots: LIVE_ENGINE.slots.map((id) => (id === "cmf" ? null : id)) });
  ok("a voter made informational: 17 voting, 4 informational, flow has 2", fewer.voting.length === 17 && fewer.informational.length === 4 && fewer.blocs.find((b) => b.bloc === "flow").members.length === 2 && fewer.consistent);
  ok("the live engine's slots agree with its informational flags", scoringModel().consistent === true);
  const slotsOnly = scoringModel({ ...LIVE_ENGINE, slots: LIVE_ENGINE.slots.map((id) => (id === "cmf" ? null : id)) });
  ok("slots that disagree with the engine's flags are reported, and the engine's flags decide", slotsOnly.consistent === false && slotsOnly.voting.length === 18);
  const renamed = scoringModel({ ...LIVE_ENGINE, names: LIVE_ENGINE.names.map((x) => (x.id === "rsi" ? { ...x, name: "RSI 21" } : x)) });
  ok("a renamed indicator is shown under its new name", renamed.voting.find((v) => v.id === "rsi").name === "RSI 21");
  const moved = scoringModel({ ...LIVE_ENGINE, run: (k, o) => { const r = LIVE_ENGINE.run(k, o); return { ...r, indicators: r.indicators.map((x, i) => (VOTING_SLOT_IDS[i] === "cci" ? { ...x, bloc: "meanReversion" } : x)) }; } });
  ok("a voter moved to another bloc moves on the page", JSON.stringify(moved.blocs.map((b) => b.members.length)) === "[8,5,2,3]");
  const flat = scoringModel({ ...LIVE_ENGINE, run: (k, o) => { const r = LIVE_ENGINE.run(k, o); return { ...r, blocs: r.blocs.map((b) => ({ ...b, weight: 1 })) }; } });
  ok("an engine without the gate shows every bloc equal", flat.blocs.every((b) => b.weight === "equal"));
  const src = readFileSync(join(process.cwd(), "src", "components", "how-scoring-works.tsx"), "utf8");
  const typed = VOTING_INDICATORS.map((x) => x.name).filter((name) => src.includes(name));
  ok("the page component types no indicator name and no engine id itself", typed.length === 0 && !src.includes("5c30b5c39f5ba3f2") && !src.includes("cv2-1.0.0"), typed.join(", "));
}

console.log("\n# the worked example is the engine's output on the last closed candle");
{
  const k = fingerprintSeries();
  const last = k[k.length - 1];
  const now = last.time + H + 20 * 60_000; // 20 minutes into the next (forming) candle
  const ex = workedExample(k, { intervalMs: H, assetClass: "crypto", profile: null, now });
  const engine = scoreSeries(k, { intervalMs: H, volumeAvailable: true, assetClass: "crypto" });
  ok("usable, scored on the last ENGINE_BARS closed candles", ex.usable && ex.windowBars === ENGINE_BARS && ex.last.time === last.time);
  ok("its final score is the engine's score", ex.score === engine.confluence.score, `${ex.score} vs ${engine.confluence.score}`);
  ok("18 votes, each the engine's vote", ex.votes.length === 18 && ex.votes.every((v) => {
    const r = engine.confluence.indicators[VOTING_SLOT_IDS.indexOf(v.id)];
    return v.vote === (!r.valid ? "invalid" : r.state === "BULLISH" ? "bull" : r.state === "BEARISH" ? "bear" : "neutral");
  }));
  ok("votes grouped by the engine's blocs", ex.blocs.every((b) => b.votes.every((v) => v.bloc === b.bloc)) && ex.blocs.reduce((n, b) => n + b.votes.length, 0) === 18);
  ok("g is the engine's trend gate, er its efficiency ratio", ex.g === engine.confluence.trendGate && ex.er === engine.confluence.er);
  ok("each bloc's score and weight are the engine's", ex.blocs.every((b, i) => b.score === engine.confluence.blocs[i].score && b.weight === engine.confluence.blocs[i].weight));
  const sum = ex.blocs.reduce((s, b) => s + b.contribution, 0);
  ok("the bloc contributions add up to the final score", Math.round(sum) === ex.score && Math.abs(sum - ex.raw) < 1e-9, `${sum} → ${ex.score}`);
  ok("mean reversion's weight is 1 − g", Math.abs(ex.blocs.find((b) => b.bloc === "meanReversion").weight - (1 - ex.g)) < 1e-12);
  ok("the forming candle is named and not counted", ex.forming && ex.forming.counted === false && ex.forming.open === last.time + H && ex.forming.close === last.time + 2 * H);
  ok("master and strength are the engine's", ex.master === engine.confluence.master && ex.strength === engine.confluence.strength);
}

console.log("\n# the forming candle never votes");
{
  const k = fingerprintSeries();
  const last = k[k.length - 1];
  const forming = { time: last.time + H, open: last.close, high: last.close * 1.2, low: last.close * 0.99, close: last.close * 1.19, volume: 99999 };
  const now = forming.time + 30 * 60_000;
  const closedOnly = workedExample(k, { intervalMs: H, assetClass: "crypto", profile: null, now });
  const withForming = workedExample([...k, forming], { intervalMs: H, assetClass: "crypto", profile: null, now });
  ok("a series that still holds the forming candle scores exactly as without it", withForming.score === closedOnly.score && withForming.last.time === last.time && JSON.stringify(withForming.votes) === JSON.stringify(closedOnly.votes));
  ok("the forming candle is shown (its prices) but not counted", withForming.forming?.counted === false && withForming.forming?.bar?.close === forming.close);
  const later = workedExample([...k, forming], { intervalMs: H, assetClass: "crypto", profile: null, now: forming.time + H + 1 });
  ok("once it has closed it is the candle scored", later.last.time === forming.time && later.forming?.open === forming.time + H && later.forming?.bar === null);
}

console.log("\n# no score, no made-up numbers");
{
  const short = fingerprintSeries().slice(0, 50);
  const ex = workedExample(short, { intervalMs: H, assetClass: "crypto", profile: null, now: short[49].time + H + 1 });
  ok("too few candles: not usable, no contributions, the engine's reason", !ex.usable && ex.blocs.length === 0 && ex.reason?.code === "history", JSON.stringify(ex.reason));
  const off = workedExample(fingerprintSeries(), { intervalMs: H, assetClass: "crypto", profile: { version: 1, enabled: ["sma", "ema", "macd", "adx", "psar", "ichimoku", "supertrend", "rsi", "stochastic", "cci", "williams", "ao", "mfi", "bollinger", "keltner", "vwap", "obv"] }, now: Date.UTC(2030, 0, 1) });
  ok("a scoring profile's disabled voter shows as off", off.votes.find((v) => v.id === "cmf").vote === "off" && off.votes.filter((v) => v.vote === "off").length === 1);
}

console.log("\n# which row the example uses");
{
  const row = (pair, rank, score, suppressed = false) => ({ pair, rank, confluence: { score, suppressed } });
  const rows = [row("B", 2, 10), row("A", 1, 0, true), row("C", 3, -40)];
  ok("the top-ranked row with a score", pickExampleRow(rows, null)?.pair === "B");
  ok("a selected pair wins", pickExampleRow(rows, "C")?.pair === "C");
  ok("an unknown selection falls back to the top row", pickExampleRow(rows, "Z")?.pair === "B");
  ok("no rows: nothing", pickExampleRow([], null) === null);
}

console.log("\n# review fixes (WP37 fix wave)");
{
  // I-2: the strength rule as the engine has it — STRONG from the band, capped at MODERATE in compressed volatility (not FX).
  const m = scoringModel();
  ok("bands and the volatility cap are the engine's constants", m.bands.neutral === NEUTRAL_BAND && m.bands.strong === STRONG_BAND && m.bands.lowVolPercentile === LOW_VOLATILITY_PERCENTILE && m.bands.lowVolPct === Math.round(LOW_VOLATILITY_PERCENTILE * 100));
  ok("the cap's indicator is named as the engine names ATR", m.atrName === indATR(fingerprintSeries()).name && m.informational.some((x) => x.name === m.atrName));
  const en = JSON.parse(readFileSync(join(process.cwd(), "src", "rsl", "i18n", "en.json"), "utf8"));
  const typedNumbers = ["hsw.score", "hsw.info.body", "hsw.ex.lowVol"].filter((k) => /\b(55|70|10|13|18|14)\b/.test(String(en[k] ?? "").replace(/\{[a-z]+\}/g, "")));
  ok("the page's band, cap and floor sentences take their numbers from the model (placeholders, no typed values)", typedNumbers.length === 0 && /\{pct\}/.test(en["hsw.score"]) && /\{name\}/.test(en["hsw.score"]) && /\{name\}/.test(en["hsw.info.body"]) && /\{pct\}/.test(en["hsw.ex.lowVol"] ?? ""), typedNumbers.join(","));
  // A trend whose last 60 candles are very quiet: the engine scores it +80 with compressed volatility.
  const quiet = [];
  { let p = 100, seed = 7; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    for (let i = 0; i < 1000; i++) { const late = i >= 940; const o = p; p = o * (1 + 0.001 + r() * (late ? 0.0004 : 0.02));
      quiet.push({ time: Date.UTC(2026, 0, 1) + i * H, open: o, high: Math.max(o, p) * (1 + (late ? 0.0001 : 0.01) * Math.abs(r())), low: Math.min(o, p) * (1 - (late ? 0.0001 : 0.01) * Math.abs(r())), close: p, volume: 1000 + i }); } }
  const later = quiet[quiet.length - 1].time + 2 * H + 1;
  const capped = workedExample(quiet, { intervalMs: H, assetClass: "crypto", profile: null, now: later });
  const fx = workedExample(quiet, { intervalMs: H, assetClass: "fx", profile: null, now: later });
  ok("compressed volatility, |score| ≥ STRONG: labelled MODERATE and marked capped", Math.abs(capped.score) >= STRONG_BAND && capped.strength === "MODERATE" && capped.capped === true && capped.lowVolCap === true, `${capped.score} ${capped.strength}`);
  ok("FX is never capped (the engine's exemption)", fx.score === capped.score && fx.strength === "STRONG" && fx.capped === false && fx.lowVolCap === false);
  const plain = workedExample(fingerprintSeries(), { intervalMs: H, assetClass: "crypto", profile: null, now: Date.UTC(2030, 0, 1) });
  ok("no cap where the engine applies none", plain.capped === false);

  // I-3: no score in the scan and no score from the engine is agreement, with the engine's reason; a real mismatch stays one.
  const short = fingerprintSeries().slice(0, 50);
  const none = workedExample(short, { intervalMs: H, assetClass: "crypto", profile: null, now: short[49].time + H + 1 });
  ok("too few candles: the engine's reason (history), with the bars it had", !none.usable && none.reason?.code === "history" && none.reason.have === 50 && none.reason.min === 80, JSON.stringify(none.reason));
  ok("scan NO DATA + engine no score = the same", scanAgreement(none, { score: 0, suppressed: true }) === "sameNoScore");
  ok("scan scored it but the engine gives none = a mismatch", scanAgreement(none, { score: 12, suppressed: false }) === "mismatch");
  const ex = workedExample(fingerprintSeries(), { intervalMs: H, assetClass: "crypto", profile: null, now: Date.UTC(2030, 0, 1) });
  ok("same score = the same; another score or a scan NO DATA = a mismatch", scanAgreement(ex, { score: ex.score, suppressed: false }) === "same" && scanAgreement(ex, { score: ex.score + 1, suppressed: false }) === "mismatch" && scanAgreement(ex, { score: 0, suppressed: true }) === "mismatch");
  const volOnly = { version: 1, enabled: ["vwap", "obv", "cmf", "mfi"] };
  const flat = fingerprintSeries().map((b) => ({ ...b, volume: 0 }));
  const floor = workedExample(flat, { intervalMs: H, assetClass: "crypto", profile: volOnly, now: Date.UTC(2030, 0, 1) });
  ok("too few valid voters: the engine's reason (floor) with its counts", !floor.usable && floor.reason?.code === "floor" && floor.reason.valid === 0 && floor.reason.n === 4 && floor.reason.min === 3, JSON.stringify(floor.reason));

  // m-1: the evidence floor follows the voters in use.
  ok("evidence floor: 13 of 18 by default, 7 of 10 with a 10-voter profile", JSON.stringify(evidenceFloor(null)) === JSON.stringify({ min: 13, n: 18 })
    && JSON.stringify(evidenceFloor({ version: 1, enabled: ["sma", "ema", "macd", "adx", "psar", "rsi", "stochastic", "bollinger", "keltner", "vwap"] })) === JSON.stringify({ min: Math.ceil(10 * MIN_VALID_VOTING_SHARE), n: 10 }));

  // m-3: stocks are scored on regular-session bars only — the window is what the engine saw.
  const fp = fingerprintSeries();
  const stock = workedExample(fp, { intervalMs: H, assetClass: "stock", profile: null, now: Date.UTC(2030, 0, 1) });
  const s = scoreSeries(fp, { intervalMs: H, volumeAvailable: true, assetClass: "stock" });
  ok("stocks: 'scored on n candles' is the session-filtered count", s.engineBars !== undefined && stock.windowBars === s.engineBars && stock.windowBars < 1000, `${stock.windowBars} vs ${s.engineBars}`);

  // m-4: a row older than one candle has no forming candle and says it is stale.
  const last = fp[fp.length - 1];
  ok("a stale row: no forming candle, stale", plain.forming === null && plain.stale === true);
  const fresh = workedExample(fp, { intervalMs: H, assetClass: "crypto", profile: null, now: last.time + H + 60_000 });
  ok("a fresh row: forming candle, not stale", fresh.forming !== null && fresh.stale === false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
