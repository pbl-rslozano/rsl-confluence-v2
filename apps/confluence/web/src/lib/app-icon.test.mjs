// v2.12 (WP53/WP54, M8): the inline app icon equals the logo master, with page-unique ids; the small icon has no ids.
// Run: node scripts/run-engine-tests.mjs app-icon.test.mjs (from apps/confluence/web)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appIconSvg, APP_ICON_SMALL_SVG } from "./app-icon.ts";

const master = readFileSync(join(process.cwd(), "..", "..", "..", "docs", "brand", "logo-2026-12", "icon.svg"), "utf8");
const shapes = (svg) => ({
  d: [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)].map((m) => m[1]),
  rects: [...svg.matchAll(/<rect\b([^>]*)\/?>/g)].map((m) => m[1].replace(/\s*id="[^"]*"/, "").replace(/\s*fill="url\([^)]*\)"/, "").replace(/\/$/, "").trim()),
  circles: [...svg.matchAll(/<circle\b([^>]*)\/?>/g)].map((m) => m[1].replace(/\s*id="[^"]*"/, "").replace(/\s*class="[^"]*"/, "").replace(/\/$/, "").trim()), // classes are animation hooks (Amendment A1)
  strokes: [...svg.matchAll(/stroke="(#[0-9A-Fa-f]+)"/g)].map((m) => m[1]),
  stops: [...svg.matchAll(/stop-color="(#[0-9A-Fa-f]+)"/g)].map((m) => m[1]),
});

test("inline icon equals the master", () => {
  const svg = appIconSvg("a");
  assert.deepEqual(shapes(svg), shapes(master));
  assert.ok(shapes(svg).d.length === 3 && shapes(svg).rects.length === 4 && shapes(svg).circles.length === 1);
  assert.ok(!/xmlns/.test(svg) && !/<\?xml/.test(svg) && !/http/.test(svg));
  for (const m of svg.matchAll(/url\(([^)]*)\)/g)) assert.match(m[1], /^#cti-a-/);
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 5);
  for (const id of ids) assert.ok(id.startsWith("cti-a-"), id);
  assert.ok(ids.includes("cti-a-arc-outer"));
});

test("two copies on one page share no id (one may sit inside display:none)", () => {
  const ids = (s) => [...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const a = ids(appIconSvg(":r1:")), b = ids(appIconSvg(":r2:"));
  assert.equal(a.filter((x) => b.includes(x)).length, 0);
  for (const id of a) assert.match(id, /^[A-Za-z0-9_-]+$/);
});

test("small icon has no id and no url(", () => {
  assert.ok(!/\bid=/.test(APP_ICON_SMALL_SVG));
  assert.ok(!/url\(/.test(APP_ICON_SMALL_SVG));
  assert.ok(!/xmlns|<\?xml|http/.test(APP_ICON_SMALL_SVG));
  assert.match(APP_ICON_SMALL_SVG, /fill="#EEF3FF"/);
  assert.equal([...APP_ICON_SMALL_SVG.matchAll(/<path\b/g)].length, 2);
});

// Amendment A1: the inline icon is flat like the masters (solid #EEF3FF tile, no gradient).
test("inline icon is flat", () => {
  const svg = appIconSvg("f");
  assert.ok(!/Gradient\b/.test(svg) && !/url\(/.test(svg), "gradient in the inline icon");
  assert.match(svg, /<rect id="cti-f-background"[^>]*fill="#EEF3FF"/);
});

// Amendment A1: the in-app logo animates with CSS only — arcs drawn on pathLength 1, parts addressed by class (ids are per copy).
test("inline icon carries the animation hooks", () => {
  const svg = appIconSvg("h");
  for (const n of [1, 2, 3]) assert.match(svg, new RegExp(`<path [^>]*class="cti-arc cti-arc-${n}"[^>]*pathLength="1"`));
  assert.match(svg, /<circle [^>]*class="cti-node"/);
  assert.match(svg, /<g id="cti-h-bars" class="cti-bars"/);
});
