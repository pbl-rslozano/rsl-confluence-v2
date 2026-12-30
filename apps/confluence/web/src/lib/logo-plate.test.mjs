// v2.11 (WP45): every asset logo sits on a gradient plate whose tone suits the logo's own colours, so it stays visible
// in the dark and the light theme. Run: node scripts/run-engine-tests.mjs logo-plate.test.mjs (from apps/confluence/web)
import { readFileSync, readdirSync, realpathSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { PLATE, RING, contrast, plateFor, plateTone } from "./logo-plate.ts";
import { DARK_PLATE_SYMBOLS } from "./logo-plate-tones.ts";

let passed = 0, failed = 0;
const ok = (n, c, info = "") => { if (c) { passed++; console.log("  ok  - " + n); } else { failed++; console.log("  FAIL- " + n + (info !== "" ? "  [" + info + "]" : "")); } };

const web = process.cwd();
const tokens = join(web, "node_modules", "@web3icons", "react", "dist", "icons", "tokens");
// The icon modules keep `__iconNode` private; read it from the source text instead (same data the component draws).
const srcFills = (name) => {
  const src = readFileSync(join(tokens, `Token${name}.js`), "utf8");
  const part = src.split(/\bmono\s*:/)[0];
  return [...part.matchAll(/(?:fill|stroke|stopColor)\s*:\s*'(#[0-9a-fA-F]{3,6})'/g)].map((m) => m[1]);
};

console.log("logo-plate: tone per icon");
for (const s of ["XRP", "HBAR", "ARB"]) ok(`${s} gets the dark plate`, plateTone(srcFills(s)) === "dark", srcFills(s).join(","));
for (const s of ["XLM", "IMX", "GALA", "QNT"]) ok(`${s} gets the light plate`, plateTone(srcFills(s)) === "light", srcFills(s).join(","));
ok("plate for fallback and all-white icons: no fills → light", plateTone([]) === "light");
ok("plate for fallback and all-white icons: only white → dark", plateTone(["#fff", "#ffffff"]) === "dark");

console.log("logo-plate: every branded icon reaches 3:1 on its plate");
const files = readdirSync(tokens).filter((f) => /^Token.*\.js$/.test(f));
let n = 0, good = 0; const bad = [];
for (const f of files) {
  const fills = srcFills(f.slice(5, -3));
  if (!fills.length) continue;
  n++;
  const ends = PLATE[plateTone(fills)];
  const best = Math.max(...fills.map((c) => Math.min(...ends.map((e) => contrast(c, e)))));
  if (best >= 3) good++; else bad.push(`${f.slice(5, -3)}:${best.toFixed(2)}`);
}
ok(`all ${n} branded icons ≥ 3:1 against both ends of their plate`, n > 1500 && good === n, bad.slice(0, 10).join(" "));

console.log("logo-plate: ring and tokens");
const css = readFileSync(join(web, "src", "app", "globals.css"), "utf8");
const ring = css.match(/--logo-plate-ring:\s*(#[0-9a-fA-F]{6})/)?.[1];
ok("globals.css defines --logo-plate-ring", ring === RING, String(ring));
for (const bg of ["#0b1220", "#111827", "#f5f7fa", "#ffffff"]) ok(`ring ≥ 3:1 against ${bg}`, ring && contrast(ring, bg) >= 3, ring ? contrast(ring, bg).toFixed(2) : "");
for (const t of ["--logo-plate-light-from", "--logo-plate-light-to", "--logo-plate-dark-from", "--logo-plate-dark-to"]) ok(`globals.css defines ${t}`, css.includes(t + ":"));

// v2.11 minors (M-2): TokenIcon looks a symbol up in the library's metadata (first match) and draws the component its
// filePath names — a Token<NAME> for "token:*", a Network<Name> for "network:*". The tone map follows that icon.
const reactDir = realpathSync(join(web, "node_modules", "@web3icons", "react"));
const { tokens: meta } = await import(createRequire(join(reactDir, "package.json")).resolve("@web3icons/common"));
const pascal = (x) => x.split(/[-_ ]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
const iconFile = (fp) => { const [type, name] = fp.split(":"); return type === "network" ? join(reactDir, "dist", "icons", "networks", `Network${pascal(name)}.js`) : join(reactDir, "dist", "icons", "tokens", `Token${name.replace(/[- ]+/g, "_").toUpperCase()}.js`); };
const fillsOf = (file) => existsSync(file) ? [...readFileSync(file, "utf8").split(/\bmono\s*:/)[0].matchAll(/(?:fill|stroke|stopColor)\s*:\s*'(#[0-9a-fA-F]{3,6})'/g)].map((m) => m[1]) : null;
const symbols = [...new Set(meta.map((t) => (typeof t.symbol === "string" ? t.symbol.toLowerCase() : "")).filter(Boolean))];
const resolved = symbols.map((sym) => { const m = meta.find((t) => typeof t.symbol === "string" && t.symbol.toLowerCase() === sym); return { sym, fp: m.filePath, fills: fillsOf(iconFile(m.filePath)) }; });
console.log("logo-plate: the icon the library draws");
const unresolved = resolved.filter((r) => r.fills === null);
ok("every metadata symbol resolves to an icon file", symbols.length > 1500 && unresolved.length === 0, unresolved.slice(0, 5).map((r) => `${r.sym}:${r.fp}`).join(" "));
const toneMismatch = resolved.filter((r) => r.fills && plateFor(r.sym) !== (r.fills.length ? plateTone(r.fills) : "light"));
ok("resolved icon tone equals plateFor", toneMismatch.length === 0, toneMismatch.slice(0, 8).map((r) => `${r.sym}->${r.fp}`).join(" "));
const netFirst = ["ftn", "inj", "sis", "ton", "minima", "ame", "hype", "gun", "juris", "mon", "crab", "l1", "uptick", "xpl", "plume", "pls"];
const checkedNet = new Set(resolved.filter((r) => r.fp.startsWith("network:")).map((r) => r.sym));
ok("the 16 symbols drawn as network icons are in the checked set", netFirst.every((x) => checkedNet.has(x)), netFirst.filter((x) => !checkedNet.has(x)).join(","));

console.log("logo-plate: generated map");
const map = Object.fromEntries([...DARK_PLATE_SYMBOLS].map((k) => [k, "dark"]));
const fresh = {};
for (const r of resolved) if (r.fills && r.fills.length && plateTone(r.fills) === "dark") fresh[r.sym] = "dark";
ok("the generated map equals a fresh run", JSON.stringify(Object.keys(map).sort()) === JSON.stringify(Object.keys(fresh).sort()), `${Object.keys(map).length} vs ${Object.keys(fresh).length}`);
ok("plateFor('xrp') is dark, plateFor('xlm') is light, unknown is light", plateFor("XRP") === "dark" && plateFor("xlm") === "light" && plateFor("NOTACOIN") === "light");

console.log("logo-plate: one place draws token logos");
const users = [];
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\./.test(e.name) && /@web3icons\/react/.test(readFileSync(p, "utf8"))) users.push(p.slice(web.length + 1)); } };
walk(join(web, "src"));
ok("only app/page.tsx imports @web3icons/react", users.length === 1 && users[0] === join("src", "app", "page.tsx"), users.join(","));
const page = readFileSync(join(web, "src", "app", "page.tsx"), "utf8");
ok("AssetLogo draws the plate from the tokens", /function AssetLogo[\s\S]{0,1500}linear-gradient\(/.test(page) && /function AssetLogo[\s\S]{0,1500}--logo-plate-ring/.test(page));

// Final review I-1: the monogram shown while an icon loads (or when it cannot load) sits on its own light plate, so it is
// readable whatever the symbol's plate tone (dark text on the dark plate was 1.21:1).
const { MONOGRAM } = await import("./logo-plate.ts");
ok("monogram text is readable on its own light plate (>= 4.5:1 on both stops)",
  !!MONOGRAM && MONOGRAM.plate.every((e) => contrast(MONOGRAM.text, e) >= 4.5), JSON.stringify(MONOGRAM));
ok("AssetLogo's fallback uses the monogram plate", /const fallback = \([\s\S]{0,600}MONOGRAM\.plate[\s\S]{0,200}MONOGRAM\.text/.test(page));

console.log(`\nlogo-plate: ${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
