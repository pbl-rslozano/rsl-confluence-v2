// v2.10 (WP39, audit M-2, M-3, P-22, P-23): exportable reports — forward-test and paper-journal reports as JSON and
// printable HTML, anonymised by default; strategy import from a forward-test report.
// Run: node scripts/run-engine-tests.mjs report.test.mjs
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { defaultStrategy, strategyId } from "./strategy.ts";
import { startForwardTest } from "./forward-test.ts";
import { verifyReport, withChecksum } from "./report-hash.ts";
import { BUILD_INFO } from "./build-info.ts";
import {
  REPORT_SCHEMA, REPORT_VERSION, REPORT_DISCLAIMER, forwardTestReport, paperJournalReport, reportHtml, reportFileName, createReportCache, REPORT_REUSE_MS,
} from "./report.ts";
import { parseStrategyImport, cleanStrategy, STRATEGY_IMPORT_MAX_BYTES } from "./strategy-import.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };
const FAIL_REP_JSON_LENGTH = 4003, FAIL_REP_SHA256 = "b9ab45e4826ad742a4621006a40995454510356733ecda8ab5badd2611291021";
const H = 3_600_000, DAY = 86_400_000, T0 = Date.UTC(2026, 8, 1);

// The UI catalog (English) through a tiny {var} formatter, as the HTML report gets it from the app.
const en = JSON.parse(readFileSync(join(process.cwd(), "src/rsl/i18n/en.json"), "utf8"));
const t = (key, vars = {}) => {
  const s = en[key];
  if (typeof s !== "string") throw new Error(`missing catalog key ${key}`);
  return s.replace(/\{(\w+)(?:, number)?\}/g, (_m, k) => (k in vars ? String(vars[k]) : `{${k}}`));
};
const html = (report) => reportHtml(report, { t, lang: "en", dir: "ltr" });
const fail0 = () => reportHtml(forwardTestReport(ftOf(), failingLog, { now: afterDecision, notes: false }), { t, lang: "en", dir: "ltr" });
const escHtml = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// An identity and free text that must not leak into an anonymised report.
const IDENTITY = { displayName: "Ronald Q. Trader", customerCode: "ZQXW" };
const SECRET_NAME = `Ronald's ZQXW breakout`;
const NOTE = "Ronald note: felt good about ZQXW";
const REASON = "pre-trade reason ZQXW gut feeling";

const rs = (items, tfs = ["1h"]) => ({ v: 1, name: SECRET_NAME, tfs, root: { op: "all", items } });
const strategy = { ...defaultStrategy(["1h"]), name: SECRET_NAME, entry: rs([{ kind: "change", params: { bars: 1, op: "gte", x: 4 } }]), maxBars: 2 };
const trade = (pair, i, net, over = {}) => ({
  pair, side: "long", entryIdx: i, exitIdx: i + 2, entryTime: T0 + i * H, exitTime: T0 + (i + 2) * H, entry: 100, exit: 100 * (1 + net), stop: 98, target: null,
  reason: "time", gross: net + 0.002, net, r: net / 0.02, riskFrac: 0.02, open: false, ...over,
});
const ftOf = (over = {}) => ({ ...startForwardTest(strategy, { name: SECRET_NAME, source: "binance", tf: "1h", universe: ["BTCUSDT", "ETHUSDT"], now: T0 }), ...over });
const failingLog = Array.from({ length: 12 }, (_, i) => trade(i % 2 ? "ETHUSDT" : "BTCUSDT", i * 5, -0.004));
const passingLog = Array.from({ length: 35 }, (_, i) => trade(i % 2 ? "ETHUSDT" : "BTCUSDT", i * 5, 0.006));
const afterDecision = T0 + 91 * DAY;

console.log("\n# forward-test report (JSON)");
const ft = ftOf();
const failRep = forwardTestReport(ft, failingLog, { now: afterDecision, notes: false });
{
  ok("schema id and version", failRep.schema === REPORT_SCHEMA && REPORT_SCHEMA === "rsl-report" && failRep.version === REPORT_VERSION && REPORT_VERSION === 1);
  ok("kind forward-test", failRep.kind === "forward-test");
  ok("app version and build from BUILD_INFO", failRep.app.version === BUILD_INFO.version && failRep.app.build === String(BUILD_INFO.build), JSON.stringify(failRep.app));
  ok("engine id 5c30b5c39f5ba3f2", failRep.engine === "5c30b5c39f5ba3f2", failRep.engine);
  ok("disclaimer", failRep.disclaimer === REPORT_DISCLAIMER && REPORT_DISCLAIMER === "paper trading · not financial advice");
  ok("config: exchange and timeframe", failRep.config.source === "binance" && failRep.config.tf === "1h");
  ok("pairs kept", JSON.stringify(failRep.pairs) === JSON.stringify(["BTCUSDT", "ETHUSDT"]));
  ok("dates kept (start, decision)", failRep.dates.startedAt === new Date(T0).toISOString() && failRep.dates.decisionDate === new Date(ft.decisionDate).toISOString());
  ok("pass rule", failRep.passRule.minClosedTrades === 30 && failRep.passRule.minAvgNetPct === 0);
  ok("strategy embedded with its rules and id", failRep.strategy.id === ft.id && failRep.strategy.rules.entry.root.items[0].kind === "change" && failRep.strategy.rules.maxBars === 2);
  ok("verdict FAILED with its failed checks", failRep.verdict.status === "failed" && failRep.verdict.pass === false && failRep.verdict.decided === true
    && failRep.verdict.checks.minClosedTrades.ok === false && failRep.verdict.checks.minClosedTrades.have === 12 && failRep.verdict.checks.avgNet.ok === false, JSON.stringify(failRep.verdict));
  ok("results: every trade with its net % after costs", failRep.results.trades.length === 12 && Math.abs(failRep.results.trades[0].netPct - -0.4) < 1e-9, JSON.stringify(failRep.results.trades[0]));
  ok("results: return in % of starting equity", typeof failRep.results.returnPct === "number" && failRep.results.returnPct < 0, failRep.results.returnPct);
  ok("checksum verifies", verifyReport(JSON.stringify(failRep, null, 2)).status === "ok");
  const passRep = forwardTestReport(ft, passingLog, { now: afterDecision, notes: false });
  ok("a passing test: verdict PASSED", passRep.verdict.status === "passed" && passRep.verdict.pass === true && passRep.verdict.checks.minClosedTrades.ok && passRep.verdict.checks.avgNet.ok);
  const running = forwardTestReport(ft, passingLog, { now: T0 + 10 * DAY, notes: false });
  ok("before the decision date: running, not decided (pass null)", running.verdict.status === "running" && running.verdict.decided === false && running.verdict.pass === null);
}

console.log("\n# anonymised by default (D4, M-3)");
{
  const json = JSON.stringify(failRep);
  const page = html(failRep);
  const leaks = (s) => [IDENTITY.displayName, IDENTITY.customerCode, "Ronald", SECRET_NAME].filter((x) => s.includes(x));
  ok("anonymised JSON: no name, customer code or free-text name", leaks(json).length === 0, leaks(json).join());
  ok("anonymised HTML: no name, customer code or free-text name", leaks(page).length === 0, leaks(page).join());
  ok("notesIncluded false; no name field; strategy has no name", failRep.notesIncluded === false && !("name" in failRep) && !("name" in failRep.strategy.rules) && !("name" in failRep.strategy.rules.entry));
  const file = reportFileName("forward-test", "json", new Date(afterDecision), ft.id);
  ok("file name has no customer code and is neutral", !file.includes(IDENTITY.customerCode) && !file.includes("PERS") && /^ConfluenceTerminal_forward-test-report_[0-9a-f]{16}_\d{8}\.json$/.test(file), file);
  ok("HTML file name", /^ConfluenceTerminal_paper-journal-report_\d{8}\.html$/.test(reportFileName("paper-journal", "html", new Date(afterDecision))));
  const withNotes = forwardTestReport(ft, failingLog, { now: afterDecision, notes: true });
  ok("Include my notes: the names appear in JSON and HTML", withNotes.notesIncluded === true && withNotes.name === SECRET_NAME && withNotes.strategy.rules.name === SECRET_NAME
    && JSON.stringify(withNotes).includes(SECRET_NAME) && html(withNotes).includes("Ronald&#39;s ZQXW breakout"));
}

console.log("\n# paper journal report: amounts as % of starting equity");
const START = 10_000;
const journal = [
  { id: "P-1", openedAt: T0, closedAt: T0 + 5 * H, pair: "BTCUSDT", src: "binance", tf: "1h", side: "long", size: 0.5, entry: 60000, exit: 60600, stop: 59000, target: 62000,
    fees: 12, funding: 3, pnl: 285, r: 0.57, reason: "manual", configId: "5c30b5c39f5ba3f2", proposalId: "abcdef0123456789", approvedAt: T0, approvedBy: "owner", mae: -0.2, mfe: 0.8, preReason: REASON, tag: "breakout", notes: NOTE },
  { id: "P-2", openedAt: T0 + DAY, closedAt: T0 + DAY + 3 * H, pair: "ETHUSDT", src: "binance", tf: "1h", side: "short", size: 2, entry: 3000, exit: 3075, stop: 3060, target: 2880,
    fees: 6, funding: -1, pnl: -155, r: -1.29, reason: "stop", configId: "5c30b5c39f5ba3f2", proposalId: "0123456789abcdef", approvedAt: T0 + DAY, approvedBy: "owner", preReason: REASON, tag: "trend" },
];
const settings = { riskPerTradePct: 0.5, maxOpenRiskPct: 3, maxPositions: 5, maxPerClusterPositions: 3, dailyLossLockPct: 2, weeklyLossLockPct: 5, stopAtrMult: 2, targetRR: 2, minScoreAbs: 30,
  allowShortsOnSpot: false, requireFreshSignal: true, maxSignalAgeBars: 2, deadManBars: 3, maxLeverage: 1, maxDrawdownLockPct: 10, maxCryptoPositions: 3, eventBlackout: true, timeStopBars: 0, allowIntradayProposals: false };
const account = { startingEquity: START, createdAt: T0 - DAY, settings };
const notesById = { "P-1": NOTE };
const jr = paperJournalReport(journal, account, { now: afterDecision, notes: false, notesById });
{
  ok("kind paper-journal, schema, engine", jr.kind === "paper-journal" && jr.schema === "rsl-report" && jr.version === 1 && jr.engine === "5c30b5c39f5ba3f2");
  ok("pnl as % of starting equity (285 of 10,000 = 2.85 %)", Math.abs(jr.trades[0].pnlPct - 2.85) < 1e-9 && Math.abs(jr.trades[1].pnlPct - -1.55) < 1e-9, JSON.stringify(jr.trades[0]));
  ok("fees, funding, notional as % of starting equity", Math.abs(jr.trades[0].feesPct - 0.12) < 1e-9 && Math.abs(jr.trades[0].fundingPct - 0.03) < 1e-9 && Math.abs(jr.trades[0].notionalPct - 300) < 1e-9);
  ok("net result in % of starting equity (+1.30 %)", Math.abs(jr.verdict.netPct - 1.3) < 1e-9 && jr.verdict.status === "gain", JSON.stringify(jr.verdict));
  const keys = new Set();
  const walk = (x) => { if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) { keys.add(k); walk(v); } };
  walk(jr);
  const money = ["pnl", "size", "fees", "funding", "startingEquity", "balance", "equity", "proposalId", "approvedBy", "id"].filter((k) => keys.has(k));
  ok("no absolute amounts, sizes or ids", money.length === 0, money.join());
  ok("absolute numbers absent from the file", !JSON.stringify(jr).includes("10000") && !JSON.stringify(jr).includes("285"));
  ok("pairs, dates and rules kept", JSON.stringify(jr.pairs) === JSON.stringify(["BTCUSDT", "ETHUSDT"]) && jr.trades[0].openedAt === new Date(T0).toISOString() && jr.config.settings.riskPerTradePct === 0.5);
  const json = JSON.stringify(jr), page = html(jr);
  const leaks = (s) => [NOTE, REASON, "breakout", "trend", IDENTITY.customerCode, "Ronald"].filter((x) => s.includes(x));
  ok("anonymised journal JSON: no notes, reasons or setup tags", leaks(json).length === 0, leaks(json).join());
  ok("anonymised journal HTML: no notes, reasons or setup tags", leaks(page).length === 0, leaks(page).join());
  const jn = paperJournalReport(journal, account, { now: afterDecision, notes: true, notesById });
  ok("Include my notes: reason, tag and notes appear", jn.trades[0].preReason === REASON && jn.trades[0].tag === "breakout" && jn.trades[0].notes === NOTE && html(jn).includes("felt good about ZQXW"));
  ok("journal checksum verifies", verifyReport(JSON.stringify(jr)).status === "ok");
  ok("a loss is a loss", paperJournalReport([journal[1]], account, { now: afterDecision, notes: false }).verdict.status === "loss");
}

console.log("\n# HTML: self-contained, A4, disclaimer, FAIL as prominent as PASS");
{
  const fail = html(failRep), pass = html(forwardTestReport(ft, passingLog, { now: afterDecision, notes: false }));
  ok("a full document with the language and direction", /^<!doctype html>/i.test(fail) && /<html lang="en" dir="ltr">/.test(fail));
  ok("A4 print page", /@page\s*\{[^}]*size:\s*A4/.test(fail));
  ok("contains the disclaimer banner", fail.includes("paper trading · not financial advice") && /class="banner"/.test(fail));
  for (const [name, page] of [["forward", fail], ["journal", html(jr)]]) {
    const urls = [...page.matchAll(/(?:https?:)?\/\/[^\s"'<>)]+/g)].map((m) => m[0]);
    ok(`${name}: no external URLs`, urls.length === 0, urls.join(" "));
    ok(`${name}: no script, link, img or iframe`, !/<(script|link|img|iframe|object|embed)\b/i.test(page) && !/@import|url\(/i.test(page));
  }
  const verdictOf = (page) => /<section class="(verdict [^"]+)" data-verdict="([a-z]+)"[^>]*>([\s\S]*?)<\/section>/.exec(page);
  const vf = verdictOf(fail), vp = verdictOf(pass);
  ok("the verdict block exists for FAIL and PASS", !!vf && !!vp && vf[2] === "failed" && vp[2] === "passed", `${vf?.[2]} ${vp?.[2]}`);
  const skeleton = (inner) => inner.replace(/>[^<]*</g, "><").replace(/verdict-(fail|pass)|check-(ok|no)/g, "X");
  ok("FAIL and PASS use the same element structure", !!vf && !!vp && skeleton(vf[3]) === skeleton(vp[3]), `${vf?.[3]} | ${vp?.[3]}`);
  ok("FAIL and PASS classes differ only in the tone", vf[1] === "verdict verdict-fail" && vp[1] === "verdict verdict-pass");
  const rule = (page, cls) => new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(page)?.[1] ?? "";
  const props = (css) => css.split(";").map((x) => x.split(":")[0].trim()).filter(Boolean).sort().join();
  ok("the tone rules set only colours, the same properties for both", props(rule(fail, "verdict-fail")) === props(rule(fail, "verdict-pass")) && props(rule(fail, "verdict-fail")) === "background,border-color,color", props(rule(fail, "verdict-fail")));
  ok("verdict word FAIL / PASS shown", vf[3].includes(t("rp.v.failed")) && vp[3].includes(t("rp.v.passed")));
  ok("the verdict is the first section (same place for both)", fail.indexOf("<section") === fail.indexOf('<section class="verdict') && pass.indexOf("<section") === pass.indexOf('<section class="verdict'));
  ok("the failed checks are spelled out", fail.includes(t("rp.why.trades", { closed: 12, n: 30 })), "");
  ok("the checksum is shown with what it does and does not prove", fail.includes(failRep.sha256) && fail.includes(escHtml(t("rp.checksumNote"))));
  // v2.12 (WP54, spec call 10): the small app icon (inline SVG, no id, no URL) sits beside the page-end brand line.
  ok("brand and build stamp at the page end only", /<footer[^>]*><svg [^>]*>[\s\S]*?<\/svg>rsL Confluence Terminal [\d.]+ · build \d{8} · Created by rsLozano<\/footer>\s*<\/main>\s*<\/body>/.test(fail) && fail.indexOf("rsLozano") === fail.lastIndexOf("rsLozano"));
  // v2.12 (WP54): the report's data is unchanged by the logo — same JSON and checksum as before the icon (captured at Task 15's base).
  // Literals captured at Task 15's base (build 20261214). `app` (version and build) and the checksum that covers it are
  // left out so a release bump does not break this; the checksum still verifies ("checksum verifies" above).
  const frozen = JSON.stringify({ ...failRep, app: null, sha256: null });
  const frozenSha = createHash("sha256").update(frozen).digest("hex");
  ok("JSON report unchanged", frozen.length === FAIL_REP_JSON_LENGTH && frozenSha === FAIL_REP_SHA256, `${frozen.length} ${frozenSha}`);
  const words = /proof that|tamper-proof|tamper proof|signed by|signature/i;
  ok("never claims tamper-proof, signed or proof", !words.test(fail.replace(escHtml(t("rp.checksumNote")), "")) && !/tamper|signed/i.test(t("rp.checksumNote")));
  const ar = reportHtml(failRep, { t, lang: "ar", dir: "rtl" });
  ok("right-to-left languages", /<html lang="ar" dir="rtl">/.test(ar));
  ok("HTML escapes text", reportHtml(forwardTestReport({ ...ft, name: "<b>x</b>" }, failingLog, { now: afterDecision, notes: true }), { t, lang: "en", dir: "ltr" }).includes("&lt;b&gt;x&lt;/b&gt;"));
}

console.log("\n# Import strategy (P-23): strict, no side effects");
{
  const text = JSON.stringify(failRep, null, 2);
  const r = parseStrategyImport(text);
  const plain = (s) => { const { name: _n, ...rest } = s; return JSON.stringify({ ...rest, entry: { ...rest.entry, name: undefined } }); };
  ok("round trip: export → import → identical strategy", r.ok && plain(r.strategy) === plain(strategy) && strategyId(r.strategy) === strategyId(strategy), r.ok ? "" : r.error);
  ok("notes excluded → no name (the Lab gives a neutral one)", r.ok && r.name === null && r.strategy.name === undefined && r.strategy.entry.name === undefined);
  ok("checksum status reported", r.ok && r.checksum === "ok");
  const rn = parseStrategyImport(JSON.stringify(forwardTestReport(ft, failingLog, { now: afterDecision, notes: true })));
  ok("notes included → the strategy's name", rn.ok && rn.name === SECRET_NAME);
  const edited = JSON.parse(text); edited.strategy.rules.stopAtr = 3;
  const re = parseStrategyImport(JSON.stringify(edited));
  ok("an edited report still imports when valid, flagged changed", re.ok && re.checksum === "changed" && re.strategy.stopAtr === 3);
  const reject = (label, input, code) => { const x = parseStrategyImport(input); ok(`${label} → rejected (${code})`, !x.ok && x.error === code, JSON.stringify(x).slice(0, 200)); };
  reject("malformed JSON", text.slice(0, -5), "notJson");
  reject("not an object", "[]", "schema");
  reject("another schema", JSON.stringify({ ...failRep, schema: "rsl-signal-ledger" }), "schema");
  reject("wrong version", JSON.stringify({ ...failRep, version: 2 }), "version");
  reject("a journal report", JSON.stringify(jr), "kind");
  const tf5 = JSON.parse(text); tf5.strategy.rules.entry.tfs = ["15m", "1h", "4h", "1d", "1w"];
  reject("5 timeframes (MAX_TFS = 4)", JSON.stringify(tf5), "invalid");
  const unk = JSON.parse(text); unk.strategy.rules.entry.root.items = [{ kind: "eval", params: { code: "alert(1)" } }];
  reject("unknown condition kind", JSON.stringify(unk), "invalid");
  const badParam = JSON.parse(text); badParam.strategy.rules.entry.root.items[0].params.code = "x";
  reject("unknown parameter", JSON.stringify(badParam), "invalid");
  const risk = JSON.parse(text); risk.strategy.rules.riskPct = 50;
  reject("risk out of range", JSON.stringify(risk), "invalid");
  reject("oversized file", text + " ".repeat(STRATEGY_IMPORT_MAX_BYTES), "tooLarge");
  ok("size limit is 5 MB", STRATEGY_IMPORT_MAX_BYTES === 5 * 1024 * 1024);
  const extra = JSON.parse(text); extra.strategy.rules.onLoad = "fetch('x')"; extra.strategy.rules.entry.root.items[0].onLoad = "x"; extra.strategy.rules.entry.onLoad = 1;
  const rx = parseStrategyImport(JSON.stringify(extra));
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  ok("unknown strategy, rule-set and condition fields are dropped (never kept or run)", rx.ok && !own(rx.strategy, "onLoad") && !own(rx.strategy.entry, "onLoad") && !own(rx.strategy.entry.root.items[0], "onLoad"));
  const longName = JSON.parse(JSON.stringify(forwardTestReport(ft, failingLog, { now: afterDecision, notes: true }))); longName.name = "n".repeat(500); longName.strategy.rules.name = "n".repeat(500);
  const rl = parseStrategyImport(JSON.stringify(longName));
  ok("a long name is cut to 60 characters", rl.ok && rl.name.length === 60);
  // Bytes, not characters: a 5 MB limit counts UTF-8 bytes.
  ok("byte input accepted", parseStrategyImport(new TextEncoder().encode(text)).ok);
  const fresh = withChecksum({ schema: "rsl-report", version: 1, kind: "forward-test" });
  reject("a report without a strategy", JSON.stringify(fresh), "invalid");
}

console.log("\n# review fixes (I-1, M-1 … M-7)");
{
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const text2 = JSON.stringify(failRep, null, 2);
  ok("fixture: the condition params appear once in the file", text2.split('"x": 4').length === 2);
  // I-1: real own keys (JSON.parse creates them), as a crafted file would carry them.
  for (const [key, value] of [["__proto__", '{"polluted": 1}'], ["constructor", "5"], ["toString", "5"], ["valueOf", "5"]]) {
    const r = parseStrategyImport(text2.replace('"x": 4', `"x": 4, ${JSON.stringify(key)}: ${value}`));
    ok(`import: params key "${key}" → rejected (invalid, unknown param)`, !r.ok && r.error === "invalid" && String(r.detail).includes(`unknown param ${key}`), JSON.stringify(r).slice(0, 200));
  }
  ok("nothing was polluted", ({}).polluted === undefined && Object.prototype.polluted === undefined);
  const raw = JSON.parse(`{"bars": 1, "op": "gte", "x": 4, "__proto__": {"polluted": 1}, "constructor": 5, "toString": 5, "junk": 1}`);
  const stray = { ...strategy, entry: { ...strategy.entry, root: { op: "all", items: [{ kind: "change", params: raw }] } } };
  const cleaned = cleanStrategy(stray);
  const p = cleaned.entry.root.items[0].params;
  ok("cleanStrategy rebuilds params from the kind's known keys only", Object.keys(p).sort().join() === "bars,op,x" && !own(p, "__proto__") && !own(p, "constructor") && Object.getPrototypeOf(p) === Object.prototype && p.polluted === undefined, JSON.stringify(Object.keys(p)));
  ok("the strategy id is unchanged by stray keys", strategyId(cleaned) === strategyId(strategy) && strategyId(cleanStrategy(cleaned)) === strategyId(strategy));
  const exported = forwardTestReport({ ...ft, strategy: stray }, failingLog, { now: afterDecision, notes: false });
  ok("the exported strategy carries no stray key", Object.keys(exported.strategy.rules.entry.root.items[0].params).sort().join() === "bars,op,x");
  // M-4: a deeply nested file is refused with a clear reason, not a stack overflow.
  const deep = '{"schema":"rsl-report","version":1,"kind":"forward-test","strategy":{"rules":{"v":1,"side":"long","entry":{"v":1,"tfs":["1h"],"root":' + '{"op":"all","items":['.repeat(20000) + '{"kind":"squeeze","params":{}}' + "]}".repeat(20000) + '},"exit":null,"stopAtr":2,"takeProfitR":null,"maxBars":null,"riskPct":0.5,"maxOpen":3}}}';
  let rd; try { rd = parseStrategyImport(deep); } catch (e) { rd = { thrown: String(e) }; }
  ok("a 20,000-deep group → rejected as nesting too deep (no throw)", rd.ok === false && rd.error === "invalid" && /nesting/.test(rd.detail), JSON.stringify(rd).slice(0, 160));
  // M-5: a report without a checksum is reported as such.
  const noSum = JSON.parse(text2); delete noSum.sha256;
  const rn = parseStrategyImport(JSON.stringify(noSum));
  ok("import of a report without a checksum → checksum missing", rn.ok && rn.checksum === "missing");
  // M-2: a GAIN with too few trades is not shown in the PASS (green) tone.
  const one = paperJournalReport([journal[0]], account, { now: afterDecision, notes: false });
  const toneOf = (page) => /<section class="(verdict [^"]+)"/.exec(page)?.[1];
  ok("journal GAIN with too few trades → neutral tone", one.verdict.status === "gain" && one.verdict.tooFewTrades && toneOf(html(one)) === "verdict verdict-open", toneOf(html(one)));
  const many = Array.from({ length: 30 }, (_, i) => ({ ...journal[0], id: `P-${i}`, openedAt: T0 + i * DAY, closedAt: T0 + i * DAY + H }));
  ok("journal GAIN with enough trades → PASS tone", toneOf(html(paperJournalReport(many, account, { now: afterDecision, notes: false }))) === "verdict verdict-pass");
  ok("journal LOSS with too few trades → neutral tone too", toneOf(html(paperJournalReport([journal[1]], account, { now: afterDecision, notes: false }))) === "verdict verdict-open");
  // M-3: the average check and the rule state the test's own threshold.
  const strict = ftOf({ rule: { minAvgNet: 0.001, minTrades: 30 } });
  const sp = html(forwardTestReport(strict, failingLog, { now: afterDecision, notes: false }));
  ok("avg check names the rule's own threshold (+0.10 %)", sp.includes(escHtml(t("rp.why.avg", { avg: "−0.40 %", pct: "+0.10 %" }))), "");
  ok("the pass rule paragraph names it too", sp.includes(escHtml(t("rp.rule", { n: 30, pct: "+0.10 %" }))) && fail0().includes(escHtml(t("rp.rule", { n: 30, pct: "0.00 %" }))));
  // M-6: the journal's settings are those at export time.
  ok("journal units say the settings are those at export time", /settings at export time/.test(jr.units) && html(jr).includes(escHtml(t("rp.j.settingsNote"))));
  // M-7: nothing closed → no value, not 0.
  const none = forwardTestReport(ft, [], { now: afterDecision, notes: false });
  ok("no counted trade → returnPct and maxDrawdownPct null", none.results.returnPct === null && none.results.maxDrawdownPct === null);
  ok("… shown as —", html(none).includes(`<dt>${escHtml(t("rp.returnLabel"))}</dt><dd>—</dd>`) && html(none).includes(`<dt>${escHtml(t("rp.ddLabel"))}</dt><dd>—</dd>`));
  // M-1: reuse only within REPORT_REUSE_MS, so a later export never carries a stale "Made" date.
  const cache = createReportCache(REPORT_REUSE_MS);
  let made = 0; const mk = () => ({ n: ++made });
  const a = cache.get("k", 1_000, mk), b = cache.get("k", 1_000 + REPORT_REUSE_MS - 1, mk);
  const c2 = cache.get("k", 1_000 + REPORT_REUSE_MS + 1, mk), d2 = cache.get("other", 1_000 + REPORT_REUSE_MS + 2, mk);
  ok("same inputs within the window → the same report", a === b);
  ok("after the window → a fresh report; other inputs → a fresh report", a === b && c2 !== a && d2 !== c2 && made === 3, String(made));
  ok("the window is 10 minutes", REPORT_REUSE_MS === 10 * 60_000);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
