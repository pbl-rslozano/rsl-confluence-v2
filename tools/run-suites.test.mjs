// `pnpm test` runner (v2.10, WP43): the parallel runner runs every suite the serial chain ran, with the same command in
// the same directory, and any failure fails the run. Run: node --test tools/run-suites.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, TIMED, suiteList, runSuites, baselineFindings, stepTestFiles } from "./run-suites.mjs";
import { timingComparisons, timingUpperBounds, stepTimingHits } from "./checks/timing-bounds.mjs";

const BASELINE = JSON.parse(readFileSync(new URL("./run-suites-previous.json", import.meta.url), "utf8"));
const pkg = (dir) => JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));

/* ---- the list against the append-only baseline (review m-4) ---- */
test("every baseline step is still run: same id, same directory, exactly the same command, in the same order", () => {
  assert.deepEqual(baselineFindings(suiteList(), BASELINE), []);
});

test("the baseline is append-only: the 84 steps of main b074d21 come first, unchanged, and every removal says why", () => {
  assert.ok(BASELINE.steps.length >= 84);
  assert.equal(BASELINE.steps[0].id, "packages/core#test");
  assert.equal(BASELINE.steps[83].id, ".#test:protect");
  for (const r of BASELINE.removals ?? []) {
    assert.ok(typeof r.reason === "string" && r.reason.length >= 20, `removal of ${r.id} has no reason`);
    assert.ok(BASELINE.steps.some((s) => s.id === r.id), `removal of ${r.id}, which is not a baseline step`);
  }
  assert.ok(suiteList().some((s) => s.id === ".$ node --test tools/run-suites.test.mjs"), "the runner's own test is not run");
});

const step = (id, cmd, cwd = ".") => ({ id, cwd, cmd });
const BASE = { steps: [step("a#test:x", "node --test --test-concurrency=1 x.test.mjs", "a"), step(".$ node y.mjs", "node y.mjs"), step("b#test", "node --test", "b")], removals: [] };
test("a dropped step, a dropped flag, a changed directory or a moved step each fail the baseline check", () => {
  const [x, y, z] = BASE.steps;
  assert.match(baselineFindings([x, z], BASE).join("\n"), /dropped: \.\$ node y\.mjs/);
  assert.match(baselineFindings([{ ...x, cmd: "node --test x.test.mjs" }, y, z], BASE).join("\n"), /a#test:x: command changed/);
  assert.match(baselineFindings([{ ...x, cwd: "c" }, y, z], BASE).join("\n"), /a#test:x: runs in c, was a/);
  assert.match(baselineFindings([y, x, z], BASE).join("\n"), /moved/);
  assert.match(baselineFindings([x, y, y, z], BASE).join("\n"), /listed twice/);
});

test("an added step passes; a removal passes only with a reason", () => {
  const [x, y, z] = BASE.steps;
  assert.deepEqual(baselineFindings([x, step(".$ node new.mjs", "node new.mjs"), y, z, step("c#test:new", "node c.mjs", "c")], BASE), []);
  assert.deepEqual(baselineFindings([x, z], { ...BASE, removals: [{ id: y.id, reason: "replaced by a script file with the same checks" }] }), []);
  assert.match(baselineFindings([x, z], { ...BASE, removals: [{ id: y.id }] }).join("\n"), /dropped: \.\$ node y\.mjs/);
});

/* ---- wiring ---- */
test("pnpm test and the web package's test go through the runner; the lists stay in test:serial", () => {
  assert.equal(pkg(".").scripts.test, "node tools/run-suites.mjs");
  assert.equal(pkg("apps/confluence/web").scripts.test, "node ../../../tools/run-suites.mjs --package apps/confluence/web");
  assert.deepEqual(suiteList(ROOT, "apps/confluence/web"), suiteList().filter((s) => s.cwd === "apps/confluence/web"));
});

test("every test:* script is run by some step (none defined but left out)", () => {
  const ids = new Set(suiteList().map((s) => s.id));
  for (const dir of [".", "apps/confluence/web"]) {
    for (const name of Object.keys(pkg(dir).scripts)) {
      if (name.startsWith("test:") && name !== "test:serial") assert.ok(ids.has(`${dir}#${name}`), `${dir} ${name} is not in the list`);
    }
  }
});

test("the docs name a run that really is serial (review I-1)", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.match(readme, /node tools\/run-suites\.mjs --jobs 1/);
  assert.doesNotMatch(readme, /pnpm run test:serial\s+#[^\n]*one after another/);
});

/* ---- timed steps (review m-3: a tripwire for new wall-clock budgets) ---- */
test("each step with a wall-clock budget is in the list and runs in the timed phase", () => {
  const list = suiteList();
  for (const id of TIMED) assert.ok(list.find((s) => s.id === id)?.timed, `${id} not found`);
  assert.ok(TIMED.includes("apps/confluence/web#test:scenario-ledger"));
});

test("no parallel step asserts an upper bound on elapsed time; every timed step does", () => {
  for (const s of suiteList()) {
    const files = stepTestFiles(ROOT, s);
    // The test files' own assertions, and timing comparisons in the local modules they import (e.g. BG-5's compareEngines).
    const hits = stepTimingHits(ROOT, files);
    if (s.timed) assert.ok(hits.length > 0, `${s.id} is timed but no wall-clock upper bound was found in ${files.join(", ") || "(no files)"}`);
    else assert.deepEqual(hits, [], `${s.id} runs in parallel but asserts elapsed time — add it to TIMED`);
  }
});

test("the step → test files map finds the files each kind of step runs", () => {
  const byId = new Map(suiteList().map((s) => [s.id, s]));
  const rel = (id) => stepTestFiles(ROOT, byId.get(id)).map((f) => f.slice(ROOT.length + 1));
  assert.deepEqual(rel("apps/confluence/web#test:engine"), ["apps/confluence/web/src/lib/engine.test.mjs"]);
  assert.ok(rel("apps/confluence/web#test:scoring-maths").includes("apps/confluence/web/src/lib/scoring-maths-doc.test.mjs"));
  assert.ok(rel("apps/confluence/recorder#test").includes("apps/confluence/recorder/test/recorder.test.mjs"));
  assert.ok(rel("apps/confluence/mcp#test").includes("apps/confluence/mcp/test/tools.test.mjs"));
  assert.ok(rel(".#test:protect").includes("tools/protect-build.test.mjs"));
});

test("BG-5's relative timing (compareEngines: the protected engine ≤ 15 % slower) is found, so .#test:protect is timed", () => {
  const step = suiteList().find((s) => s.id === ".#test:protect");
  const hits = stepTimingHits(ROOT, stepTestFiles(ROOT, { ...step, timed: false }));
  assert.ok(hits.some((h) => /^tools\/protect-golden\.mjs:\d+: .*deltaPct <= maxSlowdownPct/.test(h)), `not found: ${hits.join(" | ")}`);
  assert.ok(TIMED.includes(".#test:protect") && step.timed, "BG-5 compares two timings and must run alone, after the parallel phase");
});

test("the timing-comparison detector: a ratio of two measured durations compared to a cap is found; printed timings are not", () => {
  const rel = "const timed = (f) => { const t0 = performance.now(); const r = f(); return [r, performance.now() - t0]; };\nlet ta = 0, tb = 0;\nfor (const j of jobs) { const [ra, da] = timed(a); const [rb, db] = timed(b); ta += da; tb += db; }\nconst pct = (tb / ta - 1) * 100;\nconst fast = pct <= cap;\n";
  assert.equal(timingComparisons(rel).length, 1);
  assert.equal(timingComparisons("const t0 = Date.now();\na();\nconst ta = Date.now() - t0;\nconst t1 = Date.now();\nb();\nconst tb = Date.now() - t1;\nif (tb > ta * 1.15) throw new Error('slower');\n").length, 1);
  // Absolute clock arithmetic in app code (a cache age, a rate-limit pause) does not measure how fast code runs.
  assert.equal(timingComparisons("if (cached && Date.now() - cached.at < TTL) return cached.v;\nconst wait = until - Date.now();\nif (wait > 0) await sleep(wait);\n").length, 0);
  assert.equal(timingComparisons("const t0 = performance.now();\nwork();\nconsole.log(`took ${performance.now() - t0} ms`);\nconst big = n > 7;\n").length, 0);
  assert.equal(timingComparisons("const at = Date.now();\nconst late = at > deadline;\n").length, 0);
});

test("the elapsed-time detector: upper bounds found, lower bounds and reported-only timings not", () => {
  assert.equal(timingUpperBounds("const t0 = Date.now();\nawait x();\nassert.ok(Date.now() - t0 < 200);\n").length, 1);
  assert.equal(timingUpperBounds("const a = performance.now(); f();\nconst ms = performance.now() - a;\nok('fast', ms <= 5);\n").length, 1);
  assert.equal(timingUpperBounds("const T = () => Number(process.hrtime.bigint()) / 1e6;\nlet t0 = T(); f(); const per = (T() - t0) / 20;\nok('cheap', per < 0.05 && per < 2);\n").length, 1);
  assert.equal(timingUpperBounds("const t0 = Date.now();\nawait wait();\nok('paused', Date.now() - t0 >= 1_400);\n").length, 0);
  assert.equal(timingUpperBounds("const s = performance.now();\nrun();\nconsole.log(`took ${(performance.now() - s) / 1000} s`);\nok('n', n < 7);\n").length, 0);
});

/* ---- behaviour, on a throwaway repository ---- */
function fixture(scripts, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "run-suites-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts }));
  for (const [p, text] of Object.entries(extra)) { mkdirSync(join(root, p, ".."), { recursive: true }); writeFileSync(join(root, p), text); }
  return root;
}
const say = (text, code = 0, ms = 0) => `node -e "setTimeout(() => { console.log('${text}'); process.exit(${code}); }, ${ms})"`;
const cli = (root, args = [], env = {}, timeout = 0) => spawnSync(process.execPath, [join(ROOT, "tools", "run-suites.mjs"), "--root", root, ...args], { encoding: "utf8", timeout, env: { ...process.env, ...env } });

test("one failing suite fails the whole run (exit code 1), named last with its output", async () => {
  const root = fixture({ "test:serial": [say("one"), "npm run test:b", say("three"), say("four")].join(" && "), "test:b": say("broken", 3) });
  try {
    let out = "";
    const code = await runSuites({ root, jobs: 2, write: (s) => { out += s; } });
    assert.equal(code, 1);
    assert.match(out, /# run-suites: failed steps follow\n\n> fixture@1\.0\.0 test:b\n> node -e[^\n]*\n\nbroken\n# run-suites: \.#test:b — exit 3/);
    assert.match(out, /1 failed \(\.#test:b\)/);
    const banners = out.split("\n").filter((l) => /^> \S+@\S+ test(:[\w-]+)?$/.test(l));
    assert.equal(banners.at(-1), "> fixture@1.0.0 test:b");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("from the command line a failing suite gives a non-zero exit code; a passing list gives 0", () => {
  const bad = fixture({ "test:serial": [say("a"), say("b", 1)].join(" && ") });
  const good = fixture({ "test:serial": [say("a"), say("b")].join(" && ") });
  try {
    const b = cli(bad, ["--jobs", "2"]), g = cli(good, ["--jobs", "2"]);
    assert.notEqual(b.status, 0, b.stdout);
    assert.equal(g.status, 0, g.stdout + g.stderr);
    assert.match(g.stdout, /2 of 2 steps passed/);
  } finally { rmSync(bad, { recursive: true, force: true }); rmSync(good, { recursive: true, force: true }); }
});

const logStep = (n, ms) => `node -e "const f=require('fs');f.appendFileSync('log','start ${n}\\n');setTimeout(()=>f.appendFileSync('log','end ${n}\\n'),${ms})"`;
test("--jobs 1 runs the list one step at a time, in list order (review I-1)", () => {
  const root = fixture({ "test:serial": [logStep("s1", 150), logStep("s2", 50), logStep("s3", 100), logStep("s4", 10)].join(" && ") });
  try {
    const r = cli(root, ["--jobs", "1"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(readFileSync(join(root, "log"), "utf8").trim().split("\n"),
      ["start s1", "end s1", "start s2", "end s2", "start s3", "end s3", "start s4", "end s4"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("after a failure no new step starts (as with &&)", async () => {
  const root = fixture({ "test:serial": [say("first", 1), say("second"), say("third")].join(" && ") });
  try {
    let out = "";
    assert.equal(await runSuites({ root, jobs: 1, write: (s) => { out += s; } }), 1);
    assert.doesNotMatch(out, /second|third/);
    assert.match(out, /0 of 3 steps passed, 1 failed .*, 2 not started/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("steps run in parallel, each step's output printed in one piece; each start is announced at once", async () => {
  // a pair of steps meets: each marks itself started and waits for its partner (it fails after 20 s alone), then prints
  // three lines 50 ms apart — two running at once, their lines would interleave if the output were not grouped
  const pair = (n, partner) => `node -e "const f=require('fs');f.writeFileSync('${n}.started','');const t0=Date.now();`
    + `const w=setInterval(()=>{if(f.existsSync('${partner}.started')){clearInterval(w);let i=0;const p=setInterval(()=>{console.log('${n}-'+i);if(++i===3)clearInterval(p)},50)}`
    + `else if(Date.now()-t0>20000){console.log('${n} ran alone');process.exit(1)}},20)"`;
  const root = fixture({ "test:serial": [pair("a", "b"), pair("b", "a"), pair("c", "d"), pair("d", "c")].join(" && ") });
  try {
    let out = "";
    assert.equal(await runSuites({ root, jobs: 2, write: (s) => { out += s; } }), 0, out);
    for (const n of "abcd") assert.match(out, new RegExp(`\\n${n}-0\\n${n}-1\\n${n}-2\\n# run-suites: `));
    const ids = suiteList(root).map((s) => s.id);
    for (const id of ids) assert.ok(out.indexOf(`# run-suites: start ${id}\n`) >= 0, `no start line for ${id}`);
    assert.ok(out.indexOf(`# run-suites: start ${ids[1]}\n`) < out.indexOf(`# run-suites: ${ids[0]} — ok`), "the second start was not announced while the first ran");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("timed steps run after the others, one at a time, with nothing else running", async () => {
  const root = fixture({ "test:serial": [logStep("t1", 200), logStep("p1", 300), logStep("p2", 300), logStep("t2", 200), logStep("p3", 100)].join(" && ") });
  try {
    const ids = suiteList(root).map((s) => s.id);
    const code = await runSuites({ root, jobs: 3, timed: [ids[0], ids[3]], write: () => {} });
    assert.equal(code, 0);
    const events = readFileSync(join(root, "log"), "utf8").trim().split("\n");
    const iStart = (n) => events.indexOf(`start ${n}`), iEnd = (n) => events.indexOf(`end ${n}`);
    for (const p of ["p1", "p2", "p3"]) assert.ok(iEnd(p) < iStart("t1"), `${p} still running when t1 started: ${events}`);
    assert.equal(iEnd("t1") + 1, iStart("t2"), `timed steps overlapped: ${events}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("at the deadline the runner stops its running steps (their processes end), names them and exits 1 (review m-1)", () => {
  // the step starts a grandchild that writes its pid, then both would run for 60 s
  const long = `node -e "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});require('fs').writeFileSync('pid',String(c.pid));setTimeout(()=>{},60000)"`;
  const root = fixture({ "test:serial": [say("quick"), long].join(" && ") });
  try {
    const r = cli(root, ["--jobs", "2"], { RUN_SUITES_DEADLINE_MS: "1500" }, 30_000); // killed at 30 s if it did not stop itself
    assert.equal(r.error, undefined, "the runner did not stop at its deadline");
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /run-suites: deadline of 1\.5 s reached — stopped: \.\$ node -e "const c=/);
    const pid = Number(readFileSync(join(root, "pid"), "utf8"));
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) { try { process.kill(pid, 0); spawnSync("sleep", ["0.1"]); } catch { alive = false; } }
    assert.equal(alive, false, "the step's own child is still running");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a step stopped at the deadline fails the run even if it traps SIGTERM and exits 0 (review n-1)", () => {
  // the only step: its shell exits 0 on SIGTERM, so without the deadline flag the run would look green
  const root = fixture({ "test:serial": "trap 'exit 0' TERM; sleep 30 & wait" });
  try {
    const r = cli(root, ["--jobs", "1"], { RUN_SUITES_DEADLINE_MS: "1500" }, 30_000);
    assert.equal(r.error, undefined, "the runner did not stop at its deadline");
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /run-suites: deadline of 1\.5 s reached — stopped: \.\$ trap/);
    assert.match(r.stdout, /# run-suites: \.\$ trap[^\n]* — stopped at the deadline \(exit 0\) in /);
    assert.match(r.stdout, /0 of 1 steps passed, 1 failed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
