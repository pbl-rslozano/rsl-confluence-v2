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
    of a group is rendered without the test id (`group(g, i, copy)`), so Playwright's strict mode finds one element. The
    copy keeps the `aria-label` (spec call 1 (b) said "without them"): the original sits in a `display:none` group while
    the pop-up is open, so the name is never doubled, and without it a phone user would hear "4 hours" instead of
    "Timeframe: 4 hours".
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
  - **(f) Phones fold the ribbon.** At 860 px and narrower an "Always show ribbon" choice shows as "Show tabs only": the
    ribbon rests folded and a tap on a tab drops it over the page (the kit's own tabs-only behaviour); the stored choice is
    kept for wider windows, a double tap on a tab does not switch modes, and the ribbon options (kit and View tab) offer
    only "Show tabs only" and "Full-screen mode" there. Reason: with the 48 px phone targets the shell had four 48 px rows
    (title, tabs, quick row, ribbon) where the old phone header had three, and FG-2's I-2 (the list keeps at least 3 whole
    rows with the market context strip open at 390 × 844) failed with 2; the quick row keeps Refresh, Auto, alerts, Ledger
    and Paper one tap away. On phones (< 640 px) the status bar's 12 px text also sits on 14 px lines with the build stamp
    wrapping beside the credit (credit still last).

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
| completeFirstRun (helper) | Waits for `header .rsl-brand-host .rsl-brand` | Same (the shell's title bar is a `<header>`), and waits for `#office .o-tabs` | Cut-over (Task 11) |
| ID-6.3b | Latin digits in `header` text | Latin digits in `#office [data-slot=tabs]` (the stats) | The counts moved to the tab row |
| ID-8.x (context line) | `header bdi` first | `#office [data-slot=ws] bdi` | The workspace name is in the title bar |
| ID-8.3, ID-8.3b | Meta colour on the first opaque ancestor background | Same, reading the first stop of a gradient background (the navy title bar) | The title bar is a gradient |
| ID-8.3c | Light theme: app bar light, wordmark dark-ink gradient (ADR-0011) | Title bar navy in both themes, wordmark light on navy, ≥ 4.5:1 | Spec "Look" (cross-reference ADR-0011) |
| ID-8.11 | Tab reaches header controls (Refresh) and rows; language menu Enter/Esc | Tab reaches the title-bar language menu, the File tab, the selected tab and the rows; ArrowRight/Left between tabs, ArrowDown into the ribbon, Enter opens a ribbon menu, Esc closes it with focus back; outline ≥ 2 px; language menu Enter/Esc | Shell keyboard model |
| L-1 | header, list toolbar, footer, About/Paper/Ledger in 18 languages | title bar and ribbon (every tab), File page, list toolbar, status bar, About/Paper/Ledger | The header's controls moved |
| T-1 | Axe colour contrast at 390/1366 px, both themes | Also on the File page with its end entry selected | Spec Checks |
| T-2 | No dark block in the light theme (header included) | The navy title bar, reveal strip and File rail excepted (navy/blue by design) | Spec "Look" |
| T-4 | (Task 3) | — | — |
| FG-1 | One chip ending the counts row (`div.border-t`), row height = stat + 8 px, telemetry never truncated | One chip ending the stats in the tab row (`#office [data-slot=tabs]`), one line ≤ 32 px, the telemetry may truncate keeping its title; the Market tab's Fear & Greed command has no `fng-toggle` test id; below 861 px the chip may sit in the sideways-scrolling stats line | Spec call 3 |
| OF-1 | Picks Bybit Perpetual in `header [role=combobox]` nth(1); waits for the text in `header` | `ribbonPick(source, "Bybit Perpetual")`; waits for it in `rb-source`'s name | Selects became ribbon menus |
| RD-1, RD-3, RD-6 | Radar tab outside header/main/footer; panel below `header` | Outside `#office`/main/`#status` (and header/footer); panel below `#office` (radar-panel.tsx measures `#office`) | The shell is taller than its title bar |
| M-20, M-21 | Expand list hides `header`; `footer` pinned | Expand list = the shell's full-screen mode (`#office.auto`, `.o-in` hidden); `#status` pinned | Spec call 7 |
| M-22 | 390 px: header ≤ 260 px with More controls closed; secondary controls behind More controls | 390 px: compact title bar with the language menu; Find's pop-up reaches Filter, Watch, Watchlists, Saved scans; the quick row shows Refresh, Auto, alerts, Ledger, Paper; `#office` ≤ 260 px (209 px measured) | Spec call 4 |
| BLD-9.4-9-* | `header button/combobox/input/a` ≥ 47.5 px on phones | `#office`/`#status`/`#oMenu` controls and `.rsl-touch` ≥ 47.5 px (inputs by height); the Fear & Greed chip excepted (it was outside the old header; FG-2 owns its size) | Spec call 4 |
| HD-1 | Two-line header control ribbon (rows, names, theme cycle, tooltips, 1024 px boxes) | Title bar 40, tabs 32, ribbon 44 single / 96 classic; every tab's commands by name in tab/group order (folded groups read from their pop-up); no ribbon overflow at ≥ 1366 px en, scrolling at 860 px; 1024 px `#office` control boxes and 1024/390 px `#office` heights equal values captured on the cut-over build (`HD1_SHELL`); long workspace name never overflows the title bar | Spec Constraints |
| DS-1 | Baseline 28 Dec 2026 (header 116 px, footer 22 px, 93 boxes) | Baseline re-captured after a box-by-box diff: `header` = `#office` 116 px (40 + 32 + 44) at 1366 single line, footer = `#status` 24 px (was 22), main/list/table 1 px lower, columns and rows unchanged, 88 boxes (24 ribbon controls vs 29 header controls); DS-2 unchanged | Spec call 3 |
| OS-6 | (new) old selects' options read live without the flag | The options captured from the v2.11 header on 8bdd9c9 (`OS6_OLD_OPTIONS`) | The old header no longer exists |
| S-*, W-*, A-*, M-8, P-*, SP-*, FT-*, TOUR-*, HSW-*, SM-*, HELP-*, PV-*, CB-*, LG-*, RD-7 and others | Header controls by role name (Saved scans, Watchlists, Alert inbox, Scoring profile, Filter table, Signal ledger, Paper, Refresh, reversal alerts); About; Private API; help-open; theme radios / cycle; header selects | The same names through `shellLoc`/`shellShow` (shows the ribbon tab, opens a folded group's pop-up); About and Private API from the File page (`openAboutDialog`); help-open from File › Info (`openFileInfo`; focus returns to the File tab, TOUR-4, HSW-1 and HELP-1 assert `#oFileTab`); theme from View › Theme (`chooseTheme`); selects through `ribbonPick`; scan-idle waits on `.ct-app-shell[data-scanning]` (`shellIdle`, fails without the app shell) | Cut-over; every helper throws when its control is missing |
| FG-1 | "Covered" counted every element whose box met the chip | Only the painted part (clipped by a truncating ancestor in the row, e.g. the telemetry's `overflow: hidden`) counts; the chip may sit past the edge below 861 px (sideways-scrolling stats line) | The tab row truncates the telemetry (spec call 3) |
| FG-2 | Panel below the counts row (`div.border-t`); phone hit test where the chip sits | Panel below `#office`; on a phone the chip is scrolled into view in its sideways line before the hit test; the chip still looks ≤ 17 px with a ≥ 24 px hit box and the list keeps ≥ 3 rows or 40 % (unchanged) | The chip sits in the shell's tab row / quick-row line |
| OS-4 (app) | (new in Task 10) every phone control ≥ 48 px | Also: the ribbon rests folded (tabs only) and a tab tap drops it; the Fear & Greed chip is excepted from 48 px (FG-2 owns its size) | Kit change (f) |
| HD-1 (re-capture) | 1024 px chip box 962 (ar 1); 390 px `#office` 209 px | 953 (ar 12) after the 1024–1279 px compact stats; 152 px with the phone ribbon folded (kit change (f)) | FG-1 and FG-2 fixes |
| ID-8.1a, ID-8.1b | Brand order monogram → rsL → App → by rsLozano → build inside `.rsl-brand` | Title bar order logo (icon slot) → rsL → App → by rsLozano → build, the logo left of "rsL" in LTR; same DOM order in RTL | Amendment A1: the new logo replaces the monogram |
| ID-8.8a | 3D monogram renders (WebGL canvas) or static fallback in About | About's animated logo SVG is present, its intro animation runs (or reduced motion), and no monogram is left | Amendment A1 |
| ID-8.8d | WebGL off: About shows the static monogram, no canvas | Reduced motion (WebGL off): About's and the title bar's logos show finished, `getAnimations()` empty, no canvas | Amendment A1 |
| ID-8.9 | 20 About cycles: no WebGL context exhaustion or leftover canvases | Same cycles: no WebGL warnings or canvases, logo node count unchanged, no animation left on a detached node | Amendment A1 |
| `completeFirstRun` | Waits for `header .rsl-brand-host .rsl-brand` | Waits for the title bar's logo `header.o-title [data-slot="icon"] .ct-app-logo svg` | Amendment A1 |
| OS-4 (app) | (as above) | Also: every title-bar control lies fully inside the viewport (owner report, 2 Jan 2027: the language button was cut at 390 px; fixed by the title bar's brand block no longer carrying the monogram) | Owner report |
New checks (Task 12): OS-3 (app), OS-6b (≥ 10 full rows at 1366 × 768), OS-6c (test ids unique with pop-ups open), OS-13 (Arabic).

New icons (Task 14, WP54): the app icon comes from `docs/brand/logo-2026-12/` (owner-approved masters). Web, desktop,
Android and iOS icons are regenerated from them (`gen-icons.mjs`, `tools/gen-native-icons.mjs`; native tile `#EEF3FF`);
`public/brand-mark.svg` is removed (no other user). Release check R13 is unchanged: `tools/check-icons.py` measures a
margin of 0.194 on the new launcher fixture against its limit of more than 0.157, so no threshold moved. New check IC-1
(manifest colours, every manifest icon at its declared size, SVG favicon = the new icon).

Flat icon (Task 14b, owner Amendment A1, 2 Jan 2027): the masters lose the tile gradient (solid `#EEF3FF`) and every
generated icon is re-rendered from them; the inline icon (`app-icon.ts`) is flat too. New check ICON-FLAT (no gradient in
the shipped icon SVGs; each PWA/home-screen PNG shows one solid `#EEF3FF` tile at its inner corner samples). R13 unchanged
(same artwork, same margin).

Amendment A1 (Task 15b, owner, 2 Jan 2027): the rsL monogram graphic is no longer rendered — the brand block keeps the kit's
words and shows the new logo in the monogram's place (`BrandBlock`; `logo={false}` in the title bar, whose icon slot holds
the logo); About's 3D monogram (`Monogram3D.tsx`, the app's only three.js user) is removed, so three.js is no longer in the
bundle. The logo animates with CSS only (`AppLogo`, `.ct-app-logo`): intro on mount (title bar once per load, About,
splash), bars pulse while a scan runs, hover or click replays in the title bar; reduced motion shows the finished logo.
`packages/core` is untouched. New checks LOGO-2 (bars pulse only while a scan runs) and LOGO-3 (reduced motion: no
animation at load, while scanning or on hover).
