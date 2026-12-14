/**
 * language-gate.ts — v2.9 (owner decision, 5 Dec 2026): languages other than English stay hidden until a native speaker
 * has certified them. A catalog is released when it is English, or CERTIFIED with a named reviewer and no string left
 * pending review (the rule: language-release.mjs, shared with release check R25; it must be given the raw @metadata,
 * CATALOG_META). The others appear only while the per-device switch "Show draft translations (not reviewed)" is on
 * (About; off by default), labelled as drafts. Brand strings are never translated either way.
 */
import { releasedLanguage as released } from "./language-release.mjs";

export const DRAFT_LANG_KEY = "rsl-draft-languages";

type Meta = Record<string, unknown>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/** The rule lives in language-release.mjs so the release check R25 applies exactly the same one (ADR-0030). */
export function releasedLanguage(code: string, catalogs: Readonly<Record<string, Meta>>): boolean {
  return released(code, catalogs);
}

export function languageShown(code: string, showDrafts: boolean, catalogs: Readonly<Record<string, Meta>>): boolean {
  return code in catalogs && (showDrafts || releasedLanguage(code, catalogs));
}

/** The language the app shows for a stored preference: English when that language is hidden or unknown. */
export function effectiveLanguage(code: string, showDrafts: boolean, catalogs: Readonly<Record<string, Meta>>): string {
  return code && languageShown(code, showDrafts, catalogs) ? code : "en";
}

const local = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/** The per-device switch (browser storage; a convenience, off when storage is unavailable). */
export function readShowDrafts(store: Storage | undefined = local()): boolean {
  try { return store?.getItem(DRAFT_LANG_KEY) === "1"; } catch { return false; }
}

export function writeShowDrafts(on: boolean, store: Storage | undefined = local()): void {
  try { store?.setItem(DRAFT_LANG_KEY, on ? "1" : "0"); } catch { /* storage blocked: the switch lasts for this session only */ }
}
