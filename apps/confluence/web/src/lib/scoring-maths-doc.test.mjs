// WP38 step 1 — docs/scoring-maths.md cannot drift from the engine.
// Run: node scripts/run-engine-tests.mjs scoring-maths-doc.test.mjs
//      node scripts/run-engine-tests.mjs scoring-maths-doc.test.mjs --print   prints the expected machine-readable block
//
// The document carries one fenced block ```json scoring-maths``` that must equal what the engine exports today:
// engine id and its inputs (ENGINE_PARAMS, behaviour fingerprint), aggregation constants and bloc membership, and
// for every calculator its bloc, parameters, vote rules, warm-up and source line. The readable tables must
// repeat each indicator's vote rules verbatim, and every `file.ts:line` citation must point inside that file.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  VOTING_BLOCS, NEUTRAL_BAND, STRONG_BAND, MIN_VALID_VOTING_SHARE, LOW_VOLATILITY_PERCENTILE, ER_PERIOD, ER_GATE_LOW, ER_GATE_HIGH,
} from "./indicators.ts";
import {
  ENGINE_VERSION, ENGINE_PARAMS, ENGINE_BARS, MIN_ENGINE_BARS, engineConfigId, behaviourFingerprint, stableStringify, hash64,
} from "./engine-config.ts";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2.ts";
import { SCORING_MATHS } from "./scoring-maths.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};

const LIB = join(process.cwd(), "src", "lib");
const lineOf = (file, needle) => readFileSync(join(LIB, file), "utf8").split("\n").findIndex((l) => l.includes(needle)) + 1;

/** The block the document must carry, built from the live engine. */
function expectedBlock() {
  const behaviour = behaviourFingerprint();
  return {
    engine: {
      version: ENGINE_VERSION,
      configId: engineConfigId(),
      params: stableStringify(ENGINE_PARAMS),
      behaviour,
    },
    aggregation: {
      votingBlocs: VOTING_BLOCS.map((bloc) => ({
        bloc,
        weight: bloc === "meanReversion" ? "1 - g" : "1",
        members: SCORING_MATHS.filter((r) => r.voting && r.bloc === bloc).map((r) => r.id),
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
      id: r.id,
      name: r.name,
      bloc: r.bloc,
      voting: r.voting,
      params: Object.fromEntries(r.params.map((p) => [p.name, p.value])),
      bull: r.bull?.text ?? null,
      bear: r.bear?.text ?? null,
      minBars: r.minBars,
      source: `indicators.ts:${lineOf("indicators.ts", `export function ${r.fn}(`)}`,
    })),
    confluenceV2: { version: V2_ENGINE_VERSION, configId: v2ConfigId() },
  };
}

const expected = expectedBlock();
if (process.argv.includes("--print")) {
  console.log("```json scoring-maths\n" + JSON.stringify(expected, null, 1).replace(/\{\n\s*("id"[^]*?)\n\s*\}/g, (_m, inner) => `{ ${inner.split(/,\n\s*/).join(", ")} }`) + "\n```");
}

const DOC = join(process.cwd(), "..", "..", "..", "docs", "scoring-maths.md");
ok("docs/scoring-maths.md exists", existsSync(DOC), DOC);
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";
const m = /```json scoring-maths\n([\s\S]*?)\n```/.exec(doc);
ok("the document has one ```json scoring-maths``` block", !!m && doc.split("```json scoring-maths").length === 2);
let block = null;
try { block = m ? JSON.parse(m[1]) : null; } catch (e) { ok("the block is valid JSON", false, e.message); }

const diff = (a, b, path = "$") => {
  if (Object.is(a, b)) return "";
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return `${path}: doc ${JSON.stringify(a)} ≠ engine ${JSON.stringify(b)}`;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) { const d = diff(a[k], b[k], `${path}.${k}`); if (d) return d; }
  return "";
};

console.log("\n# Machine-readable block = live engine");
if (block) {
  for (const part of ["engine", "aggregation", "indicators", "confluenceV2"]) {
    const d = diff(block[part], expected[part], part);
    ok(`${part} matches the engine`, !d, d + (d ? " — run with --print for the expected block" : ""));
  }
  ok("config id reproduces from the documented inputs: hash64(stableStringify({ params, behaviour }))",
    hash64(stableStringify({ params: JSON.parse(block.engine.params), behaviour: block.engine.behaviour })) === block.engine.configId
      && block.engine.configId === "5c30b5c39f5ba3f2");
}

console.log("\n# Readable tables repeat the rules");
const tableRows = doc.split("\n").filter((l) => l.startsWith("| "));
for (const r of SCORING_MATHS) {
  const row = tableRows.find((l) => l.includes(`| ${r.name} |`) || l.includes(`| **${r.name}** |`));
  ok(`${r.id}: a table row names "${r.name}"`, !!row);
  if (!row) continue;
  for (const rule of [r.bull, r.bear, r.valid]) if (rule) ok(`${r.id}: row repeats "${rule.text}"`, row.includes(rule.text), row.slice(0, 160));
  for (const p of r.params) ok(`${r.id}: row gives ${p.name} = ${p.value}`, row.includes(String(p.value)));
}
for (const [label, value] of [["NEUTRAL_BAND", NEUTRAL_BAND], ["STRONG_BAND", STRONG_BAND], ["ER_PERIOD", ER_PERIOD], ["ER_GATE_LOW", ER_GATE_LOW], ["ER_GATE_HIGH", ER_GATE_HIGH],
  ["MIN_VALID_VOTING_SHARE", MIN_VALID_VOTING_SHARE], ["LOW_VOLATILITY_PERCENTILE", LOW_VOLATILITY_PERCENTILE], ["ENGINE_BARS", ENGINE_BARS], ["MIN_ENGINE_BARS", MIN_ENGINE_BARS]]) {
  ok(`text states ${label} = ${value}`, new RegExp(`${label}\\s*=\\s*${String(value).replace(".", "\\.")}0*(?![\\d.])`).test(doc.replace(/[`*]/g, "").replace(/(\d),(\d{3})/g, "$1$2")));
}
ok("names Confluence v2 as a separate score with its id", doc.includes(V2_ENGINE_VERSION) && doc.includes(v2ConfigId()));
ok("no organisation details: only the personal brand", !/\b(employer|company|department)\b/i.test(doc));

console.log("\n# Citations point inside their files");
const cites = [...doc.matchAll(/\b([a-z0-9-]+\.(?:ts|mjs)):(\d+)(?:[-–](\d+))?/g)];
ok("the document cites file:line", cites.length >= 20, String(cites.length));
for (const c of cites) {
  const file = c[1];
  const path = join(LIB, file);
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").length : 0;
  const a = Number(c[2]);
  const b = c[3] ? Number(c[3]) : a;
  ok(`${c[0]} is inside ${file}`, lines > 0 && a >= 1 && b >= a && b <= lines, `${file} has ${lines} lines`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
