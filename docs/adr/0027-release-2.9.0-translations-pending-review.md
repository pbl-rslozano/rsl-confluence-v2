# ADR-0027 — Release 2.9.0 with tier-1 translations pending native review (owner waiver)

**Status:** Accepted · owner decision of 5 Dec 2026 · scope: release 2.9.0.

## Context
Release check **R25** blocks a release build while the tier-1 Arabic catalog still lists strings in `@pendingReview`.
2.9.0 adds the strings of the condition engine, scanner filters, chart read, Strategy Lab, forward tests, alerts and the
language switch to the drafts that 2.8.2 shipped under ADR-0023, so **668** Arabic strings were pending when this ADR was
written. No native review has taken place. Since ADR-0026 (5 Dec 2026), Arabic and every other uncertified language are
hidden unless the per-device switch "Show draft translations" is on.

## Decision
The owner decided on **5 Dec 2026** to give release 2.9.0 an owner waiver ("Yes, waive for 2.9.0"):
- nothing is marked CERTIFIED; Arabic keeps its `@pendingReview` list and is labelled a draft; the 16 tier-2 catalogs
  stay MACHINE-CHECKED; by default the app shows English only (ADR-0026);
- R25 is not removed or weakened: `tools/r25-waiver.json` names version **2.9.0** and this ADR, and the release check
  prints `WAIVED` with the pending count. The rule and the waiver format are those of ADR-0020.

## Scope
Release **2.9.0** only. For any later version R25 blocks again unless the owner records a new decision.

## Consequences
- Users see English by default; the drafts appear only when they turn them on in About, labelled as drafts.
- The waiver for 2.8.2 is replaced in `tools/r25-waiver.json` (a waiver names one version); ADR-0023 stays as the
  record of the 2.8.1/2.8.2 decision.

## How to remove
Have the Arabic strings reviewed (`docs/translation-review.md`), clear `@pendingReview`, and delete
`tools/r25-waiver.json`.
