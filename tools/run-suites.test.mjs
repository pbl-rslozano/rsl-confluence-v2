// `pnpm test` runner (v2.10, WP43): the parallel runner runs exactly the suites the serial chain ran, and any failure
// fails the run. Run: node --test tools/run-suites.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, TIMED, suiteList, runSuites } from "./run-suites.mjs";

const PREVIOUS = JSON.parse(readFileSync(new URL("./run-suites-previous.json", import.meta.url), "utf8")).steps;
const pkg = (dir) => JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
const files = (cmd) => cmd.match(/[\w./-]+\.(?:mjs|cjs|js|ts|rs)\b|"test\/\*\.test\.mjs"/g) ?? [];

test("the runner's list holds every step of the previous serial chain, in the same order, with the same test files", () => {
  const list = suiteList();
  const ids = list.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, "a step is listed twice");
  let at = -1;
  for (const prev of PREVIOUS) {
    const i = ids.indexOf(prev.id);
    assert.ok(i >= 0, `step dropped: ${prev.id}`);
    assert.ok(i > at, `step moved before an earlier one: ${prev.id}`);
    at = i;
    assert.equal(list[i].cwd, prev.cwd, `${prev.id} runs in another directory`);
    for (const f of files(prev.cmd)) assert.ok(list[i].cmd.includes(f), `${prev.id} no longer runs ${f}`);
  }
});

test("at WP43 the list is exactly the previous serial list (same ids, same commands) plus this runner's own test", () => {
  assert.deepEqual(suiteList().map(({ id, cwd, cmd }) => ({ id, cwd, cmd })),
    [...PREVIOUS, { id: ".$ node --test tools/run-suites.test.mjs", cwd: ".", cmd: "node --test tools/run-suites.test.mjs" }]);
});

test("pnpm test and the web package's test go through the runner; the serial chains stay in test:serial", () => {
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

test("each step with a wall-clock budget is in the list and runs in the timed phase", () => {
  const list = suiteList();
  for (const id of TIMED) assert.ok(list.find((s) => s.id === id)?.timed, `${id} not found`);
  // scenario-ledger C1's 100 ms block budget is one of them (WP43 brief)
  assert.ok(TIMED.includes("apps/confluence/web#test:scenario-ledger"));
});

/* ---- behaviour, on a throwaway repository ---- */
function fixture(scripts, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "run-suites-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts }));
  for (const [p, text] of Object.entries(extra)) { mkdirSync(join(root, p, ".."), { recursive: true }); writeFileSync(join(root, p), text); }
  return root;
}
const say = (text, code = 0, ms = 0) => `node -e "setTimeout(() => { console.log('${text}'); process.exit(${code}); }, ${ms})"`;

test("one failing suite fails the whole run (exit code 1), named last with its output", async () => {
  const root = fixture({ "test:serial": [say("one"), "npm run test:b", say("three"), say("four")].join(" && "), "test:b": say("broken", 3) });
  try {
    let out = "";
    const code = await runSuites({ root, jobs: 2, write: (s) => { out += s; } });
    assert.equal(code, 1);
    assert.match(out, /> fixture@1\.0\.0 test:b\n> node -e[^\n]*\n\nbroken\n# run-suites: \.#test:b — exit 3/);
    assert.match(out, /1 failed \(\.#test:b\)/);
    // R10's detail line takes the last npm-style banner: it is the failing step's
    const banners = out.split("\n").filter((l) => /^> \S+@\S+ test(:[\w-]+)?$/.test(l));
    assert.equal(banners.at(-1), "> fixture@1.0.0 test:b");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("from the command line a failing suite gives a non-zero exit code; a passing list gives 0", () => {
  const bad = fixture({ "test:serial": [say("a"), say("b", 1)].join(" && ") });
  const good = fixture({ "test:serial": [say("a"), say("b")].join(" && ") });
  try {
    const cli = (root) => spawnSync(process.execPath, [join(ROOT, "tools", "run-suites.mjs"), "--root", root, "--jobs", "2"], { encoding: "utf8" });
    const b = cli(bad), g = cli(good);
    assert.notEqual(b.status, 0, b.stdout);
    assert.equal(g.status, 0, g.stdout + g.stderr);
    assert.match(g.stdout, /2 of 2 steps passed/);
  } finally { rmSync(bad, { recursive: true, force: true }); rmSync(good, { recursive: true, force: true }); }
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

test("steps run in parallel, each step's output printed in one piece", async () => {
  // a pair of steps meets: each marks itself started and waits for its partner (it fails after 20 s alone), then prints
  // three lines 50 ms apart — two running at once, their lines would interleave if the output were not grouped
  const step = (n, partner) => `node -e "const f=require('fs');f.writeFileSync('${n}.started','');const t0=Date.now();`
    + `const w=setInterval(()=>{if(f.existsSync('${partner}.started')){clearInterval(w);let i=0;const p=setInterval(()=>{console.log('${n}-'+i);if(++i===3)clearInterval(p)},50)}`
    + `else if(Date.now()-t0>20000){console.log('${n} ran alone');process.exit(1)}},20)"`;
  const root = fixture({ "test:serial": [step("a", "b"), step("b", "a"), step("c", "d"), step("d", "c")].join(" && ") });
  try {
    let out = "";
    assert.equal(await runSuites({ root, jobs: 2, write: (s) => { out += s; } }), 0, out);
    for (const n of "abcd") assert.match(out, new RegExp(`\\n${n}-0\\n${n}-1\\n${n}-2\\n# run-suites: `));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("timed steps run after the others, one at a time, with nothing else running", async () => {
  // each step appends "start <n>" / "end <n>" to a log; timed steps (ids passed in) must not overlap anything
  const log = (n, ms) => `node -e "const f=require('fs');f.appendFileSync('log','start ${n}\\n');setTimeout(()=>f.appendFileSync('log','end ${n}\\n'),${ms})"`;
  const root = fixture({ "test:serial": [log("t1", 200), log("p1", 300), log("p2", 300), log("t2", 200), log("p3", 100)].join(" && ") });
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
