// v2.12 (WP53): the ribbon model (placement, ids, live labels, menus, File page) and the ribbon store.
// Run: node scripts/run-engine-tests.mjs office-ribbon.test.mjs (from apps/confluence/web)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRibbon, KIT_STRINGS, shellT, menuAboutSection, infoPageHtml, aboutPageHtml } from "./office-ribbon.ts";
import { RIBBON_KEY, LEGACY_EXPAND_KEY, seedRibbonStore, readRibbonCfg, expandTarget } from "./office-ribbon-store.ts";

const en = JSON.parse(readFileSync(join(process.cwd(), "src/rsl/i18n/en.json"), "utf8"));
// The kit's own escape (office-kit.js `esc`).
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const t = (k, v) => (v && "count" in v ? `${k}:${v.count}` : k);

function fixture(over = {}) {
  const calls = [];
  const s = {
    loading: false, profileReady: true, autoRefresh: false,
    timeframe: "4h", timeframes: [{ value: "1h", label: "1 hour" }, { value: "4h", label: "4 hours" }],
    dataSource: "binance", sources: [{ value: "binance", label: "Binance" }, { value: "bybit", label: "Bybit Perpetual" }],
    quote: "USDT", quoteModes: [{ value: "USDT", label: "USDT" }, { value: "BEST", label: "Best" }],
    assetClass: "all", assetClasses: [{ value: "all", label: "All" }, { value: "crypto", label: "Crypto" }],
    universeLimit: 25, displayPref: "AUTO", currencies: [{ value: "AUTO", label: "Auto (USD)" }, { value: "EUR", label: "EUR" }],
    fngOpen: false, themePref: "system", lang: "en", languages: [{ code: "en", label: "English" }],
    reversalCount: 2, mode: "full", line: "single", narrow: false,
    workspace: "Personal", build: "2.12.0 (build 20261230)", contactHref: "mailto:dev@example.invalid",
    ...over,
  };
  const a = new Proxy({}, { get: (_o, name) => (...args) => { calls.push([name, ...args]); } });
  const model = buildRibbon(() => ({ s, a, t }));
  return { s, a, calls, model };
}
const allCmds = (model) => model.tabs.flatMap((tab) => tab.groups.flatMap((g) => g.cmds));
const byId = (model, id) => allCmds(model).find((c) => c.id === id);

test("every inventory command has one place", () => {
  const { model } = fixture();
  const ids = allCmds(model).map((c) => c.id);
  assert.deepEqual(ids, ["timeframe", "source", "quote", "assetClass", "universe", "refresh", "auto", "filter", "watch", "watchlists", "saved",
    "ledger", "paper", "inbox", "reversal", "profile", "fng", "radar", "currency", "rates", "theme", "language", "ribbonOptions", "expand"]);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(model.tabs.map((x) => x.id), ["home", "desk", "market", "view"]);
  assert.deepEqual(model.filePages.map((x) => x.id), ["info", "identity", "backup", "cloud", "api", "help", "settings", "languages", "about"]);
  assert.equal(typeof model.filePages[0].render, "function");
  assert.equal(model.filePages.at(-1).end, 1);
  for (const id of ["filter", "watch", "watchlists", "saved", "inbox", "profile"]) assert.equal(byId(model, id).slot, true, id);
  for (const p of model.filePages) assert.ok(p.render || p.run, p.id);
});

test("no command carries fng-toggle; every testid unique", () => {
  const { model } = fixture();
  const ids = allCmds(model).map((c) => c.testid).filter(Boolean);
  assert.ok(!ids.includes("fng-toggle"));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(byId(model, "fng").testid, "rb-fng");
  assert.equal(byId(model, "rates").testid, "fx-sources-open");
});

test("refresh disabled while loading", () => {
  const { s, model } = fixture();
  const r = byId(model, "refresh");
  assert.equal(r.enabled(), true);
  s.loading = true;
  assert.equal(r.enabled(), false);
  assert.equal(r.why, "shell.why.loading");
  assert.equal(r.testid, "rb-refresh");
  r.run();
});

test("labels follow state", () => {
  const { s, model } = fixture();
  const c = byId(model, "timeframe");
  assert.equal(c.label, "4 hours");
  assert.equal(c.ariaLabel, "ctl.timeframe: 4 hours");
  s.timeframe = "1h";
  assert.equal(c.label, "1 hour");
  assert.equal(c.ariaLabel, "ctl.timeframe: 1 hour");
  assert.equal(byId(model, "source").ariaLabel, "ctl.source: Binance");
  s.dataSource = "bybit";
  assert.equal(byId(model, "source").ariaLabel, "ctl.source: Bybit Perpetual");
  assert.equal(byId(model, "reversal").label, "ctl.alerts:2");
  s.reversalCount = 5;
  assert.equal(byId(model, "reversal").ariaLabel, "ctl.alerts:5");
  assert.equal(byId(model, "auto").ariaLabel, "ctl.manual");
  s.autoRefresh = true;
  assert.equal(byId(model, "auto").ariaLabel, "ctl.auto");
  assert.equal(byId(model, "auto").active(), true);
  assert.equal(byId(model, "quote").enabled(), true);
  s.quoteModes = [{ value: "USDT", label: "USDT" }];
  assert.equal(byId(model, "quote").enabled(), false);
  assert.equal(byId(model, "expand").active(), false);
  s.mode = "auto";
  assert.equal(byId(model, "expand").active(), true);
  assert.equal(byId(model, "language").label, "shell.cmd.language");
});

test("menus call the same setters", () => {
  const { calls, model } = fixture();
  const theme = byId(model, "theme").menu();
  assert.deepEqual(theme.map((x) => x.checked), [true, false, false]);
  theme.find((x) => x.label === "theme.dark").run();
  assert.deepEqual(calls.at(-1), ["setTheme", "dark"]);
  const uni = byId(model, "universe").menu();
  assert.equal(uni.find((x) => x.checked).label, "ctl.top");
  uni[1].run();
  assert.deepEqual(calls.at(-1), ["setUniverse", 50]);
  const tf = byId(model, "timeframe").menu();
  assert.deepEqual(tf.map((x) => [x.label, x.checked]), [["1 hour", false], ["4 hours", true]]);
  tf[0].run();
  assert.deepEqual(calls.at(-1), ["setTimeframe", "1h"]);
  byId(model, "currency").menu()[1].run();
  assert.deepEqual(calls.at(-1), ["setCurrency", "EUR"]);
  const opts = byId(model, "ribbonOptions").menu();
  assert.equal(opts.length, 6); // three modes, a line, two ribbon lines
  opts[2].run();
  assert.deepEqual(calls.at(-1), ["setMode", { mode: "auto" }]);
  opts[5].run();
  assert.deepEqual(calls.at(-1), ["setMode", { line: "single" }]);
  // v2.12 (FG-2 I-2, ADR-0032 (f)): on a phone the ribbon always folds like "Show tabs only", so the menu offers tabs only and full screen.
  const narrow = fixture({ narrow: true, mode: "tabs" });
  assert.deepEqual(byId(narrow.model, "ribbonOptions").menu().map((x) => [x.label, x.checked]), [["shell.kit.tabsOnly", true], ["shell.kit.fullScreen", false]]);
  byId(model, "expand").run();
  assert.deepEqual(calls.at(-1), ["toggleExpand"]);
  byId(model, "language").menu()[0].run();
  assert.deepEqual(calls.at(-1), ["setLang", "en"]);
});

test("desktop menu sections", () => {
  assert.equal(menuAboutSection("about"), "top");
  assert.equal(menuAboutSection("settings"), "top");
  assert.equal(menuAboutSection("backup.export"), "backup");
  assert.equal(menuAboutSection("backup.restore"), "backup");
  assert.equal(menuAboutSection("refresh"), null);
});

test("shellT", () => {
  const tr = (k) => `T(${k})`;
  assert.equal(shellT(tr)("File"), "T(shell.kit.file)");
  assert.equal(shellT(tr)("4 hours"), "4 hours");
  assert.equal(shellT(tr)("shell.why.loading"), "T(shell.why.loading)");
  for (const k of Object.values(KIT_STRINGS)) assert.ok(k in en, k);
  assert.equal(Object.keys(KIT_STRINGS).length, 10);
});

test("shell catalog keys exist in English", () => {
  const keys = ["shell.tab.home", "shell.tab.desk", "shell.tab.market", "shell.tab.view", "shell.grp.scan", "shell.grp.run", "shell.grp.find", "shell.grp.journal",
    "shell.grp.alerts", "shell.grp.scoring", "shell.grp.context", "shell.grp.money", "shell.grp.appearance", "shell.grp.layout", "shell.cmd.radar", "shell.cmd.fng",
    "shell.cmd.theme", "shell.cmd.language", "shell.cmd.ribbonOptions", "shell.cmd.expand", "shell.cmd.auto", "shell.cmd.rates", "shell.why.loading",
    "shell.file.info", "shell.file.identity", "shell.file.backup", "shell.file.cloud", "shell.file.api", "shell.file.help", "shell.file.settings", "shell.file.languages", "shell.file.about"];
  for (const k of keys) assert.ok(k in en, k);
  // every key the model asks for exists (labels read through a recording t)
  const seen = new Set();
  const rec = (k) => { seen.add(k); return k; };
  const { s, a } = fixture();
  const m = buildRibbon(() => ({ s, a, t: rec }));
  for (const c of allCmds(m)) { void c.label; void c.ariaLabel; if (c.menu) c.menu(); }
  m.tabs.forEach((x) => { void x.label; x.groups.forEach((g) => void g.label); });
  m.filePages.forEach((p) => void p.label);
  infoPageHtml(s, rec, esc); aboutPageHtml(s, rec, esc, "<svg></svg>");
  for (const k of seen) assert.ok(k in en, `missing catalog key ${k}`);
});

test("File page HTML escapes", () => {
  const { s } = fixture({ workspace: "<b>&" });
  const html = infoPageHtml(s, (k) => k, esc);
  assert.ok(html.includes("&#60;b&#62;&#38;"));
  assert.ok(!html.includes("<b>"));
  for (const act of ["identity", "backup", "cloud", "api", "help", "tour", "howScoring", "settings", "languages", "about"]) assert.ok(html.includes(`data-act="${act}"`), act);
  assert.ok(html.includes('data-testid="help-open"'));
  const about = aboutPageHtml(s, (k) => k, esc, '<svg id="x"></svg>');
  assert.ok(about.includes('<svg id="x"></svg>'));
  for (const act of ["about", "coffee", "licences", "thanks", "updates"]) assert.ok(about.includes(`data-act="${act}"`), act);
  assert.ok(about.includes('href="mailto:dev@example.invalid"'));
  assert.ok(about.lastIndexOf("rsLozano") > about.lastIndexOf("data-act"), "credit last");
});

test("File page actions call the same handlers", () => {
  const { calls, model } = fixture();
  const page = (id) => model.filePages.find((p) => p.id === id);
  page("identity").run(); assert.deepEqual(calls.at(-1), ["openAbout", "identity"]);
  page("backup").run(); assert.deepEqual(calls.at(-1), ["openAbout", "backup"]);
  page("cloud").run(); assert.deepEqual(calls.at(-1), ["openAbout", "cloud"]);
  page("api").run(); assert.deepEqual(calls.at(-1), ["openPrivateApi"]);
  page("help").run(); assert.deepEqual(calls.at(-1), ["openHelp"]);
  page("settings").run(); assert.deepEqual(calls.at(-1), ["openAbout", "top"]);
  page("languages").run(); assert.deepEqual(calls.at(-1), ["openAbout", "languages"]);
});

/* ---- store ---- */
const mem = (init = {}) => {
  const m = new Map(Object.entries(init)), log = [];
  return { log, m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { log.push(["set", k, v]); m.set(k, String(v)); }, removeItem: (k) => { log.push(["rm", k]); m.delete(k); } };
};
test("seed absent", () => {
  const st = mem();
  assert.equal(RIBBON_KEY, "rsl-ct-ribbon");
  assert.deepEqual(seedRibbonStore(st), { mode: "full", line: "single" });
  assert.deepEqual(st.log.find((x) => x[0] === "set"), ["set", "rsl-ct-ribbon", '{"mode":"full","line":"single"}']);
});
test("seed legacy expanded", () => {
  const st = mem({ [LEGACY_EXPAND_KEY]: "1" });
  assert.equal(LEGACY_EXPAND_KEY, "ct-list-expanded");
  assert.deepEqual(seedRibbonStore(st), { mode: "auto", line: "single", before: "full" });
  assert.equal(st.m.has("ct-list-expanded"), false);
  assert.deepEqual(JSON.parse(st.m.get("rsl-ct-ribbon")), { mode: "auto", line: "single", before: "full" });
  const off = mem({ [LEGACY_EXPAND_KEY]: "0" });
  assert.deepEqual(seedRibbonStore(off), { mode: "full", line: "single" });
  assert.equal(off.m.has("ct-list-expanded"), false);
});
test("seed garbage", () => {
  const st = mem({ "rsl-ct-ribbon": "{" });
  assert.deepEqual(seedRibbonStore(st), { mode: "full", line: "single" });
  assert.deepEqual(st.log.find((x) => x[0] === "set"), ["set", "rsl-ct-ribbon", '{"mode":"full","line":"single"}']);
  const odd = mem({ "rsl-ct-ribbon": '{"mode":"weird","line":"classic","before":"auto"}' });
  assert.deepEqual(seedRibbonStore(odd), { mode: "full", line: "classic" });
  const kept = mem({ "rsl-ct-ribbon": '{"mode":"tabs","line":"classic"}', [LEGACY_EXPAND_KEY]: "1" });
  assert.deepEqual(seedRibbonStore(kept), { mode: "tabs", line: "classic" });
  assert.equal(kept.m.has("ct-list-expanded"), false);
});
test("seed blocked", () => {
  const st = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(seedRibbonStore(st), { mode: "full", line: "single" });
  assert.deepEqual(seedRibbonStore(null), { mode: "full", line: "single" });
  assert.deepEqual(readRibbonCfg(st), { mode: "full", line: "single" });
  assert.deepEqual(readRibbonCfg(null), { mode: "full", line: "single" });
});
test("expand on/off", () => {
  const on = expandTarget({ mode: "tabs", line: "single" });
  assert.deepEqual(on, { mode: "auto", before: "tabs" });
  assert.deepEqual(expandTarget({ mode: "auto", line: "single", before: "tabs" }), { mode: "tabs" });
  assert.deepEqual(expandTarget({ mode: "auto", line: "single" }), { mode: "full" });
  assert.deepEqual(expandTarget({ mode: "full", line: "classic" }), { mode: "auto", before: "full" });
  assert.deepEqual(readRibbonCfg(mem({ "rsl-ct-ribbon": '{"mode":"auto","line":"single","before":"tabs"}' })), { mode: "auto", line: "single", before: "tabs" });
});
