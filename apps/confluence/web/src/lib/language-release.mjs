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
