/**
 * validate-catalogs.mjs — every catalog must:
 *   1. have exactly the English key set,
 *   2. use the same ICU argument names as English for each key,
 *   3. render every key through the rsL Core Kit formatter without throwing or leaking raw keys,
 *   4. use only CLDR plural categories valid for its language,
 *   5. keep brand / technical tokens untranslated,
 *   6. carry a valid status (APPROVED / CERTIFIED / MACHINE-CHECKED / DRAFT — scripts/catalog-status.mjs),
 *   7. keep the safety statements identical to tools/i18n-safety-lock.json (v2.5),
 *   8. (tier 1) translate every string — none left identical to English outside TIER1_SAME_AS_EN; machine drafts are
 *      listed in @pendingReview (final review I-1; such a catalog is hidden by default until CERTIFIED, ADR-0030).
 * Usage: node scripts/validate-catalogs.mjs [lang ...]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createI18n, LANGUAGES } from "../../../../packages/core/core/rsl-i18n.js";
import { statusErrors, safetyErrors, untranslatedErrors } from "./catalog-status.mjs";

const dir = fileURLToPath(new URL("../src/rsl/i18n/", import.meta.url));
const load = (c) => JSON.parse(readFileSync(join(dir, `${c}.json`), "utf8"));
const en = load("en");
const keys = Object.keys(en).filter((k) => !k.startsWith("@"));
/** ICU argument names, via a small recursive-descent walk (option bodies are text, not arguments). */
const argNames = (src) => {
  const names = new Set(); let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? "")) i++; };
  const word = () => { ws(); let w = ""; while (i < src.length && /[^\s,{}]/.test(src[i])) w += src[i++]; ws(); return w; };
  function text(inOption) {
    while (i < src.length) {
      const ch = src[i];
      if (ch === "'" && "{}#'".includes(src[i + 1] ?? "")) { const e = src.indexOf("'", i + 2); i = e < 0 ? src.length : e + 1; continue; }
      if (ch === "{") { arg(); continue; }
      if (ch === "}" && inOption) return;
      i++;
    }
  }
  function arg() {
    i++; names.add(word());
    if (src[i] === "}") { i++; return; }
    i++; const type = word();
    if (src[i] === "}") { i++; return; }
    i++;
    if (type === "number" || type === "date" || type === "time") { word(); i++; return; }
    for (;;) { ws(); if (src[i] === "}" || i >= src.length) { i++; return; } word(); i++; text(true); i++; }
  }
  text(false);
  return names;
};
const VARS = { version: "2.5.2", build: "20261108", size: "19.4 MB", event: "FOMC", hours: 5, id: "a1b2c3d4e5f60718", fee: 10, slip: 5, funding: 1, bars: 300, n: 3, count: 2, s: "1.2", time: "10:00", list: "BTC, ETH", customer: "Personal", theme: "light",
  kind: "sqlite", days: 5, value: "42", first: 10, last: 40, k: 4, name: "Ronald", total: 3, language: "English", reason: "test", date: "2027-01-29", h: 6,
  source: "Coins.ph (PH)", floor: "$250k", sha: "0123456789ab…", // v2.6
  code: "SAR", rate: "3.75", authority: "SAMA", band: "7.75–7.85", native: "USD", price: "$0.9987", coin: "FDUSD", dev: "−1.50 %", ref: "USDT", fallback: "built-in official pegs", // v2.7
  rank: 2, m: 300, pct: 10, series: "binance|4h", move: "+0.42 %", sim: 81, remaining: 2, exchange: "Binance Spot",
  pctl: 99, chg: "+1.00 %", share: 60, asia: 30, europe: 30, us: 40, venue: "Coinbase", z: "3.4", usd: "$1.2B", label: "Live ETF flows", long: "1,000", short: "500", net: "+500", delta: "+50", rejected: 1, duplicates: 0, level: "Severe", reference: "USDT", min: 1, max: 6,
  score: "+62", exit: 40, // v2.8 (WP23 Task 8): Confluence v2 line
  hit: "55.0 %", edge: "+3.0", ic: "1.50", psr: "0.70", churn: "12.5", // v2.8 (WP23 Task 9): Classic vs Confluence v2
  median: "$40K", mult: "3.4", longPct: 62, have: 12,
  amount: "1.2K", symbol: "USDT", from: "Binance", to: "unknown wallet", chain: "ethereum", // v2.8 (+ Step 4b liquidations, large transfers)
  current: "System", next: "Light", // v2.8 header (owner decision 16 Nov 2026): theme.cycle
  ft: "+40", bloc: "trend", hi: "$103.00", lo: "$97.00", when: "10:00", fr: "0.010 %", bp: "0.250 %", neff: 100, cases: 120, b: "0.612", // v2.8 Step 5 (WP22): scenario explanation and sheet
  rows: 120, added: 12, journal: 8, jadded: 2, prereg: 3, padded: 1, trials: 4, status: 503, origin: "https://download.example", // v2.8 (WP28): cloud backup
  regime: "Bull", support: "$97.00", resistance: "$103.00", rt: 30, range: 120, // v2.10 (WP41): Multi-timeframe workspace
  outcomes: 40, oadded: 10, universes: 3, uadded: 1, gaps: 2, gadded: 1, notes: 5, nadded: 2, plain: "170.2 MB", // v2.8 (WP28 final review): extra records, unpacked size
  done: 12, ma: "EMA 200", op: "≥", req: 74, state: "BUY", tfs: "4h, 1d", tf: "4h", x: 30, // v2.9 (WP32): scanner rules
  er: "0.42", adx: "27.5", tags: "4h Bull · 1d Range", mean: "+0.61 %", signal: "BUY", // v2.9 (WP33): chart read
  id: "9f41c2ab07d3e615", fee: 10, slip: 5, funding: " and funding", pair: "BTCUSDT", reason: "stop", error: "timeout", // v2.9 (WP34): Strategy Lab
  day: 12, closed: 31, open: 2, avg: "+0.42 %", // v2.9 (WP35): forward tests
  side: "long", // v2.9 (WP36): alerts
  period: 40, low: "0.30", high: "0.60", neutral: 55, strong: 70, o: "100.0000", l: "99.0000", c: "101.0000", g: "0.40", w: "0.60", // v2.10 (WP37): How scoring works
  sum: "+42.3", points: "+12.5", weight: "0.60", valid: 9, bull: 6, bear: 2, scan: "+42" };
const PROTECTED = ["BTC", "ETH", "SQLite", "IndexedDB", "localStorage", "JSON", "PNG", "JPEG", "SVG", "Bybit", "A–Z", "Coins.ph", "USDT", "SHA-256"]; // v2.6: +Coins.ph, USDT, SHA-256
const wanted = process.argv.slice(2);
const codes = wanted.length ? wanted : readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.replace(".json", ""));
const SAFETY_LOCK = JSON.parse(readFileSync(new URL("../../../../tools/i18n-safety-lock.json", import.meta.url), "utf8"));
let failures = 0;
for (const code of codes) {
  const cat = load(code);
  const errs = [];
  const lang = LANGUAGES.find((l) => l.code === code);
  if (!lang) errs.push("not one of the 18 rsL languages");
  const ck = Object.keys(cat).filter((k) => !k.startsWith("@"));
  const missing = keys.filter((k) => !(k in cat)); const extra = ck.filter((k) => !(k in en));
  if (missing.length) errs.push(`missing: ${missing.join(", ")}`);
  if (extra.length) errs.push(`extra: ${extra.join(", ")}`);
  errs.push(...statusErrors(code, cat, lang?.tier), ...safetyErrors(code, cat, SAFETY_LOCK), ...untranslatedErrors(code, cat, en, lang?.tier));
  const rules = lang ? new Intl.PluralRules(lang.locale).resolvedOptions().pluralCategories : ["other"];
  const i18n = createI18n({ catalogs: { en, [code]: cat }, lang: code, onMissing: (k) => errs.push(`fallback hit: ${k}`) });
  for (const k of keys) {
    const msg = cat[k]; if (typeof msg !== "string") continue;
    // v2.7 (review #13): an empty translation ships a blank label — the kit does not fall back for "".
    if (msg.trim() === "" && String(en[k] ?? "").trim() !== "") { errs.push(`${k}: empty translation`); continue; }
    const a = [...argNames(en[k])].sort().join(","), b = [...argNames(msg)].sort().join(",");
    if (a !== b) errs.push(`${k}: arguments {${b}} ≠ English {${a}}`);
    for (const m of msg.matchAll(/\b(zero|one|two|few|many|other)\s*\{/g)) if (!rules.includes(m[1])) errs.push(`${k}: plural category "${m[1]}" is not used by ${code}`);
    for (const p of PROTECTED) if (en[k].includes(p) && !msg.includes(p)) errs.push(`${k}: protected token "${p}" was translated or dropped`);
    try { const out = i18n.t(k, VARS); if (/⟦|\{[a-z]+[,}]/.test(out)) errs.push(`${k}: unrendered placeholder → ${out}`); }
    catch (e) { errs.push(`${k}: does not parse (${e.message})`); }
  }
  if (errs.length) { failures++; console.log(`✗ ${code}\n  - ${errs.join("\n  - ")}`); }
  else console.log(`✓ ${code}  ${ck.length} keys  ${cat["@status"]}${cat["@pendingReview"]?.length ? `  · ${cat["@pendingReview"].length} pending native review` : ""}`);
}
process.exit(failures ? 1 : 0);
