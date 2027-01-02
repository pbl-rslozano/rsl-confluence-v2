# Frequently asked questions

Short answers; each one links to the section of the user manual that explains it in full.

## Safety and what the app does

### Does the Terminal trade for me or send any orders?
No. It reads public market prices and never places an order on any exchange. Paper trading is simulated: proposals need your approval and fill only in the app's own paper account. Alerts only tell you; they never trade. See [Paper trading](#12-paper-trading).

### Is the trading bot switched on?
No live trading bot is built; live bots are reserved for a later, separate decision (ADR-0025). Forward tests log what a strategy would have done, paper trades need your approval, and alerts only notify. See [Guided tour](#guided-tour-v210).

### Is any of this financial advice?
No. Signals are computed on closed bars, and the Terminal is an analysis tool, not financial advice. Results from backtests and the ledger describe the past and may not repeat. See [How a signal is made](#5-how-a-signal-is-made).

### Does the app need my exchange account or API key?
No. Scanning uses public prices only. A read-only key is optional and only checks a key's permissions through the local gateway on your own computer, which refuses keys that can trade. See [Private API (read-only)](#13-private-api-read-only).

## Install and updates

### Windows says "Windows protected your PC". Is that expected?
Yes. The Windows installer has no code-signing certificate, so SmartScreen warns about an unknown publisher. Compare the file with its `.sha256`, then choose **More info → Run anyway**. See [Install](#1-install).

### macOS blocks the first launch. How do I open the app?
The Mac app is ad-hoc signed and not notarized by Apple. Choose **Done**, then **System Settings → Privacy & Security → Open Anyway** and confirm with your password. On macOS 15 right-click → Open no longer skips this. See [Install](#1-install).

### How do I check that a download is genuine?
Every release file has a matching `.sha256`. On Windows run `Get-FileHash <file> -Algorithm SHA256`; on Mac and Linux `shasum -a 256 <file>`, and compare. About also shows the version, build and source commit. See [Official builds](#2-official-builds).

### How do updates work?
When a newer version is published, a line above the footer says so. On the web choose **Reload to update**; on Android **Download update**; on desktop install the new installer; on iPhone use Sideloadly. Checks read one public file only. See [Updates](#17-updates).

## Getting started

### What happens the first time I open the app?
A three-step setup asks for the language, your workspace and your name; **Skip** keeps the defaults. The first scan then starts on Binance Spot, USDT quote, 4-hour bars, top 100 assets. See [First start](#3-first-start).

### Can I take the guided tour again?
Yes: **About → Help → Take the tour**. It runs on the data loaded at that moment, saves and alerts nothing, and does not count as a Strategy Lab trial. See [Guided tour](#guided-tour-v210).

### Where is this help when I am offline?
The user manual and this FAQ are built into the app. Open them from **File → Info → User manual & FAQ** (or **File → Help**), **About → User manual & FAQ**, the **F1** key, or **?** on the keyboard; they work without a connection. See [Help](#22-help).

## Signals and scores

### Why are most rows NEUTRAL?
A label needs a score of at least +55 or at most −55. Between −54 and +54 the indicators disagree too much, which is the usual state of a market. See [Master signal](#master-signal).

### What does "closed bars only" mean?
The unfinished candle is always dropped, so a signal never changes while its candle is still forming. A feed whose newest closed bar is more than 2½ bars old is marked stale and gets no signal. See [Master signal](#master-signal).

### How is the score worked out?
Eighteen indicators vote bull, bear or neutral. Votes are averaged within four blocs (trend, mean reversion, breakout, flow), and the weighted blocs give a score from −100 to +100. See [From votes to score](#from-votes-to-score).

### Why does a row say NO DATA?
Fewer than 13 of the 18 indicators could be calculated, the asset has fewer than 80 closed bars, a stock split was detected, or its feed failed this scan. Try a longer timeframe or wait. See [Troubleshooting](#20-troubleshooting).

### Can I see the exact formulas?
Yes. **How scoring works** explains the method on a real closed candle, and **Scoring maths** lists every formula with test vectors for the current engine. See [How scoring works](#how-scoring-works-v210).

## Charts and the detail sheet

### What does "Show on chart" in Scenarios do?
It draws possible paths from past data on the chart and opens the chart full screen. A bar at the top keeps the 6 / 24 bars choice and the odds; **Esc** returns to the sheet with the projection still shown. It is not a forecast. See [Scenarios](#scenarios-simulation-and-heikin-ashi-v28).

### How do I zoom, pan or go full screen?
**+** / **−** / **0** zoom and reset, **Shift + ← →** pans, **F** toggles full screen, and Ctrl/⌘ with the mouse wheel zooms at the cursor. See [Zoom, pan and full screen](#zoom-pan-and-full-screen-v27).

### What does the Fear & Greed "Show values" switch do?
It writes each day's index value (0–100, not a percentage) above its bar, so you can read it instead of guessing from the height. It is off by default and remembered on this device. See [Fear & Greed](#fear--greed-v28).

## Sources, timeframes and data

### Where do the dominance figures come from?
The top 5 shares come from CoinGecko's public market data (no key), the stablecoin line from DefiLlama. The app asks only while the strip is open — once an hour for figures it has, and about a minute after a failed try — and dates every figure; it never shows figures older than 24 hours. Like Fear & Greed they are context only and never change a signal. See [Market dominance](#market-dominance-v211).

### Which exchanges can I scan?
Binance, Bybit, Bitget, OKX, Coinbase, Coins.ph, Upbit and Gate.io, using their public prices. Each source is scanned on its own; a failed source never borrows another's candles. See [Sources, quotes and timeframes](#7-sources-quotes-display-currency-timeframes-and-asset-classes).

### What does "Rate-limited" mean?
The exchange asked the app to wait. Only that source pauses and resumes by itself; use a longer timeframe or fewer assets meanwhile. See [Source health](#14-source-health).

### What is the multi-timeframe workspace?
A fourth tab showing four charts from slow to fast (ladder A: 1D · 4H · 1H · 15m, or B: 1W · 1D · 4H · 1H) with an alignment strip. It is display only and never votes. See [Multi-timeframe workspace](#multi-timeframe-workspace-v210).

## Strategy Lab, forward tests and reports

### What is the difference between a backtest and a forward test?
A backtest shows the past. A forward test follows a strategy on candles that close after you start it, with the rules fixed in advance, so a good backtest cannot be tuned after the fact. See [Strategy Lab](#strategy-lab-v29).

### When does a forward test pass?
On its decision date, 90 days after the start, it needs at least 30 closed trades and a mean net result above 0 % after fees, slippage and funding. Neither rule can be changed once started. See [Strategy Lab](#strategy-lab-v29).

### Why does the ledger keep saying "Not proven yet"?
That is normal for months, and for a small edge often years. The check asks for real out-of-sample evidence after costs; keep scanning and export the ledger weekly. See [Signal ledger](#11-signal-ledger-measure-before-you-trust).

### What does "Verify a report" prove?
It shows whether a report file changed since it was made, by recomputing its SHA-256 checksum. Anyone who edits a file can recompute it, so it is an integrity check, not proof; share the checksum separately. See [Reports](#reports-export-verify-import-a-strategy-v210).

## Paper trading and risk

### How do paper trades fill?
An approved proposal fills at the next bar's open, never at the signal price. If a bar touches both stop and target, the stop counts first; a gap through the stop exits at the open. See [How it works](#how-it-works).

### What do the locks and the kill switch do?
Daily, weekly and drawdown locks block new approvals after the set loss. The kill switch blocks every new approval until you type `RESET`; it does not close open positions. See [Locks](#locks).

### Why can't I loosen my risk settings?
While a lock is active, limits cannot be loosened until the next UTC day after it clears. This stops a loss from being followed by bigger bets. See [Risk settings](#risk-settings).

## Alerts

### How do alerts reach me when the app is closed?
The headless **recorder** sends Telegram or signed webhook alerts for the rules you export to it. Alerts only notify; they never place an order. See [Paper & Alerts](#paper--alerts-v29).

## Languages, themes and layout

### Why is the app only in English?
A language is offered only once a named native-speaking reviewer certifies it. Until then the other 17 are drafts behind **About → Show draft translations**. See [Languages, themes and phone layout](#15-languages-themes-and-phone-layout).

### Why do coin logos sit on round plates?
So black and white logos stay visible in both themes. Each logo keeps the same plate in light and dark. See [Languages, themes and phone layout](#15-languages-themes-and-phone-layout).

### Where did the header buttons go?
Since v2.12 they are on ribbon tabs, as in an Office program: **Home** (timeframe, source, quote, asset class, universe, Refresh, Auto, filter, watch, watchlists, saved scans), **Trade desk** (Ledger, Paper, alerts, scoring profile), **Market** (Fear & Greed, Radar, display currency, rate sources) and **View** (theme, language, ribbon options, Expand list). **File** holds Info, backup, Private API, help, settings and About. Point at a command to see its name. See [The title bar, ribbon and File page](#the-title-bar-ribbon-and-file-page).

### How do I get more rows on screen?
Choose **View → Expand list** (or **Expand list** above the table): the ribbon switches to full-screen mode and only a thin strip stays at the top; click it to see the ribbon. **View → Ribbon options → Show tabs only** also keeps the ribbon folded until you click a tab. Ctrl+F1 shows or hides the ribbon. See [The title bar, ribbon and File page](#the-title-bar-ribbon-and-file-page).

## Your data

### What is in a backup, and what is not?
**About → Export backup** saves your identity, preferences, saved scans, watchlists, alert inbox, scoring profile and audit trail. It does not include the signal ledger (export it from the Ledger) or the paper account. See [Your data, backups and privacy](#16-your-data-backups-and-privacy).

### What happens if I forget my cloud-backup passphrase?
The backup cannot be opened by anyone, you included; the app cannot reset it. The passphrase is never stored, logged or uploaded. See [Cloud backup](#cloud-backup-encrypted-v28).

### Does the app track me?
No. No account, identifier or cookie is sent and there is no tracking. Like any web request, each data source sees your internet address. See [Your data, backups and privacy](#16-your-data-backups-and-privacy).
