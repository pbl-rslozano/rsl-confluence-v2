# ADR-0022 — Chart studies are display only: SuperTrend arrows, Darvas boxes, Auto Fibonacci, Elliott impulse

**Status:** Accepted (owner, 3 Dec 2026: "add the overlays") · v2.8 plan WP30 · v2.8.1 (built on branch
`v2.8/chart-overlays`, not merged or released).

Numbering: ADR-0021 is taken by the Gate.io source on the unmerged `v2.8/exchange-scan-fixes` branch.

## Context
The owner asked for four overlays on the detail chart, each with its own tick box in the chart's Indicators menu, like
the other indicators (1 and 3 Dec 2026). A Grok review of the release suggested making such studies votes or filters;
the owner declined that: "I do not need them to vote." An earlier local build by another agent was dropped after an
audit found Elliott labels that changed when later bars closed, plus other defects (K-Dense audit of 3 Dec 2026).

## Decision
- **Display only.** The four studies never reach scoring, the ledger, alerts, paper rules or the Radar. There are still
  18 voters and the engine id stays `5c30b5c39f5ba3f2`. Engine files are not edited.
- **One opt-in each,** appended to `OPTIN_IDS` (`supertrend`, `darvas`, `fib`, `elliott`), off by default, labelled
  "(display only)". A study that is off draws nothing, not even an empty group or clip path.
- **Never repaint.** Studies run on closed bars (market-client drops the forming bar) and each is drawn only from the bar
  on which it became known:
  - **SuperTrend arrows** (`lib/supertrend.ts`): vote 6's 10/3 calculation repeated exactly (Wilder ATR, hl2 basis,
    price seed, strict close flips); parity tests against `indSupertrend` and the Reversal "Supertrend Flip" clue.
    The line shows the vote's own rule; arrows only after a 20-bar warm-up and never at the seed. Two flips inside one
    zoomed-out candle show as a small whipsaw tick.
  - **Darvas boxes** (`lib/darvas.ts`): a forward-only state machine (new `lookback`-bar high, strict tie rule, N = 3
    bars to confirm the top and then the bottom, a higher high before confirmation restarts, close-based breakout,
    a missing candle ends the box). A box is drawn from its confirmation bar, never back at its top bar.
  - **Swings** (`lib/swings.ts`): an ATR(14)-reversal ZigZag confirmed by a close k × ATR away, at three fixed sizes.
    Highs and lows alternate by construction, so no pivot is ever moved or inferred.
  - **Auto Fibonacci** (`lib/fibonacci.ts`): one grid per confirmed medium leg, stepped from the bar that confirmed its
    newer swing; older grids fade. 0 % is the newer swing. Levels never join the price range; off-range levels of the
    newest grid get an edge tag. The unconfirmed newest leg is a grey dotted line with no levels.
  - **Elliott impulse, three swing sizes** (`lib/elliott.ts`): one candidate per newly confirmed swing; the hard rules
    plus "wave 3 passes wave 1"; impulses only; first confirmed wins and is frozen at the bar that confirmed wave 5.
    Notation (i)–(v), 1–5, (1)–(5); phones and zoomed-out views show the medium size only.
- **Fixed constants, no user inputs** (listed in the plan's WP30), stated in the user guide as untested proposals.
- **No measurement, no new host, no new dependency.** A ledger study of any of these needs its own ADR and config id.

## Consequences
- A terminal that never repaints looks later than charts that redraw history: a medium swing is known only after price
  moves 3 × ATR away from it, so a Fibonacci grid appears after part of the retracement. The guide says so.
- The evidence for Fibonacci ratios and Elliott counts is weak; the overlays are drawn as geometry, not forecasts, and
  the tooltips say "one of many readings, display only, not a forecast".
- Tokenised stocks on ≤ 1d: the vote uses regular-session bars, the chart all bars shown, so arrows can differ from the
  vote there (documented; computing the chart on session bars is left for later).
- Acceptance CS-1 … CS-5 guard the opt-ins, the default SVG, the unchanged score and the no-repaint rule in chart replay.
