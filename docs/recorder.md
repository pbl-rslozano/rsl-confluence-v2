# Headless recorder and alerts — 2.3.0

The recorder keeps the forward-test ledger growing while the app is closed. It runs as a small Node process on your computer and uses the **same scoring code as the app** (same engine id, same 1,000-bar window, same catch-up). It reads public market data only.

It never logs in to an exchange and never places orders. Analysis only — not financial advice.

Design and network rules: `docs/adr/0008-headless-recorder.md`.

## Requirements
- Node **22.15 or later** (tested on 22.23).
- This repository checked out. The recorder imports `apps/confluence/web/src/lib` and `tools/egress-manifest.json` from it.
- No `pnpm install` is needed. The recorder uses Node built-ins only.

## Run it
Run it from `apps/confluence/recorder`. The `--import ./ts-resolve.mjs` path is relative to the working folder.

```
cd apps/confluence/recorder
node --experimental-strip-types --import ./ts-resolve.mjs recorder.mjs --source binance --tf 4h --limit 30 --out ~/rsl-recorder
```

Short forms:
- `pnpm --filter @rsl/confluence-recorder start -- --tf 4h`
- `npm start -- --tf 4h` (from inside the folder)

Add `--disable-warning=ExperimentalWarning` after `node` to hide Node's type-stripping notice.

| Option (env) | Default | Meaning |
|---|---|---|
| `--source` (`RECORDER_SOURCE`) | `binance` | `binance`, `bybit-spot`, `bybit-perp` or `bitget` |
| `--tf` (`RECORDER_TF`) | `4h` | any timeframe the app supports |
| `--limit` (`RECORDER_LIMIT`) | `30` | universe size: top N by 24 h volume, 1–200 |
| `--asset-class` (`RECORDER_ASSET_CLASS`) | `crypto` | `crypto`, `rwa`, `stock`, `fx`, `commodity` or `all` |
| `--out` (`RECORDER_OUT`) | `./recorder-data` | output folder. **Use an absolute path for scheduled tasks.** |
| `--once` (`RECORDER_ONCE=1`) | off | one cycle, then exit. Exit code 1 if the cycle failed. |
| `--interval-seconds` | off | fixed cadence (≥ 30 s) instead of "just after each bar close" |
| `--grace-seconds` | `20` | wait after a bar close. Raise it if this PC's clock runs fast. |
| `--catch-up-max` | `48` | closed bars scored per series after a gap (same as the app) |
| `--derivs` | `auto` | funding / open-interest log. `auto` = only with `bybit-perp`; `on` = for scanned symbols that also list on Bybit linear. v2.8: rows log `fr` / `oiChg` from a snapshot ≤ 2 h before their close; on bars longer than 2 h the looping recorder adds a derivatives-only snapshot 15 min before each close (not with `--once`). |
| `--radar` | `off` | `on` = the market-radar context (BTC funding percentile, open-interest change, long/short, taker share, US/Korea/Philippines premiums, alert codes; context only, never scored) is refreshed each cycle (at most every 5 minutes) and always at the derivs pre-close wake, logged to `radar/YYYY-MM.jsonl` and joined onto each row as `rad` (newest entry at or before the row's close, ≤ 2 h old). Reads `fapi.binance.com`, `publicreporting.cftc.gov`, `stablecoins.llama.fi`, the Binance, Bybit, Bitget, OKX and Coinbase candle and price paths, and the Upbit and Coins.ph read paths, all through the egress guard. In continuous mode (not `--once`) it also keeps the two liquidation websockets open (`wss://fstream.binance.com`, `wss://stream.bybit.com`, both through the egress guard) and saves their complete UTC hours to `radar/liq.json`, the 30-day baseline of the cascade alert (`LIQ_CASCADE_*`; "collecting" until 720 complete hours exist for a venue). With `off` no radar request is made and no socket is opened. No depeg alert codes (they need a scan's stablecoin readings). As with `--derivs`, a run only with `--once` on bars longer than 2 h never takes the pre-close wake, so its rows carry `rad` null unless a reading from another run falls inside the 2 h window. |
| `--oi-top` | `10` | how many top symbols get an open-interest request each cycle |
| `--check-heartbeat` | | dead-man check. Exit 1 (and alert, if configured) when no cycle has succeeded for 3 cycle periods + 10 min. |

**One recorder per output folder.** A lock file refuses a second instance on the same folder. To record several timeframes, use one output folder per recorder.

**What happens after downtime.** If the PC slept or was off, the next cycle catches up. It scores up to `--catch-up-max` missed bars per series, using full windows only, and sends one dead-man alert about the outage.

## Run it on a schedule

### Windows (Task Scheduler, PowerShell)
Run once in PowerShell, with your own paths:

```powershell
$dir  = "C:\src\rsl-confluence\apps\confluence\recorder"
$out  = "$env:USERPROFILE\rsl-recorder"
$node = (Get-Command node).Source
$argv = "--experimental-strip-types --disable-warning=ExperimentalWarning --import ./ts-resolve.mjs recorder.mjs --source binance --tf 4h --limit 30 --out `"$out`""
$action   = New-ScheduledTaskAction -Execute $node -Argument $argv -WorkingDirectory $dir
$trigger  = New-ScheduledTaskTrigger -AtLogOn
# ExecutionTimeLimit 0 = no limit (the default of 72 h would stop the recorder).
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 5) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "rsL Confluence Recorder" -Action $action -Trigger $trigger -Settings $settings

# Dead-man watchdog: every hour, alerts if the recorder has stopped recording.
$check = New-ScheduledTaskAction -Execute $node -WorkingDirectory $dir `
         -Argument "--experimental-strip-types --disable-warning=ExperimentalWarning --import ./ts-resolve.mjs recorder.mjs --check-heartbeat --out `"$out`""
$hourly = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName "rsL Confluence Recorder check" -Action $check -Trigger $hourly
```

Notes:
- **Working directory.** It must be the recorder folder. If you cannot set one, give `--import` an absolute file URL, for example `--import file:///C:/src/rsl-confluence/apps/confluence/recorder/ts-resolve.mjs`. A bare `C:\…` path is not accepted there.
- **Stop it.** Use `Stop-ScheduledTask "rsL Confluence Recorder"`, or press Ctrl+C / Ctrl+Break in a console. A hard kill is safe: writes are atomic, and a torn ledger line is cut on the next start.
- **Laptops.** The recorder cannot record while Windows sleeps. Catch-up fills the gap afterwards.

### macOS (launchd)
Create `~/Library/LaunchAgents/com.rslozano.confluence-recorder.plist`, with your own paths (`which node` gives the node path):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.rslozano.confluence-recorder</string>
  <key>WorkingDirectory</key><string>/Users/you/src/rsl-confluence/apps/confluence/recorder</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>--experimental-strip-types</string><string>--disable-warning=ExperimentalWarning</string>
    <string>--import</string><string>./ts-resolve.mjs</string>
    <string>recorder.mjs</string>
    <string>--source</string><string>binance</string><string>--tf</string><string>4h</string>
    <string>--out</string><string>/Users/you/rsl-recorder</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>/Users/you/rsl-recorder/launchd.out.log</string>
  <key>StandardErrorPath</key><string>/Users/you/rsl-recorder/launchd.err.log</string>
</dict></plist>
```

Then start it:

```
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.rslozano.confluence-recorder.plist
launchctl kickstart -k gui/$(id -u)/com.rslozano.confluence-recorder     # restart
launchctl bootout gui/$(id -u)/com.rslozano.confluence-recorder          # stop and unload
```

launchd sends SIGTERM to stop it. The recorder finishes the current step and exits cleanly.

For the watchdog, make a second agent with `--check-heartbeat`. Give it `<key>StartInterval</key><integer>3600</integer>` instead of `KeepAlive`.

### Linux (systemd user unit)
Use `ExecStart=/usr/bin/node --experimental-strip-types --import ./ts-resolve.mjs recorder.mjs --out %h/rsl-recorder` with `WorkingDirectory=` set to the recorder folder. Add `Restart=always`, then run `systemctl --user enable --now …`.

## Alerts (optional)
Alerts are configured **only** through environment variables. The recorder never writes them to disk.

| Variable | |
|---|---|
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Create a bot with @BotFather and send it a message. Get the chat id from `getUpdates`, or use a group id such as `-100…`. |
| `ALERT_WEBHOOK_URL` | Your own **https** endpoint. It receives a JSON POST: `{ schema: 1, source, kind, text, disclaimer, pair, src, tf, ac, cfg, score, barOpen, barClose, execution: "none" }` (v2.9: `schema` and `execution` added; workspace rule alerts use the schema below). |
| `ALERT_WEBHOOK_SECRET` | Optional, at least 16 characters (recorder 2.6.0). Every webhook body is then signed: header `x-rsl-timestamp` (ms) and `x-rsl-signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>` with this secret. Check it on your endpoint and reject old timestamps. A shorter secret turns webhooks off. The secret lives only in the recorder's environment, is redacted from logs and is never written to disk. |
| `ALERT_COOLDOWN_BARS` | Default `6`: the same series and alert kind stays quiet for this many bars. |
| `ALERT_MAX_PER_CYCLE` | Default `10`: any further alerts in the same cycle are summarised in one message. |

What triggers an alert:
- `strong-bull` / `strong-bear`: the Master Signal becomes STRONG (or flips STRONG side).
- `rev-up` / `rev-down`: a HIGH or MODERATE reversal against the trend (same rule as the app).
- `failure`: 3 consecutive failed cycles, then one `recovered` message.
- `deadman`: the heartbeat went stale. This is found on restart, or by `--check-heartbeat`.

Only the newest bar can alert. Bars filled in by catch-up never do.

Each alert is sent once at most. Its key (series + bar + kind) is stored in `alerts-state.json` **before** sending, so a crash or restart cannot repeat it. Failed sends are retried up to 3 times within 2 h.

Every message includes the engine id, source / timeframe / pair, score, bar close time in UTC and "analysis only — not financial advice".

Where to keep the token:
- **Windows:** `setx TELEGRAM_BOT_TOKEN "…"` and `setx TELEGRAM_CHAT_ID "…"`. These are user environment variables; a scheduled task picks them up the next time it starts.
- **macOS:** keep the token in the Keychain with `security add-generic-password -a "$USER" -s rsl-telegram -w`. In the plist, run `/bin/sh -c 'TELEGRAM_BOT_TOKEN="$(security find-generic-password -s rsl-telegram -w)" TELEGRAM_CHAT_ID=… exec /opt/homebrew/bin/node …'`. This keeps the token out of the plist file.

The token is redacted from logs, heartbeat errors and alert state. When alerts are configured, `api.telegram.org` and the webhook host are added to the recorder's network allowlist; they are not on it otherwise.

## Files produced (`--out`)
| Path | Content |
|---|---|
| `ledger/YYYY-MM.jsonl` | One ledger row (`LedgerRow`, the same fields as the app) per series and closed bar, filed by the month of the **bar**. Append-only. |
| `ledger/YYYY-MM.ids` | Row ids of that file, line for line. This is the dedupe index, rebuilt automatically if missing. |
| `rankings/YYYY-MM.jsonl` | The full unfiltered venue ranking (all classes, top 300) of every cycle: `{ t, src, tf, cls, view, bar, n, ranks: [[symbol, quoteVolume], …] }` |
| `derivs/YYYY-MM.jsonl` | `{ t, venue: "bybit", cat: "linear", pair, fr, nft, fi, mp, oi, oit }`: funding rate per interval, next funding time (ms), funding interval (minutes), mark price, open interest and its timestamp. Never scored. |
| `radar/YYYY-MM.jsonl` | `--radar on` only: `{ t, frp, oi24, ls, tk, usP, krP, phP, al }`, one line per refresh (BTC values; null = no current value; `al` = alert codes). `radar/cache.json` keeps the CFTC and stablecoin-supply cache between `--once` runs. `radar/liq.json` (continuous mode only) keeps the complete UTC hours of liquidations per venue, the baseline of the cascade alert; a missing or incomplete hour is left out, never counted as zero, and a damaged file reads as empty. Never scored. |
| `candles/<src>/<tf>/<PAIR>.json` | The recorder's candle cache: the newest 2,000 bars, `{ schema, src, tf, pair, bars: [[t, o, h, l, c, v, takerBuy?]] }`. Monthly bars use the folder `1mo`, so they cannot clash with `1m` on Windows or macOS. |
| `state.json` | Per-series cursors (the newest bar recorded) for catch-up |
| `heartbeat.json` | Status, `lastSuccessAt` / `at`, `consecutiveFailures`, rows written, last errors, `rateLimitedUntil`, `nextWakeAt`, `staleAfterMs` |
| `alerts-state.json` | Sent-alert keys, cooldowns, per-series last state and the retry outbox. No secrets. |
| `recorder.log` | Log lines, redacted, rotated at 5 MB |

Ledger rows from the recorder:
- `live: 1` and `app: "recorder-2.3.0"`.
- `rk` is the rank in the scanned class view, as in the app. `rku` is the rank in the full venue ranking.
- `rks` is `"live"` for the newest bar, or `"now"` for catch-up bars (their rank is the one at catch-up time).
- `rec` is the cycle time.
- `v2` (v2.8, WP23) is the Confluence v2 challenger on the same bar: `{ cfg, s, m, st }` (config id, score, label, strength). Live rows and catch-up rows are scored by the app's own code (`scoreV2`, through the scan job's guard) on the same window as Classic. It is logged and never scored: no list, label, alert or paper rule reads it. It never takes the scoring profile. A row where v2 is not usable, or where v2 faulted, stores `"v2": null`; the Classic fields are exactly as before.
- Replay (`replay.cli.mjs`) records `v2` on every row too, and its `ledger.csv` gains the four columns `v2_config_id`, `v2_score`, `v2_direction`, `v2_strength` after `scenario_fallback`. `--no-v2` leaves those cells empty. The Classic columns are identical either way.

Row ids are the app's (`cfg|src|tf|pair|barTime`). Pooling recorder rows with an app export is therefore safe: deduplicate by id.

## Reading the data
- **Claude:** point the local MCP server at the folder:
  ```
  node apps/confluence/mcp/src/cli.mjs --data ~/rsl-recorder
  ```
  Or set `CONFLUENCE_DATA_DIR`. Its tools read `ledger/`, `rankings/`, `derivs/`, `candles/` and `heartbeat.json` (`recorder_health`).
- **The app:** toolbar → Ledger → **Import ledger** reads `ledger/YYYY-MM.jsonl` (v2.3). Every row is validated (its id must match engine × source × timeframe × pair × bar) and duplicates are ignored, so importing the same month twice is harmless. The MCP server reads the same files directly.
- **By hand:** every file is UTF-8 JSON or JSON Lines, readable with any tool.

## Network
The recorder may contact only the hosts listed for `recorder` in `tools/egress-manifest.json`: the three market-data hosts, plus the alert hosts when configured. This is enforced at runtime, before any socket opens. `node tools/check-egress.mjs` checks the source.

Each request has a 20 s timeout and redirects are refused.

Rate limits work as in the app:
- HTTP 429/418, a Bybit 403 or Bybit retCode 10006/10018 stops the cycle at once.
- The recorder then sleeps for the venue's `Retry-After` (60 s by default; 10 min after a ban).

## Troubleshooting
- **"another recorder (pid …) is already writing"**: a second instance is pointed at the same `--out`. Stop the other one, or use another folder.
- **`heartbeat.json` shows `"status": "failing"`**: read `errors`. `ENOTFOUND` or `fetch failed (…)` means no network. `rate limited` means the recorder is waiting for the cooldown.
- **`ranking`/`universe` warnings**: the engine did not return the full ranking, so `rku` is missing for that cycle.
- **Exit codes:**
  - `0`: ok
  - `1`: `--once` cycle failed, or the heartbeat is stale
  - `2`: bad options, or the recorder could not start
  - `130`: interrupted twice

## Not verified in the build environment
- A live run against Binance, Bybit and Bitget (this environment has no route to them; every test uses recorded payload shapes).
- The Task Scheduler, launchd and systemd set-ups above.

## Scanner workspace alert files

In the terminal, scan a saved watchlist and open **Alert inbox**. Choose a
score threshold and export the active rule. Place the resulting
`workspace-rules.json` in the recorder output directory. Run the recorder
for the same venue and timeframe, with a universe that includes the listed
instruments. Rules evaluate only rows produced by that recorder.

The first eligible bar initializes the crossing state. A subsequent newly
closed bar crossing from below to at or above the threshold writes an
event to `workspace-inbox.json`. Catch-up rows establish prior state.
The recorder writes the revision, cursors and latest events atomically.
Import the inbox file through **Alert inbox**. For a signal absent from
the local ledger, import the recorder ledger and reopen the event.

### Rule, strategy and regime alerts (v2.9, recorder 2.6.0)

In the terminal, **Paper & Alerts → Export for the recorder** saves `workspace-rules.json` **version 2**: the switched-on
alert rules made with **Alert me** (a saved scan's filters, a strategy's entry, a chart read's regime), each with its
exchange, timeframe, pairs (empty = every pair the recorder scores) and channel. Place it in the recorder output folder,
in place of a version 1 file; score-crossing and rank-rise entries may be copied into its `rules` list and keep working.
(From v2.10 the local gateway's `POST /recorder/rules` also accepts version 2 files: a version 2 upload replaces the
stored rule, strategy and regime entries and keeps score-crossing and rank-rise entries; merging a version 1 upload into
a version 2 file keeps it version 2; the app's **Deploy active rule** still sends version 1 score rules. A version 2
upload answers `{ revision, replaced, dropped, kept }`: the stored alert-rule ids it updated, the stored alert-rule ids
it removed (for example rules exported from another device), and the number of score rules kept. Known limits: at most
50 rules per file (alert and score rules together; score rules are never removed by an upload — a full file is refused
with the counts) and 32 KB per upload, and the gateway's sources do not include Coins.ph — use the file for those.)

The recorder rebuilds every rule with the app's own library and ignores any whose id does not match its definition. On
each newest closed bar of its own exchange and timeframe it evaluates the rule exactly as the app does — higher
timeframes are built from the recorded candles when that gives at least 250 complete candles; from v2.10 (WP42) the
others are loaded: 1d from the daily candles the Fund trend step already loads (crypto pairs with at least 250), any
other timeframe (4h under 15m, 1w under 1h, 1h on a cold start) from the same exchange and host as the scan, closed
candles only: 1,000 candles on the first load (one request on Binance, Bybit, Bitget and Gate.io; OKX 4, Upbit 5 and
Coinbase up to 16, as their pages are smaller), afterwards only the candles after the newest one held (about one
request) — except Coinbase 4h and 1w and Gate.io 1w, which the exchange module builds from shorter candles and which are
fetched in full on every refresh (Coinbase up to 16 requests each time, Gate.io 1w up to 8: one per 1,000 days of history, plus the empty one that ends the walk) — again only after a new candle of that
timeframe has closed, never while the exchange's rate-limit cooldown runs (the first rate limit stops the rest until
the next cycle). A pair with no closed candle of that timeframe yet (a young listing: the exchange module answers "no
closed candles returned") is asked again only after the next close of that timeframe, for a 1w series once a week. A
failed request, an answer whose newest candle is too old, and a load that still lacks the newest closed candle are
retried after one base interval, then 2 and at most 4 intervals. Each kind of failure of a series is reported once
until the series is current — a series that stays behind is named once it is one full candle late ("the venue has
not published the 4h candle closing …") — and at most 5 such lines per cycle, plus one line counting the rest (those
are reported when they fail again). These lines go to the heartbeat's error list (`errors` in `heartbeat.json`, which
keeps the newest 20 entries), not to the console or `recorder.log`, so after a few busy cycles a line reported once can
scroll out of that list; the rule-level line below ("a timeframe that has no data this cycle") is written to the log
and is the lasting record. At most 10 pairs per
rule get these requests (the rule's own pairs in order, else the recorder's 10 pairs with the highest quote volume); a
pair beyond that is named once in the log (`higher timeframes are loaded for 10 pairs per rule; not evaluated …`).
A higher series whose newest closed candle is missing answers "unavailable" — never an older value — and a rule with
a timeframe that has no data this cycle is named once in the log. Request budget: a 10-pair ladder-A rule (15m entry,
1h, 4h, 1d) costs about 60 requests a day on Binance, Bybit, Bitget, Gate.io, OKX and Upbit (4h: 6 new candles × 10 pairs, plus the first loads; 1h is built from the 15m
candles once 1,003 are held — at most about 20 requests in the first 45 minutes after a cold start — and 1d comes from
the Fund trend candles, or 1 request a day per pair without them) — on Coinbase up to about 960 (every 4h refresh is a
full 16-request download); a ladder-B rule (1h, 4h, 1d, 1w) about 10 a week (1w) — on Coinbase up to about 160 a week (every 1w refresh is a full download of up to 16 requests, × 10 pairs) and on Gate.io about 50 a week (its 1w is built from daily candles fetched in windows of 1,000 days on every refresh: about 5 requests for a pair listed around 2017, fewer for younger pairs, at most 8). The heartbeat's `lastCycle.htfRequests` counts the HTTP requests of this step and `lastCycle.htfSeries` the
series refreshed. A pair beyond the cap is not evaluated, even if it was within the cap earlier. An alert fires on the edge
only: the rule holds now and did not on the bar before (a regime: the tag changed). Catch-up bars never alert. Each alert
is written once to `workspace-inbox.json` (import it through **Alert inbox**) and, for `telegram` or `webhook` rules,
sent to that channel only (if it is configured above). The webhook body is:

```json
{ "schema": 1, "source": "rsl-confluence-recorder", "kind": "rule-alert", "alert": "rules|strategy|regime",
  "ruleId": "…16 hex…", "name": "…", "pair": "BTCUSDT", "src": "binance", "tf": "4h", "barOpen": 0, "barClose": 0,
  "score": 0, "engine": "…", "side": "long (strategy only)", "regime": { "from": "range", "to": "bull" },
  "text": "…", "execution": "none", "disclaimer": "analysis only — not financial advice" }
```

`execution` is always `"none"`: an alert is information. Nothing in the recorder places, relays or prepares an order;
a live-bot option is reserved for a later build and would need its own owner decision (ADR-0025).

## Sequenced depth replay pilot

The Bybit linear asset detail can import a normalized JSONL depth capture.
Each line contains pair, at (epoch milliseconds), type (snapshot or delta),
u (consecutive update ID), seq (exchange sequence), bids and asks. Bid and
ask entries are [price, size] pairs. A size of zero removes the level.
Start with a full snapshot, then include deltas in capture order. Insert
a fresh snapshot after reconnecting. The replay marks a missing update or
reset as a gap until a replacement snapshot arrives.

The panel accepts up to 2,000 messages in a file under 8 MB and exposes
the last 60 depth frames. The import accepts normalized capture data.

Capture one synchronized Bybit linear depth segment from the source checkout:

    pnpm --filter @rsl/confluence-recorder capture-depth BTCUSDT capture.jsonl 30

Use a new output filename. The capture retries up to three times after a disconnect or sequence loss. It writes a gap before resuming from an aligned snapshot and stops at the size or duration limit. This opt-in command uses the public Bybit market REST
and linear WebSocket endpoints and requires no credentials.

The same capture subscribes to Bybit's public all-liquidation feed for the
selected linear contract. The PWA import shows observed long and short
liquidations as time markers and lists the exchange-reported bankruptcy
price. Events are recorded only after depth synchronization and represent
the observed capture window. The depth ladder ignores liquidation records.

### Optional local gateway sync

Start the gateway with CONFLUENCE_RECORDER_DIR set to the existing recorder
output directory. In the PWA Alert inbox, open Local gateway sync and paste
the session token printed by the gateway. Deploy active rule updates the
rule for that watchlist while retaining other rules. Sync inbox reads and
merges the recorder inbox. The token is kept in page memory. The file
export and import workflow remains available when the gateway is stopped.

Rank rise rules compare turnover ranks in the recorder's ranked venue
universe of up to 300 instruments. The rule fires when a watched instrument
gains at least the configured number of places between consecutive closed
bars. Comparisons require the same universe membership and engine ID.
A missed or incomplete scan or a membership change establishes a new
baseline. Monthly timeframes are excluded from this fixed-interval rule.
