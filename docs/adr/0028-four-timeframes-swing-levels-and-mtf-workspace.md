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
- **Recorder alerts:** the recorder builds higher timeframes from its ~1,000 base candles when that gives at least
  250 complete candles (`htfFromBase`). WP41 reported every rule needing another timeframe once and did not evaluate
  it. **WP42 (13 Dec 2026, plan rev 2 / K-Dense audit H-1, D7):** the recorder now loads them —
  `apps/confluence/web/src/lib/htf-feed.ts` through the scan's own `fetchSeries` (same hosts, venue cooldown, halt on
  the first rate limit), `HTF_FETCH_BARS` on the first load and a delta afterwards where `deltaSupported` (Coinbase
  4h/1w and Gate.io 1w are aggregated by their modules and fetched in full each time), closed candles only, refetched
  only after a new candle of that timeframe has closed. A young pair (`StaleFeedError` kind `empty`, thrown by
  `assertFresh`) with nothing held is asked again after the next close of that timeframe; other failures, a too-old
  answer and a load still lacking the newest candle back off from one base interval (×2, ≤ ×4); each kind of failure is
  logged once until the series is current (`markReported`, at most 5 lines per cycle), a lagging series once it is one
  full candle late. 1d from the Fund trend feed's cached daily bars (`cachedDailyBars`, ≥ 250) for crypto pairs.
  At most `HTF_PAIR_CAP` = 10 pairs per rule (= `PRIORITY_TOP`; the rule's pairs, else the recorder's top 10 by quote
  volume), a pair beyond the cap reported once and not evaluated; a stale higher series answers "stale" (unavailable).
  Only a timeframe without a fixed candle length is still never loaded (reported once). The gateway's
  `POST /recorder/rules` accepts workspace-rules v2 since WP42 (a v2 upload replaces the stored v2 rules and answers
  `replaced` / `dropped` / `kept`; a file over 50 rules is refused with the counts; score rules are never pruned and
  there is no Coins.ph source — owner decisions).
- **Synced zoom (WP42, D8):** the four panes share the right-edge time and a zoom factor applied to each pane's own
  candle count (`chart-view.ts` `viewLinkOf` / `linkedView`), not a time-locked window. A pane at its newest candle
  links as "following" (`endTime` null), so new candles keep appearing on every pane; only a gesture that changes the
  view leads (`viewMoved`); another asset or ladder resets the link.
- The Lab reads about 1,000 entry candles by default (≈ 10.4 days on 15m, ≈ 41.7 days on 1h), up to 5,000 when ticked.

## Consequences
- The filter bar offers a fourth timeframe and two new conditions ("Reclaimed a swing low", "Rejected at a swing
  high") with a "Levels from" timeframe; the MCP `explain_rules` describes them.
- ADR-0024's other rules (closed bars, three-valued answers, prefix-stable kinds, never a vote) stay in force.

## How to reverse
Set `MAX_TFS` back to 3 only with a migration that drops or re-bases saved 4-timeframe rule sets; remove `swingLevel`
only with a migration for saved rules that use it. Removing the workspace's acceptance checks (MTF-*) needs a
`removals` entry naming this ADR (R14).
