// WP38 step 1 — docs/scoring-maths.md cannot drift from the engine.
// Run: node scripts/run-engine-tests.mjs scoring-maths-doc.test.mjs
// Refresh the generated parts: node scripts/gen-scoring-maths-doc.mjs
//
// Checks (review I-2):
//   1. The four generated regions (bloc table, voting table, informational table, machine block) equal what
//      scoring-maths-doc.mjs builds today from the checked table and the engine exports: every cell, formula,
//      warm-up and parameter, exactly.
//   2. Every code citation is `file.ts`: `fragment` and the fragment occurs in that file. No bare line numbers, so a
//      comment-only edit to the engine never breaks the document, and a wrong citation always does.
//   3. The prose states each engine constant and the gate boundaries as the engine has them.
//   4. The config id reproduces from the documented inputs; Confluence v2 is named with its id.
//   5. Brand credit only at the end of the document (CLAUDE.md fixed rule).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NEUTRAL_BAND, STRONG_BAND, MIN_VALID_VOTING_SHARE, LOW_VOLATILITY_PERCENTILE, ER_PERIOD, ER_GATE_LOW, ER_GATE_HIGH,
} from "./indicators.ts";
import { ENGINE_BARS, MIN_ENGINE_BARS, stableStringify, hash64 } from "./engine-config.ts";
import { V2_ENGINE_VERSION, v2ConfigId } from "./confluence-v2.ts";
import { generatedRegions, docRegions, machineBlock, citations } from "./scoring-maths-doc.mjs";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log("  ok   - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? "  [" + extra + "]" : "")); }
};
const HINT = "refresh with node scripts/gen-scoring-maths-doc.mjs (generated parts) or fix the prose";

const DOC = process.env.SCORING_MATHS_DOC || join(process.cwd(), "..", "..", "..", "docs", "scoring-maths.md");
ok("docs/scoring-maths.md exists", existsSync(DOC), DOC);
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

console.log("\n# Generated regions equal the engine's table");
const want = generatedRegions();
const have = docRegions(doc);
for (const [name, text] of Object.entries(want)) {
  const got = have[name];
  if (got === undefined) { ok(`region ${name} present`, false, "missing <!-- generated:" + name + " --> markers"); continue; }
  const a = got.split("\n");
  const b = text.split("\n");
  const i = a.findIndex((l, n) => l !== b[n]);
  const line = i < 0 && a.length !== b.length ? Math.min(a.length, b.length) : i;
  ok(`region ${name} equals the engine (every cell)`, line < 0,
    line < 0 ? "" : `first difference in row ${line}: doc "${(a[line] ?? "").slice(0, 140)}" ≠ engine "${(b[line] ?? "").slice(0, 140)}" — ${HINT}`);
}
ok("no unknown generated region", Object.keys(have).every((n) => n in want), Object.keys(have).join(","));
const block = (() => { try { return JSON.parse(/```json scoring-maths\n([\s\S]*?)\n```/.exec(doc)?.[1] ?? "null"); } catch { return null; } })();
ok("the machine block parses and equals the engine export", JSON.stringify(block) === JSON.stringify(machineBlock()));
ok("config id reproduces from the documented inputs: hash64(stableStringify({ params, behaviour }))",
  !!block && hash64(stableStringify({ params: JSON.parse(block.engine.params), behaviour: block.engine.behaviour })) === block.engine.configId
    && block.engine.configId === "5c30b5c39f5ba3f2");

console.log("\n# Code citations quote the code");
const LIB = join(process.cwd(), "src", "lib");
const cites = citations(doc);
ok("the document cites the code by quoted fragments (at least 60)", cites.length >= 60, String(cites.length));
const bare = [...doc.matchAll(/\b[a-z0-9-]+\.(?:ts|mjs):\d+/g)].map((m) => m[0]);
ok("no bare file:line citations (they go stale on a comment edit)", bare.length === 0, bare.slice(0, 5).join(", "));
const files = {};
for (const c of cites) {
  const path = join(LIB, c.file);
  files[c.file] ??= existsSync(path) ? readFileSync(path, "utf8") : null;
  ok(`${c.file}: "${c.fragment.slice(0, 70)}"`, files[c.file] !== null && files[c.file].includes(c.fragment),
    files[c.file] === null ? "no such file in src/lib" : `fragment not found in ${c.file} — ${HINT}`);
}

console.log("\n# Prose states the engine's constants");
const flat = doc.replace(/[`*]/g, "").replace(/(\d),(\d{3})/g, "$1$2").replace(/\s+/g, " ");
for (const [label, value] of [["NEUTRAL_BAND", NEUTRAL_BAND], ["STRONG_BAND", STRONG_BAND], ["ER_PERIOD", ER_PERIOD], ["ER_GATE_LOW", ER_GATE_LOW], ["ER_GATE_HIGH", ER_GATE_HIGH],
  ["MIN_VALID_VOTING_SHARE", MIN_VALID_VOTING_SHARE], ["LOW_VOLATILITY_PERCENTILE", LOW_VOLATILITY_PERCENTILE], ["ENGINE_BARS", ENGINE_BARS], ["MIN_ENGINE_BARS", MIN_ENGINE_BARS]]) {
  ok(`states ${label} = ${value}`, new RegExp(`${label}\\s*=\\s*${String(value).replace(".", "\\.")}0*(?![\\d.])`).test(flat));
}
const lo = ER_GATE_LOW.toFixed(2);
const hi = ER_GATE_HIGH.toFixed(2);
ok(`gate boundaries: "g = 0 for ER ≤ ${lo}" and "g = 1 for ER ≥ ${hi}"`, flat.includes(`g = 0 for ER ≤ ${lo}`) && flat.includes(`g = 1 for ER ≥ ${hi}`));
ok(`gate formula: "g = clamp((ER − ${lo}) / (${hi} − ${lo}), 0, 1)"`, flat.includes(`g = clamp((ER − ${lo}) / (${hi} − ${lo}), 0, 1)`));
ok(`labels: ±${NEUTRAL_BAND} and ±${STRONG_BAND} in the label table`, flat.includes(`| ≥ +${STRONG_BAND} | BULLISH | STRONG |`) && flat.includes(`| +${NEUTRAL_BAND} … +${STRONG_BAND - 1} | BULLISH | MODERATE |`)
  && flat.includes(`| −${NEUTRAL_BAND - 1} … +${NEUTRAL_BAND - 1} | NEUTRAL | WEAK |`) && flat.includes(`| ≤ −${STRONG_BAND} | BEARISH | STRONG |`));
ok(`suppression floor: fewer than ${Math.ceil(18 * MIN_VALID_VOTING_SHARE)} of 18`, flat.includes(`fewer than ${Math.ceil(18 * MIN_VALID_VOTING_SHARE)} of 18`));
ok("names Confluence v2 as a separate score with its id", doc.includes(V2_ENGINE_VERSION) && doc.includes(v2ConfigId()));

console.log("\n# Brand and organisation details");
const lastSection = doc.lastIndexOf("\n## ");
const firstBrand = doc.indexOf("rsLozano");
ok("brand credit only at the end (after the last section)", firstBrand > lastSection && /\n---\n\nCreated by rsLozano\n?$/.test(doc), `first "rsLozano" at ${firstBrand}, last section at ${lastSection}`);
ok("no organisation details", !/\b(employer|company|department)\b/i.test(doc));

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
