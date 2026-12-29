// v2.11 (WP48): the build-time Markdown converter for the in-app Help Centre, and parity of the generated content.
// Run: npm run test:help-md   (node scripts/run-engine-tests.mjs help-md.test.mjs)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { toBlocks, slug, collectIds, collectLinks, faqItems, webpSize, withImageSizes } from "./help-md.ts";

let passed = 0;
let failed = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const J = (x) => JSON.stringify(x);

// The runner copies src/lib to a temp dir; the repo is found from the original working directory (apps/confluence/web).
const ROOT = join(process.cwd(), "..", "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

try {
  /* ---------- slug ---------- */
  ok("slug: GitHub-style", slug("12. Paper trading") === "12-paper-trading" && slug("Fear & Greed (v2.8)") === "fear--greed-v28", `${slug("12. Paper trading")} ${slug("Fear & Greed (v2.8)")}`);

  /* ---------- blocks ---------- */
  const h = toBlocks("## 3. First start\n### Guided tour (v2.10)");
  ok("headings with ids", same(h, [
    { type: "heading", level: 2, id: "3-first-start", inlines: [{ type: "text", text: "3. First start" }] },
    { type: "heading", level: 3, id: "guided-tour-v210", inlines: [{ type: "text", text: "Guided tour (v2.10)" }] },
  ]), J(h));
  ok("duplicate headings get -1", same(toBlocks("## Notes\n## Notes").map((b) => b.id), ["notes", "notes-1"]));

  const p = toBlocks("One line\ncontinues **bold** and *em* and `code`.");
  ok("paragraph joins lines; inline strong/em/code", same(p, [{ type: "para", inlines: [
    { type: "text", text: "One line continues " }, { type: "strong", inlines: [{ type: "text", text: "bold" }] },
    { type: "text", text: " and " }, { type: "em", inlines: [{ type: "text", text: "em" }] },
    { type: "text", text: " and " }, { type: "code", text: "code" }, { type: "text", text: "." }] }]), J(p));

  const l = toBlocks("- a\n  more a\n  - nested\n- b\n\n1. one\n2. two");
  ok("bullet list with continuation and nesting", l[0].type === "list" && !l[0].ordered && l[0].items.length === 2
    && l[0].items[0][0].type === "para" && J(l[0].items[0][0].inlines) === J([{ type: "text", text: "a more a" }])
    && l[0].items[0][1]?.type === "list" && l[0].items[0][1].items.length === 1, J(l[0]));
  ok("ordered list", l[1]?.type === "list" && l[1].ordered && l[1].items.length === 2, J(l[1]));

  const t = toBlocks("| A | B |\n|---|---|\n| 1 | **2** |\n| x \\| y | `c|d` |");
  ok("table with header, inline cells, escaped pipe and pipe inside code", t[0]?.type === "table" && t[0].head.length === 2 && t[0].rows.length === 2
    && J(t[0].rows[0][1]) === J([{ type: "strong", inlines: [{ type: "text", text: "2" }] }])
    && J(t[0].rows[1][0]) === J([{ type: "text", text: "x | y" }]) && J(t[0].rows[1][1]) === J([{ type: "code", text: "c|d" }]), J(t));

  const q = toBlocks("> **Important.** Text");
  ok("blockquote", q[0]?.type === "quote" && q[0].blocks[0].type === "para", J(q));
  ok("rule", same(toBlocks("---"), [{ type: "rule" }]));
  ok("standalone image", same(toBlocks("![Paper trading: account.](images/paper.webp)"), [{ type: "image", src: "images/paper.webp", alt: "Paper trading: account." }]));
  ok("a line of two images gives two image blocks", same(toBlocks("![A.](images/a.webp) ![B.](images/b.webp)"), [{ type: "image", src: "images/a.webp", alt: "A." }, { type: "image", src: "images/b.webp", alt: "B." }]), J(toBlocks("![A.](images/a.webp) ![B.](images/b.webp)")));
  ok("fenced code kept verbatim", same(toBlocks("```\n<b>x</b>\n```"), [{ type: "code", text: "<b>x</b>" }]));

  /* ---------- html, safety ---------- */
  ok("<a id> becomes an anchor; comments dropped", same(toBlocks('<!-- wp:WP40 -->\n<a id="wp40"></a>\n## Tour'),
    [{ type: "anchor", id: "wp40" }, { type: "heading", level: 2, id: "tour", inlines: [{ type: "text", text: "Tour" }] }]), J(toBlocks('<!-- wp:WP40 -->\n<a id="wp40"></a>\n## Tour')));
  ok("an inline comment is dropped", J(toBlocks("a <!-- x --> b")) === J([{ type: "para", inlines: [{ type: "text", text: "a  b" }] }]), J(toBlocks("a <!-- x --> b")));
  const s = toBlocks("<script>alert(1)</script>");
  ok("raw HTML stays text", s[0].type === "para" && s[0].inlines.every((x) => x.type === "text") && s[0].inlines.map((x) => x.text).join("") === "<script>alert(1)</script>", J(s));
  const js = toBlocks("[click](javascript:alert(1)) and [ok](#tour) and [web](https://example.com)");
  const links = js[0].inlines.filter((x) => x.type === "link");
  ok("only #id links survive; javascript:, http(s) and relative links become text", links.length === 1 && links[0].href === "#tour", J(js));
  // v2.11 minors (M-1): allow-list, not block-list — the review's probe strings and other non-#id hrefs give no link.
  const probes = ["\u0001javascript:x", "java\tscript:x", "\\\\evil.example/x", "/\\evil.example", "&#106;avascript:x", "https://a.b", "//a.b", "page.html"];
  const leaked = probes.filter((h) => toBlocks("[x](" + h + ")").some((b) => b.type === "para" && b.inlines.some((x) => x.type === "link")));
  ok("only #id links survive (M-1 probe strings → no link)", leaked.length === 0, J(leaked));
  ok("an #id link survives", toBlocks("[x](#12-paper-trading)")[0].inlines.filter((x) => x.type === "link").length === 1);

  /* ---------- webp sizes (M-8) ---------- */
  const vp8 = new Uint8Array(30);
  vp8.set([0x52, 0x49, 0x46, 0x46], 0); vp8.set([0x57, 0x45, 0x42, 0x50], 8); vp8.set([0x56, 0x50, 0x38, 0x20], 12);
  vp8.set([0x9d, 0x01, 0x2a], 23); vp8[26] = 640 & 0xff; vp8[27] = 640 >> 8; vp8[28] = 480 & 0xff; vp8[29] = 480 >> 8;
  const vp8l = new Uint8Array(30);
  vp8l.set([0x52, 0x49, 0x46, 0x46], 0); vp8l.set([0x57, 0x45, 0x42, 0x50], 8); vp8l.set([0x56, 0x50, 0x38, 0x4c], 12);
  vp8l[20] = 0x2f;
  { const w = 390 - 1, h = 844 - 1, bits = w | (h << 14); vp8l[21] = bits & 0xff; vp8l[22] = (bits >> 8) & 0xff; vp8l[23] = (bits >> 16) & 0xff; vp8l[24] = (bits >>> 24) & 0xff; }
  ok("webpSize: VP8 header", same(webpSize(vp8), { width: 640, height: 480 }), J(webpSize(vp8)));
  ok("webpSize: VP8L header", same(webpSize(vp8l), { width: 390, height: 844 }), J(webpSize(vp8l)));
  ok("webpSize: not a WebP → null", webpSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) === null);

  /* ---------- the real documents ---------- */
  const en = read("docs/user-guide/en.md");
  const faq = read("docs/user-guide/faq.md");
  // v2.11 minors (M-4): links resolve by the reader's rule (help-centre onLink): an FAQ question id opens the FAQ, any
  // other id the manual. FAQ topics (##) render without data-help-id, so they are not link targets.
  const manualIds = collectIds(toBlocks(en));
  const faqIdSet = new Set(faqItems(faq).map((i) => i.id));
  const topicIds = new Set(toBlocks(faq).filter((b) => b.type === "heading" && b.level <= 2).map((b) => b.id));
  const allLinks = [...collectLinks(toBlocks(en)), ...collectLinks(toBlocks(faq))].map((h) => h.slice(1));
  const unresolved = allLinks.filter((id) => !(faqIdSet.has(id) || manualIds.has(id)));
  ok("links resolve by the reader's rule (FAQ question ids, else manual ids)", allLinks.length > 0 && unresolved.length === 0, unresolved.slice(0, 5).join(", "));
  const toTopic = allLinks.filter((id) => topicIds.has(id) && !faqIdSet.has(id) && !manualIds.has(id));
  ok("no link targets an FAQ topic", toTopic.length === 0, toTopic.join(", "));
  const clash = [...faqIdSet].filter((id) => manualIds.has(id));
  ok("no FAQ question id equals a manual id", clash.length === 0, clash.join(", "));
  for (const [name, md] of [["en.md", en], ["faq.md", faq]]) {
    const outside = md.replace(/`[^`\n]*`/g, "").match(/\]\(\s*https?:\/\/[^)]*\)/g) || [];
    ok(`${name}: no web links (the Help Centre works offline)`, outside.length === 0, outside.slice(0, 3).join(", "));
  }

  /* ---------- generated JSON is current ---------- */
  const gen = JSON.parse(readFileSync(join(process.cwd(), "src", "lib", "help-content.generated.json"), "utf8"));
  const sha = (x) => createHash("sha256").update(x).digest("hex");
  ok("generated JSON matches the current en.md and faq.md (run scripts/gen-help-content.mjs)", gen.manual.sha256 === sha(en) && gen.faq.sha256 === sha(faq),
    `${gen.manual.sha256?.slice(0, 8)} / ${gen.faq.sha256?.slice(0, 8)}`);
  ok("public/help/content.json is the same file the app loads", readFileSync(join(process.cwd(), "public", "help", "content.json"), "utf8") === readFileSync(join(process.cwd(), "src", "lib", "help-content.generated.json"), "utf8"));
  const sizeOf = (src) => webpSize(readFileSync(join(process.cwd(), "public", "help", src.replace(/^images\//, ""))));
  ok("generated manual blocks equal a fresh conversion", J(gen.manual.blocks) === J(withImageSizes(toBlocks(en), sizeOf)));
  // v2.11 minors (M-3): the FAQ is checked by a fresh conversion too, not only by the source hash.
  ok("FAQ equals a fresh conversion", J(faqItems(faq)) === J(gen.faq.items));
  // v2.11 minors (M-8): every picture carries its intrinsic size, read from its WebP header.
  const imgBlocks = [];
  const walkImg = (bs) => bs.forEach((b) => { if (b.type === "image") imgBlocks.push(b); else if (b.type === "list") b.items.forEach(walkImg); else if (b.type === "quote") walkImg(b.blocks); });
  walkImg(gen.manual.blocks);
  const unsized = imgBlocks.filter((b) => { const z = sizeOf(b.src); return !Number.isInteger(b.width) || !Number.isInteger(b.height) || !z || b.width !== z.width || b.height !== z.height; });
  ok("every image has its size", imgBlocks.length >= 25 && unsized.length === 0, unsized.slice(0, 3).map((b) => b.src).join(", "));
  ok("FAQ: 30–40 questions, each with an id and an answer", gen.faq.items.length >= 30 && gen.faq.items.length <= 40 && gen.faq.items.every((i) => i.id && i.q && i.a.length), String(gen.faq.items.length));
  const imgs = [...en.matchAll(/!\[[^\]]*\]\(images\/([^)\s]+)\)/g)].map((m) => m[1]);
  const { existsSync, statSync } = await import("node:fs");
  const missing = imgs.filter((f) => !existsSync(join(ROOT, "docs/user-guide/images", f)) || !existsSync(join(process.cwd(), "public/help", f)));
  ok("every manual image exists in docs/user-guide/images and public/help", imgs.length >= 25 && missing.length === 0, missing.join(", "));
  const bytes = imgs.reduce((t, f) => t + (existsSync(join(process.cwd(), "public/help", f)) ? statSync(join(process.cwd(), "public/help", f)).size : 0), 0);
  ok("the manual's images total under 3 MB", bytes > 0 && bytes < 3 * 1024 * 1024, `${(bytes / 1048576).toFixed(2)} MB`);
  void dirname;
} catch (e) {
  failed++;
  console.log(`  FAIL unexpected error: ${e?.stack ?? e}`);
}
console.log(`help-md: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
