// R10 detail line (review M-12): a failing or timed-out test run names its cause instead of passing lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { r10Detail } from "./checks/r10-detail.mjs";

const out = [
  "> @rsl/confluence-web@2.9.0 test:engine", "  ok   - a", "# fail 0", "267 passed, 0 failed",
  "> @rsl/confluence-web@2.9.0 test:scenario-ledger", "> node scripts/run-engine-tests.mjs scenario-ledger.test.mjs",
  "  ok  - a regime-unreadable bias keeps overall none (strip waits, no ✗)", "  ok   - b",
  "  FAIL - C1: catch-up of 100 pairs x 48 rows never blocks the main thread for more than 100 ms  [largest synchronous block 128.3 ms > 100 ms]",
  "scenario-ledger: 18 passed, 1 failed",
].join("\n");

test("a timeout says so, with the limit, the signal and the suite that was running", () => {
  const d = r10Detail({ code: "ETIMEDOUT", signal: "SIGTERM", stdout: Buffer.from(out) }, 600_000);
  assert.match(d, /^timed out after 600 s \(SIGTERM\)/);
  assert.match(d, /last npm script banner: test:scenario-ledger/);
});

test("a killed run without ETIMEDOUT is still reported as a timeout or kill", () => {
  assert.match(r10Detail({ signal: "SIGKILL", stdout: "" }, 600_000), /^timed out after 600 s \(SIGKILL\)/);
});

test("a failing suite names the failing check, not the passing summary lines", () => {
  const d = r10Detail({ status: 1, stdout: Buffer.from(out) }, 600_000);
  assert.match(d, /^failed in test:scenario-ledger: /);
  assert.match(d, /FAIL - C1: catch-up/);
  assert.doesNotMatch(d, /# fail 0|267 passed, 0 failed|no ✗/);
});

test("a failure without a recognised line falls back to the exit status and the last suite", () => {
  const d = r10Detail({ status: 2, stdout: Buffer.from("> @rsl/confluence-web@2.9.0 test:fx\nsomething broke"), message: "Command failed" }, 600_000);
  assert.match(d, /^failed in test:fx: exit status 2/);
});

test("release check R10 is wired to r10Detail with the same limit as its execSync (review N-3)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(process.env.R10_RELEASE_CHECK || new URL("./release-check.mjs", import.meta.url), "utf8");
  assert.match(src, /^import \{ r10Detail \} from "\.\/checks\/r10-detail\.mjs";$/m);
  const start = src.indexOf("/* R10 — tests */");
  const block = src.slice(start, src.indexOf('check("R10"', start));
  assert.ok(start >= 0 && block.length > 0, "R10 block not found");
  const limit = /execSync\("pnpm -s test", \{[^}]*timeout: ([\d_]+)/.exec(block)?.[1];
  assert.ok(limit, "R10 execSync timeout not found");
  assert.match(block, new RegExp(`catch \\(e\\) \\{ ok = false; detail = r10Detail\\(e, ${limit}\\);`));
});
