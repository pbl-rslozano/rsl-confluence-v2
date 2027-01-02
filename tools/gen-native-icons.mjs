#!/usr/bin/env node
/**
 * gen-native-icons.mjs — v2.12 (WP54, spec call 8): the new app icon for desktop, Android and iOS from the logo masters.
 *   1. src-tauri/icons/source-512.png from icon.svg (rounded tile), then `tauri icon` (desktop .ico/.icns/PNGs, Store
 *      tiles, icons/android, icons/ios);
 *   2. Android: ic_launcher_foreground (108…432 px) from icon-foreground.svg (transparent, inside the safe zone),
 *      ic_launcher_round = the foreground on an #EEF3FF circle, ic_launcher = the tile;
 *   3. iOS: every AppIcon PNG and apps/confluence/mobile/resources/ios-AppIcon-1024.png full-bleed and opaque (Apple
 *      app icons have no transparency);
 *   4. icon.ico rebuilt with its 16/32 px layers from icon-small.svg (the other layers from tauri's file).
 * Run from the repository root: node tools/gen-native-icons.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readIco, writeIco } from "./ico.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sharp = createRequire(join(root, "apps", "confluence", "web", "package.json"))("sharp");
const brand = join(root, "docs", "brand", "logo-2026-12");
const icons = join(root, "apps", "confluence", "desktop", "src-tauri", "icons");
const TILE = "#EEF3FF";
const svg = (f) => readFileSync(join(brand, f), "utf8");
const fullBleed = (s) => s.replace(/(<rect id="background"[^>]*?)\s+rx="[\d.]+"/, "$1");
const render = (s, px) => sharp(Buffer.from(s), { density: Math.max(72, Math.ceil((72 * px) / 512) * 2) }).resize(px, px).png();

const icon = svg("icon.svg"), small = svg("icon-small.svg"), fg = svg("icon-foreground.svg");
await render(icon, 512).toFile(join(icons, "source-512.png"));
execFileSync("pnpm", ["--filter", "@rsl/confluence-desktop", "icons"], { cwd: root, stdio: "inherit" });

const DPI = { "mipmap-mdpi": 1, "mipmap-hdpi": 1.5, "mipmap-xhdpi": 2, "mipmap-xxhdpi": 3, "mipmap-xxxhdpi": 4 };
for (const [dir, k] of Object.entries(DPI)) {
  const d = join(icons, "android", dir);
  await render(fg, Math.round(108 * k)).toFile(join(d, "ic_launcher_foreground.png"));
  const px = Math.round(48 * k);
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><circle cx="${px / 2}" cy="${px / 2}" r="${px / 2}" fill="${TILE}"/></svg>`);
  const fgPx = await render(fg, px).toBuffer();
  await sharp(circle).composite([{ input: fgPx }, { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><circle cx="${px / 2}" cy="${px / 2}" r="${px / 2}"/></svg>`), blend: "dest-in" }]).png().toFile(join(d, "ic_launcher_round.png"));
  await render(icon, px).toFile(join(d, "ic_launcher.png"));
}

const iosDir = join(icons, "ios");
for (const f of readdirSync(iosDir)) {
  const m = f.match(/AppIcon-([\d.]+)x[\d.]+@(\d)x/) || f.match(/AppIcon-(512)@(2)x/);
  if (!m) continue;
  const px = Math.round(Number(m[1]) * Number(m[2]));
  await render(fullBleed(icon), px).flatten({ background: TILE }).removeAlpha().toFile(join(iosDir, f));
}
await render(fullBleed(icon), 1024).flatten({ background: TILE }).removeAlpha().toFile(join(root, "apps", "confluence", "mobile", "resources", "ios-AppIcon-1024.png"));

const icoPath = join(icons, "icon.ico"), old = readFileSync(icoPath);
const keep = readIco(old).filter((e) => e.size !== 16 && e.size !== 32).map((e) => ({ size: e.size, png: old.subarray(e.offset, e.offset + e.length) }));
const smallLayers = await Promise.all([16, 32].map(async (size) => ({ size, png: await render(small, size).toBuffer() })));
writeFileSync(icoPath, writeIco([...smallLayers, ...keep]));
console.log("native icons written:", readIco(readFileSync(icoPath)).map((e) => e.size).join(", "), "px in icon.ico");
