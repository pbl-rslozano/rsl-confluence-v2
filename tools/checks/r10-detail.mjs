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
