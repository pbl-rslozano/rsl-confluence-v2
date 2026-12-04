# ADR-0025 — Alerts are information only; the live-bot option is reserved, not built

**Status:** Accepted (owner, 4 Dec 2026: "select 1 but reserve the option for later build" — paper and notifications
only) · v2.9 plan WP36.

## Context
The owner wants strategies that can feed alerts or bots. The fixed rules say paper trading only: no exchange order
endpoint anywhere, and Claude or another LLM is never in an order path. Owner decision of 4 Dec 2026: build alerts
(in-app, Telegram, a signed webhook) now, and **reserve** live bots for a later build.

## Decision
- **Alert me** is offered on a saved scan's filters, on a strategy's entry and on a chart read's regime. One definition
  (`lib/alert-rules.ts`) is evaluated the same way by the app on each scan and by the recorder on each cycle: closed
  bars only, higher timeframes without look-ahead, and an **edge** (true now, false on the bar before; a regime tag that
  changed). Never a vote; the engine id is unchanged.
- **Strategy alerts are gated** by the strategy's forward test (WP35): available once it passed; before that only through
  the owner's explicit, confirmed override, which is recorded on the test and on the alert rule.
- **Channels.** *In-app inbox*: written by the app (store `workspace-inbox`, the same store the recorder's inbox is
  imported into). *Telegram* and *webhook*: sent **only by the recorder** (ADR-0008), configured only in its environment
  (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ALERT_WEBHOOK_URL`, `ALERT_WEBHOOK_SECRET`). The browser app never contacts
  Telegram or a webhook and never stores those settings. The rules reach the recorder as `workspace-rules.json`
  version 2, which carries no secret.
- **Signed webhook.** With `ALERT_WEBHOOK_SECRET` (≥ 16 characters) every webhook body is signed: `x-rsl-timestamp` and
  `x-rsl-signature: sha256=HMAC-SHA256(secret, "<timestamp>.<body>")`. Payload schema 1 always carries
  `"execution": "none"` and no order field (no quantity, size, price or leverage).
- **No new host.** The Telegram host and the owner's own webhook host were already allowed at runtime by ADR-0008; the
  web app adds no request (R8 unchanged).

## Reserved: the live-bot option (not built)
A later build that turns an alert into an exchange order would need, at least:
1. an **owner ADR** that supersedes the paper-only rule for named exchanges, with the risk limits that bind it;
2. a change to **release check R12** (no order endpoint) that allows exactly those endpoints in one isolated adapter;
3. a **separate signed channel** (its own key, never the alert webhook's secret), with replay protection, so an alert
   payload can never be read as an order;
4. a **kill switch** and daily loss limits enforced outside the strategy, plus paper-identical sizing;
5. no Claude or LLM in the order path.
Until such an ADR exists, `"execution": "none"` is the only value the payload schema allows.

## Consequences
- Alerts can reach a phone (Telegram) or the owner's own automation (webhook) while the terminal is closed, through the
  recorder, with the same answers the app shows.
- The gateway's **Deploy active rule** keeps writing version 1 files; version 2 rules are placed as a file (a later
  build may extend the gateway).
- Arabic texts for the new strings are drafts pending native review (ADR-0020 process).
