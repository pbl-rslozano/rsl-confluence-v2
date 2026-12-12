// v2.10 (F3, K-Dense MTF audit): native weekly candles must open Monday 00:00 UTC on every venue.
// Run: node scripts/run-engine-tests.mjs week-edge.test.mjs
import { weekAligned, MONDAY_ANCHOR_MS } from "./week-edge.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const D = 86_400_000, W = 7 * D;
const bar = (time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
const mon = Date.UTC(2026, 10, 30); // Monday 30 Nov 2026

console.log("\n# Monday anchor");
ok("anchor is Monday 5 Jan 1970 00:00 UTC", MONDAY_ANCHOR_MS === Date.UTC(1970, 0, 5) && new Date(MONDAY_ANCHOR_MS).getUTCDay() === 1);

console.log("\n# weekly rows");
const weeks = [bar(mon - 2 * W), bar(mon - W), bar(mon)];
ok("Monday weeks are kept", weekAligned(weeks, "1w").length === 3);
const sunday = [bar(mon - W - D), bar(mon - D)];   // Sunday 00:00 UTC weeks (another alignment)
ok("Sunday-cut weeks are skipped", weekAligned(sunday, "1w").length === 0);
const hk = [bar(mon - W - 8 * 3_600_000), bar(mon)]; // Sunday 16:00 UTC (UTC+8 week) is skipped, Monday kept
const kept = weekAligned(hk, "1w");
ok("only the Monday row of a mixed list is kept", kept.length === 1 && kept[0].time === mon);

console.log("\n# other intervals untouched");
const days = [bar(mon - D), bar(mon), bar(mon + 3_600_000)];
ok("1d and shorter are returned as given", weekAligned(days, "1d") === days && weekAligned(days, "4h") === days);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
