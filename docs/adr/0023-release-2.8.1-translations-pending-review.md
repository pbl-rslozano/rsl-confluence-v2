# ADR-0023 — Release 2.8.1 with tier-1 translations pending native review (owner waiver)

**Status:** Accepted · owner decision of 3 Dec 2026 · scope: release 2.8.1 only.

## Context
Release check **R25** blocks a release build while the tier-1 Arabic catalog still lists strings in `@pendingReview`.
2.8.1 adds the chart-study strings (ADR-0022) and the Gate.io strings (ADR-0021) to the drafts that 2.8.0 shipped
under ADR-0020, so **409** Arabic strings were pending when this ADR was written. No native review has taken place.

## Decision
The owner decided on **3 Dec 2026** to give release 2.8.1 the same owner waiver as 2.8.0 ("Yes, waive for 2.8.1"):
- nothing is marked CERTIFIED; Arabic keeps its `@pendingReview` list and About keeps showing that strings await
  native-speaker review; the 16 tier-2 catalogs stay MACHINE-CHECKED;
- R25 is not removed or weakened: `tools/r25-waiver.json` names version **2.8.1** and this ADR, and the release check
  prints `WAIVED` with the pending count. The rule and the waiver format are those of ADR-0020.

## Scope
Release **2.8.1** only. For any later version R25 blocks again unless the owner records a new decision.

## Consequences
- Arabic users see machine drafts for the new strings, marked as awaiting review in About.
- The waiver for 2.8.0 is replaced in `tools/r25-waiver.json` (a waiver names one version); ADR-0020 stays as the
  record of the 2.8.0 decision.

## How to remove
Have the Arabic strings reviewed (`docs/translation-review.md`), clear `@pendingReview`, and delete
`tools/r25-waiver.json`.
