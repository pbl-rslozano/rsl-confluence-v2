/**
 * tour-state.ts — v2.10 (WP40): whether the guided tour is offered, remembered per browser (localStorage, every access
 * wrapped: blocked storage offers nothing and never throws), and the "Take the tour" request from About.
 *
 *   null        never offered (an existing install: the tour is only reachable from About)
 *   "offer"     the first-run wizard just ended: the offer shows until it is answered
 *   "dismissed" answered "Not now", or the tour was closed before its end — never offered again unasked
 *   "done"      the tour was finished
 */
export const TOUR_KEY = "ct-tour-v1";
export type TourState = "offer" | "dismissed" | "done";

export function readTourState(): TourState | null {
  try {
    const v = globalThis.localStorage?.getItem(TOUR_KEY) ?? null;
    if (v === null) return null;
    return v === "offer" || v === "done" ? v : "dismissed";
  } catch {
    return null;
  }
}

export function writeTourState(v: TourState): void {
  try { globalThis.localStorage?.setItem(TOUR_KEY, v); } catch { /* storage blocked: nothing remembered */ }
}

/** Called when the first-run wizard ends (finished or skipped): offer the tour unless it was ever answered. */
export function markTourOffer(): void {
  if (readTourState() === null) writeTourState("offer");
}

const REQUEST = "rsl-tour-request";
/** "Take the tour" (About): ask the page's tour host to open the tour; focus goes back to `returnTo` when it closes. */
export function requestTour(returnTo: HTMLElement | null = null): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REQUEST, { detail: returnTo }));
}
export function onTourRequest(fn: (returnTo: HTMLElement | null) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const on = (e: Event) => fn(((e as CustomEvent).detail as HTMLElement | null) ?? null);
  window.addEventListener(REQUEST, on);
  return () => window.removeEventListener(REQUEST, on);
}
