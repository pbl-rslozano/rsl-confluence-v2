# ADR-0024 — Condition engine and the three workspaces: rules filter, explain and test, they never vote

**Status:** Accepted (owner, 4 Dec 2026: "let us build", the mockup's three workspaces) · v2.9 plan WP31–WP36 ·
WP31 (library) on branch `v2.9/wp31-conditions`.

## Context
The owner asked for automated chart analysis, highly flexible multi-condition and multi-timeframe scanning, and no-code
strategy testing that can feed alerts or bots (4 Dec 2026). The agreed layout is three workspaces — **Scanner**,
**Strategy Lab**, **Paper & Alerts** — built on one shared rule language, so a filter, a chart read, a backtest and an
alert always mean the same thing. Owner decisions of 4 Dec 2026: up to **3 timeframes** (flag exchanges whose request
limits make that slow and offer another exchange); chart read **from rules, Claude optional**; **no live bots now**
(the option is reserved, ADR-0025).

## Decision
- **One condition engine** (`lib/conditions.ts`, `lib/conditions-tf.ts`, `lib/conditions-presets.ts`): a rule set is
  JSON — `v: 1`, 1–3 timeframes (strictly ascending, base first), a tree of `all`/`any` groups (depth ≤ 3, ≤ 24
  conditions) whose leaves come from a **fixed catalogue of 16 kinds** with validated parameters (signal, score, vote,
  ma, maStack, supertrend, darvas, fib, elliott, efficiency, adx, rsi, macd, squeeze, relVolume, change). Each condition
  may be negated (`not`) or widened to "on any of the last N bars of its timeframe" (`within`, ≤ 50). No free-form
  expressions or code.
- **Three-valued answers.** Every condition answers true, false or unavailable with a reason (warm-up, no data, stale
  higher timeframe, no engine result, suppressed score, invalid vote). `all`: any false → false, else any unavailable →
  unavailable. `any`: any true → true, else any unavailable → unavailable. Missing data never reads as "no".
- **Closed bars only, no look-ahead.** The answer on base bar i uses base bars 0..i and, on a higher timeframe, the last
  bar that **closed at or before** bar i's close. A higher-timeframe bar older than one full interval is "stale"
  (unavailable). Higher timeframes may be built by `resample` from complete UTC buckets only (weeks from Monday 00:00
  UTC); a gap or a partly formed bucket never makes a bar. Tests prove that the full-history answer equals the answer
  computed from closed bars only, on every bar, for every kind.
- **Never a vote.** Rules never feed the 18 votes, the score, the Master Signal, the ledger's engine fields or the
  engine id `5c30b5c39f5ba3f2`; engine files are not edited. The engine-backed kinds read an engine result that the
  caller supplies per bar. ADX, RSI and the efficiency ratio are re-computed per bar with the engine's own formulas and
  tested equal to the engine's last-bar functions; studies reuse the ADR-0022 modules (same no-repaint contract).
- **Squeeze** is its own display definition (Bollinger 20/2 inside EMA 20 ± 1.5 × ATR 20); the Keltner vote (20/10 × 2)
  is unchanged.
- **Fingerprint.** `ruleId` = the app's 64-bit hash (as the engine id) of the canonical rule set (no name, no default
  fields, item order kept) together with the engine id. It is stored with every scan result, trial, forward-test row and
  alert, so results of different rules or engine builds never mix.
- **Presets** are ordinary rule sets: bullish trend, bearish trend, sideways, squeeze breakout, trend pullback.
- **No network host, no dependency, paper only.** Nothing here can place, relay or sign an order.

## Consequences
- Every later workspace (WP32–WP36) uses this one library: the Scanner filter bar, the chart read and its regime badge,
  Strategy Lab backtests and forward tests, and the recorder's rule alerts.
- Signals on a higher timeframe arrive only when its bar closes: a 1d condition on a 1h scan changes once a day, by
  design.
- Adding a kind or changing a parameter range changes what rule sets can express; it needs a test that proves prefix
  stability and, for an existing kind, a new rule-set version (`v`).
- Presets and studies are untested proposals until measured in the Strategy Lab with trials counted (WP34).
