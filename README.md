<p align="center"><img src="docs/brand/logo-2026-12/logo.svg" alt="rsL Confluence Terminal" width="420"></p>

# rsL Confluence Terminal · 2.10.0 (build 20261214)

A multi-indicator market scanner for crypto, with tokenised stocks, FX and commodities where exchanges list them.
Each asset gets 18 indicator votes on **closed bars only**, combined into one Master Signal. Every signal is recorded
and measured after costs. It is an analysis tool with paper trading only, **not financial advice**, and it **never
places an order** on any exchange.

## What it does
- **Scanner.** Up to 200 assets per source (100 by default), loaded progressively (watch list or top 10 first, then
  batches of 20), on timeframes from 1 minute to 1 month. Public market data from eight exchanges, keyless: no account, no API key needed.
- **Measurement.** A signal ledger records every scored bar with its engine id and measures it after fees and
  slippage; replay backtests, a trials register, deflated Sharpe, shuffle and momentum benchmarks.
- **Paper trading (simulated only).** Risk engine, proposals and approval, simulated fills, journal, kill switch and a
  10 % drawdown lock. No order is ever sent.
- **Context beside the score (never a vote).** Scenarios (possible next moves simulated from the asset's own past, not
  a forecast), a Fund trend line, a Market radar, and Confluence v2 as a challenger engine shown on request.
- **Your data stays yours.** History stays on the device; optional encrypted backup to a cloud store you bring.
- **Everywhere.** Windows, macOS, Linux, Android, iPhone and the web, in English by default, with 17 more languages as drafts behind **About → Show draft translations** until a native speaker certifies each (Arabic is withdrawn until it is reviewed, ADR-0030), light and dark themes.

## Download
Builds for each platform are on the [Releases](https://github.com/pbl-rslozano/rsl-confluence-v2/releases) page.
All six 2.9.0 platforms were published on 5 December 2026: `v2.9.0-web`, `v2.9.0-android`, `v2.9.0-iphone`,
`v2.9.0-linux`, `v2.9.0-windows` and `v2.9.0-macos`. 2.10.0 will appear there platform by platform, each once the owner
has checked its build. Each file has a `.sha256` beside it: compare it before installing.

| Platform | Package (2.9.0, 2.10.0) | Signing (2.9.0, 2.10.0) |
|---|---|---|
| Windows | `.msi`, `-setup.exe` | unsigned (SmartScreen shows *Unknown publisher*: **More info → Run anyway**) |
| macOS 15+ | universal `-unnotarized.dmg` | ad-hoc signed, not notarised (**Open Anyway** in System Settings → Privacy & Security) |
| Linux | `.AppImage`, `.deb`, `.rpm` | not signed |
| Android | `.apk`, `.aab` | signed with the release key (coming from v2.6, uninstall once, back up first: user guide §1) |
| iPhone | `-unsigned.ipa` | unsigned: sign it for your device (Sideloadly) |
| Web | PWA zip, SBOM | — |

## How it is built
One TypeScript web core holds all product logic; thin shells host it:

- **Next.js 16** static export (engine, UI, rsL identity, 18 catalogs)
- **Tauri 2** for Windows, macOS and Linux (isolation pattern, path-scoped capabilities)
- **Capacitor 8** for Android and iPhone
- an installable **PWA** for any browser
- Node companions that reuse the same engine files: a headless recorder with optional alerts, and a read-only
  Claude connection (MCP, no network, no orders)

The common parts come from the rsL Core Kit 1.2.0: storage, audit, identity, i18n, brand and platform.

## Rules the code enforces
Every release must pass the release checks (`node tools/release-check.mjs --with-tests`) and the browser acceptance
suite; a build that breaks a rule fails.

- **No order path anywhere** (R12): no exchange order, withdrawal or transfer endpoint in any package; Claude and other
  LLMs are never in an order path.
- **Known network hosts only** (R8, R11, R16): every host is in ADR-0003, the CSP and the public-host table.
- **Keyless public sources** (R20): scanning never signs in; optional private keys are read-only and held by a local
  gateway.
- **Closed bars only**: every score, ledger row and paper fill uses the last finished candle.
- **Supply chain** (R1–R3, R9, R24): no secrets in the repo or builds, exact pinned versions, committed lockfiles,
  lifecycle scripts off, SBOM, third-party notices.
- **Acceptance checks cannot disappear** (R14) without an ADR.

## Run the app without building
1. Install **Node.js LTS** once (https://nodejs.org).
2. Unzip `rsL-Confluence-<version>-pwa.zip` from the latest `-web` release (for example `v2.8.0-web`) into a folder.
3. Double-click **`Start-Confluence-Terminal.cmd`** (Windows) or run `./start-confluence-terminal.sh` (macOS/Linux).
   The app opens on `http://127.0.0.1:8770/`, reachable from this computer only. Keep the launcher window open.

Opening `index.html` directly from the folder does not work: the scan worker and the offline cache need http.

## Quick start (developers)
Requires Node 22.5 or later and pnpm 10.34.9. Contributors and AI agents: read `AGENTS.md` first (all changes go
branch → pull request → merge from `main`).
```
pnpm install --frozen-lockfile
pnpm --filter @rsl/confluence-web dev          # browser dev server
pnpm test && pnpm lint                         # kit · engine · measurement · paper · venues · gateway · recorder · MCP · tools
node tools/run-suites.mjs --jobs 1             # the same suites one at a time (pnpm test: CPU-count at a time; list in test:serial)
node tools/release-check.mjs --with-tests      # release checks R1–R25
pnpm --filter @rsl/confluence-web replay -- --symbols BTCUSDT,ETHUSDT --tf 4h --from 2024-01-01   # backtest
pnpm recorder -- --source binance --tf 4h --limit 30 --out ./recorder-data   # headless recorder (docs/recorder.md)
pnpm build:pwa                                 # → dist/rsL-Confluence-2.10.0-pwa.zip (+ .sha256)
pnpm build:desktop                             # Tauri (needs Rust + platform toolchain)
```
Acceptance: build static, serve `apps/confluence/web/out` on `127.0.0.1:8770`, then run
`node tools/e2e/acceptance.cjs` (`--rd7-only --repeat 5` runs just RD-7, five times). Release builds are produced by
`.github/workflows/release.yml`.

## Layout
```
rsl-confluence/
├─ packages/
│  ├─ core/        rsL Core Kit 1.2.0 — changed only by KIT-xxx decisions (KIT-MANIFEST.sha256)
│  └─ adapters/    tauri/ · capacitor/ · web/ — the only place native plugins are imported
├─ apps/confluence/
│  ├─ web/         Next.js 16 static export
│  ├─ desktop/     src-tauri/ (Cargo.toml, Cargo.lock, tauri.conf.json, capabilities/), isolation/
│  ├─ mobile/      capacitor.config.ts (android/ and ios/ are generated in CI)
│  ├─ gateway/     optional localhost gateway for read-only exchange API profiles
│  ├─ recorder/    headless forward-test recorder + optional Telegram/webhook alerts
│  └─ mcp/         read-only Claude connection (MCP stdio server)
├─ docs/           adr/, runbooks/, user-guide/ (en, ar), security-controls.md, …
├─ tools/          release-check.mjs, checks/, e2e/, egress-manifest.json, sbom.mjs, …
└─ .github/workflows/
```

## Docs
- **User guides:** `docs/user-guide/en.md`, `docs/user-guide/ar.md`
- **Architecture decisions:** `docs/adr/` (0001–0023), among them 0003 network allowlist, 0004 personal edition,
  0007 measurement layer, 0010 paper execution, 0014 build protection, 0016 scenarios, 0017 Confluence v2,
  0018 new venues, 0019 cloud backup, 0021 exchange-scan fixes and Gate.io, 0022 chart studies
- **Security:** `docs/security-controls.md` (ASVS 5.0 / MASVS v2.1)
- **Measurement and paper trading:** `docs/measurement.md`, `docs/paper-trading.md`, `docs/asset-classes.md`
- **Recorder and Claude connection:** `docs/recorder.md`, `docs/claude-mcp.md`
- **Runbooks:** release and sign, phone builds, rotate a key, restore from backup, migrate legacy data
- **Translations:** `docs/translation-review.md` (English by default; every other language is a draft until a native speaker certifies it, ADR-0026, ADR-0030)
- **Releases:** `CHANGELOG.md`, `docs/github-platform-releases.md`

## Licence
Personal edition (ADR-0004): © rsLozano, all rights reserved (`LICENSE`). The source is published for reading; no
licence is granted to copy, modify, publish or distribute it without written permission. Third-party components keep
their own licences (`THIRD-PARTY-NOTICES.txt`). Exchange names only identify markets; no affiliation or endorsement.

Created by rsLozano.
