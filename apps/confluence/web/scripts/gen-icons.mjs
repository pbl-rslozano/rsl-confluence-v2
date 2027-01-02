/**
 * gen-icons.mjs — regenerate the web app-icon set from the logo masters (v2.12 WP54, spec call 8).
 *
 * Sources: docs/brand/logo-2026-12/icon.svg (rounded tile), icon-small.svg (16/32 px), icon-foreground.svg (maskable
 * foreground inside the safe zone). Writes public/: favicon-16/32 (small master), icon-48 … icon-512 (tile as drawn),
 * apple-touch-icon.png (180, full-bleed and opaque: Apple app icons have no transparency), icon-maskable-512.png
 * (foreground over full-bleed #EEF3FF), icon.svg (= the master) and logo.svg (= the outlined combination mark).
 *
 * Run:  node scripts/gen-icons.mjs   (from apps/confluence/web)
 * Requires: sharp (already a dependency).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(here, "..", "public");
const brand = path.join(here, "..", "..", "..", "..", "docs", "brand", "logo-2026-12");
export const MASK_TILE = "#EEF3FF";

/** The tile without its corner radius (full-bleed square: iOS, apple-touch). */
export const fullBleed = (svg) => svg.replace(/(<rect id="background"[^>]*?)\s+rx="[\d.]+"/, "$1");

const render = (svg, px) => sharp(Buffer.from(svg), { density: Math.max(72, Math.ceil((72 * px) / 512) * 2) }).resize(px, px).png();

async function run() {
  const icon = fs.readFileSync(path.join(brand, "icon.svg"), "utf8");
  const small = fs.readFileSync(path.join(brand, "icon-small.svg"), "utf8");
  const fg = fs.readFileSync(path.join(brand, "icon-foreground.svg"), "utf8");
  for (const [file, px] of [["favicon-16.png", 16], ["favicon-32.png", 32]]) { await render(small, px).toFile(path.join(pub, file)); console.log("wrote", file); }
  for (const px of [48, 72, 96, 144, 192, 512]) { await render(icon, px).toFile(path.join(pub, `icon-${px}.png`)); console.log("wrote", `icon-${px}.png`); }
  await render(fullBleed(icon), 180).flatten({ background: MASK_TILE }).toFile(path.join(pub, "apple-touch-icon.png"));
  console.log("wrote apple-touch-icon.png (full-bleed, opaque)");
  const fgPng = await render(fg, 512).toBuffer();
  await sharp({ create: { width: 512, height: 512, channels: 4, background: MASK_TILE } }).composite([{ input: fgPng }]).png().toFile(path.join(pub, "icon-maskable-512.png"));
  console.log("wrote icon-maskable-512.png (maskable)");
  fs.copyFileSync(path.join(brand, "icon.svg"), path.join(pub, "icon.svg"));
  fs.copyFileSync(path.join(brand, "logo.svg"), path.join(pub, "logo.svg"));
  console.log("wrote icon.svg, logo.svg");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((e) => { console.error(e); process.exit(1); });
}
