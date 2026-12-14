#!/usr/bin/env node
/**
 * run-suites.mjs — `pnpm test` with bounded parallelism (v2.10, WP43: release check R10 runs the whole suite within
 * 600 s; run one after another the suites took about 600 s on two cores).
 *
 * The suite list is the serial chain in package.json "test:serial" — exactly the chain `pnpm test` used to run — with
 *   `pnpm --filter <package> test`       expanded into that package's own "test:serial" chain (else its "test" command),
 *   `npm run <script>` / `pnpm run <script>`  resolved to that script's command in the same package,
 * so every step is the same command in the same working directory as before. Nothing is added, dropped, retried or
 * loosened (tools/run-suites.test.mjs checks the list against the previous serial one).
 *
 * Steps run `--jobs` at a time (default: the number of CPUs), in list order. Each step's output is printed in one
 * piece when it ends, behind an npm-style banner ("> <package>@<version> <script>", which R10's detail line reads).
 * Steps with wall-clock budgets (TIMED) run afterwards, one at a time, with nothing else running, so their limits stay
 * as strict as before. After a failure no new step starts; the failing steps' output is printed last, after the line
 * "# run-suites: failed steps follow"; exit code 1. Each start is announced at once ("# run-suites: start <id>") and each
 * end ("# run-suites: <id> — ok|exit … in … s"), so R10's detail line (tools/checks/r10-detail.mjs) can name the steps
 * still running at a timeout. RUN_SUITES_DEADLINE_MS (set by R10 below its own limit): at that time the runner stops its
 * running steps and their children, names them ("run-suites: deadline of … reached — stopped: …") and exits 1.
 * The list is checked against the append-only baseline tools/run-suites-previous.json (baselineFindings).
 *
 *   node tools/run-suites.mjs                       the root list (pnpm test)
 *   node tools/run-suites.mjs --package <dir>       one package's list (e.g. apps/confluence/web)
 *   node tools/run-suites.mjs --list                print the list (phase, id, cwd, command) and exit
 *   node tools/run-suites.mjs --jobs 1              the same list one step at a time (timed steps last)
 *   --jobs <n>   parallel steps (1 = one after another)       --root <dir>   another repository root (tests)
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Steps with a wall-clock budget (an upper limit on elapsed time or on the longest event-loop block). They run after
 * the parallel phase with nothing else running. Ids as listed by `--list`.
 */
export const TIMED = [
  "apps/confluence/web#test:engine", // memoised rerun ≥ 5× faster than the cold run
  "apps/confluence/web#test:v2-inputs", // v2RowAt per-row cost < 0.05 ms and < 2 × Classic
  "apps/confluence/web#test:v2-scan", // scoreV2 ≤ 5 ms per window and ≤ 2 × scoreSeries
  "apps/confluence/web#test:scenario-ledger", // C1: no synchronous block > 100 ms; ≤ 10 ms per row
  "apps/confluence/web#test:backup-crypto", // refusal < 200 ms; seal / open hold the event loop < 200 ms
  "apps/confluence/web#test:backup-payload", // build / sanitise hold the event loop < 200 ms; 100,000 rows < 30 s
  "apps/confluence/gateway#test", // a stalled upload is cut off in < 2 s
  "apps/confluence/recorder#test", // fixed pacing < 1.2 s
  ".$ node tools/fetch-binance-archive.test.mjs", // fixed pacing < 1 s
  ".#test:protect", // BG-5: protect-golden compareEngines judges "≤ 15 % slower" from two performance.now() totals
];

const SPLIT = /\s+&&\s+/;
const readPkg = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

/** Workspace package directories (relative to root) by package name: packages/* and apps/** up to two levels. */
function packagesByName(root) {
  const out = new Map();
  const visit = (rel, depth) => {
    const abs = join(root, rel);
    if (existsSync(join(abs, "package.json"))) out.set(readPkg(abs).name, rel);
    if (depth === 0) return;
    for (const d of readdirSync(abs, { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== "node_modules" && !d.name.startsWith(".")) visit(join(rel, d.name), depth - 1);
    }
  };
  for (const top of ["packages", "apps"]) if (existsSync(join(root, top))) visit(top, 2);
  return out;
}

/**
 * The ordered step list of a package's serial chain ("test:serial", else "test").
 * Step: { id, cwd (relative to root, "." for the root), cmd, banner ("<name>@<version> <script>"), timed }.
 */
export function suiteList(root = ROOT, pkgDir = ".", timedIds = TIMED) {
  const byName = packagesByName(root);
  const steps = [];
  const expand = (dir, script) => {
    const pkg = readPkg(join(root, dir));
    const chain = pkg.scripts?.[script];
    if (typeof chain !== "string") throw new Error(`${dir}/package.json has no "${script}" script`);
    for (const part of chain.split(SPLIT).map((s) => s.trim())) {
      const filter = /^pnpm (?:-s )?--filter (\S+) (test)$/.exec(part);
      if (filter) {
        const sub = byName.get(filter[1]);
        if (sub === undefined) throw new Error(`no workspace package named ${filter[1]}`);
        const subPkg = readPkg(join(root, sub));
        if (typeof subPkg.scripts?.["test:serial"] === "string") expand(sub, "test:serial");
        else steps.push({ id: `${sub}#test`, cwd: sub, cmd: subPkg.scripts.test, banner: `${subPkg.name}@${subPkg.version} test` });
        continue;
      }
      const run = /^(?:npm|pnpm) (?:-s )?run (\S+)$/.exec(part);
      if (run) {
        const cmd = pkg.scripts?.[run[1]];
        if (typeof cmd !== "string") throw new Error(`${dir}/package.json has no "${run[1]}" script`);
        steps.push({ id: `${dir}#${run[1]}`, cwd: dir, cmd, banner: `${pkg.name}@${pkg.version} ${run[1]}` });
        continue;
      }
      steps.push({ id: `${dir}$ ${part}`, cwd: dir, cmd: part, banner: `${pkg.name}@${pkg.version} ${script === "test:serial" ? "test" : script}` });
    }
  };
  const top = readPkg(join(root, pkgDir));
  expand(pkgDir, typeof top.scripts?.["test:serial"] === "string" ? "test:serial" : "test");
  const timed = new Set(timedIds);
  for (const s of steps) s.timed = timed.has(s.id);
  return steps;
}

/**
 * The list against the append-only baseline tools/run-suites-previous.json (v2.10, WP43 review m-4): every baseline
 * step must still be in the list with the same id, the same working directory and exactly the same command (flags
 * included), unless a `removals` entry gives a reason. The 84 steps of main b074d21 (entries without `wp`) must keep
 * their relative order; entries appended later (with `wp`) are checked for presence, directory and command. New steps
 * are free to appear anywhere. → [finding, …]
 */
export function baselineFindings(list, baseline) {
  const out = [];
  const index = new Map();
  list.forEach((s, i) => { if (index.has(s.id)) out.push(`listed twice: ${s.id}`); else index.set(s.id, i); });
  const removed = new Set((baseline.removals ?? []).filter((r) => typeof r.reason === "string" && r.reason.trim().length >= 20).map((r) => r.id));
  let at = -1;
  for (const b of baseline.steps) {
    if (removed.has(b.id)) continue;
    const i = index.get(b.id);
    if (i === undefined) { out.push(`dropped: ${b.id}`); continue; }
    const s = list[i];
    if (s.cwd !== b.cwd) out.push(`${b.id}: runs in ${s.cwd}, was ${b.cwd}`);
    if (s.cmd !== b.cmd) out.push(`${b.id}: command changed — was: ${b.cmd} — now: ${s.cmd}`);
    if (!b.wp) { if (i < at) out.push(`moved before an earlier baseline step: ${b.id}`); at = Math.max(at, i); }
  }
  return out;
}

/**
 * The test files a step runs (absolute paths), read from its command: `run-engine-tests.mjs <suite>` (default
 * engine.test.mjs) in src/lib, files and quoted `dir/*.test.mjs` globs after `node`, and a bare `node --test` (Node's
 * default discovery: *.test.mjs files and files under test/). Used to scan the suites for time budgets.
 */
export function stepTestFiles(root, step) {
  const cwd = join(root, step.cwd);
  const files = new Set();
  const listDir = (dir, pred) => (existsSync(dir) ? readdirSync(dir).filter(pred).map((f) => join(dir, f)) : []);
  for (const part of step.cmd.split(SPLIT)) {
    const engine = /run-engine-tests\.mjs(?:\s+([\w.-]+\.m?js))?/.exec(part);
    if (engine) { files.add(join(cwd, "src", "lib", engine[1] ?? "engine.test.mjs")); continue; }
    for (const m of part.matchAll(/"([\w./-]+)\/\*(\.test\.mjs)"/g)) for (const f of listDir(join(cwd, m[1]), (n) => n.endsWith(m[2]))) files.add(f);
    for (const m of part.matchAll(/(?:^|\s)([\w./-]+\.(?:test\.)?m?js)(?=\s|$)/g)) if (/\.test\.m?js$/.test(m[1])) files.add(join(cwd, m[1]));
    if (/^node --test$/.test(part.trim())) {
      for (const f of listDir(cwd, (n) => /\.test\.m?js$/.test(n))) files.add(f);
      for (const f of listDir(join(cwd, "test"), (n) => /\.m?js$/.test(n))) files.add(f);
    }
  }
  return [...files].filter((f) => existsSync(f)).sort();
}

/** Runs one step; resolves { step, code, signal, ms, out } with stdout and stderr interleaved as they arrived. */
function runStep(root, step, running) {
  return new Promise((done) => {
    const cwd = join(root, step.cwd);
    const bins = [join(cwd, "node_modules", ".bin"), join(root, "node_modules", ".bin")].filter((d) => existsSync(d));
    const env = { ...process.env, PATH: [...bins, process.env.PATH ?? ""].join(delimiter) };
    delete env.RUN_SUITES_DEADLINE_MS; // the deadline is this run's, not a step's
    const t0 = performance.now();
    // shell: /bin/sh -c on POSIX, cmd.exe on Windows (as npm runs scripts); own process group on POSIX, so a stop reaches
    // the step's children too
    const child = spawn(step.cmd, { shell: true, cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    running.set(child, step);
    const out = [];
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => out.push(b));
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      running.delete(child);
      done({ step, code, signal, ms: performance.now() - t0, out: Buffer.concat(out).toString() });
    };
    child.on("error", (e) => { out.push(Buffer.from(`${e.message}\n`)); finish(127, null); });
    child.on("close", finish);
  });
}

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
/** Stops a running step and everything it started (its process group on POSIX). */
function stopStep(child, sig = "SIGTERM") {
  try { if (process.platform !== "win32") process.kill(-child.pid, sig); else child.kill(sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
}

/** Runs the list; returns the exit code (0 = every step passed). `write` receives the grouped output. */
export async function runSuites({ root = ROOT, pkgDir = ".", jobs = availableParallelism(), timed = TIMED, deadlineMs = 0, write = (s) => process.stdout.write(s) } = {}) {
  const steps = suiteList(root, pkgDir, timed);
  const running = new Map();
  const results = [];
  const failed = [];
  const t0 = performance.now();
  const onSignal = (sig) => {
    write(`\nrun-suites: ${sig} — stopping ${running.size} running step(s):\n`);
    for (const [child, step] of running) {
      write(`> ${step.banner}\n> ${step.cmd}\n  (stopped by ${sig})\n`);
      stopStep(child);
    }
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  const handlers = ["SIGTERM", "SIGINT"].map((sig) => [sig, () => onSignal(sig)]);
  for (const [sig, h] of handlers) process.on(sig, h);
  // v2.10 (WP43 review m-1): R10 kills only `pnpm` at its limit, which would leave this runner and its steps running.
  // With a deadline (RUN_SUITES_DEADLINE_MS, set by R10 below its limit) the runner stops its own steps, names them, exits 1.
  let deadlineHit = false;
  const stopped = new Set(); // ids stopped at the deadline: failed whatever their exit code (review n-1)
  const timer = deadlineMs > 0 ? setTimeout(() => {
    deadlineHit = true;
    for (const st of running.values()) stopped.add(st.id);
    write(`\nrun-suites: deadline of ${secs(deadlineMs)} reached — stopped: ${[...running.values()].map((s) => s.id).join(", ") || "(none running)"}\n`);
    for (const child of running.keys()) { stopStep(child); setTimeout(() => stopStep(child, "SIGKILL"), 2_000).unref(); }
  }, deadlineMs) : null;
  const report = (r) => {
    results.push(r);
    const cut = stopped.has(r.step.id);
    const ok = r.code === 0 && !cut;
    const status = cut ? `stopped at the deadline (exit ${r.code ?? r.signal})` : ok ? "ok" : `exit ${r.code ?? r.signal}`;
    const text = `\n> ${r.step.banner}\n> ${r.step.cmd}\n\n${r.out}${r.out.endsWith("\n") || !r.out ? "" : "\n"}# run-suites: ${r.step.id} — ${status} in ${secs(r.ms)}\n`;
    if (ok) write(text); else failed.push({ r, text });
  };
  try {
    const phase = async (list, width) => {
      let next = 0;
      const worker = async () => {
        while (next < list.length && !failed.length && !deadlineHit) {
          const s = list[next++];
          write(`# run-suites: start ${s.id}\n`); // announced at once: a timeout can name the steps still running
          report(await runStep(root, s, running));
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(width, list.length)) }, worker));
    };
    await phase(steps.filter((s) => !s.timed), jobs);
    if (!failed.length) await phase(steps.filter((s) => s.timed), 1); // wall-clock budgets: alone, one at a time
  } finally {
    for (const [sig, h] of handlers) process.off(sig, h);
    if (timer) clearTimeout(timer);
  }
  if (failed.length) write("\n# run-suites: failed steps follow\n"); // R10's detail line reads only what follows
  for (const f of failed) write(f.text);
  const wall = performance.now() - t0;
  const sum = results.reduce((a, r) => a + r.ms, 0);
  const slow = [...results].sort((a, b) => b.ms - a.ms).slice(0, 15).map((r) => `  ${secs(r.ms).padStart(8)}  ${r.step.id}`).join("\n");
  write(`\nrun-suites: ${results.length - failed.length} of ${steps.length} steps passed${failed.length ? `, ${failed.length} failed (${failed.map((f) => f.r.step.id).join(", ")})` : ""}`
    + `${results.length < steps.length ? `, ${steps.length - results.length} not started` : ""} · ${secs(wall)} wall, ${secs(sum)} summed, ${jobs} at a time\nslowest:\n${slow}\n`);
  return failed.length || deadlineHit || results.length < steps.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const root = resolve(arg("--root") ?? ROOT);
  const pkgDir = arg("--package") ? relative(root, resolve(root, arg("--package"))) || "." : ".";
  if (process.argv.includes("--list")) {
    for (const s of suiteList(root, pkgDir)) console.log(`${s.timed ? "timed   " : "parallel"}  ${s.id}  [${s.cwd}]  ${s.cmd}`);
  } else {
    const jobs = Number(arg("--jobs") ?? availableParallelism());
    if (!Number.isInteger(jobs) || jobs < 1) { console.error("--jobs must be a whole number ≥ 1"); process.exit(2); }
    const deadlineMs = Number(process.env.RUN_SUITES_DEADLINE_MS) || 0;
    process.exitCode = await runSuites({ root, pkgDir, jobs, deadlineMs });
  }
}
