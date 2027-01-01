# ADR-0032 — Office-style shell (title bar, ribbon, File page, status bar) and the new app logo

**Status:** Accepted · owner (rsLozano), 30 Dec 2026 (v2.12 WP53, WP54). Spec:
`docs/superpowers/specs/2026-12-30-v2.12-office-shell-and-logo-design.md`; plan:
`docs/superpowers/plans/2026-12-30-v2.12-office-shell-and-logo.md`.

## Context
Owner requests of 30 Dec 2026: "improve how the app looks /rsl-office-style-shell" (twice) and "include the update of the
app logo, apply this to the entire application". The `rsl-office-style-shell` skill supplies a complete kit (CSS and a
plain script, `window.OfficeShell`) to be copied as it stands; "it changes the appearance and the way in to each command,
never what a command does". The Terminal is a React 19 page (StrictMode on) with Tailwind 4, Radix dialogs and popovers,
and an acceptance suite tied to today's header.

## Decision
- The kit is vendored as `apps/confluence/web/src/lib/office-kit.js` (script) and `apps/confluence/web/src/app/office-kit.css`
  (CSS, imported into `@layer office`; the layer order is `rsl-kit, theme, base, office, components, utilities`, so the kit
  beats Tailwind's preflight and Tailwind utilities on slot content beat the kit). It is mounted once on an empty
  `<div id="office">` that React never re-renders.
- The kit is copied as given except for these recorded changes (marked `ADR-0032 (x)` in the source), to be proposed back
  to the skill after release:
  - **(a) slots.** A command `{ id, slot: true }` renders a placeholder `<div class="o-slot" data-slot="<id>">`; the
    kit creates one node per slot at mount and puts the same node back into the new placeholder on every `render()`
    (and into the tab row for `mount({ tabsSlot })`). A control focused inside a slot keeps focus and caret through
    `render()`. Opening a group's pop-up moves its slot nodes into `#oMenu` (an empty placeholder with the same
    `data-slot` keeps their place) and closing it moves them back, then re-runs `fit()`; when the stored opener was
    replaced by a `render()`, focus returns to `#oBody [data-pop="<index>"]`. Clicks inside
    `[data-ct-popover], [data-radix-popper-content-wrapper], [role=dialog], [role=listbox]` count as inside the shell, and
    clicks on app content inside a slot are left to the app. `Tab` no longer closes a pop-up; focus leaving `#oMenu` for
    somewhere outside those layers closes it (a pointer-down inside them does not count). Arrow keys are left to inputs
    and slot content. The returned api gains `slot(id)`, which returns the slot node (slot commands on a tab not shown
    are not in the document, so the app cannot find them with a query).
  - **(b) ids.** `testid` and `ariaLabel` on a command become `data-testid` / `aria-label` on its button; the pop-up copy
    of a group is rendered without them (`group(g, i, copy)`), so Playwright's strict mode finds one element.
  - **(c) Esc.** The keydown handler returns when `e.defaultPrevented` is true or a `dialog[open]`,
    `[role=dialog][data-state=open]` or `[role=alertdialog]` is present (Radix closes its dialog in a microtask before
    the kit's listener runs).
  - **(d) mount guard.** A second `mount()` returns the first shell (`#office._oShell`).
  - **(e) CSS.** The kit CSS as given, except: the global rules `*`, `html,body`, `body`, `#main` (also inside the 860 px
    media query) and the print rule's `body`/`#main` parts dropped; `button,input,select,textarea` and `:focus-visible`
    scoped under `#office`, `#oFile`, `#oMenu`; `h1`–`h3` scoped under `#oFile`; added `#office,#oFile,#oMenu{font:14px/20px
    var(--o-font)}`, `#status{font-family:var(--o-font)}` and `#office svg,#oFile svg,#oMenu svg{display:inline-block}`
    (Tailwind's preflight makes `svg` block, which pushed the drop-down arrows onto a second line); File rail end colour
    `--o-file-b:#4338CA` (spec "Look").

## Acceptance changes
Every changed assertion is listed here (R14: none removed). New checks: OS-1 … OS-4 (kit fixture), OS-2 (app case), OS-5 (title and status bar), OS-6 (Home), OS-7 (Trade desk), OS-8 (Market and stats), OS-9 (display modes), OS-10, OS-11, OS-15 (File page), OS-4 (app: phone layout), OS-12 (fonts and requests), OS-14 (Expand list and the ribbon store).

| ID | Old assertion | New assertion | Reason |
|---|---|---|---|
| DS-1 | Main screen colours equal the 28 Dec 2026 baseline | Colours re-captured (`tools/e2e/baselines/ds-1.json`); boxes unchanged (93 boxes, 0 differences > 2 px); `@env.fontSubstitutes` adds `Segoe UI Variable Text → Inter` | Colour scope, spec call 6: page `#F5F7FA` → `#F3F6FA`, surfaces, text and accent through the `--o-*` tokens |
| DS-2 | Detail sheet, paper and ledger dialog colours equal v2.7.0 | Colours re-captured (`ds-2.json`); boxes unchanged except the already-excluded glyph key | Colour scope, spec call 6 |
| T-4 | theme-color meta `#F5F7FA` light | `#F3F6FA` light (`#0B1B33` dark unchanged) | The light page is the shell's `--o-bg` |
| HD-1 | Pinned-environment record `fontSubstitutes` "Cascadia Mono → JetBrains Mono" | "Cascadia Mono → JetBrains Mono; Segoe UI Variable Text → Inter" (Arabic keeps "Cascadia Mono → JetBrains Mono": its body stack puts Noto Naskh first) | The interface font stack names Segoe UI Variable Text first (spec "Look"); the boxes are unchanged |
| T-1, ID-8.12a, BLD-9.4-10*, M-10, P-2 (no assertion changed) | — | — | Kept green by presentation fixes: accent link text at full opacity (`text-cyan-300/90` → `text-cyan-300`, 5 places) and the language menu's highlighted row on `bg-zinc-950` instead of `bg-zinc-800` (logo blue on the `--o-line` grey is 4.06:1) |
| (presentation only) Watchlists, Saved scans, Alert inbox, Scoring profile popovers | Open `<section>` absolutely positioned under its toggle in the header | The same section (content, test ids, labels, handlers) rendered in `<body>` inside `<div data-ct-popover>` (`components/shell-popover.tsx`), fixed under its toggle, start-aligned (mirrored in RTL), kept in the viewport, z-index 93; it opens and closes with its toggle as before; Esc with focus in it or on its toggle also closes it (default prevented); it closes when its toggle leaves the screen (another ribbon tab, a closed pop-up group) | The ribbon's groups (`overflow:hidden`) and the pop-up (`#oMenu{overflow:auto}`) would clip it |
| (no assertion changed) About, desktop menu | The desktop menu's about / settings / backup.* items open About at its top | They open About at its section (`menuAboutSection`; backup.* → Backup) after closing the File page; the File page never opens from the menu; R, F1 and ? open nothing while the File page shows (radar `OTHER_OVERLAY` and the Help Centre treat `#oFile:not([hidden])` as an open dialog; a hidden kit `#oMenu` no longer blocks R) | Spec call 2 and Review Focus 3 |
| (owner note) File page end entry | Spec call 2 lists About among the `run` entries | The end entry `about` is a `render` page (logo, brand, build, About-section buttons, contact, credit last), so axe can run "with its last (end) entry selected" (spec Checks); reverse if the owner prefers | A `run` entry can never be selected |
