#!/usr/bin/env node
/**
 * rust-loopback.mjs — the Rust OAuth loopback unit tests of `pnpm test` (v2.10, WP43 review m-6). Same steps as the
 * inline `node -e` it replaces: compile apps/confluence/desktop/src-tauri/src/oauth_loopback.rs with `rustc --test`
 * into the temp directory and run the test binary. The inline version exited 0 when the binary was killed by a signal
 * or could not be started (`process.exit(null)`); now that fails. A machine without rustc is still a pass, but it says
 * so ("SKIPPED"): whether `pnpm test` must require Rust is an owner decision.
 *
 *   node tools/rust-loopback.mjs        (from the repository root)
 */
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** compile / run: spawnSync results (run is null when nothing was run). → { code, note } */
export function loopbackOutcome(compile, run) {
  if (compile.error?.code === "ENOENT") return { code: 0, note: "rust-loopback: SKIPPED — rustc not found on PATH (the Rust OAuth loopback tests did not run)" };
  if (compile.status !== 0) return { code: compile.status || 1, note: `rust-loopback: rustc failed (${compile.signal ?? compile.error?.message ?? `exit ${compile.status}`})` };
  if (!run) return { code: 1, note: "rust-loopback: the test binary was not run" };
  if (run.status === 0) return { code: 0, note: null };
  return { code: run.status || 1, note: `rust-loopback: the test binary failed (${run.signal ?? run.error?.message ?? `exit ${run.status}`})` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = join(tmpdir(), `oauth_loopback_test${process.pid}`);
  const compile = spawnSync("rustc", ["--edition", "2021", "--test", "apps/confluence/desktop/src-tauri/src/oauth_loopback.rs", "-o", out], { stdio: "inherit" });
  const run = compile.status === 0 ? spawnSync(out, { stdio: "inherit" }) : null;
  const { code, note } = loopbackOutcome(compile, run);
  if (note) console.log(note);
  process.exit(code);
}
