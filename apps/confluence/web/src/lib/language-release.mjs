/**
 * language-release.mjs — the one rule for "is this language offered by default?" (ADR-0026, ADR-0030).
 * Plain JavaScript with no imports so both the app (lib/language-gate.ts) and the release check R25
 * (tools/checks/translation-review.mjs, plain Node) use the same function instead of two copies.
 *
 * A catalog is released when it is English, or CERTIFIED with a named reviewer and no string pending review.
 */

/** Number of keys flagged @pendingReview in a catalog (0 when the list is missing or malformed). */
export function pendingCount(cat) {
  return cat && Array.isArray(cat["@pendingReview"]) ? cat["@pendingReview"].length : 0;
}

/** The named reviewer, trimmed ("" when none). */
export function reviewerName(cat) {
  return cat && typeof cat["@reviewer"] === "string" ? cat["@reviewer"].trim() : "";
}

/**
 * @param {string} code
 * @param {Readonly<Record<string, Record<string, unknown>>>} catalogs
 * @returns {boolean}
 */
export function releasedLanguage(code, catalogs) {
  if (code === "en") return true;
  const c = catalogs[code];
  if (!c) return false;
  return c["@status"] === "CERTIFIED" && reviewerName(c).length > 0 && pendingCount(c) === 0;
}

/**
 * The raw @metadata of each catalog (arrays stay arrays, strings stay strings), by language code. The app builds its
 * message catalogs by turning every value into a string; the rule above must see the raw metadata, exactly as R25 reads
 * it from the JSON files, or "@pendingReview" would read as a string and count as empty (WP44 review I-1).
 * @param {Readonly<Record<string, Record<string, unknown>>>} raw
 * @returns {Record<string, Record<string, unknown>>}
 */
export function catalogMeta(raw) {
  return Object.fromEntries(Object.entries(raw).map(([code, cat]) => [code, Object.fromEntries(Object.entries(cat).filter(([k]) => k.startsWith("@")))]));
}
