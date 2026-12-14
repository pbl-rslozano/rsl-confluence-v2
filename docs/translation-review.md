# Translation review — status and certification (v2.5)

> **v2.9 (owner decision, 5 Dec 2026):** until a language is **CERTIFIED** by a named native-speaking reviewer with an
> empty `@pendingReview`, the app does not offer it: English only by default (`lib/language-gate.ts`). The per-device
> switch **About → Show draft translations (not reviewed by a native speaker)** shows the others, labelled. Certifying
> a catalog through the process below releases it automatically. ADR-0026.

> **Arabic withdrawn; releases gated on what users see (owner decision, 14 Dec 2026, ADR-0030).** "Drop the Arabic language
> since no native speaker is available to verify for now." Arabic is withdrawn from the product until a native speaker
> reviews its pending strings: it stays in the repository (approved strings, `@pendingReview` list, right-to-left support)
> and is hidden by default like every uncertified language. Release check **R25** now fails a release only when a language
> *offered by default* is not English and not CERTIFIED with a named reviewer and an empty `@pendingReview`, or when a
> catalog claims CERTIFIED without a named reviewer; strings pending in a hidden catalog are reported as a count and do
> not block. To bring Arabic or any language back, a named native speaker certifies it with the process below. Since
> ADR-0030 a tier-1 catalog may be CERTIFIED (reviewer, GitHub login, date and hash as for any language) once its
> `@pendingReview` list is empty; the validator rejects a tier-1 CERTIFIED with strings still pending. The app and R25 read
> the same raw catalog metadata.

English (source) is **APPROVED**; Arabic was owner-approved for its reviewed strings and is now withdrawn (see above). The other 16 languages (ja, fil, bn, ur, ru, hi, zh, ko, id, ms, tr, fr, de, es, pt, it) are **MACHINE-CHECKED** as of v2.5: they pass every automated check, but no native speaker has reviewed them yet. The app shows each language's real state in the language menu and in About.

| Status | Meaning | Who sets it |
|---|---|---|
| APPROVED | Source (en), or the tier-1 catalog (ar) with its owner-approved strings — hidden by default while strings are pending or until it is CERTIFIED | Owner |
| CERTIFIED | A named native-speaker reviewer approved the catalog in a GitHub pull request | Reviewer's approval; CI enforces it |
| MACHINE-CHECKED | All automated checks pass (below); not a human review | Developer, after the checks pass |
| DRAFT | Not yet machine-checked | — |

**Tier-1 drafts pending review (v2.8, final review I-1).** A tier-1 catalog (ar) never shows English: every string is translated, except the keys in `TIER1_SAME_AS_EN` (tickers and technical tokens such as `PSR`, `SHA-256 {sha}`). New or changed strings get an Arabic machine draft and their key goes into the catalog's `@pendingReview` list. The catalog stays APPROVED for its reviewed strings, and About shows *withdrawn until reviewed — N strings await native-speaker review* (ADR-0030). The validator rejects an English-identical tier-1 string and a malformed list (unknown, metadata or repeated keys; any list on a tier-2 catalog). Release check **R25** (ADR-0030) fails a **release** only for a language that is offered by default or claims CERTIFIED; a non-empty list on a hidden catalog (Arabic) is only counted. CI passes `--release` only on release builds (version tags, manual dispatch, `[release…]` commits on main); a merge run only reports the count. After the native reviewer passes a string, remove its key from `@pendingReview`. **Owner waiver (ADR-0020, 17 Nov 2026; kept for any future case):** 2.8.0 shipped with the Arabic v2.8 strings still pending; R25 still counts them and passes a 2.8.0 release only as `WAIVED`, on `tools/r25-waiver.json` (owner, date, reason, and `version` equal to the app version) whose ADR exists, names that version and says "owner waiver". The waiver only matters while R25 fails; deleting it, or any other version, re-blocks a release. The file `tools/r25-waiver.json` still names 2.9.0 and is **live while the root version is 2.9.0** (ADR-0030): a waivable R25 failure in a `--release` run passes as WAIVED until the version moves to 2.10.0, when it is retired or replaced. It never covers a CERTIFIED claim without a named reviewer or an uncertified language offered by default.

**LanguageTool (informational, 2.8.0, owner decision 17 Nov 2026).** Workflow `languagetool`
(`.github/workflows/languagetool.yml`; pull requests that touch the catalogs, and manual dispatch) runs LanguageTool
**locally on the CI runner** over the catalogs for ar, de, es, fr, it, ja, pt (pt-BR), ru, zh, fil (checked as Tagalog,
`tl-PH`) and en. `tools/languagetool-check.mjs` extracts the strings, leaving out ICU placeholders (`{name}`; plural and
select keep their `other` text) and brand strings and the build stamp (never translated), and runs the LanguageTool
command line on each catalog. The job summary and the `languagetool-report` artifact list, per catalog, the strings
checked and the matches by rule category. It is informational: `continue-on-error`, never a required check, not part of
the release workflow or the release checks, and it never sets or changes a catalog status. Its matches are hints for the
native reviewer, not a review.
- **Pinned:** LanguageTool 6.6, SHA-256 `53600506…14d11631` (full value and source in `tools/languagetool.lock.json`;
  verified with `sha256sum -c` before use), Java 21 (Temurin) via `actions/setup-java` pinned by commit SHA. Only the Java
  major version is pinned; the patch release floats with what setup-java resolves for "21" (review M8, accepted for a
  CI-only informational check).
- **Download host (CI only):** `languagetool.org` (`https://languagetool.org/download/LanguageTool-6.6.zip`), fetched by the
  CI runner only. No remote LanguageTool API is used, and the app gains no host (ADR-0003 unchanged).
- **Licence:** LanguageTool is LGPL-2.1-or-later. It is a CI tool only: not a dependency, not in any bundle, installer,
  SBOM or third-party notice, so the shipped-component licence policy (R24) does not apply to it.

**Automated checks (every push and pull request):** key parity with English, ICU argument names, CLDR plural categories, protected brand/technical tokens, status rules, the **safety lock** (`tools/i18n-safety-lock.json`: `paper.banner` and `status.disclaimer` cannot change without a reviewed lock renewal), and acceptance **L-1** (all 18 languages at 390 px and 1366 px: header, list toolbar, footer, About/Paper/Ledger dialogs — no clipped labels, no raw placeholders). LLMs, including Claude, may help reviewers but never set CERTIFIED.

**How to certify a language:** open a pull request with the *Certify a language* template (`.github/PULL_REQUEST_TEMPLATE/certify-language.md`). The reviewer works through the checklist below and approves the PR. The author sets `@status: CERTIFIED`, `@reviewer` (full name), `@reviewerGithub` (the reviewer's GitHub login), `@certifiedAt` and `@certifiedHash` (`node apps/confluence/web/scripts/catalog-status.mjs hash <lang>`).

**What CI enforces** (workflow `i18n-certification`, re-run on every push and every review): compared with the PR base, a catalog that is newly certified, or a certified catalog whose messages or `@reviewer*`/`@certified*` fields changed, needs an approval from its `@reviewerGithub`; a renewed safety-lock entry (`tools/i18n-safety-lock.json`) needs that reviewer for a certified language, otherwise any collaborator other than the author. An approval counts only if it is the reviewer's latest decision, is on the PR's head commit (a push after approval needs a fresh approval), and comes from a repository owner, member or collaborator who is not the PR author — so add each reviewer as a collaborator (read access is enough). Setting a catalog back to MACHINE-CHECKED needs no approval.

## Reviewer checklist (legacy notes, still valid)

Missing keys fall back to English, never to raw keys (acceptance ID-8.7c).

**Reviewer task:** check the items below in the certification pull request (see above).

| Item | Keys | What to check |
|---|---|---|
| "Confluence" | `ctx.page`, splash/about strings | Brand words stay Latin and untranslated (*rsL*, *Confluence Terminal*, *by rsLozano*). Some drafts used local loanwords in descriptive text — keep or replace consistently. |
| Audit "Head" | `about.auditHead` | Means the latest entry of the hash chain (ja ヘッド, ko 헤드, zh 链头, de Kettenkopf, tr Son kayıt). Prefer a plain "latest entry" if the literal reads oddly. |
| "Identity" | `about.identity`, `about.editIdentity` | Means the workspace/operator profile, not a legal ID (ko 프로필; ja 識別情報 may read as "identification data"). |
| B / N / S column | `col.bns` | Initials for Bullish / Neutral / Sell votes; three short, distinct letters per language (ar ص / م / ها). |
| Strength badges | `sig.strong`, `sig.moderate`, `sig.weak` | Japanese uses single characters 強 / 中 / 弱 — confirm they read naturally in "買い · 強". |
| Plurals | `ctl.alerts`, `stat.*` | Arabic `one`/`two` forms now carry the numeral (`تنبيهات الانعكاس: #`) so the badge number is in the accessible name; check other languages read naturally with the numeral. |
| New key | `row.openDetails` | Added in 2.1 ("Open details", screen-reader text on each asset button). |
| v2.2 keys | `ac.*`, `ledger.*`, `detail.*`, `scan.rateLimited`, `ctl.ledger*`, `ctl.assetClass` | 59 strings for asset classes, the signal ledger and the detail panels. Check finance terms: "hit rate", "edge", "profit factor", "rank IC", "PSR", "basis points (bp)"; and that "underlying closed" is short enough for a badge. |

| v2.3 ledger keys | `ledger.window*`, `ledger.trials`, `ledger.snapshots`, `ledger.measuredSlip`, `ledger.storage*`, `ledger.persistBtn`, `ledger.export*`, `ledger.ci`, `ledger.dsr`, `ledger.bench*`, `ledger.excessBtc`, `ledger.gate{Dsr,Shuffle,Momentum,Prereg}`, `ledger.prereg*`, `ledger.import*` | 27 strings for research hygiene. Check "deflated Sharpe", "label shuffle", "pre-registration", "decision date", and that the pre-registration status says the hypothesis **cannot be changed**. |
| v2.3 detail keys | `detail.context`, `detail.rs`, `detail.beta`, `detail.htf`, `detail.td`, `detail.mev`, `detail.basis`, `detail.pinned`, `detail.split`, `detail.earn` | 10 short labels; "(logged, not scored)" must keep that meaning. |
| v2.3 paper keys | `paper.*` (127 strings) | The banner "simulated, no orders are sent" must keep that meaning **exactly** in every language — it is a safety statement. Risk-rule texts (`paper.rule.*`) must say what blocked the trade. |

No regulatory or legal wording in this app. The disclaimer "analysis tool, not financial advice" must keep that meaning exactly.
