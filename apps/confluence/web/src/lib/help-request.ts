/**
 * help-request.ts — v2.11 (WP48) the Help Centre is opened from the header, About, the desktop menu and the F1 / ? keys;
 * its host listens. Focus goes back to `returnTo` when it closes.
 */
const REQUEST = "rsl-help-request";

export interface HelpRequest { returnTo: HTMLElement | null; tab?: "manual" | "faq"; anchor?: string }

export function requestHelp(req: Partial<HelpRequest> = {}): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REQUEST, { detail: { returnTo: null, ...req } }));
}

export function onHelpRequest(fn: (req: HelpRequest) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const on = (e: Event) => fn(((e as CustomEvent).detail as HelpRequest) ?? { returnTo: null });
  window.addEventListener(REQUEST, on);
  return () => window.removeEventListener(REQUEST, on);
}
