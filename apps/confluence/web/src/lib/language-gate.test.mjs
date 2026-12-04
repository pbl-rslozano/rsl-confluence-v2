// v2.9 (owner, 5 Dec 2026): languages other than English stay hidden until a native speaker certifies them.
// Run: node scripts/run-engine-tests.mjs language-gate.test.mjs
import { releasedLanguage, languageShown, effectiveLanguage, readShowDrafts, writeShowDrafts, DRAFT_LANG_KEY } from "./language-gate.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const cats = {
  en: { "@status": "APPROVED", "@reviewer": "rsLozano (source catalog)" },
  ar: { "@status": "APPROVED", "@reviewer": "rsLozano (tier 1)", "@pendingReview": ["a"] },
  de: { "@status": "MACHINE-CHECKED", "@reviewer": "" },
  fr: { "@status": "CERTIFIED", "@reviewer": "Native Reviewer", "@certifiedAt": "2027-01-10" },
  it: { "@status": "CERTIFIED", "@reviewer": "" },
  es: { "@status": "CERTIFIED", "@reviewer": "Native Reviewer", "@pendingReview": ["x"] },
  pt: { "@status": "DRAFT" },
};
console.log("\n# released languages");
ok("English is always released", releasedLanguage("en", cats));
ok("an owner-approved tier-1 catalog with machine drafts is not released", !releasedLanguage("ar", cats));
ok("machine-checked and draft catalogs are not released", !releasedLanguage("de", cats) && !releasedLanguage("pt", cats));
ok("certified with a named reviewer and nothing pending: released", releasedLanguage("fr", cats));
ok("certified without a named reviewer: not released", !releasedLanguage("it", cats));
ok("certified but with drafts pending review: not released", !releasedLanguage("es", cats));
ok("unknown code: not released", !releasedLanguage("xx", cats));
console.log("\n# shown and effective language");
ok("drafts off: only released languages are shown", languageShown("en", false, cats) && languageShown("fr", false, cats) && !languageShown("de", false, cats) && !languageShown("ar", false, cats));
ok("drafts on: every catalog is shown", ["en", "ar", "de", "pt"].every((c) => languageShown(c, true, cats)) && !languageShown("xx", true, cats));
ok("a stored draft language reads as English while drafts are off", effectiveLanguage("de", false, cats) === "en" && effectiveLanguage("fr", false, cats) === "fr");
ok("a stored draft language is kept while drafts are on", effectiveLanguage("de", true, cats) === "de");
ok("empty or unknown → English", effectiveLanguage("", true, cats) === "en" && effectiveLanguage("xx", true, cats) === "en");
console.log("\n# the per-device switch");
const mem = new Map();
const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
ok("off by default", readShowDrafts(store) === false);
writeShowDrafts(true, store);
ok("on after writing, stored under the key", readShowDrafts(store) === true && mem.get(DRAFT_LANG_KEY) === "1");
writeShowDrafts(false, store);
ok("off again", readShowDrafts(store) === false);
const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
ok("storage that throws reads as off and writing does not throw", readShowDrafts(broken) === false && (writeShowDrafts(true, broken), true));
ok("no storage at all reads as off", readShowDrafts(undefined) === false);
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
