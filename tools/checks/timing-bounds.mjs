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
 *
 * v2.10 (WP40, BG-5 flake): a test can also depend on timing through the module it calls — BG-5 asserts that
 * tools/protect-golden.mjs `compareEngines` finds an engine "more than 15 % slower", a ratio of two performance.now()
 * totals that CPU contention can flip. `timingComparisons(source)` reports, in such a module, every RELATIVE timing
 * comparison (<, <=, >, >=, either direction): a ratio of two measured durations compared with anything (`tb / ta`,
 * `(tb / ta - 1) * 100 <= cap`), or one duration compared with another (`tb > ta * 1.15`) — durations may come from a
 * clock helper and be destructured (`[r, d] = timed(…)`) or summed (`ta += d`). Absolute clock arithmetic in app code
 * (cache ages, rate-limit pauses, date cut-offs) is left alone: it does not measure how fast code runs.
 * `stepTimingHits(root, files)` combines both: the test files' own upper bounds and the relative timing comparisons of
 * the local (relative-path) modules they import.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const CLOCK = /performance\.now\(\)|Date\.now\(\)|process\.hrtime(?:\.bigint)?\(\)/;

/** Clock stamps and the durations derived from them, by name (see the header). */
function timingNames(src) {
  const code = src.replace(/\/\/[^\n]*/g, "");
  const stmts = code.split(/[;\n]/);
  const strip = (s) => s.replace(/^\s*(?:for|if)\s*\([^)]*\)\s*/, "").replace(/^[{}\s]+/, "");
  const decl = (s) => /^\s*(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|([A-Za-z_$][\w$]*)\s*\+=)\s*([^]*)$/.exec(strip(s));
  const destructure = (s) => /^\s*(?:(?:const|let|var)\s+)?\[([^\]]+)\]\s*=\s*([^]*)$/.exec(strip(s));
  const stamps = new Set(), durations = new Set();
  const word = (n) => new RegExp(`\\b${n.replace(/\$/g, "\\$")}\\b`);
  const clockIn = (rhs) => CLOCK.test(rhs) || [...stamps].some((n) => stamps.has(n) && new RegExp(`\\b${n}\\(\\)`).test(rhs));
  const helperCall = (rhs) => [...stamps].some((n) => new RegExp(`\\b${n}\\(`).test(rhs));
  for (let pass = 0; pass < 4; pass++) {
    for (const s of stmts) {
      const d = destructure(s);
      if (d) { if (helperCall(d[2]) || CLOCK.test(d[2])) for (const n of d[1].split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x))) durations.add(n); continue; }
      const m = decl(s); if (!m) continue;
      const name = m[1] ?? m[2], rhs = m[3];
      if (/^\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/.test(rhs)) { if (CLOCK.test(rhs)) stamps.add(name); continue; } // a clock helper, e.g. const T = () => … hrtime …
      const minusStamp = [...stamps].some((n) => new RegExp(`-\\s*${n}\\b(?!\\()`).test(rhs));
      if ((clockIn(rhs) && /-/.test(rhs)) || minusStamp || [...durations].some((n) => word(n).test(rhs)) || /\b(?:maxBlockMs|lagMonitor)\b|\.stop\(\)/.test(rhs)) durations.add(name);
      else if (clockIn(rhs) && !/-/.test(rhs)) stamps.add(name);
    }
  }
  // Ratios: a value dividing one duration by another (or derived from such a value).
  const ratios = new Set();
  for (let pass = 0; pass < 4; pass++) {
    for (const s of stmts) {
      const m = decl(s); if (!m) continue;
      const name = m[1] ?? m[2], rhs = m[3];
      const inRhs = [...durations].filter((n) => word(n).test(rhs));
      if ((inRhs.length >= 2 && /\//.test(rhs)) || [...ratios].some((n) => word(n).test(rhs))) ratios.add(name);
    }
  }
  return { stamps, durations, ratios };
}

/** Every relative timing comparison in a module (a ratio of durations, or duration against duration; see the header). */
export function timingComparisons(src) {
  if (!CLOCK.test(src)) return [];
  const { durations, ratios } = timingNames(src);
  const has = (side, names) => [...names].some((n) => new RegExp(`\\b${n.replace(/\$/g, "\\$")}\\b`).test(side));
  const out = [];
  src.split("\n").forEach((l, i) => {
    const t = l.replace(/\/\/.*$/, "").replace(/=>/g, "").replace(/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "\"\"");
    // Each comparison: the operands around one <, <=, > or >= (up to the nearest separator).
    for (const m of t.matchAll(/([^<>=!&|?:;,(){}]+)\s*(<=?|>=?)(?!=)\s*([^<>=!&|?:;,(){}]+)/g)) {
      const [, a, , b] = m;
      const ratio = has(a, ratios) || has(b, ratios);
      const dd = has(a, durations) && has(b, durations);
      if (ratio || dd) { out.push(`${i + 1}: ${l.trim().slice(0, 140)}`); break; }
    }
  });
  return out;
}

/** Local modules a test file imports (relative specifiers that exist and are not test files). */
export function localImports(file) {
  const src = readFileSync(file, "utf8");
  const out = new Set();
  for (const m of src.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']|\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
    const f = resolve(dirname(file), m[1] ?? m[2]);
    if (existsSync(f) && !/\.test\.m?[jt]s$/.test(f)) out.add(f);
  }
  return [...out].sort();
}

/** A step's timing dependencies: its test files' upper bounds and its local modules' timing comparisons, as "<path>:<line>: <text>". */
export function stepTimingHits(root, files) {
  const rel = (f) => relative(root, f);
  const hits = files.flatMap((f) => timingUpperBounds(readFileSync(f, "utf8")).map((h) => `${rel(f)}:${h}`));
  const mods = [...new Set(files.flatMap(localImports))].sort();
  return [...hits, ...mods.flatMap((f) => timingComparisons(readFileSync(f, "utf8")).map((h) => `${rel(f)}:${h}`))];
}

export function timingUpperBounds(src) {
  if (!CLOCK.test(src)) return [];
  const { durations } = timingNames(src);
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
