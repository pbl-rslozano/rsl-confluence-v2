/**
 * language-gate.ts — v2.9 (owner decision, 5 Dec 2026): languages other than English stay hidden until a native speaker
 * has certified them. A catalog is released when it is English, or CERTIFIED with a named reviewer and no string left
 * pending review. The others appear only while the per-device switch "Show draft translations (not reviewed)" is on
 * (About; off by default), labelled as drafts. Brand strings are never translated either way.
 */
export const DRAFT_LANG_KEY = "rsl-draft-languages";

type Meta = Record<string, unknown>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function releasedLanguage(code: string, catalogs: Readonly<Record<string, Meta>>): boolean {
  if (code === "en") return true;
  const c = catalogs[code];
  if (!c) return false;
  const reviewer = typeof c["@reviewer"] === "string" ? (c["@reviewer"] as string).trim() : "";
  const pending = Array.isArray(c["@pendingReview"]) ? (c["@pendingReview"] as unknown[]).length : 0;
  return c["@status"] === "CERTIFIED" && reviewer.length > 0 && pending === 0;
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
