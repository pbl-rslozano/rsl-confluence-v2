/**
 * translation-review.mjs — release check R25 (final review I-1, v2.8; redefined by WP44 / ADR-0030, owner 14 Dec 2026).
 *
 * R25 is the release gate for what users see BY DEFAULT. Which languages are offered by default is decided by one rule,
 * shared with the app (apps/confluence/web/src/lib/language-release.mjs, used by lib/language-gate.ts): English, or a
 * catalog that is CERTIFIED with a named reviewer and an empty @pendingReview. With { release: true } R25 fails when
 *   - a language offered by default is not English and not truly certified (guards a change of the gate's rule), or
 *   - a catalog claims CERTIFIED without a named reviewer, or while strings are still pending review.
 * Strings pending in a hidden (unreleased) catalog — Arabic is withdrawn until a native speaker reviews them — are
 * reported as a count and never fail. Without { release: true } (the merge gate) everything is reported and passes.
 * `released` can be injected for tests; it defaults to the app's rule.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pendingCount, releasedLanguage, reviewerName } from "../../apps/confluence/web/src/lib/language-release.mjs";

export function checkTranslationReview(root, { release = false, released = releasedLanguage } = {}) {
  const dir = join(root, "apps/confluence/web/src/rsl/i18n");
  const catalogs = {};
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      catalogs[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(join(dir, f), "utf8"));
    }
  }
  const pending = {};
  const hiddenPending = {};
  const offered = [];
  const findings = [];
  const hard = []; // never waivable (CLAUDE.md: no CERTIFIED without a named reviewer; no uncertified language by default)
  for (const [code, cat] of Object.entries(catalogs)) {
    const n = pendingCount(cat);
    const isOffered = code === "en" || released(code, catalogs);
    if (n) pending[code] = n;
    if (n && !isOffered) hiddenPending[code] = n;
    if (isOffered && code !== "en") offered.push(code);
    if (code === "en") continue;
    const certified = cat["@status"] === "CERTIFIED";
    if (certified && !reviewerName(cat)) hard.push(`${code}: claims CERTIFIED without a named reviewer (@reviewer)`);
    if (certified && n) findings.push(`${code}: CERTIFIED but ${n} strings pending native-speaker review (@pendingReview) — certify only when none is left`);
    if (isOffered && !(certified && reviewerName(cat) && n === 0)) {
      hard.push(`${code}: offered by default but not CERTIFIED with a named reviewer and nothing pending`);
    }
  }
  findings.push(...hard);
  const hidden = Object.entries(hiddenPending).map(([c, n]) => `${c} ${n} pending`).join(", ");
  const parts = [
    offered.length ? `offered by default: en + ${offered.join(", ")}` : "offered by default: en only",
    hidden ? `${hidden} in hidden languages — does not block a release (ADR-0030)` : "no string pending in hidden languages",
  ];
  const summary = parts.join("; ") + (release || !findings.length ? "" : " — would fail a release: " + findings.join("; "));
  return { ok: !release || findings.length === 0, findings, hard, summary, pending, hiddenPending, offered };
}

/**
 * Owner waiver for one release (ADR-0020, owner decision 17 Nov 2026). Takes the result of checkTranslationReview for a
 * release run and, only while the check fails, reads tools/r25-waiver.json:
 *   { "version": "2.8.0", "adr": "docs/adr/0020-….md", "owner": "…", "date": "YYYY-MM-DD", "reason": "…" }
 * The release passes as WAIVED (with the pending count) only when the waiver names exactly this app version and its ADR
 * exists and records it (names that version and says "owner waiver"). Otherwise the result is the unwaived one, with the reason the waiver did not apply. The measurement itself is
 * unchanged; deleting the waiver file re-blocks the release.
 */
export const R25_WAIVER = "tools/r25-waiver.json";
export const R25_LABEL = "Translations offered by default are certified (hidden languages may have strings pending review)";
export const R25_WAIVED_LABEL = "Translations offered by default: release waived by owner (not certified by a native speaker)";
export function applyR25Waiver(root, result, { version } = {}) {
  if (result.ok) return { ...result, waived: false, label: R25_LABEL };
  const fail = (why) => ({ ...result, ok: false, waived: false, label: R25_LABEL, findings: [...result.findings, why] });
  // The waiver covers pending strings in a reviewed language only. A false CERTIFIED claim (CLAUDE.md fixed rule) and a
  // language offered by default that is not certified stay hard failures (ADR-0030).
  if (result.hard?.length) return fail(`${result.hard.length} finding(s) cannot be waived (CLAUDE.md fixed rule / default-visible languages must be certified): ${R25_WAIVER} does not apply`);
  const path = join(root, R25_WAIVER);
  if (!existsSync(path)) return fail(`no owner waiver (${R25_WAIVER})`);
  let w;
  try { w = JSON.parse(readFileSync(path, "utf8")); } catch { return fail(`${R25_WAIVER} is not valid JSON`); }
  const missing = ["version", "adr", "owner", "date", "reason"].filter((k) => typeof w?.[k] !== "string" || !w[k].trim());
  if (missing.length) return fail(`${R25_WAIVER} lacks ${missing.join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(w.date)) return fail(`${R25_WAIVER}: date "${w.date}" is not YYYY-MM-DD`);
  if (!version || w.version !== version) return fail(`owner waiver is for ${w.version}, not ${version ?? "(unknown version)"}`);
  if (!/^docs\/adr\/\d{4}-[^/]+\.md$/.test(w.adr) || !existsSync(join(root, w.adr))) return fail(`waiver ADR ${w.adr} not found`);
  // The ADR must be the record of THIS waiver: it names the waiver's version and says "owner waiver" (review M3).
  const adr = readFileSync(join(root, w.adr), "utf8");
  if (!new RegExp(`(?<![\\d.])${w.version.replaceAll(".", "\\.")}(?![\\d.])`).test(adr) || !/owner waiver/i.test(adr)) {
    return fail(`waiver ADR ${w.adr} does not record an owner waiver for ${w.version}`);
  }
  const pending = result.findings.join("; ");
  return {
    ...result, ok: true, waived: true, label: R25_WAIVED_LABEL,
    summary: `WAIVED — ${pending}; hidden: ${Object.entries(result.hiddenPending).map(([c, n]) => `${c} ${n} pending`).join(", ") || "none"}; owner waiver for ${w.version} (${w.adr}, ${w.owner}, ${w.date})`,
  };
}

// CLI: node tools/checks/translation-review.mjs [--release]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = checkTranslationReview(join(new URL(".", import.meta.url).pathname, "..", ".."), { release: process.argv.includes("--release") });
  console.log(r.ok ? `ok: ${r.summary}` : r.findings.join("\n"));
  process.exit(r.ok ? 0 : 1);
}
