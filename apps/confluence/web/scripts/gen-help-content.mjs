// v2.11 (WP48): builds src/lib/help-content.generated.json from docs/user-guide/en.md and faq.md, and copies the
// manual's images to public/help/. Run from apps/confluence/web:  node --no-warnings scripts/gen-help-content.mjs
// The JSON is committed; test:help-md fails when it no longer matches the Markdown (sha256 of each source).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";

const web = process.cwd();
const docs = join(web, "..", "..", "..", "docs", "user-guide");
const src = readFileSync(join(web, "src", "lib", "help-md.ts"), "utf8");
const md = await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(src)).toString("base64"));

const sha = (s) => createHash("sha256").update(s).digest("hex");
const en = readFileSync(join(docs, "en.md"), "utf8");
const faq = readFileSync(join(docs, "faq.md"), "utf8");
const version = JSON.parse(readFileSync(join(web, "package.json"), "utf8")).version;

// FAQ: "## Topic" groups, "### Question" items; the answer is everything up to the next heading.
const items = [];
let topic = "";
for (const b of md.toBlocks(faq)) {
  if (b.type === "heading" && b.level <= 2) { topic = md.plainText(b.inlines); continue; }
  if (b.type === "heading" && b.level === 3) { items.push({ id: b.id, topic, q: md.plainText(b.inlines), a: [] }); continue; }
  if (items.length) items[items.length - 1].a.push(b);
}

const out = { manual: { version, sha256: sha(en), blocks: md.toBlocks(en) }, faq: { sha256: sha(faq), items } };
const json = JSON.stringify(out) + "\n";
writeFileSync(join(web, "src", "lib", "help-content.generated.json"), json);

// Images referenced by the manual → public/help/ (only those, so nothing stale ships).
const used = new Set([...en.matchAll(/!\[[^\]]*\]\(images\/([^)\s]+)\)/g)].map((m) => m[1]));
const dest = join(web, "public", "help");
if (existsSync(dest)) rmSync(dest, { recursive: true });
mkdirSync(dest, { recursive: true });
const missing = [];
for (const f of used) {
  const from = join(docs, "images", f);
  if (existsSync(from)) copyFileSync(from, join(dest, f)); else missing.push(f);
}
// The app loads the same file from its own help/ folder on first open (kept out of the main bundle, precached by sw.js).
writeFileSync(join(dest, "content.json"), json);
// sw.js precaches the files listed here at install, so the manual (text and pictures) works offline from the start.
writeFileSync(join(dest, "files.json"), JSON.stringify(["content.json", ...[...used].sort()]) + "\n");
console.log(`help content: manual ${out.manual.blocks.length} blocks, FAQ ${items.length} items, ${used.size - missing.length}/${used.size} images` + (missing.length ? ` (missing: ${missing.join(", ")})` : ""));
void readdirSync;
