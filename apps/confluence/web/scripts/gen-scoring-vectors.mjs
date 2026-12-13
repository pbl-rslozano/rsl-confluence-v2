/**
 * gen-scoring-vectors.mjs — v2.10 (WP38 step 1): regenerate docs/scoring-vectors/vectors.json.
 *
 *   node scripts/gen-scoring-vectors.mjs      (from apps/confluence/web)
 *
 * The inputs come from the seeded, network-free generator in src/lib/scoring-vectors.mjs; the outputs are the
 * live engine's. Run it only after an intended engine change (new ENGINE_VERSION / config id): the test
 * scoring-vectors.test.mjs fails until the vectors match the engine again. It refuses to re-pin changed engine code
 * under the same ENGINE_VERSION; `--refactor` re-pins only when every vector and the state trace are unchanged.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(web, "..", "..", "..", "docs", "scoring-vectors", "vectors.json");
const run = spawnSync(process.execPath, [join(web, "scripts", "run-engine-tests.mjs"), "scoring-vectors.mjs", "--write", target, ...process.argv.slice(2)], { cwd: web, stdio: "inherit" });
process.exitCode = run.status ?? 1;
