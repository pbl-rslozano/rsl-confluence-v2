// v2.11 (WP47): which Fear & Greed bars get a value label, and the remembered "Show values" switch.
// Run: npm run test:fng-labels   (node scripts/run-engine-tests.mjs fng-labels.test.mjs)
import { FNG_VALUES_KEY, labelsToShow, readShowValues, writeShowValues } from "./fng-labels.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const gapsOk = (idx, n, w, min) => idx.every((v, i) => i === 0 || ((v - idx[i - 1]) * w) / n >= min);

try {
  /* ---------- labelsToShow ---------- */
  ok("no points → no labels", same(labelsToShow(0, 300), []));
  ok("1 point → [0]", same(labelsToShow(1, 40), [0]));
  ok("2 points with room → both", same(labelsToShow(2, 200), [0, 1]));
  { const all = labelsToShow(31, 1100);
    ok("31 points at desktop width (1100 px) → all 31, ascending", all.length === 31 && all.every((v, i) => v === i), JSON.stringify(all)); }
  { const n = 31, w = 320, idx = labelsToShow(n, w);
    ok("31 points at 320 px → newest (30) included", idx.includes(30), JSON.stringify(idx));
    ok("31 points at 320 px → thinned, centres ≥ 20 px apart (default gap)", idx.length < 31 && gapsOk(idx, n, w, 20), JSON.stringify(idx));
    ok("31 points at 320 px → evenly strided back from the newest", idx.every((v) => (30 - v) % (idx[idx.length - 1] - idx[idx.length - 2]) === 0)); }
  { const n = 31, w = 200, idx = labelsToShow(n, w, 30);
    ok("custom minimum gap honoured", idx.includes(30) && gapsOk(idx, n, w, 30), JSON.stringify(idx)); }
  ok("a width too small for two labels still shows the newest", same(labelsToShow(31, 10), [30]));
  ok("bad inputs (NaN, negative) → [] or newest only", same(labelsToShow(Number.NaN, 300), []) && same(labelsToShow(5, -1), [4]));

  /* ---------- persistence ---------- */
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  ok("key is rsl-fng-values", FNG_VALUES_KEY === "rsl-fng-values");
  ok("off by default", readShowValues() === false);
  writeShowValues(true);
  ok("on is remembered", readShowValues() === true && mem.get("rsl-fng-values") === "1");
  writeShowValues(false);
  ok("off is remembered", readShowValues() === false);
  mem.set("rsl-fng-values", "garbage");
  ok("an unknown stored value reads as off", readShowValues() === false);
  globalThis.localStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  ok("storage that throws reads as off", readShowValues() === false);
  let threw = false;
  try { writeShowValues(true); } catch { threw = true; }
  ok("writing to storage that throws does not throw", !threw);
  delete globalThis.localStorage;
  ok("no storage at all reads as off", readShowValues() === false);
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`fng-labels: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
