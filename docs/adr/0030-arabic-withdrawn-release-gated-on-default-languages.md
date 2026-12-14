# ADR-0030 — Arabic withdrawn; releases gated on default-visible languages only

**Status:** Accepted · owner (rsLozano), 14 Dec 2026.

## Context
Owner decisions of 14 Dec 2026, verbatim:
- "Drop the Arabic language since no native speaker is available to verify for now."
- "Keep other languages except english turned off while there is no native reviewer is available to certify each language."

Background: ADR-0020 and ADR-0027 let 2.8.0 and 2.9.0 ship only through an owner waiver of release check R25, because the
tier-1 Arabic catalog carries about 950 machine-drafted strings in `@pendingReview` and no native speaker is available.
ADR-0026 (5 Dec 2026) already hides every language that is not CERTIFIED with a named reviewer and an empty
`@pendingReview` (`lib/language-gate.ts`); Arabic has been hidden by default since then. R25 nevertheless still blocked
every release on a catalog nobody sees by default, so it no longer protected users.

## Decision
- **Arabic is withdrawn from the product** until a native speaker reviews its pending strings. `ar.json` stays in the
  repository with its approved strings and its `@pendingReview` list (the history of what was reviewed); right-to-left
  support stays; new strings may still be added to Arabic as drafts and the tier-1 validator rules still apply. Arabic is
  hidden by default exactly like every other uncertified language and appears only with About → Show draft translations.
- **Other languages stay off** (ADR-0026 unchanged): only English is offered by default. Acceptance LG-1 … LG-3 are unchanged.
- **R25 is redefined as the release gate for what users see by default.** In release mode it fails when
  (a) a language offered by default (the rule of `language-gate.ts`, now one shared pure function in
  `apps/confluence/web/src/lib/language-release.mjs`, used by both the app and R25) is not English and not CERTIFIED with a
  named reviewer and an empty `@pendingReview`, or (b) a catalog claims CERTIFIED without a named reviewer, or while
  strings are pending. Strings pending in a hidden catalog are reported as a count and do not fail a release.
- The owner-waiver mechanism (`applyR25Waiver`, `tools/r25-waiver.json`, ADR-0020) keeps working for any future case that
  still fails R25. The 2.9.0 waiver file stays as history.

## Consequences
- 2.10.0 and later releases no longer need a waiver for Arabic. Nothing unreviewed is shown by default, so the gate and
  the product agree.
- The rsL identity standard's 18-language UI is met only with the draft switch on (About → Show draft translations); by
  default the app is English only. README and user guide say so.
- Arabic users get English until Arabic is certified. Pending Arabic strings keep accumulating as drafts; the count is
  shown in the R25 line of every release check.
- **Bringing Arabic or any language back:** a native speaker reviews it through `docs/translation-review.md` (the *Certify
  a language* pull request); `@status: CERTIFIED`, a named `@reviewer` and an empty `@pendingReview` release it with no code
  change, and R25 then checks it as a default-visible language.
