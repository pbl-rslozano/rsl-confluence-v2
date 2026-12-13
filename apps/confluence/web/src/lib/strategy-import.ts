/**
 * strategy-import.ts — v2.10 (WP39, P-23): "Import strategy" in the Strategy Lab — the shareable strategy files deferred
 * in v2.9. The file is a forward-test report (`rsl-report` v1, kind "forward-test"), which embeds the strategy.
 *
 * Strict and inert: the file is read with JSON.parse only (nothing in it is ever executed); its size, schema, version
 * and kind are checked first; the strategy is rebuilt from the known fields only (unknown fields are dropped) and must
 * pass `validateStrategy` (timeframes ≤ MAX_TFS, known condition kinds and parameters, risk limits). Importing only
 * returns the strategy: the Lab puts it in its editor, and a trial is registered only when the owner runs a backtest.
 * A report made without "Include my notes" carries no name; the Lab then gives the strategy a neutral one.
 */
import { validateStrategy, type Strategy } from "./strategy";
import type { Condition, Group, RuleSet } from "./conditions";
import { verifyReport } from "./report-hash";

/** Largest file accepted, in bytes (a forward-test report with a long log stays far below this). */
export const STRATEGY_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const STRATEGY_NAME_MAX = 60;

export type ImportError = "tooLarge" | "notJson" | "schema" | "version" | "kind" | "invalid";
export type ImportResult =
  | { ok: true; strategy: Strategy; name: string | null; checksum: "ok" | "changed" | "missing" }
  | { ok: false; error: ImportError; detail?: string };

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** A condition or group with only its known fields (anything else in the file is dropped, never kept). */
function cleanNode(n: unknown): Condition | Group | unknown {
  if (!isObj(n)) return n;
  if (n.op !== undefined) return { op: n.op, items: Array.isArray(n.items) ? n.items.map(cleanNode) : n.items } as Group;
  const c: Record<string, unknown> = { kind: n.kind, params: isObj(n.params) ? { ...n.params } : n.params };
  if (n.tf !== undefined) c.tf = n.tf;
  if (n.not !== undefined) c.not = n.not;
  if (n.within !== undefined) c.within = n.within;
  return c as unknown as Condition;
}

/**
 * The strategy with only its known fields, names dropped unless `keepNames`. Used for the report (export) and for the
 * import, so the two match field for field.
 */
export function cleanStrategy(s: unknown, keepNames = false): Strategy {
  const x = isObj(s) ? s : {};
  const entry = isObj(x.entry) ? x.entry : {};
  const name = keepNames && typeof x.name === "string" && x.name.trim() ? x.name.trim().slice(0, STRATEGY_NAME_MAX) : undefined;
  const entryName = keepNames && typeof entry.name === "string" && entry.name.trim() ? entry.name.trim().slice(0, STRATEGY_NAME_MAX) : undefined;
  const rules: RuleSet = { v: entry.v as 1, tfs: Array.isArray(entry.tfs) ? [...entry.tfs] : (entry.tfs as string[]), root: cleanNode(entry.root) as Group };
  if (entryName) rules.name = entryName;
  const out: Strategy = {
    v: x.v as 1, side: x.side as Strategy["side"], entry: rules, exit: x.exit === null || x.exit === undefined ? (x.exit as null) : (cleanNode(x.exit) as Group),
    stopAtr: x.stopAtr as number, takeProfitR: x.takeProfitR as number | null, maxBars: x.maxBars as number | null, riskPct: x.riskPct as number, maxOpen: x.maxOpen as number,
  };
  if (name) out.name = name;
  return out;
}

/** Read a strategy from a forward-test report file (text or bytes). Never changes any state. */
export function parseStrategyImport(input: string | Uint8Array): ImportResult {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input).length : input.length;
  if (bytes > STRATEGY_IMPORT_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const text = typeof input === "string" ? input : new TextDecoder().decode(input);
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { ok: false, error: "notJson" }; }
  if (!isObj(doc) || doc.schema !== "rsl-report") return { ok: false, error: "schema" };
  if (doc.version !== 1) return { ok: false, error: "version" };
  if (doc.kind !== "forward-test") return { ok: false, error: "kind" };
  const embedded = isObj(doc.strategy) ? doc.strategy.rules : undefined;
  if (!isObj(embedded)) return { ok: false, error: "invalid", detail: "no strategy" };
  const notes = doc.notesIncluded === true;
  const strategy = cleanStrategy(embedded, notes);
  const v = validateStrategy(strategy);
  if (!v.ok) return { ok: false, error: "invalid", detail: v.errors.slice(0, 3).join("; ") };
  const name = notes ? (typeof doc.name === "string" && doc.name.trim() ? doc.name.trim().slice(0, STRATEGY_NAME_MAX) : strategy.name ?? null) : null;
  const check = verifyReport(doc).status;
  return { ok: true, strategy, name, checksum: check === "ok" ? "ok" : check === "changed" ? "changed" : "missing" };
}
