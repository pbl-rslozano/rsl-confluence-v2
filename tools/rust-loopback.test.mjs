// The Rust OAuth loopback step of `pnpm test` (v2.10, WP43 review m-6): a crash, a kill or a test binary that was never
// built fails the step; only a missing compiler is a visible skip, as before. Run: node --test tools/rust-loopback.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { loopbackOutcome } from "./rust-loopback.mjs";

test("compiled and passed → 0", () => assert.deepEqual(loopbackOutcome({ status: 0 }, { status: 0 }), { code: 0, note: null }));
test("a failing test binary keeps its exit status", () => assert.equal(loopbackOutcome({ status: 0 }, { status: 101 }).code, 101));
test("a test binary killed by a signal fails (status null was exit 0 before)", () => {
  const r = loopbackOutcome({ status: 0 }, { status: null, signal: "SIGABRT" });
  assert.equal(r.code, 1);
  assert.match(r.note, /SIGABRT/);
});
test("a test binary that could not be started fails", () => assert.equal(loopbackOutcome({ status: 0 }, { status: null, error: new Error("spawn ENOENT") }).code, 1));
test("a compile error keeps rustc's status; a killed rustc fails", () => {
  assert.equal(loopbackOutcome({ status: 1 }, null).code, 1);
  assert.equal(loopbackOutcome({ status: null, signal: "SIGKILL" }, null).code, 1);
});
test("no rustc on this machine: a visible skip, exit 0 (as before; requiring Rust is an owner decision)", () => {
  const r = loopbackOutcome({ status: null, error: Object.assign(new Error("spawnSync rustc ENOENT"), { code: "ENOENT" }) }, null);
  assert.equal(r.code, 0);
  assert.match(r.note, /SKIPPED.*rustc not found/);
});
