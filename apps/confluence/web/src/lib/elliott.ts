/**
 * elliott.ts — Elliott impulse counts at three swing sizes for the chart (ADR-0022). Display only: no vote, ledger
 * field, alert, target or projection.
 *
 * At each size, whenever a new swing confirms, exactly one candidate is tested: the six consecutive swings ending at
 * the new swing (start of wave 1, then the ends of waves 1–5). It passes only if it keeps the three hard rules plus the
 * working rule that wave 3 passes the end of wave 1:
 *   - wave 2 never retraces past the start of wave 1;
 *   - wave 3 is never the shortest of waves 1, 3 and 5;
 *   - wave 4 never enters wave 1's price range (no diagonals; a truncated fifth wave is allowed);
 *   - wave 3 ends beyond the end of wave 1.
 * First confirmed wins: a passing count is kept only if it shares no leg with a count already kept at that size, and a
 * kept count is frozen at `detectedAt` (the bar that confirmed its fifth swing). A count, once shown, is never relabelled.
 * Only the outer swings are checked, not the internal 5-3-5-3-5 structure, so a count is one of many possible readings.
 */
import type { Kline } from "./indicators";
import { barInterval, confirmedSwings, SWING_SIZES, type Swing, type SwingSize } from "./swings";

export interface ElliottCount {
  size: SwingSize;
  dir: "up" | "down";
  /** Six swings: start of wave 1, then the ends of waves 1..5. */
  points: Swing[];
  /** Bar that confirmed the end of wave 5 (the count is known from this bar on). */
  detectedAt: number;
  /** Guideline notes for the tooltip only (never used to rank or replace counts). */
  wave2Depth: number;
  wave4Depth: number;
  wave3Ratio: number;
}

/** Notation per size: (i)–(v) small, 1–5 medium, (1)–(5) large. Not formal degree names. */
export const ELLIOTT_LABELS: Record<SwingSize, readonly string[]> = {
  small: ["(i)", "(ii)", "(iii)", "(iv)", "(v)"],
  medium: ["1", "2", "3", "4", "5"],
  large: ["(1)", "(2)", "(3)", "(4)", "(5)"],
};

/** Tests the six swings p0..p5 against the rules. Exported for unit tests. */
export function isImpulse(p: readonly Pick<Swing, "kind" | "price">[]): "up" | "down" | null {
  if (p.length !== 6) return null;
  const up = p[0].kind === "L";
  for (let i = 0; i < 6; i++) if (p[i].kind !== ((i % 2 === 0) === up ? "L" : "H")) return null;
  const s = up ? 1 : -1;
  const v = p.map((x) => x.price * s); // mirror a down count into an up count
  const w1 = v[1] - v[0], w3 = v[3] - v[2], w5 = v[5] - v[4];
  if (!(w1 > 0 && w3 > 0 && w5 > 0)) return null;
  if (!(v[2] > v[0])) return null; // wave 2 stays above the start of wave 1
  if (w3 < w1 && w3 < w5) return null; // wave 3 is not the shortest
  if (!(v[4] > v[1])) return null; // wave 4 stays out of wave 1
  if (!(v[3] > v[1])) return null; // wave 3 passes the end of wave 1
  return up ? "up" : "down";
}

export function elliottCounts(k: readonly Kline[], size: SwingSize, intervalMs = barInterval(k)): ElliottCount[] {
  const { swings } = confirmedSwings(k, size, intervalMs);
  const out: ElliottCount[] = [];
  let lastEnd = -1; // swing index of the last kept count's wave-5 end
  for (let j = 5; j < swings.length; j++) {
    if (j - 5 < lastEnd) continue; // would share a leg with a kept count
    const pts = swings.slice(j - 5, j + 1);
    const dir = isImpulse(pts);
    if (!dir) continue;
    const pr = pts.map((x) => x.price);
    const w1 = Math.abs(pr[1] - pr[0]), w3 = Math.abs(pr[3] - pr[2]);
    out.push({
      size, dir, points: pts, detectedAt: pts[5].confirmedAt,
      wave2Depth: Math.abs(pr[1] - pr[2]) / w1,
      wave4Depth: Math.abs(pr[3] - pr[4]) / w3,
      wave3Ratio: w3 / w1,
    });
    lastEnd = j;
  }
  return out;
}

/** All three sizes. */
export function elliottAllSizes(k: readonly Kline[], intervalMs = barInterval(k)): Record<SwingSize, ElliottCount[]> {
  const r = {} as Record<SwingSize, ElliottCount[]>;
  for (const s of SWING_SIZES) r[s] = elliottCounts(k, s, intervalMs);
  return r;
}
