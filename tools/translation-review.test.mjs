// Tests for release check R25 (tools/checks/translation-review.mjs; final review I-1, redefined by WP44 / ADR-0030).
// R25 is the release gate for what users see by default: a RELEASE fails when a language offered by default (the rule of
// lib/language-gate.ts: English, or CERTIFIED with a named reviewer and nothing pending) is not truly certified, or when a
// catalog claims CERTIFIED without a named reviewer. Pending strings in a hidden catalog (Arabic: withdrawn, owner 14 Dec
// 2026) are reported as a count and never block. A normal (merge) run reports and does not fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = async () => (await import("./checks/translation-review.mjs").catch(() => ({}))).checkTranslationReview;

/** A fixture tree: en (source), ar (the given catalog), ja (machine-checked) and any `extra` catalogs by code. */
function fixture(ar, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "r25-"));
  const dir = join(root, "apps/confluence/web/src/rsl/i18n");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "en.json"), JSON.stringify({ "@status": "APPROVED", "@reviewer": "rsLozano (source catalog)", "a.one": "One", "b.two": "Two" }));
  writeFileSync(join(dir, "ar.json"), JSON.stringify(ar));
  writeFileSync(join(dir, "ja.json"), JSON.stringify({ "@status": "MACHINE-CHECKED", "a.one": "One", "b.two": "Two" }));
  for (const [code, cat] of Object.entries(extra)) writeFileSync(join(dir, `${code}.json`), JSON.stringify(cat));
  return root;
}
const AR_PENDING = { "@status": "APPROVED", "@reviewer": "rsLozano (tier 1)", "@pendingReview": ["a.one", "b.two"], "a.one": "واحد", "b.two": "اثنان" };
const CERT = { "@status": "CERTIFIED", "@reviewer": "Native Reviewer", "@reviewerGithub": "native-rev", "@certifiedAt": "2027-01-10", "a.one": "Eins", "b.two": "Zwei" };

test("R25 release passes when only a hidden catalog (ar, withdrawn) has pending strings, and reports the count", async () => {
  const check = await load();
  assert.equal(typeof check, "function", "checkTranslationReview exported");
  const root = fixture(AR_PENDING);
  try {
    const r = check(root, { release: true });
    assert.equal(r.ok, true, r.findings.join("; "));
    assert.deepEqual(r.findings, []);
    assert.match(r.summary, /ar 2 pending/);
    assert.match(r.summary, /hidden/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release passes with a properly certified language offered by default next to a hidden one", async () => {
  const check = await load();
  const root = fixture(AR_PENDING, { de: CERT });
  try {
    const r = check(root, { release: true });
    assert.equal(r.ok, true, r.findings.join("; "));
    assert.match(r.summary, /de/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release fails when a catalog claims CERTIFIED but still has pending strings", async () => {
  const check = await load();
  const root = fixture(AR_PENDING, { de: { ...CERT, "@pendingReview": ["a.one"] } });
  try {
    const r = check(root, { release: true });
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /de: CERTIFIED but 1 strings pending native-speaker review/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release fails when a catalog claims CERTIFIED without a named reviewer", async () => {
  const check = await load();
  for (const reviewer of [undefined, "", "   "]) {
    const cat = { ...CERT }; if (reviewer === undefined) delete cat["@reviewer"]; else cat["@reviewer"] = reviewer;
    const root = fixture(AR_PENDING, { de: cat });
    try {
      const r = check(root, { release: true });
      assert.equal(r.ok, false, `reviewer ${JSON.stringify(reviewer)}`);
      assert.match(r.findings.join(" "), /de: claims CERTIFIED without a named reviewer/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test("R25 release fails when a language offered by default is not certified (the gate's rule drifted)", async () => {
  const check = await load();
  const root = fixture(AR_PENDING);
  try {
    // A loosened gate that offers Arabic and the machine-checked ja by default: both are uncertified.
    const r = check(root, { release: true, released: (code) => true });
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /ar: offered by default but not CERTIFIED with a named reviewer and nothing pending/);
    assert.match(r.findings.join(" "), /ja: offered by default but not CERTIFIED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// WP44 review I-1: the app and R25 must evaluate the rule on the same data (raw @metadata, never stringified).
const REL = join(ROOT, "apps/confluence/web/src/lib/language-release.mjs");
const I18N = join(ROOT, "apps/confluence/web/src/rsl/i18n");
const rawCatalogs = () => Object.fromEntries(readdirSync(I18N).filter((f) => f.endsWith(".json")).map((f) => [f.replace(/\.json$/, ""), JSON.parse(readFileSync(join(I18N, f), "utf8"))]));

test("catalogMeta keeps @metadata raw (arrays stay arrays), unlike the message transform", async () => {
  const { catalogMeta } = await import(REL);
  assert.equal(typeof catalogMeta, "function");
  const meta = catalogMeta({ de: { "@status": "CERTIFIED", "@reviewer": "N", "@pendingReview": ["a"], "a": "x" } });
  assert.deepEqual(meta.de["@pendingReview"], ["a"]);
  assert.equal(meta.de.a, undefined, "messages are not metadata");
});

test("a CERTIFIED catalog with a reviewer and pending strings is NOT offered by the app's data and fails R25 (same answer)", async () => {
  const { catalogMeta, releasedLanguage } = await import(REL);
  const check = await load();
  const de = { ...CERT, "@pendingReview": ["a.one"] };
  const root = fixture(AR_PENDING, { de });
  try {
    assert.equal(releasedLanguage("de", catalogMeta({ en: {}, de })), false);
    const r = check(root, { release: true });
    assert.equal(r.ok, false);
    assert.ok(!r.offered.includes("de"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("on the real catalogs R25's offered languages equal what the app's gate shows by default", async () => {
  const { catalogMeta, releasedLanguage } = await import(REL);
  const check = await load();
  const raw = rawCatalogs();
  const meta = catalogMeta(raw);
  const app = Object.keys(raw).filter((c) => c !== "en" && releasedLanguage(c, meta)).sort();
  assert.deepEqual([...check(ROOT, { release: false }).offered].sort(), app);
});

test("the app gives the language gate the raw metadata map, not the stringified messages", () => {
  const cats = readFileSync(join(ROOT, "apps/confluence/web/src/rsl/i18n/catalogs.ts"), "utf8");
  assert.match(cats, /export const CATALOG_META\b[^=]*= catalogMeta\(/);
  for (const f of ["rsl/boot.ts", "rsl/RslContext.tsx", "rsl/components/LanguageMenu.tsx"]) {
    const src = readFileSync(join(ROOT, "apps/confluence/web/src", f), "utf8");
    assert.doesNotMatch(src, /(languageShown|effectiveLanguage|releasedLanguage)\([^)]*\bCATALOGS\b/, f);
    assert.match(src, /CATALOG_META/, f);
  }
  const src = readFileSync(join(ROOT, "tools/checks/translation-review.mjs"), "utf8");
  assert.match(src, /language-release\.mjs/);
});

test("R25 summary does not call a drifted offered language certified", async () => {
  const check = await load();
  const root = fixture(AR_PENDING);
  try {
    const r = check(root, { release: false, released: () => true });
    assert.doesNotMatch(r.summary, /ar \(certified\)/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 merge mode reports pending strings but does not fail, even for a bad certified claim", async () => {
  const check = await load();
  const root = fixture(AR_PENDING, { de: { ...CERT, "@reviewer": "" } });
  try {
    const r = check?.(root, { release: false });
    assert.equal(r?.ok, true);
    assert.match(r?.summary ?? "", /ar 2 pending/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release passes once every flag is cleared", async () => {
  const check = await load();
  const root = fixture({ "@status": "APPROVED", "a.one": "واحد", "b.two": "اثنان" });
  try {
    assert.equal(check?.(root, { release: true })?.ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 is wired: release-check runs it, and CI passes --release only on release builds", () => {
  const rc = readFileSync(join(ROOT, "tools/release-check.mjs"), "utf8");
  assert.match(rc, /checkTranslationReview\(ROOT, \{ release: process\.argv\.includes\("--release"\) \}\)/);
  const yml = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
  const step = yml.split("\n").find((l) => l.includes("node tools/release-check.mjs --with-tests")) ?? "";
  assert.match(step, /startsWith\(github\.ref, 'refs\/tags\/v'\)/, step);
  assert.match(step, /'--release'/, step);
});

// 2.8.0 owner waiver (ADR-0020, owner decision 17 Nov 2026): with --release, R25 still measures the pending strings and
// passes only on a machine-readable waiver (tools/r25-waiver.json) for exactly this app version whose ADR exists.
// Removing the waiver, changing the version or deleting the ADR re-blocks the release.
const loadWaiver = async () => (await import("./checks/translation-review.mjs").catch(() => ({}))).applyR25Waiver;
const ADR = "docs/adr/0020-release-2.8.0-translations-pending-review.md";
const ADR_TEXT = "# ADR-0020 — Release 2.8.0 with tier-1 translations pending native review (owner waiver)\n";
function waived({ version = "2.8.0", adr = true, waiver = true, adrText = ADR_TEXT } = {}) {
  const root = fixture(AR_PENDING, { de: { ...CERT, "@pendingReview": ["a.one", "b.two"] } });
  if (adr) { mkdirSync(join(root, "docs/adr"), { recursive: true }); writeFileSync(join(root, ADR), adrText); }
  if (waiver) {
    mkdirSync(join(root, "tools"), { recursive: true });
    writeFileSync(join(root, "tools/r25-waiver.json"), JSON.stringify({ version, adr: ADR, owner: "rsLozano", date: "2026-11-17", reason: "drafts ship" }));
  }
  return root;
}
async function r25(root, version = "2.8.0") {
  const check = await load();
  const apply = await loadWaiver();
  assert.equal(typeof apply, "function", "applyR25Waiver exported");
  return apply(root, check(root, { release: true }), { version });
}

test("R25 release + matching owner waiver: passes, says WAIVED and still reports the pending count", async () => {
  const root = waived();
  try {
    const r = await r25(root);
    assert.equal(r.ok, true, r.findings?.join("; "));
    assert.equal(r.waived, true);
    assert.match(r.summary, /^WAIVED/);
    assert.match(r.summary, /de 2 pending/);
    assert.match(r.summary, /ADR-0020|0020-release-2\.8\.0/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release + waiver for another version: fails as before", async () => {
  const root = waived({ version: "2.7.0" });
  try {
    const r = await r25(root);
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /de: CERTIFIED but 2 strings pending native-speaker review/);
    assert.match(r.findings.join(" "), /waiver is for 2\.7\.0, not 2\.8\.0/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release with the waiver file removed: fails as before", async () => {
  const root = waived({ waiver: false });
  try {
    const r = await r25(root);
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /de: CERTIFIED but 2 strings pending native-speaker review/);
    assert.doesNotMatch(r.summary ?? "", /WAIVED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release with the waiver's ADR missing: fails as before", async () => {
  const root = waived({ adr: false });
  try {
    const r = await r25(root);
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /ADR .*0020.* not found/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release with no offered language uncertified passes (hidden ar pending) without a waiver and never says WAIVED", async () => {
  const check = await load();
  const apply = await loadWaiver();
  const root = fixture(AR_PENDING);
  try {
    const r = apply?.(root, check(root, { release: true }), { version: "2.8.0" });
    assert.equal(r?.ok, true);
    assert.doesNotMatch(r?.summary ?? "", /WAIVED/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 waiver is wired into release-check for --release runs, against the root package version", () => {
  const rc = readFileSync(join(ROOT, "tools/release-check.mjs"), "utf8");
  assert.match(rc, /applyR25Waiver\(ROOT, r, \{ version: ver \}\)/);
});

// Review M3: the waiver's ADR must be the waiver's record: it names the waiver's version and says "owner waiver".
test("R25 release with a waiver pointing at an unrelated ADR (ADR-0003): fails", async () => {
  const root = waived({ adrText: readFileSync(join(ROOT, "docs/adr/0003-network-allowlist.md"), "utf8") });
  try {
    const r = await r25(root);
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /does not record an owner waiver for 2\.8\.0/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("R25 release with an ADR that records a waiver for another version: fails", async () => {
  const root = waived({ adrText: "# ADR-0099 — Release 2.7.0 (owner waiver)\n" });
  try {
    assert.equal((await r25(root)).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the real ADR-0020 names 2.8.0 and the owner waiver", () => {
  const w = JSON.parse(readFileSync(join(ROOT, "tools/r25-waiver.json"), "utf8"));
  const adr = readFileSync(join(ROOT, w.adr), "utf8");
  assert.ok(adr.includes(w.version) && /owner waiver/i.test(adr));
});

// Review M4: a waived pass must not claim that nothing is pending.
test("R25 label: waived passes say so; the unwaived label is unchanged", async () => {
  const root = waived();
  try {
    const r = await r25(root);
    assert.equal(r.label, "Translations offered by default: release waived by owner (not certified by a native speaker)");
    assert.doesNotMatch(r.label, /are certified/);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const none = waived({ waiver: false });
  try {
    assert.equal((await r25(none)).label, "Translations offered by default are certified (hidden languages may have strings pending review)");
  } finally { rmSync(none, { recursive: true, force: true }); }
  const rc = readFileSync(join(ROOT, "tools/release-check.mjs"), "utf8");
  assert.match(rc, /check\("R25", w\.label, w\.ok/);
});

// WP44 review I-3: the waiver names what it waives, and never covers CLAUDE.md's fixed rule or an uncertified default language.
function waiverRoot(extra, released) {
  const root = fixture(AR_PENDING, extra);
  mkdirSync(join(root, "docs/adr"), { recursive: true }); writeFileSync(join(root, ADR), ADR_TEXT);
  mkdirSync(join(root, "tools"), { recursive: true });
  writeFileSync(join(root, "tools/r25-waiver.json"), JSON.stringify({ version: "2.8.0", adr: ADR, owner: "rsLozano", date: "2026-11-17", reason: "drafts ship" }));
  return root;
}
test("the WAIVED summary names the finding that was waived, not the hidden ar count", async () => {
  const root = waiverRoot({ de: { ...CERT, "@pendingReview": ["a.one"] } });
  try {
    const r = await r25(root);
    assert.equal(r.waived, true);
    assert.match(r.summary, /^WAIVED — de: CERTIFIED but 1 strings pending/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("CERTIFIED without a named reviewer is never waivable (CLAUDE.md fixed rule)", async () => {
  const root = waiverRoot({ de: { ...CERT, "@reviewer": "" } });
  try {
    const r = await r25(root);
    assert.equal(r.ok, false);
    assert.equal(r.waived, false);
    assert.match(r.findings.join(" "), /de: claims CERTIFIED without a named reviewer/);
    assert.match(r.findings.join(" "), /cannot be waived/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("a language offered by default but uncertified is not waivable either", async () => {
  const root = waiverRoot({});
  try {
    const check = await load();
    const apply = await loadWaiver();
    const r = apply(root, check(root, { release: true, released: () => true }), { version: "2.8.0" });
    assert.equal(r.ok, false);
    assert.match(r.findings.join(" "), /cannot be waived/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
