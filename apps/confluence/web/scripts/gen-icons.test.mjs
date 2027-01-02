// v2.12 (WP54): the web icon set from the new logo masters. Run: node --test scripts/gen-icons.test.mjs (from apps/confluence/web)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { fullBleed } from "./gen-icons.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, "..", "public");

test("fullBleed removes the corner radius from the background tile only", () => {
  const svg = '<svg><rect id="background" width="512" height="512" rx="112" fill="url(#bg)"/><rect x="1" rx="8"/></svg>';
  const out = fullBleed(svg);
  assert.ok(!/id="background"[^>]*rx=/.test(out));
  assert.ok(/<rect x="1" rx="8"\/>/.test(out));
});

test("generated set: opaque apple-touch and maskable icons, maskable tile #EEF3FF, 16 px favicon, SVG icon = master", async () => {
  const r = spawnSync(process.execPath, [join(here, "gen-icons.mjs")], { cwd: join(here, ".."), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["apple-touch-icon.png", "icon-maskable-512.png"]) {
    const { data, info } = await sharp(join(pub, f)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 255, `${f} corner alpha`);
    if (f === "icon-maskable-512.png") assert.deepEqual([...data.subarray(0, 3)], [0xee, 0xf3, 0xff]);
    assert.ok(info.width > 0);
  }
  const meta = await sharp(join(pub, "favicon-16.png")).metadata();
  assert.deepEqual([meta.width, meta.height], [16, 16]);
  const master = readFileSync(join(here, "..", "..", "..", "..", "docs", "brand", "logo-2026-12", "icon.svg"), "utf8");
  assert.equal(readFileSync(join(pub, "icon.svg"), "utf8"), master);
  assert.ok(/id="arc-outer"/.test(readFileSync(join(pub, "icon.svg"), "utf8")));
});
