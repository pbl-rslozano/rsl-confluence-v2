// v2.11 (WP46): the Scenarios view state shared by the detail sheet's panel and the full-screen bar.
// Run: npm run test:scenario-view   (node scripts/run-engine-tests.mjs scenario-view.test.mjs)
import { initialScenarioView, scenarioViewReducer, showOnChart } from "./scenario-view.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  const s0 = initialScenarioView("binance|1h|BTCUSDT");
  ok("starts hidden at 6 bars for its asset", same(s0, { assetKey: "binance|1h|BTCUSDT", horizon: 6, show: false }));

  const shown = scenarioViewReducer(s0, { type: "show" });
  ok("show then hide", shown.show === true && scenarioViewReducer(shown, { type: "hide" }).show === false);

  const h24 = scenarioViewReducer(shown, { type: "horizon", h: 24 });
  ok("horizon change keeps show", h24.show === true && h24.horizon === 24);

  const other = scenarioViewReducer(h24, { type: "asset", key: "binance|1h|ETHUSDT" });
  ok("coin change clears show and horizon stays", other.show === false && other.horizon === 24 && other.assetKey === "binance|1h|ETHUSDT");

  const sameAsset = scenarioViewReducer(h24, { type: "asset", key: "binance|1h|BTCUSDT" });
  ok("the same asset again changes nothing (same object)", sameAsset === h24);
  ok("show while shown returns the same object", scenarioViewReducer(shown, { type: "show" }) === shown);
  ok("a horizon that is not 6 or 24 is ignored", scenarioViewReducer(shown, { type: "horizon", h: 12 }) === shown);
  ok("an unknown action changes nothing", scenarioViewReducer(shown, { type: "nope" }) === shown);

  // The Show click: dispatch "show" and ask the chart for full screen in the same click, before any await.
  const calls = [];
  const dispatch = (a) => calls.push(`dispatch:${a.type}`);
  const enterFull = () => { calls.push("enterFull"); return Promise.resolve(); };
  const ret = showOnChart(dispatch, enterFull);
  ok("Show calls enterFull exactly once, synchronously, after dispatching show", same(calls, ["dispatch:show", "enterFull"]), JSON.stringify(calls));
  ok("Show returns nothing to await", ret === undefined);
  const calls2 = [];
  showOnChart((a) => calls2.push(a.type), null);
  ok("with no chart mounted (e.g. replay open) Show still turns the projection on", same(calls2, ["show"]));
  const calls3 = [];
  showOnChart((a) => calls3.push(a.type), () => { throw new Error("refused"); });
  ok("a chart that throws does not undo show", same(calls3, ["show"]));
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`scenario-view: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
