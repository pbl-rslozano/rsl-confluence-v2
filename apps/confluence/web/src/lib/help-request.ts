/**
 * help-request.ts — v2.11 (WP48) the Help Centre is opened from the header, About, the desktop menu and the F1 / ? keys;
 * its host listens. Focus goes back to `returnTo` when it closes.
 * v2.11 minors (M-6, M-7): `helpKeyAction` is the one rule for the keys and the desktop menu: F1 inside the open Help
 * Centre is swallowed (no browser help tab); nothing opens while typing in a field or over another dialog, whether from
 * F1 / ? or from the menu (the menu event cannot tell a mouse click from the F1 accelerator).
 */
const REQUEST = "rsl-help-request";

export interface HelpRequest { returnTo: HTMLElement | null; tab?: "manual" | "faq"; anchor?: string; source?: "menu" }

export interface HelpKey { key: string; editable: boolean; dialogOpen: boolean; helpOpen: boolean; source: "key" | "menu" }

/** What a key press or the desktop menu's "User manual" should do: open Help, swallow the key, or leave it alone. */
export function helpKeyAction(k: HelpKey): "open" | "swallow" | "ignore" {
  if (k.helpOpen) return k.source === "key" && k.key === "F1" ? "swallow" : "ignore";
  if (k.editable || k.dialogOpen) return "ignore";
  if (k.source === "menu") return "open";
  return k.key === "F1" || k.key === "?" ? "open" : "ignore";
}

export function requestHelp(req: Partial<HelpRequest> = {}): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REQUEST, { detail: { returnTo: null, ...req } }));
}

export function onHelpRequest(fn: (req: HelpRequest) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const on = (e: Event) => fn(((e as CustomEvent).detail as HelpRequest) ?? { returnTo: null });
  window.addEventListener(REQUEST, on);
  return () => window.removeEventListener(REQUEST, on);
}
