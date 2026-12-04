# ADR-0026 — Languages not certified by a native speaker are hidden by default

**Status:** Accepted (owner, 5 Dec 2026: "switch off other languages except English while the certified reviews are not
done by a native speaker"; option chosen: hidden by default, with a switch).

## Context
Seventeen catalogs are machine drafts or machine-checked; Arabic is owner-approved but has hundreds of strings pending
native review (ADR-0020, ADR-0023). Showing them by default presents unreviewed wording as the product's own. About 40
acceptance checks run the app in other languages and must not be deleted (R14).

## Decision
- A language is **released** when it is English, or its catalog is `CERTIFIED` with a named `@reviewer` and an empty
  `@pendingReview` (`lib/language-gate.ts`). Only released languages are offered in the language menu and the first-run
  wizard; a stored or negotiated language that is not released opens as English. The stored preference is kept.
- **About → Show draft translations (not reviewed by a native speaker)** is a per-device switch (browser storage key
  `rsl-draft-languages`; off by default, and off when storage is blocked). On: all 18 languages, the unreleased ones
  labelled *draft* or *machine-checked*. Off: back to English at once. The change is written to the audit log.
- Certifying a catalog through `docs/translation-review.md` releases it with no code change.
- Acceptance: the existing language checks run with the switch on (set before the page loads); LG-1 … LG-3 check the
  default (English only, a German browser opens in English, the switch on/off and the kept preference).

## Consequences
- The default product is English until native reviews are done; nothing unreviewed is shown unless the owner opts in.
- A release no longer depends on the Arabic review for what users see by default; R25's review rule for release builds
  is unchanged (ADR-0020).
