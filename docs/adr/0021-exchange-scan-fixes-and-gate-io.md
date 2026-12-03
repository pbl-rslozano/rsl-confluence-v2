# ADR-0021 — Exchange-scan fixes (Coins.ph, Upbit, Bitget) and Gate.io spot as a scan source

**Status:** Accepted for the next build · owner request of 28 Nov 2026 ("lower the required volume" for Coins.ph,
"fix and align with its limit requests" for Bitget, "align the app number of requests into the exchange limit" for
Upbit, "add Gate.io"). **Before release:** the owner reads Gate.io's terms and fee page and click-checks the "View on
Gate.io" link; a live probe (status, `Remaining-Req`, CORS, one candle per interval) is recorded in
`docs/research/evidence/`. All three are open until recorded here.

## Context
The exchange-scan audit of 28 Nov 2026 (Docs artifact "Exchange Scan Audit", read from `main` at `cd4500f`) found:
- **Coins.ph (C1):** the thin-pair floor of US$250,000 a day left only BTC/PHP scored at the turnover of probe PH-1
  (`docs/research/evidence/coinsph-probe-2026-11-07.json`): XRP/PHP ≈ US$229k, ETH/PHP ≈ US$123k, SOL/PHP ≈ US$68k at
  USDT/PHP 63. Peso scans looked empty even when every request succeeded.
- **Upbit (U1, U2):** Upbit allows a QUOTATION or public-WebSocket request that carries an `Origin` header only once per
  10 s, from 17 Jul 2024, and marks those answers `Remaining-Req: group=origin` (Upbit changelog
  <https://docs.upbit.com/kr/changelog/origin_rate_limit>, read 28 Nov 2026). A browser always sends `Origin`; the
  desktop HTTP plugin (`tauri-plugin-http` 2.8.3) adds one unless its `unsafe-headers` feature is on; the phone app
  (CapacitorHttp) sends only `Accept`. The app paced Upbit at 8 requests/s, so the second request got a 429 and the
  scan halted. The 15 Nov probe (first call 200, repeats refused within the minute) fits this.
- **Bitget (B1):** six series paged their history back to back with a pause only between batches, so a fast network
  could exceed Bitget's ~20 public requests/s per IP, and one 429 halted the scan.
- **Gate.io:** the public API v4 offers keyless pairs, tickers, candles and books; the owner asked for it as a source.

Gate.io's API reference refused automated reading on 28 Nov 2026 and no live probe could be run from the build
workspace (every exchange host was refused by its proxy). Every Gate.io shape below is therefore from the published
reference as known before that day and is **[not verified by probe]**.

## Decision

### 1. Coins.ph: floor US$25,000 a day
`COINSPH_MIN_USD_TURNOVER` = 25,000 (was 250,000). At the PH-1 turnover BTC/PHP, XRP/PHP and ETH/PHP are scored;
pairs under US$25k a day stay thin and are counted in the scan line. The source note and guide §8 say so.

### 2. Upbit: pacing read from the answers
- Unknown pacing (start): the first Upbit request goes alone; the others wait for its answer.
- `Remaining-Req: group=origin` → **origin pacing**: every Upbit request shares one gate of one request per
  **12.5 s** (`UPBIT_ORIGIN_WINDOW_MS`, 80 % of the limit, as every other venue gate), a series loads one page (up to
  200 bars, scored cold), a ticker scan skips `/v1/market/all` (the ticker list names every market), and auto-refresh
  is never faster than 10 minutes (`UPBIT_ORIGIN_MIN_REFRESH_MS`).
- Another group → **normal pacing**: the two 8/s gates and full paging, as before. An answer without the header keeps
  normal pacing; a 429 or 418 that names no other group switches to origin pacing (and still sets the cooldown).
- Not chosen: turning on `unsafe-headers` in the desktop plugin to send an empty `Origin`. It changes a pinned native
  dependency's feature set and the Rust build, cannot help the web build, and would still need the adaptive pacing as
  a fallback. It stays an option for a later ADR.

### 3. Bitget: one shared gate
Every request to `api.bitget.com` (tickers, symbols, candles, history pages, books; scan, delta, backfill, prefetch,
detail) passes one sliding-window gate of **10 requests/s** (`BITGET_REQUESTS_PER_S`), half of the documented ~20/s
[not re-verified on 28 Nov 2026], because six series page at once.

### 4. Gate.io spot (`gate`, label "Gate.io Spot", `lib/gate.ts`)
- **Host and transport:** `https://api.gateio.ws`, outside the CSP, through `native-relay.ts` like Upbit (ADR-0003
  amendment of 28 Nov 2026): `/x/gate/...` on the web and the launcher, native GET in the apps, plain fetch in Node.
- **Read paths only:** `/api/v4/spot/currency_pairs`, `/api/v4/spot/tickers`, `/api/v4/spot/candlesticks`,
  `/api/v4/spot/order_book` (exact). R20 refuses any other `/api/v4/` path in app or adapter code; R12 refuses Gate's
  order, account, wallet, withdrawal, margin, unified, futures, delivery and options paths everywhere.
- **Quotes:** USDT (default) and USDC; USDC volume valued at the venue's own USDC_USDT price (pickQuotes, as OKX).
  Only `trade_status "tradable"` pairs are listed.
- **Timeframes:** native 1m, 5m, 15m, 1h, 4h, 8h, 1d. Built from shorter candles: 6h (6 × 1h), 12h (3 × 4h), 1w
  (Monday weeks from 1d), 1M (calendar months from 1d), 2d/4d (synthetic days). Gate's own 7d and 30d are not used,
  because they are not Monday weeks or calendar months.
- **Paging:** windows of up to 1,000 points (`from`/`to` in seconds), walking back and overlapping the previous window
  by one bar; `to` is one second before the bar after the newest wanted one, so the newest bar is included whether
  Gate reads `to` as inclusive or exclusive, and the bar still forming is never asked for. At most 10 requests per
  series (`GATE_MAX_REQUESTS_PER_SERIES`); 1M at 1,000 bars stops at about 330 bars, scored cold.
- **Open bar and alignment:** a row flagged `window_closed` false is never kept; `dropUnclosed` also drops any bar
  whose close time is in the future. A row not on its interval's bucket edge is skipped, so a change of alignment (for
  example days cut at UTC+8) shows as a feed error or a stale feed, never as misaligned bars.
- **Pacing:** one gate of **10 requests/s** for the whole host (`GATE_REQUESTS_PER_S`), half of the documented ~200
  requests per 10 s per endpoint per IP, because the web relay shares Netlify's IP; 4 series at once, 120 ms between
  batches. 429 or 418, or a `TOO_MANY_REQUESTS` label → `RateLimitError` and the venue `gate` cooldown. Any other
  failure through the relay → `GateFeedError` ("feed unavailable"), never a direct browser fetch.
- **Fees:** `DEFAULT_COSTS.gate` 20 bp taker, 5 bp slippage — a conservative placeholder [not verified].
- **Links:** "View on Gate.io" → `https://www.gate.com/trade/{BASE}_{QUOTE}` [pattern not verified — owner click-check];
  Data sources & thanks lists Gate.io with its API docs and `https://www.gate.com/legal/user-agreement`
  [terms URL not verified].
- No keys, no orders, no referral codes, no embedding; never a private-API profile (R20).

## Consequences
- Coins.ph scans score the main peso pairs again; a few more thin books are scored, which the ledger measures.
- Upbit on the web and the desktop app is slow (a 25-pair scan ≈ 5.5 minutes, cold scores) but no longer halts on the
  second request; the phone app keeps normal speed.
- Bitget deep-chart scans take a few seconds longer and no longer burst past the venue's limit.
- A new scan source whose live behaviour is unverified: acceptance EX-7 and EX-8 pin the app's side on mocked data;
  the live probe listed under Status must confirm the venue's side before release.

## Tests
`test:coinsph` (floor), `test:bitget` (gate), `test:upbit` (origin pacing), `test:gate` (adapter), `test:venues`
(ids), `tools/keyless-sources.test.mjs` (R20), `tools/order-paths.test.mjs` (R12), `tools/public-hosts.test.mjs`
(R16 and the launcher), `tools/check-egress.test.mjs` and `tools/privacy-hosts.test.mjs` (hosts), acceptance EX-7 and
EX-8.
