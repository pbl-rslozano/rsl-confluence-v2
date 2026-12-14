/**
 * r10-detail.mjs — the detail line of release check R10 (v2.10, WP38 review M-12). Reporting only: R10 still fails
 * on any failing test and on a run longer than its limit; this names the cause instead of the first lines that
 * merely contain "fail" (such as "# fail 0").
 *
 *   r10Detail(error, limitMs)   error = what execSync threw for `pnpm -s test`
 */
const FAILING = /FAIL -|^not ok\b|^✗|\b[1-9]\d* failed\b|^# fail [1-9]|Error:/;

export function r10Detail(error, limitMs) {
  const out = String(error?.stdout ?? "");
  if (out.includes("# run-suites: start ")) return runnerDetail(error, out, limitMs);
  const lines = out.split("\n");
  // npm prints "> <package>@<version> <script>" before each script it runs.
  const suite = lines.map((l) => /^> \S+@\S+ (test(?::[\w-]+)?)\s*$/.exec(l.trim())?.[1]).filter(Boolean).pop();
  const where = suite ? ` in ${suite}` : "";
  if (error?.code === "ETIMEDOUT" || error?.signal) {
    return `timed out after ${Math.round(limitMs / 1000)} s (${error.signal ?? error.code})${suite ? `; last npm script banner: ${suite} (later steps run without banners)` : ""}`;
  }
  const failing = lines.map((l) => l.trim()).filter((l) => FAILING.test(l)).slice(0, 4);
  return `failed${where}: ${failing.length ? failing.join(" | ") : `exit status ${error?.status ?? "?"} (${String(error?.message ?? "").split("\n")[0]})`}`;
}

/**
 * v2.10 (WP43 review m-1, m-2): `pnpm test` is tools/run-suites.mjs. Steps run in parallel and a step's banner is printed
 * when it ends, so the last banner is not the running suite: the runner announces each start ("# run-suites: start
 * <id>") and ends each step with "# run-suites: <id> — ok|exit …"; failing blocks follow "# run-suites: failed steps
 * follow"; its own deadline prints "run-suites: deadline of … reached — stopped: <ids>".
 */
function runnerDetail(error, out, limitMs) {
  const lines = out.split("\n");
  const started = lines.map((l) => /^# run-suites: start (.+)$/.exec(l)?.[1]).filter(Boolean);
  const ended = new Set(lines.map((l) => /^# run-suites: (.+) — (?:ok|exit \S+|stopped at the deadline \(exit \S+\)) in [\d.]+ s$/.exec(l)?.[1]).filter(Boolean));
  const deadline = lines.map((l) => /^run-suites: deadline of ([\d.]+ s) reached — stopped: (.*)$/.exec(l)).find(Boolean);
  if (deadline) return `timed out: the runner's deadline of ${deadline[1]} was reached; stopped: ${deadline[2]}`;
  if (error?.code === "ETIMEDOUT" || error?.signal) {
    const open = started.filter((id) => !ended.has(id));
    return `timed out after ${Math.round(limitMs / 1000)} s (${error.signal ?? error.code})${open.length ? `; still running: ${open.join(", ")}` : ""}`;
  }
  const marker = out.lastIndexOf("# run-suites: failed steps follow");
  const failing = (marker >= 0 ? out.slice(marker) : out).split("\n");
  const ids = /failed \(([^)]*)\)/.exec(lines.filter((l) => /^run-suites: \d+ of \d+ steps passed/.test(l)).pop() ?? "")?.[1];
  const quoted = failing.map((l) => l.trim()).filter((l) => FAILING.test(l) && !/^(?:# )?run-suites: /.test(l)).slice(0, 4);
  return `failed${ids ? ` in ${ids}` : ""}: ${quoted.length ? quoted.join(" | ") : `exit status ${error?.status ?? "?"} (${String(error?.message ?? "").split("\n")[0]})`}`;
}
