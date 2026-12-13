# ADR-0029 — Exportable reports (`rsl-report` v1), an integrity checksum, and strategy import

**Status:** Accepted · v2.10 consolidated plan rev 2, item 2 (WP39); owner decision D4; K-Dense audit items P-21 … P-25,
M-2, M-3.

## Context
Forward tests had no export (P-22); the paper journal exported CSV only, with the customer code in the file name and
free-text columns (P-21, P-25). The v2.9 plan deferred shareable strategy files (P-23). The plan asked for "SHA-256 tamper
evidence", which an unkeyed hash stored in the file cannot give: whoever edits the file can recompute it, and no signing
key may be in the repository or the app (P-24).

## Decision
1. **One report schema for both reports:** JSON with `schema: "rsl-report"`, `version: 1`, `kind` (`forward-test` |
   `paper-journal`), `app` (name, version, build), `engine` (engine config id), `createdAt`, `notesIncluded`,
   `disclaimer`, `config`, `pairs`, `dates`, `passRule` (null for the journal), `verdict` (status, and for a forward test
   each part of the pass rule with need / have / ok), the trades or results, and `sha256`. A reader rejects another
   schema or version. The printable HTML is generated from the same object (`lib/report.ts`), self-contained (inline CSS,
   no external host), A4, with the verdict first in a block whose PASS and FAIL forms differ only in colour.
2. **Anonymised by default (D4, M-3):** no workspace/display name, customer code or device data in the content or the
   file name (`reportFileName`, never `exportFileName({ customerCode })`); strategy and forward-test names, journal notes,
   pre-trade reasons and setup tags only with "Include my notes"; money amounts as % of starting equity; prices, pairs,
   dates and rules kept.
3. **Checksum, not proof (M-2):** `sha256` = SHA-256 of the canonical JSON (`stableStringify`: sorted keys, numbers to
   8 significant digits) without the `sha256` field (`lib/report-hash.ts`, a synchronous FIPS 180-4 implementation,
   because `crypto.subtle` is missing in insecure contexts). Reports are written in canonical form, so a number written
   with more precision than the canonical form counts as a change. "Verify a report" says whether the file changed
   since it was made. UI and documentation call it an integrity check, not proof, and advise sharing the checksum
   separately. No key or secret is involved; the app never calls it tamper-proof, signed or proof.
4. **Strategy import (P-23):** the shareable strategy file is the forward-test report, which embeds the strategy.
   `lib/strategy-import.ts` reads it with `JSON.parse` only, checks size (5 MB), schema, version and kind, rebuilds the
   strategy from known fields only — condition parameters from the kind's own parameter names, any other key (own
   `__proto__`, `constructor`, … included) refused; groups deeper than `MAX_DEPTH` refused before validation — and requires
   `validateStrategy` (≤ `MAX_TFS` timeframes, known kinds and parameters checked as own keys, risk limits). Importing only fills the Strategy Lab's editor: no backtest, no trial registration (the trial is
   registered when the owner runs the backtest, as before). Without notes the strategy gets a neutral name.
5. Files are saved through the platform's `saveOrShare` and read through `openFile` (rsL Core Kit, unchanged); no shell
   API is imported outside `packages/adapters`, and no network host is added.

## Consequences
- A report can be checked by a script (schema, version, verdict, checksum) without the app.
- A report shared together with a checksum sent another way shows later edits; a report alone shows only accidental
  changes. A signed report would need a key the app cannot hold (CLAUDE.md) and is not planned.
- The journal report controls appear only when the journal has trades, so the paper dialog at rest keeps its layout
  (DS-2).
- Acceptance RPT-1 … RPT-5 (tools/acceptance-ids.json).
