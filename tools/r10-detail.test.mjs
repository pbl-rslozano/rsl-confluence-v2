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

/* v2.10 (WP43 review m-1, m-2): `pnpm test` is tools/run-suites.mjs — steps run in parallel, a step's banner is printed
   when it ends, starts are announced at once, failing blocks come last after a marker. */
const runnerOut = [
  "# run-suites: start apps/confluence/web#test:engine",
  "# run-suites: start apps/confluence/web#test:noise",
  "", "> @rsl/confluence-web@2.9.0 test:engine", "> node scripts/run-engine-tests.mjs", "", "  ok   - a",
  "Error: this line is printed by a passing suite", "# run-suites: apps/confluence/web#test:engine — ok in 2.1 s",
  "# run-suites: start apps/confluence/web#test:upbit",
].join("\n");

test("runner output: a timeout names the steps started and not finished, not the last banner", () => {
  const d = r10Detail({ code: "ETIMEDOUT", signal: "SIGTERM", stdout: Buffer.from(runnerOut) }, 600_000);
  assert.match(d, /^timed out after 600 s \(SIGTERM\); still running: apps\/confluence\/web#test:noise, apps\/confluence\/web#test:upbit$/);
});

test("runner output: the runner's own deadline is reported as a timeout with the steps it stopped", () => {
  const out = `${runnerOut}\nrun-suites: deadline of 590.0 s reached — stopped: apps/confluence/web#test:noise, apps/confluence/web#test:upbit\n`
    + "run-suites: 1 of 85 steps passed, 2 failed (apps/confluence/web#test:noise, apps/confluence/web#test:upbit), 82 not started · 590.0 s wall\n";
  const d = r10Detail({ status: 1, stdout: Buffer.from(out) }, 600_000);
  assert.match(d, /^timed out: the runner's deadline of 590\.0 s was reached; stopped: apps\/confluence\/web#test:noise, apps\/confluence\/web#test:upbit$/);
});

test("runner output: a failure quotes only the failing blocks, and names the failing steps", () => {
  const out = `${runnerOut}\n# run-suites: apps/confluence/web#test:upbit — ok in 60.0 s\n# run-suites: failed steps follow\n\n`
    + "> @rsl/confluence-web@2.9.0 test:noise\n> node scripts/run-engine-tests.mjs noise.test.mjs\n\n  FAIL - labelled ≤ 7% (got 8.10%)\n# run-suites: apps/confluence/web#test:noise — exit 1 in 140.0 s\n"
    + "\nrun-suites: 2 of 3 steps passed, 1 failed (apps/confluence/web#test:noise) · 150.0 s wall\n";
  const d = r10Detail({ status: 1, stdout: Buffer.from(out) }, 600_000);
  assert.match(d, /^failed in apps\/confluence\/web#test:noise: FAIL - labelled ≤ 7% \(got 8\.10%\)$/);
  assert.doesNotMatch(d, /passing suite/);
});

test("release check R10 gives the runner a deadline below its own limit (review m-1)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(process.env.R10_RELEASE_CHECK || new URL("./release-check.mjs", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("/* R10 — tests */"), src.indexOf('check("R10"', src.indexOf("/* R10 — tests */")));
  const limit = Number(/timeout: ([\d_]+)/.exec(block)?.[1].replaceAll("_", ""));
  const deadline = Number(/RUN_SUITES_DEADLINE_MS: String\(([\d_]+)\)/.exec(block)?.[1].replaceAll("_", ""));
  assert.ok(deadline > 0 && deadline <= limit - 5_000, `deadline ${deadline} vs limit ${limit}`);
});
