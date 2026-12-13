// v2.10 (WP39, audit M-2): the report checksum — SHA-256 of the canonical JSON with the hash field left out.
// It shows whether a report changed since it was made; anyone who edits the file can recompute it (integrity, not proof).
// Run: node scripts/run-engine-tests.mjs report-hash.test.mjs
import { createHash } from "node:crypto";
import { sha256Hex, reportChecksum, withChecksum, verifyReport, REPORT_HASH_FIELD } from "./report-hash.ts";
import { stableStringify } from "./engine-config.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const nodeSha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

console.log("\n# SHA-256");
ok("empty string", sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", sha256Hex(""));
ok("abc", sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256Hex("abc"));
ok("two-block message (448 bits)", sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") === "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
{
  const samples = ["paper trading · not financial advice", "تقرير", "日本語のレポート", "😀 emoji", "x".repeat(55), "y".repeat(56), "z".repeat(64), "w".repeat(1000)];
  ok("UTF-8 and padding edges match node:crypto", samples.every((s) => sha256Hex(s) === nodeSha(s)), samples.filter((s) => sha256Hex(s) !== nodeSha(s)).join("|"));
}

console.log("\n# checksum of the canonical JSON, hash field excluded");
const doc = { schema: "rsl-report", version: 1, kind: "forward-test", pairs: ["BTCUSDT", "ETHUSDT"], verdict: { status: "failed", closed: 12 }, results: [{ netPct: -1.25 }, { netPct: 0.5 }] };
const signed = withChecksum(doc);
ok("hash field name is sha256", REPORT_HASH_FIELD === "sha256");
ok("withChecksum adds a 64-hex sha256", /^[0-9a-f]{64}$/.test(signed.sha256), signed.sha256);
ok("checksum = SHA-256 of stableStringify without the hash field", signed.sha256 === nodeSha(stableStringify(doc)));
ok("the hash field itself is excluded", reportChecksum(signed) === reportChecksum(doc));
ok("a fresh report verifies", verifyReport(JSON.stringify(signed, null, 2)).status === "ok");
{
  // Key order does not matter (canonical JSON).
  const reordered = { verdict: { closed: 12, status: "failed" }, results: signed.results, sha256: signed.sha256, pairs: signed.pairs, kind: signed.kind, version: 1, schema: "rsl-report" };
  ok("canonical: key order independent", reportChecksum(reordered) === signed.sha256 && verifyReport(JSON.stringify(reordered)).status === "ok");
  ok("formatting (indentation) does not matter", verifyReport(JSON.stringify(signed)).status === "ok");
}
{
  // A one-byte edit of the content fails verification.
  const text = JSON.stringify(signed, null, 2);
  const edited = text.replace('"failed"', '"failec"'); // one byte
  ok("edit is one byte", edited.length === text.length && [...text].filter((ch, i) => ch !== edited[i]).length === 1);
  const v = verifyReport(edited);
  ok("a one-byte edit fails verification (changed)", v.status === "changed", JSON.stringify(v));
  const num = text.replace('"netPct": -1.25', '"netPct": -1.26');
  ok("a one-digit number edit fails verification", num !== text && verifyReport(num).status === "changed");
  // A digit beyond 8 significant digits would be lost by stableStringify's rounding; it still counts as a change.
  const precise = text.replace('"netPct": 0.5', '"netPct": 0.500000001');
  ok("an edit hidden below the canonical precision still fails", precise !== text && verifyReport(precise).status === "changed");
}
{
  // The stated limit: whoever edits the file can recompute the checksum, and then it verifies.
  const forged = { ...signed, verdict: { status: "passed", closed: 40 } };
  ok("edit without a new hash → changed", verifyReport(JSON.stringify(forged)).status === "changed");
  const recomputed = withChecksum(forged);
  ok("edit plus a recomputed hash → ok (integrity check, not proof)", verifyReport(JSON.stringify(recomputed)).status === "ok" && recomputed.sha256 !== signed.sha256);
}
{
  ok("not JSON → invalid", verifyReport("{nope").status === "invalid");
  ok("JSON without a checksum → noChecksum", verifyReport(JSON.stringify(doc)).status === "noChecksum");
  ok("a malformed checksum → noChecksum", verifyReport(JSON.stringify({ ...doc, sha256: "abc" })).status === "noChecksum");
  ok("an array or a number is not a report → invalid", verifyReport("[1,2]").status === "invalid" && verifyReport("42").status === "invalid");
  const v = verifyReport(JSON.stringify(signed));
  ok("verify returns the expected and the computed checksum", v.expected === signed.sha256 && v.actual === signed.sha256);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
