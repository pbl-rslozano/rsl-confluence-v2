/**
 * gen-scoring-maths-doc.mjs — v2.10 (WP38): rewrite the generated parts of docs/scoring-maths.md (bloc table,
 * indicator tables, machine-readable block) from the checked indicator table and the live engine.
 *
 *   node scripts/gen-scoring-maths-doc.mjs      (from apps/confluence/web)
 *
 * Prose and code citations are written by hand; scoring-maths-doc.test.mjs checks them.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(web, "..", "..", "..", "docs", "scoring-maths.md");
const run = spawnSync(process.execPath, [join(web, "scripts", "run-engine-tests.mjs"), "scoring-maths-doc.mjs", "--write", target], { cwd: web, stdio: "inherit" });
process.exitCode = run.status ?? 1;
