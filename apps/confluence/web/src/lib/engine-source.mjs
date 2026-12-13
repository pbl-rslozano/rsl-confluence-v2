// v2.10 (WP38 fix wave) — engine-source guard.
//
// The config id (engine-config.ts) hashes ENGINE_PARAMS and the engine's aggregate output on one fixed series, so
// a change to a per-indicator threshold can keep the same id. This module hashes the CODE that scores a bar —
// comments and whitespace removed — so scoring-vectors.test.mjs can fail when that code changes while
// ENGINE_VERSION stays the same. It does not change the id: re-pinning after an intended change is an owner step
// (bump ENGINE_VERSION, then node scripts/gen-scoring-vectors.mjs).
//
// Reads the sources from <cwd>/src/lib (cwd = apps/confluence/web, as scripts/run-engine-tests.mjs keeps it).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What is hashed: whole files, or the named top-level declarations of a file. */
export const ENGINE_SOURCE_SPEC = [
  { file: "indicators.ts" },
  { file: "fvg.ts" },
  { file: "scoring-profile.ts" },
  { file: "engine-window.ts" },
  { file: "engine-config.ts" },
  { file: "reversal.ts" },
  { file: "splits.ts" },
  { file: "scan-pipeline.ts", decls: ["sessionBars", "suppressedConfluence", "emptyReversal", "hasUsableVolume", "scoreSeries"] },
  { file: "asset-classes.ts", decls: ["hasSessionGaps", "nthSundayUTC", "newYorkOffsetHours", "nyClock", "NYSE_HOLIDAYS", "NYSE_EARLY_CLOSES", "GOOD_FRIDAYS", "isYearEnd", "underlyingOpenAt", "barWhileClosed"] },
];

/**
 * Source text without comments, with every run of whitespace reduced to one space (none next to punctuation).
 * String and template literals are kept as written. Regex literals are not special-cased: the hashed files have
 * none containing "//" or "/*".
 */
export function normalizeSource(text) {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { const e = text.indexOf("*/", i + 2); i = e < 0 ? text.length : e + 2; out += " "; continue; }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out.replace(/\s+/g, " ").replace(/ ?([{}()[\];,:=<>+\-*/!&|?.]) ?/g, "$1").trim();
}

/** Normalised text of one top-level `function name(` / `const name =` declaration (to its closing brace or semicolon). */
export function extractDecl(normalized, name) {
  const re = new RegExp(`(?:^|[;}])(?:export )?(?:function ${name}\\(|const ${name}=)`);
  const m = re.exec(normalized);
  if (!m) throw new Error(`engine-source: declaration ${name} not found`);
  const start = m.index + (/[;}]/.test(m[0][0]) ? 1 : 0);
  const isFn = m[0].includes("function");
  let depth = 0;
  let opened = false;
  for (let i = start; i < normalized.length; i++) {
    const c = normalized[i];
    if (c === '"' || c === "'" || c === "`") { let j = i + 1; while (j < normalized.length && normalized[j] !== c) j += normalized[j] === "\\" ? 2 : 1; i = j; continue; }
    if (c === "(" || c === "{" || c === "[") { depth++; if (c === "{" || !isFn) opened = true; }
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (isFn && opened && depth === 0 && c === "}") return normalized.slice(start, i + 1);
    } else if (!isFn && opened && depth === 0 && c === ";") return normalized.slice(start, i + 1);
  }
  throw new Error(`engine-source: end of ${name} not found`);
}

const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Hash of the engine's scoring code: one part per file or declaration, and one over all parts. */
export function engineSource(libDir = join(process.cwd(), "src", "lib")) {
  const parts = [];
  for (const { file, decls } of ENGINE_SOURCE_SPEC) {
    const norm = normalizeSource(readFileSync(join(libDir, file), "utf8"));
    if (!decls) parts.push({ name: file, hash: sha(norm) });
    else for (const d of decls) parts.push({ name: `${file}#${d}`, hash: sha(extractDecl(norm, d)) });
  }
  return { hash: sha(parts.map((p) => `${p.name}=${p.hash}`).join("\n")), parts };
}
