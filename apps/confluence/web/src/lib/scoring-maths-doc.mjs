// WP38 — generated parts of docs/scoring-maths.md, and the check that the document quotes the engine.
//
// The document has four generated regions, each between `<!-- generated:NAME -->` and `<!-- /generated:NAME -->`:
// the bloc table, the 18-voter table, the informational table and the machine-readable block. They are built here
// from SCORING_MATHS (whose every rule is quoted verbatim from the engine source, scoring-maths.test.mjs) and from
// the engine exports. Code citations in the prose are written `file.ts`: `fragment` and the fragment must occur in
// that file, so an edit that only moves lines (comments) never breaks the document, and a wrong citation fails.
//
//   node scripts/gen-scoring-maths-doc.mjs     rewrites the generated regions of docs/scoring-maths.md
import { readFileSync, writeFileSync } from "node:fs";
import {
  VOTING_BLOCS, NEUTRAL_BAND, STRONG_BAND, MIN_VALID_VOTING_SHARE, LOW_VOLATILITY_PERCENTILE, ER_PERIOD, ER_GATE_LOW, ER_GATE_HIGH,
} from "./indicators.ts";
import { ENGINE_VERSION, ENGINE_PARAMS, ENGINE_BARS, MIN_ENGINE_BARS, engineConfigId, behaviourFingerprint, stableStringify } from "./engine-config.ts";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2.ts";
import { SCORING_MATHS } from "./scoring-maths.ts";

const BLOC_LABEL = { trend: "Trend", meanReversion: "Mean reversion", breakout: "Breakout", flow: "Flow" };
const cell = (s) => String(s).replace(/\|/g, "\\|");
const params = (r) => r.params.map((p) => `${p.name} = ${p.value}`).join(", ");
const source = (r) => `\`indicators.ts\`: \`export function ${r.fn}(\``;

/** The machine-readable block (JSON) as the engine exports it today. */
export function machineBlock() {
  return {
    engine: { version: ENGINE_VERSION, configId: engineConfigId(), params: stableStringify(ENGINE_PARAMS), behaviour: behaviourFingerprint() },
    aggregation: {
      votingBlocs: VOTING_BLOCS.map((bloc) => ({
        bloc, weight: bloc === "meanReversion" ? "1 - g" : "1", members: SCORING_MATHS.filter((r) => r.voting && r.bloc === bloc).map((r) => r.id),
      })),
      neutralBand: NEUTRAL_BAND,
      strongBand: STRONG_BAND,
      minValidVotingShare: MIN_VALID_VOTING_SHARE,
      minValidVoters: Math.ceil(SCORING_MATHS.filter((r) => r.voting).length * MIN_VALID_VOTING_SHARE),
      lowVolatilityPercentile: LOW_VOLATILITY_PERCENTILE,
      erPeriod: ER_PERIOD,
      erGate: [ER_GATE_LOW, ER_GATE_HIGH],
      engineBars: ENGINE_BARS,
      minEngineBars: MIN_ENGINE_BARS,
    },
    indicators: SCORING_MATHS.map((r) => ({
      id: r.id, name: r.name, bloc: r.bloc, voting: r.voting, params: Object.fromEntries(r.params.map((p) => [p.name, p.value])),
      bull: r.bull?.text ?? null, bear: r.bear?.text ?? null, minBars: r.minBars, fn: r.fn,
    })),
    confluenceV2: { version: V2_ENGINE_VERSION, configId: v2ConfigId() },
  };
}

function formatBlock(b) {
  const j = (x) => JSON.stringify(x);
  const agg = Object.entries(b.aggregation).filter(([k]) => k !== "votingBlocs").map(([k, v]) => `  ${j(k)}: ${j(v)}`);
  return [
    "```json scoring-maths",
    "{",
    ' "engine": {',
    `  "version": ${j(b.engine.version)}, "configId": ${j(b.engine.configId)},`,
    `  "params": ${j(b.engine.params)},`,
    `  "behaviour": ${j(b.engine.behaviour)}`,
    " },",
    ' "aggregation": {',
    '  "votingBlocs": [',
    b.aggregation.votingBlocs.map((x) => `   ${j(x)}`).join(",\n"),
    "  ],",
    agg.join(",\n"),
    " },",
    ' "indicators": [',
    b.indicators.map((x) => `  ${j(x)}`).join(",\n"),
    " ],",
    ` "confluenceV2": ${j(b.confluenceV2)}`,
    "}",
    "```",
  ].join("\n");
}

/** Text of every generated region. */
export function generatedRegions() {
  const voting = SCORING_MATHS.filter((r) => r.voting);
  const info = SCORING_MATHS.filter((r) => !r.voting);
  return {
    "blocs-table": [
      "| Bloc | Members | Count | Weight |",
      "|---|---|---|---|",
      ...VOTING_BLOCS.map((b) => {
        const m = voting.filter((r) => r.bloc === b);
        return `| ${b} | ${m.map((r) => cell(r.name)).join(", ")} | ${m.length} | ${b === "meanReversion" ? "1 − g" : "1"} |`;
      }),
    ].join("\n"),
    "voting-table": [
      "| Indicator | Bloc | Parameters | Formula | +1 when | −1 when | Valid when | Warm-up (bars) | Source |",
      "|---|---|---|---|---|---|---|---|---|",
      ...voting.map((r) => `| ${cell(r.name)} | ${BLOC_LABEL[r.bloc]} | ${cell(params(r))} | ${cell(r.formula)} | ${cell(r.bull.text)} | ${cell(r.bear.text)} | ${cell(r.valid.text)} | ${r.minBars} | ${source(r)} |`),
    ].join("\n"),
    "info-table": [
      "| Indicator | Parameters | Formula | Valid when | Warm-up (bars) | Source |",
      "|---|---|---|---|---|---|",
      ...info.map((r) => `| ${cell(r.name)} | ${cell(params(r))} | ${cell(r.formula)} | ${cell(r.valid.text)} | ${r.minBars} | ${source(r)} |`),
    ].join("\n"),
    "machine-block": formatBlock(machineBlock()),
  };
}

const REGION = /<!-- generated:([a-z-]+) -->\n([\s\S]*?)<!-- \/generated:\1 -->/g;

/** Regions found in a document: name → current text. */
export function docRegions(doc) {
  return Object.fromEntries([...doc.matchAll(REGION)].map((m) => [m[1], m[2].replace(/\n$/, "")]));
}

/** The document with every generated region replaced by today's text. */
export function renderDoc(doc) {
  const gen = generatedRegions();
  return doc.replace(REGION, (_m, name) => `<!-- generated:${name} -->\n${gen[name] ?? `(unknown region ${name})`}\n<!-- /generated:${name} -->`);
}

/** Code citations in the prose: `file.ts`: `fragment`. */
export function citations(doc) {
  return [...doc.matchAll(/`([a-z0-9-]+\.(?:ts|mjs))`: `([^`]+)`/g)].map((m) => ({ file: m[1], fragment: m[2] }));
}

/** Quoted code citations (`file.ts`: `fragment`) removed: they are checked against the engine source separately. */
export function proseOnly(doc) {
  return doc.replace(/`[a-z0-9-]+\.(?:ts|mjs)`: `[^`]+`/g, "⟨code⟩");
}

/**
 * Checks on the hand-written prose, with the quoted code removed first so a quoted `export const X = …;` can never
 * stand in for the prose (review N-1): [{ name, ok, detail }]. Every statement "NAME = value" of the nine engine
 * constants must carry the engine's value (and there must be one); the low-volatility threshold, the gate
 * boundaries and formula, the label table, the evidence floor and the rounding example must match the engine.
 */
export function proseFindings(doc) {
  const flat = proseOnly(doc).replace(/[`*]/g, "").replace(/(\d),(\d{3})/g, "$1$2").replace(/\s+/g, " ");
  const out = [];
  for (const [label, value] of [["NEUTRAL_BAND", NEUTRAL_BAND], ["STRONG_BAND", STRONG_BAND], ["ER_PERIOD", ER_PERIOD], ["ER_GATE_LOW", ER_GATE_LOW], ["ER_GATE_HIGH", ER_GATE_HIGH],
    ["MIN_VALID_VOTING_SHARE", MIN_VALID_VOTING_SHARE], ["LOW_VOLATILITY_PERCENTILE", LOW_VOLATILITY_PERCENTILE], ["ENGINE_BARS", ENGINE_BARS], ["MIN_ENGINE_BARS", MIN_ENGINE_BARS]]) {
    const stated = [...flat.matchAll(new RegExp(`\\b${label}\\s*=\\s*(-?[\\d.]+)`, "g"))].map((m) => Number(m[1].replace(/\.$/, "")));
    const wrong = stated.filter((x) => x !== value);
    out.push({ name: `prose states ${label} = ${value} (outside quoted code)`, ok: stated.length > 0 && wrong.length === 0,
      detail: stated.length ? `prose says ${wrong.join(", ")}` : "not stated outside quoted code" });
  }
  const lv = LOW_VOLATILITY_PERCENTILE.toFixed(2);
  const pct = [...flat.matchAll(/percentile < (\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  out.push({ name: `low-volatility threshold: "percentile < ${lv}"`, ok: pct.length > 0 && pct.every((x) => x === LOW_VOLATILITY_PERCENTILE), detail: `prose says ${pct.join(", ")}` });
  const signed = (x) => (x < 0 ? `−${-x}` : String(x));
  const rounding = `54.5 → ${signed(Math.round(54.5))}, −54.5 → ${signed(Math.round(-54.5))}`;
  out.push({ name: `rounding example as Math.round gives it: "${rounding}"`, ok: flat.includes(rounding), detail: "" });
  const lo = ER_GATE_LOW.toFixed(2);
  const hi = ER_GATE_HIGH.toFixed(2);
  out.push({ name: `gate boundaries: "g = 0 for ER ≤ ${lo}" and "g = 1 for ER ≥ ${hi}"`, ok: flat.includes(`g = 0 for ER ≤ ${lo}`) && flat.includes(`g = 1 for ER ≥ ${hi}`), detail: "" });
  out.push({ name: `gate formula: "g = clamp((ER − ${lo}) / (${hi} − ${lo}), 0, 1)"`, ok: flat.includes(`g = clamp((ER − ${lo}) / (${hi} − ${lo}), 0, 1)`), detail: "" });
  out.push({ name: `labels: ±${NEUTRAL_BAND} and ±${STRONG_BAND} in the label table`, ok: flat.includes(`| ≥ +${STRONG_BAND} | BULLISH | STRONG |`) && flat.includes(`| +${NEUTRAL_BAND} … +${STRONG_BAND - 1} | BULLISH | MODERATE |`)
    && flat.includes(`| −${NEUTRAL_BAND - 1} … +${NEUTRAL_BAND - 1} | NEUTRAL | WEAK |`) && flat.includes(`| ≤ −${STRONG_BAND} | BEARISH | STRONG |`), detail: "" });
  const floor = Math.ceil(SCORING_MATHS.filter((r) => r.voting).length * MIN_VALID_VOTING_SHARE);
  out.push({ name: `suppression floor: fewer than ${floor} of 18`, ok: flat.includes(`fewer than ${floor} of 18`), detail: "" });
  return out;
}

const target = process.argv.indexOf("--write") > 0 ? process.argv[process.argv.indexOf("--write") + 1] : null;
if (target) {
  const before = readFileSync(target, "utf8");
  const after = renderDoc(before);
  writeFileSync(target, after);
  console.log(before === after ? `${target}: already up to date` : `${target}: generated regions rewritten`);
}
