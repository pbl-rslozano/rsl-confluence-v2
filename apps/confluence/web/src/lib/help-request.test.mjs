// v2.11 minors (M-6, M-7): the shared rule for F1 / ? and the desktop menu's "User manual" item.
// Run: npm run test:help-request   (node scripts/run-engine-tests.mjs help-request.test.mjs)
import { helpKeyAction } from "./help-request.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const base = { key: "F1", editable: false, dialogOpen: false, helpOpen: false, source: "key" };
const act = (o) => helpKeyAction({ ...base, ...o });

try {
  ok("F1 with Help open → swallow (no browser help tab)", act({ helpOpen: true, dialogOpen: true, editable: true }) === "swallow", act({ helpOpen: true }));
  ok("? typed in a field → ignore", act({ key: "?", editable: true }) === "ignore");
  ok("menu with a dialog open → ignore", act({ source: "menu", key: "", dialogOpen: true }) === "ignore");
  ok("menu with nothing open → open", act({ source: "menu", key: "" }) === "open");
  ok("F1 in a field → ignore", act({ editable: true }) === "ignore");
  ok("F1 with nothing open → open", act({}) === "open");
  ok("? with nothing open → open", act({ key: "?" }) === "open");
  ok("? with Help open → ignore", act({ key: "?", helpOpen: true }) === "ignore");
  ok("menu with Help open → ignore", act({ source: "menu", key: "", helpOpen: true }) === "ignore");
  ok("menu while typing in a field → ignore", act({ source: "menu", key: "", editable: true }) === "ignore");
  ok("other key → ignore", act({ key: "a" }) === "ignore");
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`help-request: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
