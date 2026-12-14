/**
 * how-scoring-request.ts — v2.10 (WP37): "How scoring works" is opened from About → Help and from the scoring profile
 * editor; the page's host listens. Focus goes back to `returnTo` when the page closes.
 */
const REQUEST = "rsl-how-scoring-request";

export function requestHowScoring(returnTo: HTMLElement | null = null): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REQUEST, { detail: returnTo }));
}

export function onHowScoringRequest(fn: (returnTo: HTMLElement | null) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const on = (e: Event) => fn(((e as CustomEvent).detail as HTMLElement | null) ?? null);
  window.addEventListener(REQUEST, on);
  return () => window.removeEventListener(REQUEST, on);
}

/* v2.10 (WP37 ↔ WP38): "How scoring works" and "Scoring maths" link to each other; the maths dialog's host (the scoring
 * profile editor) listens for this request. */
const MATHS = "rsl-scoring-maths-request";

export function requestScoringMaths(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MATHS));
}

export function onScoringMathsRequest(fn: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(MATHS, fn);
  return () => window.removeEventListener(MATHS, fn);
}
