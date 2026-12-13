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
import { CONDITION_KINDS, MAX_DEPTH, paramKeys, type Condition, type Group, type RuleSet } from "./conditions";
import { verifyReport } from "./report-hash";

/** Largest file accepted, in bytes (a forward-test report with a long log stays far below this). */
export const STRATEGY_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const STRATEGY_NAME_MAX = 60;

export type ImportError = "tooLarge" | "notJson" | "schema" | "version" | "kind" | "invalid";
export type ImportResult =
  | { ok: true; strategy: Strategy; name: string | null; checksum: "ok" | "changed" | "missing" }
  | { ok: false; error: ImportError; detail?: string };

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** What cleaning found that the cleaned strategy no longer shows: parameter keys the kind does not accept, too deep a tree. */
interface CleanIssues { stray: string[]; tooDeep: boolean }

/**
 * A condition or group with only its known fields (anything else in the file is dropped, never kept). Parameters are
 * rebuilt from the kind's own parameter names (WP39 review I-1), so a key such as "__proto__" or "constructor" never
 * reaches the strategy; such keys are recorded in `issues.stray` (the import refuses them). Nesting deeper than the
 * validator's limit stops the walk (no stack overflow on a crafted file) and is recorded in `issues.tooDeep`.
 */
function cleanNode(n: unknown, depth: number, issues: CleanIssues): Condition | Group | unknown {
  if (!isObj(n)) return n;
  if (n.op !== undefined) {
    if (depth > MAX_DEPTH) { issues.tooDeep = true; return { op: n.op, items: [] } as unknown as Group; }
    return { op: n.op, items: Array.isArray(n.items) ? n.items.map((x) => cleanNode(x, depth + 1, issues)) : n.items } as unknown as Group;
  }
  let params: unknown = n.params;
  if (isObj(n.params)) {
    const raw = n.params;
    const keys = paramKeys(String(n.kind));
    const out: Record<string, unknown> = {};
    for (const k of keys) if (own(raw, k)) out[k] = raw[k];
    // An unknown kind is refused by the validator (with that reason); its parameters are not reported as well.
    if ((CONDITION_KINDS as readonly unknown[]).includes(n.kind)) for (const k of Object.keys(raw)) if (!keys.includes(k)) issues.stray.push(k);
    params = out;
  }
  const c: Record<string, unknown> = { kind: n.kind, params };
  if (n.tf !== undefined) c.tf = n.tf;
  if (n.not !== undefined) c.not = n.not;
  if (n.within !== undefined) c.within = n.within;
  return c as unknown as Condition;
}

/**
 * The strategy with only its known fields, names dropped unless `keepNames`. Used for the report (export) and for the
 * import, so the two match field for field.
 */
export function cleanStrategy(s: unknown, keepNames = false, issues: CleanIssues = { stray: [], tooDeep: false }): Strategy {
  const x = isObj(s) ? s : {};
  const entry = isObj(x.entry) ? x.entry : {};
  const name = keepNames && typeof x.name === "string" && x.name.trim() ? x.name.trim().slice(0, STRATEGY_NAME_MAX) : undefined;
  const entryName = keepNames && typeof entry.name === "string" && entry.name.trim() ? entry.name.trim().slice(0, STRATEGY_NAME_MAX) : undefined;
  const rules: RuleSet = { v: entry.v as 1, tfs: Array.isArray(entry.tfs) ? [...entry.tfs] : (entry.tfs as string[]), root: cleanNode(entry.root, 1, issues) as Group };
  if (entryName) rules.name = entryName;
  const out: Strategy = {
    v: x.v as 1, side: x.side as Strategy["side"], entry: rules, exit: x.exit === null || x.exit === undefined ? (x.exit as null) : (cleanNode(x.exit, 1, issues) as Group),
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
  const issues: CleanIssues = { stray: [], tooDeep: false };
  const strategy = cleanStrategy(embedded, notes, issues);
  if (issues.tooDeep) return { ok: false, error: "invalid", detail: `nesting deeper than ${MAX_DEPTH} groups` };
  if (issues.stray.length) return { ok: false, error: "invalid", detail: [...new Set(issues.stray)].slice(0, 3).map((k) => `unknown param ${k}`).join("; ") };
  const v = validateStrategy(strategy);
  if (!v.ok) return { ok: false, error: "invalid", detail: v.errors.slice(0, 3).join("; ") };
  const name = notes ? (typeof doc.name === "string" && doc.name.trim() ? doc.name.trim().slice(0, STRATEGY_NAME_MAX) : strategy.name ?? null) : null;
  const check = verifyReport(doc).status;
  return { ok: true, strategy, name, checksum: check === "ok" ? "ok" : check === "changed" ? "changed" : "missing" };
}
