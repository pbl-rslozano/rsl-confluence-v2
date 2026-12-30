// v2.11 (WP48): Help Centre search over the manual's sections and the FAQ.
// Run: npm run test:help-search   (node scripts/run-engine-tests.mjs help-search.test.mjs)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildIndex, markParts, search, sections } from "./help-search.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};

try {
  const content = JSON.parse(readFileSync(join(process.cwd(), "src", "lib", "help-content.generated.json"), "utf8"));
  const idx = buildIndex(content);
  const toc = sections(content.manual.blocks);
  ok("contents list: the manual's ## headings in order, with ids", toc.length >= 20 && toc[0].id && toc.some((s) => s.id === "12-paper-trading" && s.title === "12. Paper trading"), JSON.stringify(toc.slice(0, 3)));

  const k = search(idx, "kill switch");
  ok("finds a manual term (kill switch → a paper-trading section)", k.some((r) => r.kind === "manual" && /lock|risk|paper/i.test(r.title)), JSON.stringify(k.slice(0, 3)));
  ok("finds an FAQ term (passphrase → the cloud-backup question)", search(idx, "passphrase").some((r) => r.kind === "faq" && /passphrase/i.test(r.title)));
  const s = search(idx, "SmartScreen");
  ok("case-insensitive, and the snippet contains the match", s.length > 0 && s.every((r) => /smartscreen/i.test(r.snippet)), JSON.stringify(s[0]));
  ok("fewer than 2 characters → no results", search(idx, "k").length === 0 && search(idx, " ").length === 0);
  ok("at most 50 results", search(idx, "the").length <= 50 && search(idx, "the").length > 0);
  ok("FAQ hits come before manual hits", (() => { const r = search(idx, "backup"); const f = r.findIndex((x) => x.kind === "manual"); return r.slice(f).every((x) => x.kind === "manual") && r[0].kind === "faq"; })());
  ok("regex characters are searched literally", search(idx, "(v2.8)").length > 0 && search(idx, ".*").length === 0);
  // Final review I-3: search matches are highlighted (spec: "matches highlighted").
  const mp = markParts("Set a Passphrase, then type the passphrase again", "passphrase");
  ok("markParts marks every case-insensitive match and keeps the text", mp.map((p) => p.text).join("") === "Set a Passphrase, then type the passphrase again"
    && mp.filter((p) => p.mark).map((p) => p.text).join("|") === "Passphrase|passphrase", JSON.stringify(mp));
  ok("markParts treats the query literally and ignores < 2 characters", markParts("a+b (c)", "+b (").filter((p) => p.mark).length === 1
    && markParts("abc", "a").every((p) => !p.mark), JSON.stringify(markParts("a+b (c)", "+b (")));
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`help-search: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
