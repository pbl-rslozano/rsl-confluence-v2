/**
 * office-ribbon-store.ts — v2.12 (WP53): the ribbon's remembered display mode and line (`rsl-ct-ribbon`, spec "Look"),
 * seeded before the kit mounts (the kit reads only storage and would default to the 96 px classic ribbon), with the
 * one-time migration of the old Expand-list switch (`ct-list-expanded`, spec call 7). Never throws: blocked storage gives
 * the defaults for this visit.
 */
export const RIBBON_KEY = "rsl-ct-ribbon";
export const LEGACY_EXPAND_KEY = "ct-list-expanded";
type Mode = "full" | "tabs" | "auto";
export interface RibbonCfg { mode: Mode; line: "classic" | "single"; before?: "full" | "tabs" }
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const defaults = (): RibbonCfg => ({ mode: "full", line: "single" });
const MODES: readonly string[] = ["full", "tabs", "auto"];

/** A stored value, cleaned: unknown mode → full, unknown line → single, `before` only full or tabs; null when unparsable. */
function parse(raw: string | null): RibbonCfg | null {
  if (raw === null) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const cfg: RibbonCfg = { mode: MODES.includes(o.mode as string) ? (o.mode as Mode) : "full", line: o.line === "classic" ? "classic" : "single" };
  if (o.before === "full" || o.before === "tabs") cfg.before = o.before;
  return cfg;
}

/** Reads the stored configuration (defaults when absent, unparsable or blocked). Writes nothing. */
export function readRibbonCfg(st: Store | null): RibbonCfg {
  try { return (st && parse(st.getItem(RIBBON_KEY))) || defaults(); } catch { return defaults(); }
}

/** Seeds the store before mount: keeps a valid value (cleaned), else migrates `ct-list-expanded = "1"` to full-screen mode, else the defaults.
 *  Always writes the result and removes the legacy key. */
export function seedRibbonStore(st: Store | null): RibbonCfg {
  if (!st) return defaults();
  try {
    let cfg = parse(st.getItem(RIBBON_KEY));
    if (!cfg) cfg = st.getItem(LEGACY_EXPAND_KEY) === "1" ? { mode: "auto", line: "single", before: "full" } : defaults();
    st.setItem(RIBBON_KEY, JSON.stringify(cfg));
    st.removeItem(LEGACY_EXPAND_KEY);
    return cfg;
  } catch {
    return defaults();
  }
}

/** Expand list on (full-screen mode, remembering the mode it left) or off (back to that mode, else full). */
export function expandTarget(cfg: RibbonCfg): { mode: "auto"; before: "full" | "tabs" } | { mode: "full" | "tabs" } {
  if (cfg.mode === "auto") return { mode: cfg.before ?? "full" };
  return { mode: "auto", before: cfg.mode };
}
