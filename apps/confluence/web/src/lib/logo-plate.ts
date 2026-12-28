/**
 * logo-plate.ts — v2.11 (WP45) which plate an asset logo sits on.
 *
 * Branded token logos come in every colour: black glyphs vanish on the dark theme and white glyphs on the light one.
 * Each logo therefore gets a round gradient plate whose tone suits its own colours — light for dark or colourful logos,
 * dark for white or very light ones — so it looks the same in both themes. A theme-independent 1 px ring keeps the
 * plate's edge visible on either page. The per-symbol tones are precomputed into logo-plate-tones.ts by
 * scripts/gen-logo-plates.mjs from the icon library's own colours (no network, no new dependency).
 * Display only: nothing here reaches scoring.
 */
import { DARK_PLATE_SYMBOLS } from "./logo-plate-tones";

export type PlateTone = "light" | "dark";

/** Gradient ends of each plate (top → bottom). */
export const PLATE: Readonly<Record<PlateTone, readonly [string, string]>> = {
  light: ["#ffffff", "#e6eaf0"],
  dark: ["#2b3648", "#111827"],
};

/**
 * The letters shown while a logo loads, or when it cannot load (offline, a failed chunk): always dark text on the light
 * plate, drawn over whatever plate the symbol has, so they stay readable for dark-plate symbols too (final review I-1).
 */
export const MONOGRAM = { plate: PLATE.light, text: "#1f2937" } as const;

/** The plate's ring: ≥ 3:1 against the dark and light page and card surfaces. */
export const RING = "#6b7280";

const luminance = (hex: string): number => {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2 contrast ratio of two #rgb / #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The plate tone for an icon's fill colours: the plate on which the icon's best fill keeps the higher contrast against
 * both of the plate's gradient ends. No fills (the monogram fallback) → light.
 */
export function plateTone(fills: readonly string[]): PlateTone {
  const usable = fills.filter((c) => /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(c));
  if (!usable.length) return "light";
  const score = (tone: PlateTone) => Math.max(...usable.map((c) => Math.min(...PLATE[tone].map((e) => contrast(c, e)))));
  return score("light") >= score("dark") ? "light" : "dark";
}

/** The plate tone for an app symbol (e.g. "XRP"); unknown symbols and the fallback monogram use the light plate. */
export function plateFor(symbol: string): PlateTone {
  return DARK_PLATE_SYMBOLS.has(symbol.toLowerCase()) ? "dark" : "light";
}
