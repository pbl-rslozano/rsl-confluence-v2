// v2.12 (WP54, spec calls 8–9): the logo masters — Android/maskable foreground inside the safe zone, the small icon for
// 16/32 px, and the combination marks with the wordmark as outlines (no <text>, no font). Run: node --test scripts/brand-masters.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "docs", "brand", "logo-2026-12");
const read = (f) => readFileSync(join(dir, f), "utf8");

/** Farthest artwork point (stroke and round caps included) from (cx, cy) after the group's translate/scale/translate. */
function enclosingDiameter(svg, cx, cy) {
  const tf = svg.match(/transform="translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\) translate\(([-\d.]+) ([-\d.]+)\)"/);
  assert.ok(tf, "foreground group transform");
  const [tx, ty, s, ux, uy] = tf.slice(1).map(Number);
  const map = (x, y) => [tx + s * (x + ux), ty + s * (y + uy)];
  const sw = Number(svg.match(/stroke-width="([\d.]+)"/)[1]);
  const pts = [];
  for (const m of svg.matchAll(/d="M([\d.]+) ([\d.]+)A([\d.]+) [\d.]+ 0 1 0 ([\d.]+) ([\d.]+)"/g)) {
    const [x1, y1, r, , y2] = m.slice(1).map(Number);
    const ox = x1 - Math.sqrt(r * r - ((y2 - y1) / 2) ** 2), oy = (y1 + y2) / 2; // large arc drawn through the left side
    for (let a = 0; a < 360; a += 1) { const rad = (a * Math.PI) / 180, px = ox + r * Math.cos(rad), py = oy + r * Math.sin(rad); if (px <= x1 + 0.01) for (const d of [-1, 1]) pts.push([ox + (r + d * sw / 2) * Math.cos(rad), oy + (r + d * sw / 2) * Math.sin(rad)]); }
    for (const [ex, ey] of [[x1, y1], [x1, y2]]) for (let a = 0; a < 360; a += 10) pts.push([ex + (sw / 2) * Math.cos((a * Math.PI) / 180), ey + (sw / 2) * Math.sin((a * Math.PI) / 180)]);
  }
  for (const m of svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)) { const [x, y, w, h] = m.slice(1).map(Number); pts.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]); }
  for (const m of svg.matchAll(/<circle [^>]*cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) { const [x, y, r] = m.slice(1).map(Number); for (let a = 0; a < 360; a += 5) pts.push([x + r * Math.cos((a * Math.PI) / 180), y + r * Math.sin((a * Math.PI) / 180)]); }
  return 2 * Math.max(...pts.map(([x, y]) => { const [X, Y] = map(x, y); return Math.hypot(X - cx, Y - cy); }));
}

test("foreground: transparent, artwork inside 66/108 of the layer (Android safe zone, inside the maskable circle)", () => {
  const svg = read("icon-foreground.svg");
  assert.ok(!/<rect id="background"/.test(svg));
  const d = enclosingDiameter(svg, 256, 256);
  assert.ok(d <= (66 / 108) * 512, `enclosing diameter ${d.toFixed(1)} > 312.9`);
  assert.ok(d > 200, `artwork too small: ${d.toFixed(1)}`);
});

test("small icon: no light inner arc, two bars, arcs ≥ 3.2 px at 32 px", () => {
  const svg = read("icon-small.svg");
  assert.ok(!/#60A5FA/i.test(svg));
  const bars = svg.match(/<g id="bars"[^>]*>([\s\S]*?)<\/g>/)[1];
  assert.equal((bars.match(/<rect/g) || []).length, 2);
  const sw = Number(svg.match(/id="arcs"[^>]*stroke-width="([\d.]+)"/)[1]);
  assert.ok((sw * 32) / 512 >= 3.2, `arc stroke ${(sw * 32) / 512} px at 32 px`);
});

test("combination marks: wordmark outlined (no <text>, no font-family)", () => {
  for (const f of ["logo.svg", "logo-dark.svg"]) {
    const svg = read(f);
    assert.ok(!/<text\b/.test(svg), `${f} has <text>`);
    assert.ok(!/font-family/.test(svg), `${f} names a font`);
    assert.ok(/<path\b/.test(svg));
  }
});

// Amendment A1 (owner, 2 Jan 2027): the app icon is flat — a solid #EEF3FF tile, no gradient, in every master.
test("flat masters: no gradient, solid #EEF3FF tile", () => {
  for (const f of ["icon.svg", "icon-small.svg", "icon-foreground.svg", "logo.svg", "logo-dark.svg"]) {
    const svg = read(f);
    assert.ok(!/<(linear|radial)Gradient\b/.test(svg) && !/url\(#/.test(svg), `${f} has a gradient`);
  }
  for (const f of ["icon.svg", "icon-small.svg"]) assert.match(read(f), /<rect id="background"[^>]*fill="#EEF3FF"/, f);
});
