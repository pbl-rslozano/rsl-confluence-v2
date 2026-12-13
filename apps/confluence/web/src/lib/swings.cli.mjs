// swings.cli.mjs — v2.10 (WP41, MTF-3): the structure levels a candle file gives, for the browser acceptance check.
// Prints JSON [{ kind, price, fromTime, confirmedAt }]: confirmedSwings(k, "medium", intervalMs) projected with
// projectSwings (a level exists from the close of the candle that confirmed it), the same code the workspace runs.
// Run (from apps/confluence/web): node scripts/run-engine-tests.mjs swings.cli.mjs <klines.json> <intervalMs>
import { readFileSync } from "node:fs";
import { confirmedSwings } from "./swings.ts";
import { projectSwings } from "./mtf-view.ts";

const [file, ms] = process.argv.slice(2);
const k = JSON.parse(readFileSync(file, "utf8"));
const swings = confirmedSwings(k, "medium", Number(ms)).swings;
const levels = projectSwings(swings, k, Number(ms));
process.stdout.write(JSON.stringify(levels.map((l, i) => ({ ...l, confirmedAt: swings[i].confirmedAt }))));
