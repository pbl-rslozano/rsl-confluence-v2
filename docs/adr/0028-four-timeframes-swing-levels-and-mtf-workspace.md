# ADR-0028 — Four timeframes per rule set, the `swingLevel` condition, and the Multi-timeframe workspace

**Status:** Accepted · owner decisions of 12 Dec 2026 (D1–D4 of the multi-timeframe view proposal rev 4) · amends
ADR-0024.

## Context
ADR-0024 (v2.9) set the condition engine's limits — up to **3 timeframes** per rule set, base first — and the three
workspaces (Scanner, Strategy Lab, Paper & Alerts). The owner asked on 12 Dec 2026 for a chart view that connects four
timeframes (bias · signal · structure · entry) and chose, after two independent K-Dense audits (v1 of rev 1, v2 of
rev 3):

- **D1** two ladders with a switch: A = 1D bias · 4H signal · 1H structure · 15m entry (default); B = 1W · 1D · 4H · 1H;
- **D2** entry rule: both a SuperTrend flip and a structure-level reclaim/rejection, shown separately;
- **D3** raise the limit to **4 timeframes**, so the same alignment can be a Strategy Lab rule or scanner filter;
- **D4** the view is a **fourth workspace**, "Multi-timeframe".

## Decision
1. `MAX_TFS` is **4** (`apps/confluence/web/src/lib/conditions.ts`). Rule sets stay strictly ascending with the base
   first; nothing else about validation, evaluation, closed bars or look-ahead changes. Existing 1–3 timeframe rule
   sets, their `ruleId` fingerprints and saved strategies are unchanged (the fingerprint hashes the rule's own logic
   and the engine id, not the limit).
2. A new condition kind **`swingLevel`** `{ dir: up | down, size?: small | medium | large, levels?: tf index }`:
   - `dir: up` — the candle's low is below the newest confirmed swing **low** and it closes back above it (reclaim);
     `dir: down` — its high is above the newest confirmed swing **high** and it closes back below it (rejection).
     A close beyond the level is a break, judged on that candle only.
   - The level is the most recent swing (ATR ZigZag, `swings.ts`, size default medium) whose confirming bar had
     **closed when the candle opened** — so a candle never triggers on a level confirmed during that candle.
   - `levels` names the timeframe whose swings give the level (default: the condition's own; never below it; the name
     avoids the condition's own `tf` field). This is a new engine path in `condAt` that reads a second timeframe; that
     timeframe must be current when the candle opens, else the answer is unavailable ("stale"), never an old level.
     A missing levels series is reported as that timeframe (`CondResult.need`) so the scanner loads it.
   - Like every kind it is prefix-stable, closed bars only, and **never a vote**: it does not touch the 18 votes, the
     score, the Master Signal, the ledger or the engine id (`5c30b5c39f5ba3f2`).
   - Re-basing a rule set and removing a timeframe re-index `levels` with `tf` (`reindexCondition`); a condition whose
     levels timeframe goes, goes with it.
3. A fourth workspace, **Multi-timeframe**, joins Scanner · Strategy Lab · Paper & Alerts in the list toolbar. It is
   display only (never a vote, never an order) and sends no requests until it is opened. Its "Test in Strategy Lab"
   hand-over only works while the scan runs on the ladder's entry timeframe (the Lab's base is the scan's timeframe and
   `rebaseRules` would otherwise drop the lower timeframes).

## Limits recorded (K-Dense v2)
- **Recorder alerts:** the recorder builds higher timeframes only from its ~1,000 base candles (`htfFromBase`), so a
  4-timeframe ladder alert would never fire there. This release makes the recorder report every workspace rule it
  cannot load (`v2Rule` warning, once per process) instead of dropping it silently; loading the missing higher
  timeframes in the recorder is left for a later build (owner rule: keep unresolved issues for later builds). In-app
  alerts evaluate the rule in the app. The gateway does not read rules.
- The Lab reads about 1,000 entry candles by default (≈ 10.4 days on 15m, ≈ 41.7 days on 1h), up to 5,000 when ticked.

## Consequences
- The filter bar offers a fourth timeframe and two new conditions ("Reclaimed a swing low", "Rejected at a swing
  high") with a "Levels from" timeframe; the MCP `explain_rules` describes them.
- ADR-0024's other rules (closed bars, three-valued answers, prefix-stable kinds, never a vote) stay in force.

## How to reverse
Set `MAX_TFS` back to 3 only with a migration that drops or re-bases saved 4-timeframe rule sets; remove `swingLevel`
only with a migration for saved rules that use it. Removing the workspace's acceptance checks (MTF-*) needs a
`removals` entry naming this ADR (R14).
