# v2.11.0 — in progress

Readability and an in-app Help Centre (plan `2026-12-27-v2.11-architecture-design.md`, design
`2026-12-27-v2.11-readability-help-centre-design.md`, owner decisions of 27 Dec 2026). Engine 2.4.0 unchanged
(`5c30b5c39f5ba3f2`).

- **WP45 — logo plates:** every asset logo (scanner rows, detail sheet, reversal alert) sits on a round gradient plate
  with a 1 px ring, the glyph at 72 % of the plate; the plate's tone is chosen per logo from the icon library's own
  colours and stays the same in both themes. New `test:logo-plate`; acceptance LOGO-1.
- **WP47 — Fear & Greed values and a smaller panel:** a **Show values** switch (off by default, remembered on this device)
  puts each day's index value (0–100, no "%") above its bar, thinned on narrow screens with today's always shown and
  mirrored with the bars in right-to-left languages. From 640 px up the panel is ≈ 38 % shorter (owner, 27 Dec 2026):
  gauge 160 × 104 px with only the value, band and date on the title line, bars 64 px. New `test:fng-labels`;
  acceptance FG-3 … FG-6.
- **WP46 — Scenarios open the chart full screen:** **Show on chart** turns the projection on and opens the detail sheet's
  chart full screen in the same click (Focus view where full screen is refused). A scenarios bar inside the full-screen
  chart keeps the 6 / 24 bars choice (shared with the panel), the odds, the not-a-forecast line and Hide from chart; it
  stays while a new horizon is computed. Esc keeps the projection in the sheet; Hide removes it and stays full screen.
  New `test:scenario-view`; acceptance SC-FS-1 … SC-FS-4; SC-3, SC-4, RV-2 and RV-3 now leave full screen after Show,
  assertions unchanged.
- **WP48 — Help Centre:** the full user manual and a new FAQ (35 questions) inside the app, offline, with a contents list
  and search; opened from the header's Help button, About → User manual & FAQ, the desktop menu Help → User manual and
  the F1 or ? key. Built at build time from docs/user-guide (never as HTML; no web links). The manual's 25 pictures, never
  in the repository before, are captured on sample data. New `test:help-md`, `test:help-search`; acceptance HELP-1 …
  HELP-4; the HD-1 header baseline includes the new button.
- **Help from a file (owner report, 30 Dec 2026):** an extracted build opened straight from its `index.html` showed "The manual could not be loaded": browsers refuse `fetch()` for `file://`. The Help Centre now falls back to the copy built into the app (lazy chunk) and its pictures load as images. Acceptance HELP-6.
- **WP49 — Market dominance beside Fear & Greed:** the Fear & Greed chip opens a strip with the Fear & Greed panel at half
  width and a Market dominance card beside it (stacked below 1024 px): the top five non-stablecoin assets by share of the
  total crypto market cap and the top three stablecoins' shares of all stablecoin supply, dated, "Powered by CoinGecko"
  and DefiLlama, context only. New host `api.coingecko.com` (keyless, GET `/api/v3/global`, at most once an hour while
  open; ADR-0003 amendment, R8 25 hosts). New `test:dominance`; acceptance DOM-1 … DOM-3d; FG-3/FG-5 check every label
  at 1000 px, FG-5b the thinned labels in Arabic at 1366 px (owner, 29 Dec 2026: desktop keeps half width). On phones
  the two cards are a horizontal swipe with two dots. After the final review: only a missing or stale part is fetched, a
  failed part again after about a minute; nothing older than 24 h is shown; the stablecoin total counts every dollar-pegged
  asset; a small pegged token never hides a big coin of the same ticker; "Updated" is CoinGecko's own time; stablecoins
  keep DefiLlama's spelling (USDe); "Stablecoins not available right now" when only that line fails; the chip's name
  covers both cards.
- **Review minors:** Help links `#id` only, FAQ parity by fresh conversion, links checked by the reader's rule, picture
  sizes; offline help survives one bad file; F1 inside Help swallowed, the desktop menu follows the F1 rule, Esc clears the
  search first, tabs per WAI-ARIA, FAQ questions open in place; Help button "Help — user manual & FAQ"; logo tones from
  the icon actually drawn; LOGO-1 covers the reversal alert; manual pictures re-captured (26). New `test:help-request`;
  acceptance HELP-1/2/4 extended, new HELP-3b.
- **WP53 — Office-style shell (v2.12 work, plan `2026-12-30-v2.12-architecture-design.md`):** a title bar with the app
  icon, brand, workspace and language; ribbon tabs **Home**, **Trade desk**, **Market** and **View** with named groups; a
  **File** page (Info, workspace identity, backup, cloud backup, Private API, help, settings, languages, About); a 24 px
  status bar with the build stamp and the credit. Single-line ribbon by default; ribbon options (always, tabs only, full
  screen; classic or single line) remembered; **Expand list** = full screen; Ctrl+F1. Phones: 48 px targets, a quick
  row (Refresh, Auto, alerts, Ledger, Paper) and a ribbon that rests folded until a tab is tapped. Every command, guard and stored value unchanged (ADR-0032). Acceptance
  OS-1 … OS-15, OS-6b, OS-6c; header-coupled checks rewritten (none removed); DS-1 and HD-1 baselines re-captured.
- **WP54 — new app logo:** three blue arcs on a navy node with three rising bars, on every platform (favicon, PWA,
  Windows, macOS, Linux, Android, iPhone) and in the title bar, About, Help Centre, splash, empty list, printable reports
  (report data unchanged), README and social image. New `test:brand-masters`; acceptance IC-1, IC-2.
- **Amendment A1 (owner, 2 Jan 2027) — flat icon, animated logo, no rsL monogram:** every icon has a flat `#EEF3FF`
  tile; the new logo replaces the rsL monogram beside the brand words (the 3D monogram and three.js are gone); in the app
  the logo draws itself in at start, its bars pulse while a scan runs and it replays on hover or click (still with
  reduced motion). Acceptance ICON-FLAT, LOGO-2, LOGO-3; ID-8.1a/b, ID-8.8a/d and ID-8.9 rewritten for the logo (none
  removed); OS-4 checks the phone title bar fits.

# v2.10.0 — 14 December 2026 · build 20261214

Multi-timeframe workspace, reports, a guided tour and the scoring explained (plan
`2026-12-13-v2.10-architecture-design.md`, owner decisions of 12–14 Dec 2026; PRs #34–#44). Engine 2.4.0 unchanged
(`5c30b5c39f5ba3f2`). English is the only language offered by default; Arabic is withdrawn until a native speaker
reviews it, and release check R25 now gates on the languages shown by default, so 2.10.0 needs no waiver (ADR-0030).

- **Multi-timeframe workspace:** one asset on four linked charts with synced zoom; recorder alerts on four timeframes.
- **Reports:** save a forward test or the paper journal; Verify shows if a report was changed.
- **Guided tour, How scoring works and Scoring maths:** from the live engine and data.
- **English by default:** other languages are drafts until a native speaker certifies them; Arabic is withdrawn.
- **Also:** the app never places an order; Windows and macOS installers are still unsigned.

Details:

- **Arabic withdrawn; release gate follows what users see (WP44):** owner decisions of 14 Dec 2026 — "Drop the Arabic
  language since no native speaker is available to verify for now" and "Keep other languages except English turned off
  while there is no native reviewer is available to certify each language". Arabic stays in the repository (approved
  strings, `@pendingReview` list, right-to-left support) and is hidden by default like every uncertified language;
  English is the only language offered by default, the other 17 are drafts behind **About → Show draft translations**.
  Release check **R25** is redefined: a release fails only if a language offered by default is not English and not
  CERTIFIED with a named reviewer and nothing pending, or a catalog claims CERTIFIED without a named reviewer; strings
  pending in a hidden catalog are counted, not blocking; the waiver cannot cover a false CERTIFIED claim or an uncertified
  default language. A tier-1 catalog (Arabic) can now be CERTIFIED once its pending list is empty, and the language gate reads
  the raw catalog metadata, as R25 does (before, the app saw `@pendingReview` as text). The rule is one shared function (`language-release.mjs`) used by
  the app's language gate and by R25. The owner-waiver mechanism stays. ADR-0030.

- **Exportable reports (WP39):** a forward test and the paper journal can be saved as a report — JSON (`rsl-report`
  v1: app version, engine id, exchange and timeframe, pairs, dates, rules, every trade, the pass rule and the verdict
  with each failed part) or a printable, self-contained A4 HTML page ("paper trading · not financial advice"; a FAIL
  shown exactly like a PASS). Anonymised by default: no display name, customer code or device data in the file or its
  name; names, notes, pre-trade reasons and setup tags only with **Include my notes**; amounts in % of starting equity.
  Each report carries a SHA-256 checksum of its content; **Verify a report** shows whether a file changed since it was
  made — an integrity check, not proof (anyone who edits the file can recompute it; share the checksum separately).
  **Import strategy** in the Strategy Lab reads the strategy embedded in a forward-test report, strictly checked (5 MB,
  schema and version, at most 4 timeframes, known conditions); it runs nothing and registers no trial until you run a
  backtest (ADR-0029). Condition parameters are now checked as own keys (a file cannot pass `__proto__`, `constructor`
  or similar as a parameter). Acceptance RPT-1 … RPT-5; 72 new keys in all 18 catalogs (Arabic drafts pending review).
- **WP41 prerequisites — fixes from the multi-timeframe audit (12 Dec 2026):** a young pair's chart read no longer shows "squeeze" or
  "range" before its trend can be judged (F1); the Strategy Lab and forward tests charge Upbit KRW pairs the KRW fee
  (F2); weekly candles that do not open Monday 00:00 UTC are skipped on Binance, Bybit, Bitget, OKX and Coins.ph, as
  Upbit and Gate.io already do (F3).
- **How scoring works (WP37):** a plain-language page under **About → Help → How scoring works** and in the
  **Scoring profile** panel, built from the live engine — never a typed copy (`lib/how-scoring.ts`): the closed-candle
  rule over the 1,000-candle window (the forming candle never votes), the 18 voting and 3 informational indicators, the
  four voting blocs (9 / 4 / 2 / 3) and their weights (equal; mean reversion × (1 − g) of the efficiency-ratio gate, probed
  from the engine), engine id `5c30b5c39f5ba3f2` and Confluence v2 `cv2-1.0.0` named as a separate score. A worked example
  on a real closed candle of the current scan (or a chosen pair): the 18 votes by bloc, g, each bloc's contribution and
  the final score, equal to the list's, through the scan's own `scoreSeries` on the candles it already holds (no request);
  the forming candle is greyed out and not counted; before any scan data it says so and offers the scan. The strategy
  replay is WP40's (one shared hook and view, `useTourReplay` / `ReplayResults`): "replay, not a forward test", real
  verdict, no trial, nothing saved. A 60–90 s WebM of the page with captions from its own text and no voice is recorded by
  `tools/video/how-scoring-works.mjs` (pinned Playwright, the acceptance run's exchange mock — moved to
  `tools/e2e/exchange-mock.cjs` — every other request refused) as an optional release-run step; it is a release asset,
  not in the app bundle or in git (docs/github-platform-releases.md). The score rule names the engine's volatility cap
  (ATR 14 in the bottom 10 % of its range caps STRONG at MODERATE, not for FX; values read from the engine) and the
  evidence floor of the voters in use; a pair with no score shows the engine's reason (too few candles, a split, too few
  valid voters, no weighted bloc) and agrees with a NO DATA row. R22 treats video files (.webm, .mp4, .mkv, .mov) as
  binary; .vtt captions stay scanned. Acceptance HSW-1 … HSW-7 (HSW-4 extends TOUR-3's seeded no-side-effect comparison;
  HSW-6 holds the mocked candles until it releases them: `holdKlines`); 51 new keys in all 18 catalogs (Arabic drafts
  pending review). It links to
  **Scoring maths** (WP38) and Scoring maths links back (HSW-1).
- **Guided first run (WP40):** after the first-run wizard (finished or skipped) the app offers an optional five-step
  tour, also under **About → Help → Take the tour**; Esc, Close or Skip ends it at any step and a declined or closed
  tour is not offered again in that browser. Each step uses the data loaded now, never a script: a multi-timeframe scan
  (new preset `mtfBullTrend`: Bullish trend on the scan timeframe plus the 200 EMA and SuperTrend on the next higher
  one, run through the scanner's own rule pass), the chart read of a pair from it, two proposed strategies (trend,
  mean reversion) backtested after costs, the forward-test rule replayed on past candles — labelled "replay, not a
  forward test", judged by the forward tests' own pass rule and showing its real verdict, pass or fail — and Paper &
  Alerts ("the bot stays off", ADR-0025). Nothing is saved, paper-traded or alerted, the tour's backtests register no
  Strategy Lab trial, and no new network host is used; closing the tour stops its backtest. On a Monthly scan (which rule
  sets do not support) the scan, Lab and replay steps say they are not available. Acceptance TOUR-1 … TOUR-7; 56 new keys
  in all 18 catalogs (Arabic drafts pending review).
- **Conditions on four timeframes and the swing-level condition (ADR-0028):** a rule set (scanner filters, Strategy
  Lab, in-app alerts) can now use up to four timeframes, so a whole ladder such as 15m · 1h · 4h · 1d is one rule. New
  condition **Reclaimed a swing low / Rejected at a swing high** (`swingLevel`) on the candle's own or a higher
  timeframe's confirmed swings, closed candles only. Existing 1–3 timeframe rules, fingerprints and saved strategies are
  unchanged. Recorder alerts on higher timeframes the recorder cannot build from its base candles: see WP42 below
  (they now load; in this step the recorder reported such a rule once and did not evaluate it).
- **Multi-timeframe workspace (WP41):** a fourth workspace beside Scanner, Strategy Lab and Paper & Alerts shows one
  asset on four linked charts — bias, signal, structure, entry — for ladder A (1D · 4H · 1H · 15m, default) or B
  (1W · 1D · 4H · 1H), with an alignment strip (✓ / ✗ / –), synced crosshair with "forming" shading, the structure
  timeframe's swing levels and nearest support / resistance on the structure and entry charts, both entry triggers
  (SuperTrend flip, swing-level reclaim/rejection) on the entry chart, and the round-trip cost
  next to the median candle range. "Open in Multi-timeframe" in the detail sheet; "Test in Strategy Lab" hands the
  ladder over while the scan runs on its entry timeframe. Display only: never a vote, never an order; no new network
  host, and nothing loads until the workspace is opened (rate-tight exchanges ask first).
- **Scoring maths (WP38 step 1):** **Scoring profile → Scoring maths** shows the 18 voting and 3 informational
  indicators with their parameters, formulas and vote rules, the four voting blocs (9/4/2/3; mean reversion weighted
  1 − g by the efficiency-ratio gate), bands, window and engine code, read from the live engine; Confluence v2
  (`cv2-1.0.0`) is named as a separate score; under a custom scoring profile it also names the active engine code.
  New `docs/scoring-maths.md` (every formula, each code citation a quoted fragment; its tables are generated and
  compared cell by cell) and golden test vectors `docs/scoring-vectors/vectors.json` with a state trace (every
  indicator's state on 1,021 bars) and an engine-source guard (scoring code changed without an `ENGINE_VERSION` bump
  fails `pnpm test`). The document states what the config id does not cover: per-indicator thresholds can change
  without changing it (pre-existing). No licence change. Engine 2.4.0 unchanged (`5c30b5c39f5ba3f2`). New acceptance
  checks SM-1, SM-2, SM-3.
- **Strategy Lab accounting (PR #34):** same-candle exits settle once and do not fund competing same-open entries in the
  portfolio simulation (a slot freed on a candle is reused only by entries that open after it).
- **Multi-timeframe completion (WP42):** the recorder now loads the higher timeframes a deployed rule needs and cannot
  build from its base candles (4h, 1w and any other once per new candle of that timeframe, through the same exchange
  path and hosts; 1d from the Fund trend feed's daily candles when it holds at least 250; closed candles only; at most
  10 pairs per rule, a pair beyond that named once in the log and not evaluated; after the first load only new candles
  are asked for, except Coinbase 4h/1w and Gate.io 1w, which are downloaded in full; a young pair is asked again after
  the next close of that timeframe; a failing or lagging series is retried with back-off and each problem is logged
  once), so 4-timeframe recorder alerts
  can fire once the rules reach the recorder — deploy the exported workspace-rules v2 file, or POST it to the local
  gateway, whose `POST /recorder/rules` now accepts v2 (a v2 upload replaces the stored v2 rules and says which it
  replaced and dropped; a full file is refused with the counts; a v1 upload never
  downgrades a v2 file; the app's Deploy active rule still sends v1 score rules). A stale higher series is answered
  "unavailable", never with an old value. **Sync zoom** (on by default): panning or zooming one of the four charts
  moves the others to the same time with the same zoom factor on their own candle count; a chart at its newest candle
  keeps following new candles; Reset view, another asset or another ladder resets all four. Fixes from the WP41 review: the chart on the scan's own timeframe loads its own candles when the
  scan row is stale (M5); on rate-tight exchanges nothing is requested before **Load**, even across a candle close
  (M6); **View on …** keeps the asset across exchanges (BTCPHP → BTCUSDT) or says it is not listed (M8); the Strategy
  Lab's cost line follows each asset's quote (M11). Acceptance MTF-12 … MTF-15; 5 new keys in all 18 catalogs (Arabic
  drafts pending review).
- **Housekeeping (WP43):** `pnpm test` runs the same suites as before, CPU-count at a time
  (`tools/run-suites.mjs`; the list is kept in `test:serial`, and `node tools/run-suites.mjs --jobs 1` runs it one step at a
  time): about 535 s → about 340 s on two cores,
  well inside release check R10's 600 s. Suites with a wall-clock budget (scenario-ledger C1's 100 ms block, the backup
  block times, the v2 per-row costs, the engine memo ratio, the recorder, archive and gateway timings) run afterwards,
  one at a time, with nothing else running, so none is loosened. `tools/run-suites.test.mjs` checks the list against an
  append-only baseline (`tools/run-suites-previous.json`: every earlier step with the same command, flags and directory;
  a removal needs a reason), that one failing suite fails the run, and that no parallel suite asserts an upper bound
  on elapsed time. R10 gives the runner a deadline 10 s below its limit: the runner then stops its own suites and
  names them (before, a timeout left them running and named the last suite that had finished). The Rust OAuth loopback
  step (`tools/rust-loopback.mjs`) now fails when the test binary crashes or cannot start (it passed before); without
  rustc it says SKIPPED. Acceptance RD-7 seeds the radar
  context only after the app's own switch-on entry is stored and takes the bar close from the ledger rows (ID and
  assertion unchanged; `--rd7-only --repeat 5`). README Download section brought up to date (all six 2.9.0 platforms
  published 5 Dec 2026; signing as of 2.9.0); user guide "New in 2.10.0"; recorder docs: once-only lines go to the
  heartbeat's 20-entry error list, and the ladder-B budget on Coinbase (up to about 160 requests a week for 10 pairs) and
  Gate.io (about 50: its 1w is a full download in 1,000-day windows, pinned in `gate.test.mjs`).

# v2.9.0 — 5 December 2026 · build 20261205

Workspaces: Scanner, Strategy Lab, Paper & Alerts (plan `2026-12-04-v2.9-architecture-design.md`, owner decisions of
4 and 5 Dec 2026). Engine 2.4.0 unchanged (`5c30b5c39f5ba3f2`). Translations ship as drafts under an owner waiver
(ADR-0027) and are hidden unless "Show draft translations" is on (ADR-0026).

- **Strategy Lab:** build a strategy from conditions without code, backtest it after costs, then forward-test it on new candles.
- **Filters and chart read:** filter the scan on up to three timeframes, and read each chart's regime in plain words.
- **Alerts:** in the app, or through the recorder by Telegram or a signed webhook; an alert never places an order.
- **Languages:** the app is in English until a native speaker has reviewed the others; About can show the drafts.
- **The Windows and macOS installers are still unsigned:** if Windows warns, choose More info, then Run anyway.

Details:

- **WP31 condition engine (library only, nothing on screen yet; ADR-0024):** rule sets in JSON over up to 3 timeframes,
  all/any groups and 16 fixed condition kinds (Master Signal, score, a vote, moving averages and their stack,
  SuperTrend, Darvas, Fibonacci zone, Elliott impulse, efficiency ratio, ADX, RSI, MACD, squeeze, relative volume,
  % change), each with "not" and "within N bars". Answers are true, false or unavailable with a reason; closed bars only,
  higher timeframes without look-ahead (tested on every bar), resampling from complete UTC buckets only, a 16-hex rule
  id, and five presets. Never a vote; no new host or dependency. Unit tests `conditions.test.mjs`.
- **WP32 scanner filters:** **Filters** in the list toolbar opens a filter bar: conditions on the scan timeframe and up
  to two higher ones, presets, match all/any, a Rules column with ✓ and a Bull/Bear/Squeeze/Range/Mixed tag per
  timeframe. Filters only choose the rows shown; never a vote. Higher timeframes are built from the rows' own candles
  when enough, else loaded only for undecided rows. Upbit (web/desktop, Origin-paced) and Coins.ph, or more than 120
  series, ask first with an estimate and offer **View on** Binance, OKX, Bybit or Gate.io (owner decision, 4 Dec 2026).
  Kept on the device and carried by saved scans. 85 new keys in all 18 catalogs (Arabic drafts pending review);
  acceptance FS-1 … FS-6; unit tests `rule-scan.test.mjs`. Workspace tabs move to WP34 (ruling, see the plan).
- **WP33 chart read:** a collapsed **Chart read** row under the chart with the regime badge (Bullish trend, Bearish trend,
  Squeeze, Sideways range, Mixed). Opened: rule-based lines for SuperTrend, trend strength (efficiency ratio, ADX),
  Darvas, Fibonacci, Elliott, the next two timeframes and the owner's own ledger for the same setup (after fees, 6
  candles, bootstrap 95 % range from 5 setups). **Scan for this setup** fills the scanner filters with the regime's
  preset; **Copy for Claude** copies the read as JSON. The read-only analyst server gains `explain_rules` (eighth tool,
  ADR-0009 amendment; server 2.4.0). Display only. 31 new keys in all 18 catalogs (Arabic drafts pending review);
  acceptance CR-1 … CR-4; unit tests `chart-read.test.mjs` and the server's `explain_rules` tests.
- **WP34 Strategy Lab:** workspaces **Scanner · Strategy Lab** in the list toolbar. Build a strategy (entry and exit rules,
  stop × ATR 14, target R, time limit, risk per trade, open-position limit, long or short), save it, and backtest it on
  the scan's assets in the report worker: next-candle-open entries, stop first when a candle touches both, costs and
  funding as the ledger, portfolio sizing. Results: trades, win rate, average after fees, max drawdown, Sharpe and the
  deflated Sharpe over every registered variant (trials register), 5-period consistency, buy and hold, equity curve.
  **Test in Strategy Lab** from the chart read. Engine-backed conditions are read on the scan's fixed window and only where
  needed (`matchAt` reads cheap conditions first). Paper arithmetic only. 62 new keys in all 18 catalogs (Arabic drafts
  pending review); acceptance SL-1 … SL-5; unit tests `strategy.test.mjs`.
- **WP35 forward test and paper link:** Strategy Lab step **3 Forward test**. **Start forward test** pre-registers the
  strategy: decision date 90 days ahead and pass rule (≥ 30 closed trades, mean net > 0 % after costs) fixed at the start
  (edited records are refused). A shadow log replays the strategy from a flat start on every scan of its exchange and
  timeframe (closed candles only, nothing extra fetched) and logs every entry automatically — no approval, no order.
  Progress, decision date, status (running, on track, passed, failed, stopped), Stop with confirmation. **Paper it**
  turns the strategy's entry signals into paper proposals labelled with its name, through the unchanged owner-approval
  flow and risk engine. **Alert me** stays locked until the test passes (an early override is recorded). 32 new keys in
  all 18 catalogs (Arabic drafts pending review); acceptance FT-1 … FT-4; unit tests `forward-test.test.mjs`.
- **WP36 alerts and the Paper & Alerts workspace (ADR-0025):** a third workspace with alert rules (channel, on/off,
  **Export for the recorder**), recent alerts, the paper account (equity, positions, locks), forward tests and the
  ledger. **Alert me** on saved scans with filters, on strategies (only after their forward test passed, or an early
  override that is recorded) and on a chart read's regime. One rule definition (`alert-rules.ts`) is evaluated by the
  app on each scan (in-app inbox) and by the recorder: closed candles, edge only (just became true; regime changed).
  **Recorder 2.6.0:** `workspace-rules.json` version 2 (rules rebuilt by the app's library, ids checked), Telegram or a
  **signed webhook** (HMAC-SHA256 with `ALERT_WEBHOOK_SECRET`; payload schema 1 with `"execution": "none"`; signal
  webhooks gain `schema` and `execution` too). The browser contacts no alert host. Live bots: reserved, not built.
  47 new keys in all 18 catalogs (Arabic drafts pending review); acceptance AL-1 … AL-5; unit tests
  `alert-rules.test.mjs` and the recorder's workspace-rules v2 and signed-webhook tests.
- **Languages (owner decision, 5 Dec 2026; ADR-0026):** only English — and any language certified by a named
  native-speaking reviewer with nothing pending — is offered. A device or stored preference for another language opens
  in English (the preference is kept). **About → Show draft translations (not reviewed by a native speaker)**, off by
  default and kept on the device, brings back the other 17, labelled draft or machine-checked. 3 new keys in all 18
  catalogs; acceptance LG-1 … LG-3 (the existing language checks run with the switch on); unit tests
  `language-gate.test.mjs`.

# v2.8.2 — 3 December 2026 · build 20261203

Chart studies (plan WP30, ADR-0022) and the exchange-scan fixes with Gate.io (WP26 venues, ADR-0021). Engine 2.4.0
unchanged (`5c30b5c39f5ba3f2`). Published for Windows first; the other platforms follow once the owner confirms the
Windows build (owner decision, 3 Dec 2026). Translations ship as drafts under an owner waiver (ADR-0023).
2.8.2 carries exactly the 2.8.1 changes: `v2.8.1-windows` was published before its installers were attached, and the
repository's immutable releases lock a release once published, so 2.8.1 has no installers (owner decision, 3 Dec 2026:
bump to 2.8.2). Releases are now created as drafts, filled, and only then published.

- **New chart studies:** tick SuperTrend arrows, Darvas boxes, Auto Fibonacci or the Elliott impulse in the chart's Indicators menu. They are display only and never change the score.
- **Exchanges:** Gate.io is a new source, Coins.ph scores the main peso pairs again, Upbit no longer stops on its second request and Bitget stays inside its limit.
- **The Windows and macOS installers are still unsigned:** if Windows warns about an unknown publisher, choose More info, then Run anyway.

Chart studies (plan WP30, ADR-0022), owner decisions of 1 and 3 Dec 2026. Engine unchanged (`5c30b5c39f5ba3f2`).

- **Four chart overlays, each a tick box in Indicators, off by default and display only:** **SuperTrend arrows**,
  **Darvas boxes**, **Auto Fibonacci** and **Elliott impulse, 3 swing sizes**. They never vote, log, alert or change the
  score. Each is drawn only from the bar on which it became known, so nothing already drawn changes when new bars close
  (chart replay included). SuperTrend arrows repeat vote 6's 10/3 calculation and are tested against it; the engine
  files are untouched. Fixed settings, no inputs: see the user guide. 19 new keys in all 18 catalogs (Arabic drafts
  pending review). Acceptance CS-1 … CS-5; unit tests `chart-studies.test.mjs`; no new host or dependency.
- **Recorder test fix:** the alert dedupe/cooldown test now uses the fixture's clock. With the wall clock it failed from
  3 Dec 2026, because state older than the retention window was pruned before the direction flip it checks.

Exchange-scan fixes and Gate.io (owner request of 28 Nov 2026; ADR-0021, ADR-0003 amendment "Gate.io"). Builds on the
WP26 venues. Engine unchanged.

- **Coins.ph scans score the main peso pairs again:** the thin-pair floor is US$25,000 a day (was US$250,000, which left
  only BTC/PHP).
- **Upbit no longer halts on its second request:** when Upbit answers with its Origin limit (one request per 10 s, web
  and desktop), the app paces every Upbit request to one per 12.5 s, loads one page per pair and auto-refreshes at most
  every 10 minutes; other answers keep the normal 8/s pacing.
- **Bitget stays inside its limit:** one shared 10/s gate covers every Bitget request (six series used to burst past
  ~20/s while paging history).
- **New source: Gate.io Spot** (USDT, USDC), through the read-only relay `/x/gate/...` like Upbit; four public read
  paths only; 6h, 12h, 1w, 1M, 2d and 4d built from shorter candles; 10 requests/s. Shapes, limits and terms are
  [not verified by probe] until the owner's live check. Acceptance EX-7 and EX-8; release checks R12, R16 and R20
  extended to Gate.io.

# v2.8.0 — 18 November 2026 · build 20261118

Steps 1 to 5 of the v2.8 plan (`docs/superpowers/specs/2026-11-15-v2.8-architecture-design.md`): safety fixes, licence
credits and smooth loading (Step 1); OKX, Coinbase and Upbit as scan sources (Step 2); Fund trend (Step 3); Market radar part 1 (Step 4a) and part 2 (Step 4b); Scenarios and Reflect view (Step 5); Fear & Greed widget (WP29); two-line header at ≥ 1280 px (owner decision, 16 Nov 2026). Engine 2.4.0 (`5c30b5c39f5ba3f2`);
ledger rows of engine 2.3.0 stay and are reported separately.

- **New in 2.8.0:** OKX, Coinbase and Upbit sources, Fund trend, Market radar, Scenarios and encrypted cloud backup.
- **Windows and macOS installers are unsigned in 2.8.0**; Android stays signed.
  Owner decision of 18 Nov 2026. The Windows installers are not code-signed and the Mac app is ad-hoc signed and not
  notarised by Apple. Windows SmartScreen may show "Windows protected your PC" with an unknown publisher: choose
  **More info → Run anyway**. macOS Gatekeeper blocks the first launch: on macOS 15 open **System Settings → Privacy &
  Security** and choose **Open Anyway** (on macOS 15, right-click → **Open** no longer skips this check). Check each
  file against its `.sha256` first (user guide §1).
- **Translations are drafts, not certified**; the new Arabic strings await native review.
  Owner decision of 17 Nov 2026. No language is CERTIFIED: the 16 tier-2 languages stay machine-checked drafts, and
  the new and changed v2.8 Arabic strings are machine drafts pending native-speaker review (About shows the count).
  Release check **R25** passes this release only on the recorded owner waiver (ADR-0020). A LanguageTool pass now runs
  in CI as an informational check.
- **Paper-trading fixes:** While a loss lock is active, more settings can no longer be loosened, and the October 2027 FOMC meeting no longer blocks paper trades.
  Audit corrections of 18 Nov 2026 (WP19/WP20/WP22/WP26).
  The no-loosening rule while a lock is active also refuses more positions, the event blackout off, 1m–15m proposals
  on and a lower minimum score; the 26–27 Oct 2027 FOMC meeting (strategy only, no decision) no longer blocks paper
  trades; Scenarios say when the odds equal the base rate (`scenario.allSameState`, all 18 catalogs, Arabic draft
  pending review); Data sources & thanks lists CoinGlass and Whale Alert (paid key, desktop gateway) and links the OKX
  API Agreement and Upbit Open API terms; About's update and data notes reworded; the SBOM takes the Core Kit version
  from its package; guide §16 names every host contacted; wording fixes in the guide, `paper-trading.md`,
  `measurement.md`, ADR-0003/0008/0010/0015/0018 and the plan. Classic unchanged (`5c30b5c39f5ba3f2`).
- **Confluence v2 challenger (WP23, ADR-0017):** A test challenger is recorded and compared in the ledger.
  It is never shown in the list; Classic unchanged (`5c30b5c39f5ba3f2`); acceptance CV-1…CV-3.
- **Catch-up in chunks (WP23):** The catch-up after a gap goes to the scan worker in chunks.
  At most 25 jobs per chunk, so one message stays short on a slow phone; the rows and their order are unchanged.
- **Encrypted cloud backup (WP28, ADR-0019):** An optional encrypted backup to your own cloud storage.
  About → Cloud backup (collapsed, off by default): an AES-256-GCM backup of your records (ledger rows with their
  outcome snapshots, universe snapshots and recorded gaps; pre-registrations and trials; the paper journal with its
  trade notes; settings) in your own cloud storage; restore merges and never removes a row to make room, and stops
  cleanly when the device's storage is full. B2 and R2 use the local gateway started by hand. Acceptance BK-1…BK-4.
- **Two-line header (owner decision 16 Nov 2026, spec §3 item 9):** The header's controls take two lines at 1280 px and wider.
  At 1280 px and wider the header's control ribbon takes exactly two lines (it took three at 1280–1366 px). Rate
  sources, Watchlists, Alert inbox, Saved scans, API, Contact, About and Language (flag only) are icon buttons with
  their unchanged accessible names and a tooltip on hover and on keyboard focus; the selects are narrower; the System
  / Light / Dark switch is one button cycling System → Light → Dark (`theme.cycle` in all 18 catalogs; Arabic draft
  pending review); all other labels keep their text. Below 1280 px the header is unchanged. New acceptance check
  **HD-1**; the DS-1 baseline is re-captured from this build; theme checks choose a theme through the visible control.
  Review fixes: the workspace chip is capped at 7rem at ≥ 1280 px (ellipsis; full name kept for screen readers), so
  the 24-character short names the wizard allows stay on two lines (HD-1 now also runs ru, and ru/de/fr with a
  24-character name); below 1280 px every header control keeps its box (±1 px) and gets no new `title` (HD-1 compares
  them at 1024 px); focus tooltips are no longer announced twice. The PWA zip is now `rsL-Confluence-<SemVer>-pwa.zip`
  (e.g. `rsL-Confluence-2.8.0-pwa.zip`, KIT-003) and the kit's brand helper types accept a missing version or build.
- **Version stamp (KIT-003, owner decision 16 Nov 2026):** The version stamp is SemVer plus the build date.
  The version and build metadata format is SemVer plus the build date everywhere: `2.8.0 (build 20261118)` in the
  header brand block, `Powered by rsL Confluence Terminal · 2.8.0 · build 20261118` in the footer and About, no
  leading "v" and no year (was `v2.7 2026 · build 20261111`). rsL Core Kit 1.2.0 (was shown as `v1.1 2026`):
  `buildStamp()` pads a short version to `MAJOR.MINOR.PATCH`, ignores `year` and `poweredBy()` follows the identity
  skill's footer form; the Coffee Kit shows `1.1.0` (its data is unchanged); backups record the same stamp in
  `appVersion`; the user guide, README, release check R19 and the SBOM component use it too. Guard:
  `tools/semver-stamp.test.mjs`, kit tests, `KIT-MANIFEST.sha256` regenerated (R4). Past entries keep their old
  format.
- **Scenarios, Heikin-Ashi and Reflect view (WP22 + WP24, Step 5):** Simulated paths from the coin's own past, plus two chart views.
  A collapsed **Scenarios (simulation)** section after the Pattern panel: 200 direction-neutral paths of 6-candle
  blocks from the coin's own past (volatility within ±15 points, widening to ±30 then all bars), 6- and 24-bar
  horizons, 2.5–97.5 and 16–84 % bands, odds for Continue / Pause / Reverse (Up / Range / Down on a flat trend) from
  the Fund trend state with n_eff ≥ 20 and an overall-odds fallback, Wilson ranges, base rates and a rule-based
  explanation in 18 languages; **Show on chart** draws the fan and hollow dashed simulated candles with Play.
  "Possible scenarios from past data — not a forecast." Opt-in **Heikin-Ashi** (display only) and **Reflect view**
  (mirrors the price axis; key **I**; "Reflected" badge) in the Indicators menu. Ledger fields `scb` and `scp` (13 CSV
  columns, strict import, official H = 6 run on the last 1,000 bars, logged and never scored) and a collapsed
  **Scenario check** (band coverage against 68 / 95 %, three-outcome Brier against the base rate). No new host, no new
  dependency; engine 2.4.0 unchanged. ADR-0016; acceptance SC-1…SC-7, RV-1…RV-3.
- **Paper safety (WP19):** A 10% drawdown lock and stricter paper limits.
  10% drawdown lock (Stop + close all at the next open of each chart; pending positions cancelled; typed RESET
  restarts the 10% from current equity, disabled while closes are pending); open losses count in the daily and weekly
  locks; no loosening while a lock is active; costs inside the risk budget (a clean stop-out ≈ −1 R); event blackout
  around FOMC/CPI/NFP (2 h before, 1 h after; ECB never blocks) with 2027 dates; crypto cap 3; depeg gate; time stop
  (off, preset 24 bars); intraday proposals off by default; total notional capped at 1×; risk > 1 % warning; measured
  slippage in fills; More statistics (profit factor, Wilson range, R histogram, MAE/MFE), Add a note, rejected
  proposals with their bracket outcome. New limits in a collapsed **More limits** section.
- **Signals and measurement (WP19):** Honest Pattern and FVG labels; the ledger records more.
  Pattern calls a direction only past a Wilson lower bound (20–40 analogues, "Too few analogues"); FVG minimum gap 0.5
  × ATR(14), "FVG adjustment (unvalidated)"; honest wording for paper, power, macro and reversal; ledger records the
  18 votes, Pattern and derivative context, shows days needed at the current Sharpe and imports CSV; confirmatory DSR
  counts active pre-registrations; ATR-bracket outcome in the replay CLI; noise regressions.
- **Data (WP19):** A liquidity floor, request pacing and safer gateway keys.
  Binance quote volume and trade count, a crypto liquidity floor (default $1M, scan setting; a pair holding a paper
  position still gets its bars for the simulator), used-weight pacing in the Node tools; the gateway refuses write or
  unknown-permission keys (Bitget: only known read-only authorities pass).
- **Licences (WP20):** Open-source licences and data credits are shown and checked.
  THIRD-PARTY-NOTICES.txt in every bundle, About → Open-source licences with the trademark line, full OFL font texts,
  Rust and mobile notices, WebView2 terms, rate-provider credits (ExchangeRate-API, ECB), SBOM licences and scope,
  release check **R24** licence policy, Binance Vision archive notice, root `LICENSE`.
- **Smooth loading (WP27):** Rows appear at once from on-device history.
  Rows appear at once from on-device history ("updating" / "not updated" badges, display only), watchlist or top 10
  first, then batches of 20, delta fetch of new bars only; acceptance PG-1, PG-2.
- **New exchanges (WP26, ADR-0018):** OKX, Coinbase and Upbit are scan sources, read-only and keyless.
  **OKX Spot**, **OKX Perpetual** (USDT-margined), **Coinbase (US)** (USD, USDT) and **Upbit (KR)** (KRW, USDT, BTC)
  are scan sources, with public prices only and no keys, orders, referral codes or embedded pages. Closed bars only:
  OKX's open bar (`confirm "0"`) and the forming row of Coinbase and Upbit are never scored. Pages are merged without
  duplicates, capped at 16 requests per series (OKX needs at most 5) and scored cold below 1,000 bars. Each venue is
  paced at 80 % of its documented limit (OKX candles 16/s and history 8/s; Coinbase 8/s; Upbit 8/s).
  - Timeframes a venue lacks are built from complete shorter candles: Coinbase weeks start Monday 00:00 UTC and its
    months are calendar months.
  - Upbit's KRW prices follow the display currency; its BTC-market prices stay in BTC. Volume is valued with Upbit's own
    KRW-USDT and USDT-BTC markets (R21). Without KRW-USDT, KRW volume is unknown, never "NaN".
  - Paper trading: Coinbase USD and USDT pairs can be proposed; Upbit KRW and BTC pairs are refused. Upbit fees per
    market: KRW 5 bps, BTC and USDT 25 bps (secondary source). A scan whose every series is unavailable shows "Blocked or
    unreachable".
  - Hosts: `www.okx.com` and `api.exchange.coinbase.com` are fetched directly (CSP). `api.upbit.com` is reached only
    through the read-only relay: the `/x/upbit/` rewrite on the web, path-scoped native access in the apps (ADR-0003
    amendment, R8/R16). A refused relay is "feed unavailable" for Upbit alone.
- **View on [exchange] and Data sources & thanks (WP26):** Links to each pair on its exchange and a list of data sources.
  The detail sheet ends with a plain link to the pair on the exchange's own site, opening in the browser. About gains
  a collapsed **Data sources & thanks** listing 13 providers with their API docs and terms, as names in text. Venue
  terms and link patterns are to be checked by the owner before release (ADR-0018). Acceptance **EX-1**…**EX-6** and
  **ID-2.6**.
- **Fund trend (WP21):** An opt-in second opinion from closed daily bars.
  A second opinion from closed daily bars, adapted from the published time-series-momentum research
  (Moskowitz–Ooi–Pedersen 2012; Hurst–Ooi–Pedersen 2017, *Journal of Portfolio Management*), not any fund's positions:
  −100…+100 from 30, 91 and 365-day returns scaled by EWMA volatility, plus **Fund size** (40 % volatility target, at
  most 200 %). Crypto only, at least 366 daily bars, else "not enough history" or n/a; daily bars are fetched once per
  coin per UTC day behind the scan, on builds that fetch directly (the hosted web version shows no Fund trend values).
  Off by default: **Fund trend ribbon** and **panel** (Confluence score, Fund trend, Fund size, Fund rank) at the end
  of the chart's Indicators menu; disagreement hatching and ◆ (score at least 55 against Fund trend of the opposite
  sign at 25 or more; list ◆ only with the ribbon on); **Disagreement pulse** (3 pulses, Off, Keep pulsing) and an
  optional **Fund rank** column in Scoring profile. The ledger records `ft` and the report adds **Fund trend sign**
  beside 20-bar momentum; CSV column `fund_trend`. It never votes: engine `5c30b5c39f5ba3f2` unchanged. Acceptance
  **FT-1**…**FT-5**.
- **Market radar, part 1 (WP25):** A Radar panel with market context that never votes.
  A collapsed **Radar** tab on the right edge (left in Arabic and Urdu), key **R**, opens a panel below the header
  (side panel from 1,024 px, bottom sheet below; remembered per device; no slide with reduced motion). Sections:
  **Positioning** (Binance USDⓈ-M BTC and ETH funding with 30-day percentile, open interest and 24 h change,
  long/short, taker ratio, basis), **Buyer pressure** (Binance spot BTC taker-buy share; Asia, Europe and US session
  shares), **Regional demand** (US, Korea and Philippines premiums against Binance BTCUSDT; the Korea figure leaves
  out the won's own premium on USDT), **Institutions** (CFTC CME Bitcoin and Ether, asset managers vs leveraged funds;
  ETF flows from an imported `date,issuer,flow_usd` CSV) and **Alerts** (exchange price break-away with standing
  premiums, volume spike z ≥ 3, depeg tiers, stablecoin supply jump; thresholds are adjustable starting values).
  Context, never a vote: no score, signal or paper rule changes and no alert blocks or places a trade. Radar hosts are
  contacted only while the panel is open or **Record radar context** (Scoring profile, default off) is on: new hosts
  `fapi.binance.com`, `publicreporting.cftc.gov` and `stablecoins.llama.fi` (ADR-0003 amendment, R8). The ledger gains
  `rad` and eight `radar_*` CSV columns after `fund_trend` (newest reading at or before the bar's close, at most 2 h
  old; null when off); the recorder gains `--radar on|off`. Live ETF flows and Whale Alert transfers (desktop-gateway
  keys), liquidations and the cascade alert are part 2. Acceptance **RD-1**…**RD-7**.
- **Market radar, part 2 (WP25, Step 4b):** Liquidations, provider keys, ETF flows and large transfers join the Radar.
  - **Liquidations and the cascade alert:** the Radar's Positioning section lists the last hour of Bybit and Binance BTC/ETH
    perpetual liquidations (long and short, read live from two websockets that open only while the panel is open or
    recording is on; Binance is labelled *sampled*), a cascade status per venue ("collecting the baseline" until 720 complete
    hours are logged on the device; a missing hour is left out, never zero) and a **Liquidation cascade** alert and
    threshold (starting value 3 × the median hour). New web hosts `wss://fstream.binance.com` and `wss://stream.bybit.com`
    (ADR-0003 amendment, R8). Acceptance **RD-8**.
  - **Recorder streams:** with `--radar on` in continuous mode the recorder keeps the same two websockets open and builds the
    baseline in `radar/liq.json` (`--once` opens none); the cascade codes join the `rad` alert codes. A damaged
    `radar/liq.json` reads as empty, and an already aborted run opens no socket.
  - **Provider keys (optional, paid):** **Private API → Data providers** takes a CoinGlass and a Whale Alert key. Keys live
    only in the gateway's memory (cleared at exit and on a crash), never in the web app's storage, a backup, a log, an error
    or a response; the dialog shows the masked key only. Exchange keys with write permission are still refused. Gateway
    hosts `open-api-v4.coinglass.com` (https) and `leviathan.whale-alert.io` (wss).
  - **Live ETF flows:** BTC and ETH spot ETF net flow per day (last 10 days, each day expandable to its fund tickers),
    read at most every 6 hours through the gateway.
  - **Large transfers:** the newest 10 transfers of the last 24 hours at or above the new **Large transfer (US$ minimum)**
    threshold (starting value US$10 million), and a `WHALE_TRANSFER` alert for the largest of the last hour. A gateway
    that no longer accepts the token shows a reconnect line and the rest of the radar keeps updating; without a key the
    rows still say "Available with a key on the desktop gateway". Acceptance **RD-9**.
  - **Final review fixes (WP25 4b):** a silent Binance liquidation socket (no frame for 5 minutes) is recycled and its gap
    starts at the last frame, so dead-link hours never enter the baseline; the reconnect line points to the header **API**
    button; a Whale Alert key the provider refuses shows a fixed line and is retried once per 15 minutes (or when added again)
    instead of "Connecting"; direction-control characters are stripped from transfer names on both sides; the recorder no
    longer writes false `liq:*` heartbeat errors with `--once` or before a venue connects.
- **Design unchanged (spec §3):** Acceptance checks hold the layout at rest to the 2.7 design.
  Acceptance **DS-1** (main screen) and **DS-2** (detail sheet top and chart layers, paper dialog, ledger dialog)
  compare the layout at rest with text masked against baselines captured from the v2.7.0-web build.
- **Languages:** The new v2.8 strings are drafts awaiting review.
  The new and changed v2.8 strings are Arabic drafts awaiting native-speaker review (About shows the count; release
  check **R25** blocks a release until they are reviewed; for 2.8.0 the owner waived it, ADR-0020). The Step 4b radar
  strings are machine-checked drafts in the other 16 languages; earlier v2.8 radar strings still show in English
  there.
- **Coffee tip card (owner addition, no WP):** An optional tip card in About.
  About → *☕ Treat the developer to a coffee*, collapsed above Open-source licences — the rsL Coffee Kit v1.1 2026
  (build 20261115) card images for GCash, PayPal and Bitcoin, copied unchanged into `src/rsl/coffee-kit.json` and
  shown verbatim; optional and never a fee (nothing gated, never opens by itself); only Bitcoin has **Copy address**.
  Unit tests pin the six image hashes and scan for contact details; acceptance **CK-1**.
- **Fear & Greed (WP29):** An opt-in Fear & Greed panel.
  A collapsed **Fear & Greed** chip at the end of the counts line opens a panel with the Crypto Fear & Greed Index
  from Alternative.me: a 0 to 100 gauge (band colours; darkened on the light theme for contrast), the last 31 days as
  bars (mirrored in Arabic and Urdu; the gauge is not) and the source named right under the gauge, linked to its page.
  Context only: it never reaches a score, a signal, an alert or a paper rule. Closed by default and remembered per
  device. `api.alternative.me` is contacted only while the panel is open: the cached value shows at once, a request
  follows when there is none or it is over an hour old, the panel re-checks every 15 minutes while open and closing
  cancels a request in flight. New host in the CSP, the egress manifest and an ADR-0003 amendment (R8); no new
  dependency. Acceptance **FG-1**, **FG-2**; DS-1 hides the chip (spec §3 item 8). The strings are Arabic drafts
  awaiting review and English in the other 16 languages.
- **Docs:** User guide chapters and ADRs for every change.
  Guide chapters for WP19, WP20, WP21, WP25 (part 1), WP26, WP27, WP28 and WP29; ADR-0018 (new venues); ADR-0020
  (R25 owner waiver for 2.8.0); install notes for the unsigned 2.8.0 installers (§1).
- **Release workflow:** A manual run builds the installers without publishing unless `publish` is ticked.
  The new `publish` input is off by default and publishes only from main; tag pushes and `[release]` commits on main
  publish as before.
- **Before going back to v2.7, export the paper journal** (Paper → Export CSV) and note your open positions.
  v2.7 cannot read the v2.8 paper account format and starts a fresh 10,000 USDT account over it on its first scan.

# v2.7.0 — 11 November 2026 · build 20261111

Stablecoin quotes on every exchange, any display currency at official reference rates, and a chart that zooms, pans and
goes full screen. Engine unchanged (2.3.0, `2c1a18ad8a61e9ab`); USDT scans are identical to v2.6.

- **Android: uninstall v2.6 first (new signing key, WP18).** Export a backup (About) and the ledger, uninstall v2.6, install v2.7.0, restore. The paper account is not in backups. Later updates install normally.
- **Stablecoin quote pairing (WP12, ADR-0015):** a **Quote** menu per source — USDT (default), USDC, FDUSD, USD1, USDE,
  RLUSD, XUSD, U, EURI as the exchange lists them, or **Best USD stablecoin** (deepest dollar-stablecoin pair per coin,
  25 % hysteresis). Bybit and Bitget USDC-margined perpetuals (`BTCPERP`). Volumes valued at the stablecoin's own price on
  the same venue; one real pair's candles per coin, never blended. Depeg banner at 0.5 / 1 / 2 % (information only).
  One `splitPair` replaces the USDT-suffix regexes (BTCFDUSD was read as "BTCFD"); non-USDT pairs are classed as their
  USDT twin.
- **Display currency (WP13, ADR-0015):** Auto (device region), USD or about 160 currencies. Frankfurter v2 central-bank
  rates → fawazahmed0 fallback → built-in Gulf pegs offline; the rate line names the rate kind (peg/band/official/reference),
  source and date, and shows USDT's real USD price (prices use 1 USDT = 1 USD). Display only — release check **R21**.
  Three new `connect-src` hosts (ADR-0003 amendment v2.7).
- **Rate sources (owner request):** **⇄ Rate sources** lets you choose *Automatic*, Frankfurter or one of four
  alternatives (European Central Bank, ExchangeRate-API open access, fawazahmed0, FloatRates); **Update now** and
  automatic updates every 6 hours; every source shown with publisher, method, coverage, cadence, terms, website and the
  exact data address to verify it (Frankfurter: the central banks behind each rate). A **custom source** (not listed) can
  be imported from its rates file, marked *not tested*, with a pre-filled written request to the developer to add it.
  Three more `connect-src` hosts (ADR-0003 amendment v2.7).
- **Chart (WP14):** zoom (buttons, + / −, Ctrl/⌘+wheel, trackpad and two-finger pinch) anchored at the cursor, pan (drag,
  Shift+wheel, Shift+arrows), reset (0, double-click/tap), full screen (Fullscreen API, or a Focus view on iPhone and in the
  apps; desktop window full screen through `core:window:allow-set-fullscreen`; Esc / Android Back leaves full screen
  without closing the sheet). Candles thinned to one per 1.5 px and static layers memoised (10,000-bar views stay fast).
- **Fixes from the v2.6 review (WP15, `docs/reviews/2026-11-11-v2.6-code-review.md`):** chart crash when the depth shrank
  under an inspected candle; Bollinger bands missing on the first 19 visible bars; "Load 5K older" could store one source's
  bars under another source's key; paper trading booked Coins.ph peso amounts as USDT (now refused) and allowed BTCUSDT and
  BTCPHP as separate positions; beta / excess-over-BTC empty on Coins.ph; R8 hard-coded its allowlist (now one host table
  shared by both CSPs, R8 and ADR-0003); R6 wildcard detection; empty translations passed the catalog check; monitor
  assets typed as `BTC-USDT` were dropped on restart; key levels showed `5.000e-1`; duplicate axis labels on tight ranges.
- **User guide (WP16):** v2.7, full 22-chapter guide in the repository; new sections for quotes, display currency and chart
  zoom / full screen. 21 new labels in all 18 catalogs.
- **Second review (12 findings, all fixed):** Focus-view full screen inside the sheet on iPhone/apps/desktop, rates for
  Coins.ph/EUR scans with a USD display, rate-line wording, chart view on "All saved" and on older-history loads,
  scroll-vs-tap, `DOTUSD` input, Auto currency from the time zone, depeg readings in USDT scans, axis labels, desktop
  full-screen restore, paper base asset per venue, transitive R21.
- **Release workflow (WP17):** the Android keystore secret is accepted with Windows line endings or `certutil`
  headers; publishing the web or Linux release no longer starts another release run.
- **Android signing key rotated (WP18), 12 Nov 2026:** new release key made on the owner's PC with
  `tools/new-android-key.ps1` (RSA 4096, PKCS12, alias `rsl-conf`), stored only as GitHub secrets and offline; reason:
  the v2.6 key's secret was not usable and the original file was not found. A `[release-android]` commit on `main`
  builds only Android and the update channel after the full gate (like `[release-apple]`).
- **Checks:** unit suites + quotes 62, FX 47, chart view 8; release checks R1–R21; browser acceptance adds SQ-8, FX-7,
  FX-14, FX-15, CH-1, CH-4, CH-5, CH-5b, CH-6.

# v2.6.0 — 7 November 2026 · build 20261107

Adds the Philippine peso market from Coins.ph (public data only, no account), protected builds,
five new release gates and plain source-health safeguards. Engine unchanged (2.3.0, `2c1a18ad8a61e9ab`).

- **Coins.ph (PH) source (WP7, ADR-0013):** peso-quoted pairs with ₱ prices and USD volume, a local-market note,
  thin pairs (under about $250k a day) counted and not scanned, USDT/PHP and USDC/PHP under Currencies, and the PH
  premium against the global price (information only, never scored). Coins.ph sends no CORS header, so the web app
  reaches it through a same-origin rewrite of the read paths (`/x/coinsph/…`, Netlify and the local launcher) and
  the Android, iPhone and desktop apps through a path-scoped native GET. `connect-src` is unchanged. Request pacing
  stays under Coins.ph's 120-per-minute limit; a 429/418 pauses this source only. Cooldowns are now per venue for
  every source. PDAX, GCash, Maya, GoTyme and UnionBank have no public price feed and are not included.
- **Market data is never cached offline:** the service worker now passes `/x/` straight to the network, so peso
  prices are never served from the offline copy (acceptance PH-13). The currency label and premium change together
  with the rows, so earlier rows never show ₱.
- **Protected builds (WP8, ADR-0014):** the app's own chunks are obfuscated (renamed identifiers) on every platform,
  with no source maps and no raw worker sources. Framework chunks stay byte-identical. The minified build and a
  manifest linking both by SHA-256 are kept as CI artefacts for audits. Engine results identical (120/120 replay),
  scan time −0.1 %, total JS +3.5 %.
- **Release gates (WP9):** R16 public-host table, R17 protected build (incl. the +15 % size cap), R18 protected
  equivalence (acceptance + engine replay on the exact protected tree), R19 plan and user-guide parity, R20 keyless
  public sources.
- **Source health (WP10):** the footer shows OK, Slow, Rate-limited, Blocked or unreachable, Network blocked or
  Stale for the current source. About shows the source commit and a data notice; the update notice shows the
  download fingerprint.
- **User guide (WP11):** rewritten for v2.6 (English). The Arabic guide awaits its reviewer.
- **New release channels (WP11):** Linux desktop (`.deb`, `.rpm`, `.AppImage`) and a web release (the PWA zip with the
  local launcher, plus the SBOM). Every platform is built from the same commit in one run.
- **Release pipeline:** the website publish step fails when the Netlify token is missing instead of passing without
  deploying; the Android/iPhone icon checks run in their own Python environment.
- **Checks:** acceptance 128/128 on the protected build (PH-9…13, US-1, US-1b added).

# v2.5.1 — 7 November 2026 · build 20261107

Adds the update channel (ADR-0012): GitHub Actions publishes each release to Netlify, and the app
tells you when a newer version exists. Engine unchanged (2.3.0, `2c1a18ad8a61e9ab`).

- **Update notice:** at launch and every 6 hours the app reads one public file, `/updates/latest.json`, and shows a notice when a newer version is published. The notice offers Reload on the web, Download update on Android, and install instructions on iPhone and desktop. Nothing is sent.
- **About → Updates:** check automatically (on by default), Check now, and the last result.
- **Release publishing:** release runs deploy the PWA, `latest.json` and the signed APK to Netlify in one atomic deploy. This needs the `NETLIFY_AUTH_TOKEN` repository secret.
- **Web app:** a new version now waits for Reload instead of switching code mid-session. The service worker is re-versioned with every build (release check R15).
- **Checks:** acceptance U-1 to U-4 added (121/121 passing), and release checks 15/15.

# v2.5.0 — 7 November 2026 · build 20261107

Restores the phone layout lost in v2.4, replaces the light-theme overrides with a real theme
system, makes every language readable in the menu, puts the rsL icon on Android and iPhone,
and adds an honest translation status path. Engine unchanged (2.3.0, `2c1a18ad8a61e9ab`).

- **Phone list restored (WP1):** Expand list, fixed full-viewport shell (nothing below the
  footer), compact footer and 16 px touch inputs — removed by the v2.4 upload (commit 90fa621;
  see docs/reviews/2026-11-07-v2.4-session-diagnosis.md). Phones (< 640 px) get a compact header
  (215 px, was 442 px) with secondary controls behind **More controls**. Acceptance M-20, M-21, M-22.
- **Theme (WP5, ADR-0011):** System / Light / Dark. One palette per `data-theme`; the light theme
  has a light app bar, no dark-on-dark controls and no half-switched frames; System follows the OS
  live; `theme-color`, Android/iOS status bar and the desktop window follow. Acceptance T-1…T-5.
- **Language menu (WP3):** vendored glyph-subset Noto fonts (11.6 KB, OFL) so every native
  language name renders on any device; AA contrast; bottom sheet on phones. ID-8.12a/b.
- **App icon (WP2):** the rsL icon on Android (adaptive, tile-coloured) and iPhone (opaque
  1024 px), copied by `tools/apply-native-config.mjs`; release check **R13** verifies the built
  APK/IPA (v2.4 shipped Capacitor's default icon — REA evidence `ev_a8a8651a…`).
- **Translations (WP4):** statuses APPROVED / CERTIFIED / MACHINE-CHECKED / DRAFT. The 16 tier-2
  languages are **machine-checked** (all automated checks + acceptance L-1 across 18 languages at
  390/1366 px); **certified** needs a named native speaker's approval in a GitHub PR (template +
  CI job `i18n-certification`). Safety statements are hash-locked. Fixed clipped Top N / asset-class labels.
- **Guards:** release check **R14** (acceptance checks cannot disappear without an ADR);
  `AGENTS.md` / `CLAUDE.md` working rules (start from `main`, never upload a snapshot over it).
- Acceptance 117/117 locally; release checks 14/14.

# v2.4.0 — 5 November 2026

Added chart indicator settings, scanner presets and watchlists, recorder
alert rules and inbox, optional gateway sync, visual replay paper fills,
trade annotations, Bybit derivatives and order-flow tools, and scoring
profiles. Windows launcher opens the browser after the server starts.
Upgrade and offline ledger checks are recorded in docs/upgrade-v2.4-audit.md.

# Changelog — rsL Confluence Terminal

## v2.3 2026 · build 20261101 — mobile list layout (lost in v2.4, restored in v2.5)
- **Expand list:** a toolbar above the asset table hides the header controls and informational notes so the list fills the screen (on a 390 px phone the list grows from about 228 px to 716 px). In expanded mode the bar shows the asset count, timeframe, source, last update and a refresh button. **Show controls** restores the header. The choice is remembered per device. Alerts (stale feed, rate limit, errors) stay visible.
- **Footer pinned, nothing after it:** the screener is now a fixed full-viewport shell, and document scrolling is locked while it is open, so no blank space can appear below the footer on mobile browsers (including older browsers without `dvh`).
- **Compact footer on phones:** the status, legend, Powered-by stamp and credit flow into short lines. The footer is about 65 px tall at 390 px, down from about 103 px, and the credit stays last.
- **No input zoom on iOS:** text fields use 16 px on touch devices, so focusing Filter or Watch no longer zooms and shifts the page.
- **Phone builds:** new `.github/workflows/mobile.yml` builds a **signed Android APK** and an **unsigned iPhone IPA** (for Sideloadly) as two separate jobs and downloads. The native projects are stamped with version 2.3 (20261101). See `docs/runbooks/phone-builds.md`.
- 3 new catalog keys × 18 languages (`list.expand`, `list.collapse`, `list.expandHint`; Tier 2 DRAFT). Acceptance **74/74**: new check M-20, and the ID-8.11 keyboard walkthrough now waits for the last dialog to close. Engine unchanged (2.3.0, id `2c1a18ad8a61e9ab`).

## v2.3 2026 · build 20261031 — research hygiene, paper trading, recorder, Claude (read-only)
Closes the v2.2 gap report (phases A–G; execution limited to **paper only**). Engine **2.3.0**, id `2c1a18ad8a61e9ab` — v2.2 ledger rows are kept but never pooled with v2.3 rows.

### Added — measurement (phases A–B)
- **Per-series catch-up cursors**: a pair that joins the top-N later is caught up from its own last bar.
- **Universe log**: each bar stores the full unfiltered venue ranking (top 300, all classes); rows carry `universe_rank_full` and `rank_source` (live / now / none). Catch-up rows get today's rank, labelled as such.
- **Primary statistics on full 1,000-bar windows**, with a ≥ 300-bar toggle.
- **Outcome snapshots** stored with each bar (a delisted pair keeps its results; costs re-applied).
- **Wilson and bootstrap 95 % intervals**, **BTC-excess**, **20-bar momentum** and **label-shuffle** benchmarks in the dialog and replay.
- **Trials register** feeding the deflated Sharpe (app: per variant viewed; replay: `trials.jsonl`). Survives a ledger clear.
- **Pre-registration** with a fixed decision date ≥ 90 days ahead; part of the gate; audited.
- **PBO (CSCV)** in the replay report over horizon × strength variants.
- **Measured slippage**: daily order-book sample of the top 10 pairs; per-class cost extras otherwise.
- **Storage durability** status / request and a **weekly export** reminder.
- `tools/fetch-binance-archive.mjs`: data.binance.vision downloader with **SHA-256 CHECKSUM verification**, built-in ZIP reader and a `--list` that marks **delisted** symbols.

### Added — asset classes and context (phases D–E)
- **Regular-session bars** for tokenised stocks; **split guard**; FX and CME holiday rules (simplified, NOT VERIFIED); **turnover floor** ($250k/24 h) for non-crypto; **basis / band-pinned** flag on perps; manual **earnings list** (ships empty).
- **Bitget perpetuals** source (`bitget-perp`; v2 mix endpoints, field names NOT VERIFIED live).
- **Logged context fields** (never scored): relative-strength percentile, beta to BTC, higher-timeframe trend, taker delta (Binance), macro-event distance — in rows, CSV and the detail panel.

### Added — automation (phases C, F, G)
- **Headless recorder** (`apps/confluence/recorder`): records the ledger, funding and open interest without the app open; optional Telegram / webhook alerts with the token redacted from logs. See docs/recorder.md, ADR-0008; egress manifest + `tools/check-egress.mjs`.
- **Read-only Claude connection** (`apps/confluence/mcp`, MCP stdio): seven analysis tools over the exported ledger; no network, no order path; every answer ends "Analysis only — not financial advice.". See docs/claude-mcp.md, ADR-0009.
- **Paper trading**: risk engine, proposals with single-use nonces, approval, simulated fills at the next bar open, costs and funding, journal, daily/weekly loss locks, kill switch and dead-man switch. **No orders are ever sent** (boundary unit-tested). See docs/paper-trading.md, ADR-0010.

### Changed
- Engine fingerprint now includes the stock session filter and the split guard.
- Ledger CSV gains 12 context columns (incl. `universe_rank_full`, `engine_bars`).
- Row assembly shared by app and recorder (`lib/scan-record.ts`); ledger import (recorder JSONL / JSON export, validated, live rows only).
- Tests: measurement v2.3 suite (87), paper (138), archive downloader (13), recorder (31), MCP (26); release checks R11 (egress) and R12 (no order path); acceptance adds M-14…M-19 and P-1…P-3.

### Fixed after independent code review (docs/reviews/Confluence-Terminal-v2.3-Code-Review.md)
- **Cost-neutral edge** (critical): base rates, benchmarks and the 2× check now pay the same costs as the signals they are compared with.
- Label test permutes labels **within each bar** (the independent draw rejected a true null ~35 % of the time).
- Pre-registration is scoped to its view and the gate reads only rows recorded after it; trials counted across engine versions and per horizon.
- Catch-up: no back-fill for new pairs (selection look-ahead), cursors advance only after successful writes, holes beyond 48 bars logged as gaps.
- Stock rows record the bars the engine saw; outcomes across a stock split are not measured.
- Universe stored once per source × bar outside the row documents; snapshots in their own keys; both count toward the row cap.
- Report built in a Web Worker; replay/app/recorder rows identical (venue types, volume rule); one trial schema for app, replay and MCP.
- Archive tool runs from paths with spaces/Windows, caps downloads and inflation, restricts hosts; Bitget UTC candles and pacing; MCP and paper use per-class costs; accessible radio groups and symbol text.

## v2.2 2026 · build 20261031 — measurement layer, asset classes, fixes
### Added
- **Signal ledger (forward test)**: every scored closed bar is recorded with the engine id; toolbar → Ledger shows hit rate vs base rate, net expectancy after fees/slippage/funding, edge over base, profit factor, rank IC, PSR, score calibration and an indicative go/no-go check. CSV/JSON export (audited). Exported separately (not in backups). See docs/measurement.md.
- **Engine id**: hash of version, parameters and behaviour on a fixed series; pinned in tests; identical in browser and Node.
- **Replay backtest** (`pnpm --filter @rsl/confluence-web replay`): same scoring path and window as live; exchange history or data.binance.vision CSVs; in-sample vs out-of-sample; momentum baseline; deflated Sharpe for N trials.
- **Asset classes**: Crypto · RWA · Stocks (tokenised) · Currencies (FX) · Commodities · All — from the existing three exchanges (Bybit instrument types; bStocks, xStocks, Ondo tokens, fiat stablecoins, tokenised gold). Class badges, "underlying closed" badge, market-hours note, FX volatility profile. See docs/asset-classes.md.
- Detail view: bloc scores with regime (efficiency ratio and contrarian weight), fair-value-gap panel (modifier, reason, zones) and the missing **Structure** tab (FVG).
- Scoring runs in a **Web Worker** (main-thread fallback).
- Measurement test suite (102 checks); acceptance suite now 64 checks.

### Fixed
- **Warm-up bias**: the engine always scores a fixed 1,000-bar window; first scans request 1,000 bars.
- **Exchange rate limits**: HTTP 429/418 and Bybit/Bitget error envelopes now halt the scan, keep partial results, pause new scans (Retry-After when readable, else 60 s / 10 min) and show a banner. Error envelopes are no longer read as empty candles.
- **Volume flag** was hard-coded "available"; volume is now detected per series.
- **Reversal detector**: flat-series RSI read 100 (fired false RSI exits) and Supertrend started bullish; both now match the main engine.
- **Crypto universe leaks**: Bybit stock/commodity perps (TSLAUSDT, COINUSDT, XAUUSDT…) were ranked as crypto; JUPUSDT and SYRUPUSDT were dropped as "leveraged tokens".
- `npm run gateway` (documented) did not exist — added at the root and in the gateway package.
- CI gate now runs on every push and pull request (installers only on tags).
- New installs default to the 4 h timeframe (saved choices kept).

### Fixed after independent code review (docs/reviews/Confluence-Terminal-v2.2-Code-Review.md)
- **Statistics no longer treat overlapping outcomes as independent** (critical): non-overlapping outcomes per series, block-aggregated PSR, spaced IC cross-sections; noise now passes the gate ~3 % instead of ~50 %.
- Failed-feed symbols are not scored from cache or recorded as live; report no longer crashes above ~125k rows; per-bar ledger documents instead of rewriting a growing day bucket; exact gap check for long horizons; funding included in base rates.
- Catch-up from a persisted cursor with full windows, worker-only; worker per-job error isolation and 120 s timeout; ledger view no longer re-measures on every refresh and shows errors.
- Ledger in its own browser database (no main IndexedDB upgrade); storage-full recovery; `clear()` serialised with writes; Bybit 403 bans treated as rate limits; exchange symbols validated and URL-encoded.
- Replay: gap-aware windows, CSV files filtered by interval, in-/out-of-sample embargo. Engine id now covers the scoring pipeline (window, FX profile, volume detection).
- CI: Android signing step works (and warns when unsigned); release-check R8 reads the real web CSP source; acceptance checks for the worker and failed feeds can now fail.
- NYSE holidays/early closes 2026–2028 and a macro-event banner (FOMC, CPI, jobs report, ECB).

### Changed
- Version 2.2.0; engine 2.2.0 (`6dbcfdc424942e02`). Service-worker cache renamed so installed PWAs update.

## v2.1 2026 · build 20261031 — rsL cross-platform port
**Platforms:** Windows and macOS (Tauri 2.12.5), iPhone/iPad and Android (Capacitor 8.6.0), browser PWA — one web core.

### Added
- rsL identity: brand block (monogram → rsL Confluence Terminal → by rsLozano → build), splash with signature art and greeting, first-run wizard (language, workspace, name), workspace chip, About with 3D monogram (static fallback), Powered-by stamp, "Created by rsLozano" at page end.
- 18 languages in rsL order with RTL for Arabic and Urdu, Latin digits, searchable language menu with SVG flags; English and Arabic approved, 16 drafts marked in About.
- Records (preferences, identity, audit, meta) in the rsL Core Kit StoragePort: native SQLite on desktop/mobile, IndexedDB/localStorage in the PWA with a visible non-durable notice.
- Hash-chained audit trail, guarded clock, `.rslbak` backup export/restore with checksum and tamper refusal, backup reminder.
- Native menus (desktop), Android back handling, single instance and window state (desktop).
- Release tooling: `release-check.mjs` (10 gates), CycloneDX SBOM, PWA packager, Playwright + axe acceptance suite (50 checks), CI matrix.

### Changed
- Electron and the 2.0x Android wrapper are replaced. The localhost gateway accepts Tauri origins (still refuses `null`/foreign origins).
- Preferences migrate automatically from `ct-preferences-v1` (left untouched for rollback).
- Light theme: signal colours, separators and notice text now meet WCAG AA contrast; the app bar stays navy in both themes.
- Asset rows: a real button opens details, so screen readers read every cell (rows were `role="button"`).
- Pinch-zoom is allowed (was disabled). Header controls wrap on narrow screens; 48 px touch targets on touch devices.
- Language menu returns focus to its button on Esc or after choosing.
- Arabic `ctl.alerts` one/two forms include the numeral.

### Engine
Unchanged from 2.02 (bloc-weighted voting, closed bars only, neutral band 55, strong band 70). Regression: engine 37/37, FVG 21/21.

### Known issues
See README → Not verified. Kit issue KIT-001 (class collision) worked around in app CSS.

## 2.02 — fixes from the 2.01 code review
See the Trading project doc *Confluence-Terminal-Build2.01-Code-Review* and the 2.02 notes on the P: drive.
