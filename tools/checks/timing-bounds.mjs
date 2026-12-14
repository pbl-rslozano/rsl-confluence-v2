/**
 * timing-bounds.mjs — finds assertions that put an UPPER bound on elapsed wall-clock time in a test file (v2.10, WP43
 * review m-3). `pnpm test` (tools/run-suites.mjs) runs such suites alone, after the parallel phase; its test fails when a
 * parallel step has one, so a new time budget cannot silently run under CPU contention.
 *
 * A heuristic over the source: clock reads (performance.now(), Date.now(), process.hrtime, or a helper wrapping one)
 * are "stamps"; a value computed by subtracting from a stamp — or derived from such a value, or returned by a block or
 * lag monitor — is a "duration". An `ok(…)` / `assert…(…)` line that compares a duration from below (`d < x`, `x > d`)
 * or an inline `Date.now() - t0 < x` is reported. Lower bounds (`d >= x`) and timings that are only printed are not.
 *
 *   timingUpperBounds(source) → ["<line>: <text>", …]
 */
export function timingUpperBounds(src) {
  const CLOCK = /performance\.now\(\)|Date\.now\(\)|process\.hrtime(?:\.bigint)?\(\)/;
  if (!CLOCK.test(src)) return [];
  const code = src.replace(/\/\/[^\n]*/g, "");
  const stmts = code.split(/[;\n]/);
  const decl = (s) => /^\s*(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|([A-Za-z_$][\w$]*)\s*\+=)\s*([^]*)$/.exec(s.replace(/^\s*(?:for|if)\s*\([^)]*\)\s*/, "").replace(/^[{}\s]+/, ""));
  const stamps = new Set(), durations = new Set();
  const word = (n) => new RegExp(`\\b${n.replace(/\$/g, "\\$")}\\b`);
  const clockIn = (rhs) => CLOCK.test(rhs) || [...stamps].some((n) => stamps.has(n) && new RegExp(`\\b${n}\\(\\)`).test(rhs));
  for (let pass = 0; pass < 4; pass++) {
    for (const s of stmts) {
      const m = decl(s); if (!m) continue;
      const name = m[1] ?? m[2], rhs = m[3];
      if (/^\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/.test(rhs)) { if (CLOCK.test(rhs)) stamps.add(name); continue; } // a clock helper, e.g. const T = () => … hrtime …
      const minusStamp = [...stamps].some((n) => new RegExp(`-\\s*${n}\\b(?!\\()`).test(rhs));
      if ((clockIn(rhs) && /-/.test(rhs)) || minusStamp || [...durations].some((n) => word(n).test(rhs)) || /\b(?:maxBlockMs|lagMonitor)\b|\.stop\(\)/.test(rhs)) durations.add(name);
      else if (clockIn(rhs) && !/-/.test(rhs)) stamps.add(name);
    }
  }
  const out = [];
  src.split("\n").forEach((l, i) => {
    if (!/\bok\(|assert(?:\.ok)?\(/.test(l)) return;
    const t = l.replace(/=>/g, "").replace(/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "\"\"");
    const inline = /(?:performance\.now|Date\.now)\(\)\s*-\s*[\w.]+\s*<|>=?\s*(?:performance\.now|Date\.now)\(\)\s*-/.test(t);
    const named = [...durations].some((n) => new RegExp(`\\b${n}\\b(?:\\s*[*/]\\s*[\\w.]+)?\\s*<=?(?!=)|>=?\\s*(?:[\\w.]+\\s*\\*\\s*)?\\b${n}\\b`).test(t));
    if (inline || named) out.push(`${i + 1}: ${l.trim().slice(0, 140)}`);
  });
  return out;
}
