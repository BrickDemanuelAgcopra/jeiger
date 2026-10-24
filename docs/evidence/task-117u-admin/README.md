# TASK-117u (admin) — evidence

The Super Admin console on the floating glass design (ADR-012 tokens only, no colour added or changed):

- **Backdrop.** `<body>` is `bg-canvas` with `--gradient-uv-glow` and `--gradient-horizon-glow` (the
  preset's ember glow; there is no `--gradient-ember-glow` token) as two fixed, non-repeating layers.
- **Shell.** The sidebar and the top bar are `cardVariants({ variant: 'glass' })` panels inset from the
  page edge with a gap; the sidebar is sticky at the viewport's height and its navigation scrolls inside
  it. The sign-in card and the three gate screens (session unverified, not staff, enrol a second factor)
  are glass panels too.
- **Content.** `Panel` (every titled section in the console: tables, stat tiles, forms) is
  `Card variant="glass"`. A `Panel` drawn inside another (`SettingsScreen`/`FlagStates` under a section's
  panel on Q&A, Talk and Virtual Goods) drops the fill, blur and shadow and keeps the border — the
  `outline` look it had — so there is no glass inside glass. Fields, selects, textareas and code blocks
  keep their solid `surface-*` fills; table rows sit on the panel's glass.
- No accessible name, id, `data-slot`, test id, copy or behaviour changed. The `<html>` element, the
  viewport export and the root layout's header comment are untouched (PR #122 owns them).

## Screenshots

Chromium, a local standalone build (`next build` + `scripts/serve-standalone.mjs`, port 3143) against the
local api-core, signed in as a `super_admin` seeded with `apps/admin/e2e/support/fixtures.ts`
(`seedStaff` with prefix `p117uevidence`, `relaxInternalMfa`; `cleanUpAccounts` and
`restoreInternalMfa` ran after each capture). The colour scheme is Playwright's `colorScheme`
emulation; this build follows the OS preference. Desktop = 1440×900 @1x, phone = 390×844 @2x.

| Folder    | What                     |
| --------- | ------------------------ |
| `before/` | `origin/main` (1301b1ae) |
| `after/`  | this branch              |

Each folder holds `<screen>-<desktop|phone>-<dark|light>.png` for:

| Screen   | Route                             |
| -------- | --------------------------------- |
| `signin` | `/login` (signed out)             |
| `home`   | `/` (Dashboard)                   |
| `list`   | `/businesses/all-pending-claimed` |
| `flags`  | `/system/feature-flags`           |
| `audit`  | `/system/audit-logs`              |

The local database's rows (listings, flags, audit entries) are whatever earlier local runs left; the
operator id in the top bar differs between captures because each capture seeds its own account.

## No glass inside glass

A DOM sweep (Chromium, the same build) visited the 144 routes `e2e/a11y.spec.ts` walks plus `/content/q-a`
and `/content/talk`, and counted elements whose computed `backdrop-filter` is not `none` and whose
background is not transparent, nested inside another such element: **0 on all 146**. Before the nested
rule was added the same sweep found 1 (`/monetization/virtual-goods`: the `SettingsScreen` panel inside
"Who may take part, and what a game earns"). A static source sweep finds the same shape on
`/content/q-a` and `/content/talk` (`SettingsScreen` and `FlagStates` inside a panel); both now report 0.

## Contrast (WCAG 2.x)

Computed from the token source (`packages/config/src/tailwind-preset.ts`) through `@jeiger/config`'s own
oklch → sRGB conversion (CSS Color 4 gamut mapping), 8-bit, with source-over alpha compositing in
gamma-encoded sRGB. Layers, bottom to top: `canvas`; the glow at its **peak** (the gradient's first stop:
dark UV `oklch(0.70 0.19 290 / 0.38)`, ember `oklch(0.70 0.19 42 / 0.5)`; light UV
`oklch(0.76 0.16 291 / 0.18)`, ember `oklch(0.76 0.17 43 / 0.22)`); then `glass` (dark
`oklch(0.17 0.014 45 / 0.62)`, light `oklch(0.99 0.004 70 / 0.72)`). The peaks are upper bounds: the UV
glow is centred above the viewport (85% −15%/−10%) and the ember glow below it (50% 108%/110%), so the
on-screen maximum is lower, and the 18px blur averages the glow further. "Both peaks" stacks the two,
which the geometry never does; it is the worst case. The "no glass" rows are text drawn straight on the
canvas — each page's `<h1>` and description above its panels.

| Theme | Ground                         | Ground sRGB | Token             | Text sRGB | Ratio | AA 4.5   | AA large 3.0 |
| ----- | ------------------------------ | ----------- | ----------------- | --------- | ----: | -------- | ------------ |
| dark  | canvas (no glass)              | `#060302`   | foreground        | `#faf6f3` | 19.13 | pass     | pass         |
| dark  | canvas (no glass)              | `#060302`   | foreground-muted  | `#a59c98` |  7.64 | pass     | pass         |
| dark  | canvas (no glass)              | `#060302`   | foreground-subtle | `#796f6b` |  4.21 | **fail** | pass         |
| dark  | canvas (no glass)              | `#060302`   | link              | `#ffa87b` | 10.90 | pass     | pass         |
| dark  | canvas + UV peak (no glass)    | `#403462`   | foreground        | `#faf6f3` | 10.35 | pass     | pass         |
| dark  | canvas + UV peak (no glass)    | `#403462`   | foreground-muted  | `#a59c98` |  4.14 | **fail** | pass         |
| dark  | canvas + UV peak (no glass)    | `#403462`   | foreground-subtle | `#796f6b` |  2.28 | **fail** | **fail**     |
| dark  | canvas + UV peak (no glass)    | `#403462`   | link              | `#ffa87b` |  5.90 | pass     | pass         |
| dark  | canvas + ember peak (no glass) | `#813817`   | foreground        | `#faf6f3` |  7.84 | pass     | pass         |
| dark  | canvas + ember peak (no glass) | `#813817`   | foreground-muted  | `#a59c98` |  3.13 | **fail** | pass         |
| dark  | canvas + ember peak (no glass) | `#813817`   | foreground-subtle | `#796f6b` |  1.72 | **fail** | **fail**     |
| dark  | canvas + ember peak (no glass) | `#813817`   | link              | `#ffa87b` |  4.47 | **fail** | pass         |
| dark  | glass over canvas              | `#0f0a07`   | foreground        | `#faf6f3` | 18.32 | pass     | pass         |
| dark  | glass over canvas              | `#0f0a07`   | foreground-muted  | `#a59c98` |  7.32 | pass     | pass         |
| dark  | glass over canvas              | `#0f0a07`   | foreground-subtle | `#796f6b` |  4.03 | **fail** | pass         |
| dark  | glass over canvas              | `#0f0a07`   | link              | `#ffa87b` | 10.44 | pass     | pass         |
| dark  | glass over UV peak             | `#251c2b`   | foreground        | `#faf6f3` | 15.19 | pass     | pass         |
| dark  | glass over UV peak             | `#251c2b`   | foreground-muted  | `#a59c98` |  6.07 | pass     | pass         |
| dark  | glass over UV peak             | `#251c2b`   | foreground-subtle | `#796f6b` |  3.34 | **fail** | pass         |
| dark  | glass over UV peak             | `#251c2b`   | link              | `#ffa87b` |  8.66 | pass     | pass         |
| dark  | glass over ember peak          | `#3e1e0f`   | foreground        | `#faf6f3` | 14.02 | pass     | pass         |
| dark  | glass over ember peak          | `#3e1e0f`   | foreground-muted  | `#a59c98` |  5.60 | pass     | pass         |
| dark  | glass over ember peak          | `#3e1e0f`   | foreground-subtle | `#796f6b` |  3.08 | **fail** | pass         |
| dark  | glass over ember peak          | `#3e1e0f`   | link              | `#ffa87b` |  7.99 | pass     | pass         |
| dark  | glass over both peaks          | `#422930`   | foreground        | `#faf6f3` | 12.28 | pass     | pass         |
| dark  | glass over both peaks          | `#422930`   | foreground-muted  | `#a59c98` |  4.91 | pass     | pass         |
| dark  | glass over both peaks          | `#422930`   | foreground-subtle | `#796f6b` |  2.70 | **fail** | **fail**     |
| dark  | glass over both peaks          | `#422930`   | link              | `#ffa87b` |  7.00 | pass     | pass         |
| light | canvas (no glass)              | `#faf6f3`   | foreground        | `#0c0604` | 18.73 | pass     | pass         |
| light | canvas (no glass)              | `#faf6f3`   | foreground-muted  | `#504540` |  8.62 | pass     | pass         |
| light | canvas (no glass)              | `#faf6f3`   | foreground-subtle | `#796f6b` |  4.55 | pass     | pass         |
| light | canvas (no glass)              | `#faf6f3`   | link              | `#d84a00` |  3.99 | **fail** | pass         |
| light | canvas + UV peak (no glass)    | `#ede6f5`   | foreground        | `#0c0604` | 16.52 | pass     | pass         |
| light | canvas + UV peak (no glass)    | `#ede6f5`   | foreground-muted  | `#504540` |  7.61 | pass     | pass         |
| light | canvas + UV peak (no glass)    | `#ede6f5`   | foreground-subtle | `#796f6b` |  4.01 | **fail** | pass         |
| light | canvas + UV peak (no glass)    | `#ede6f5`   | link              | `#d84a00` |  3.52 | **fail** | pass         |
| light | canvas + ember peak (no glass) | `#fbdecf`   | foreground        | `#0c0604` | 15.75 | pass     | pass         |
| light | canvas + ember peak (no glass) | `#fbdecf`   | foreground-muted  | `#504540` |  7.25 | pass     | pass         |
| light | canvas + ember peak (no glass) | `#fbdecf`   | foreground-subtle | `#796f6b` |  3.82 | **fail** | pass         |
| light | canvas + ember peak (no glass) | `#fbdecf`   | link              | `#d84a00` |  3.35 | **fail** | pass         |
| light | glass over canvas              | `#fdfaf7`   | foreground        | `#0c0604` | 19.31 | pass     | pass         |
| light | glass over canvas              | `#fdfaf7`   | foreground-muted  | `#504540` |  8.89 | pass     | pass         |
| light | glass over canvas              | `#fdfaf7`   | foreground-subtle | `#796f6b` |  4.69 | pass     | pass         |
| light | glass over canvas              | `#fdfaf7`   | link              | `#d84a00` |  4.11 | **fail** | pass         |
| light | glass over UV peak             | `#f9f5f8`   | foreground        | `#0c0604` | 18.66 | pass     | pass         |
| light | glass over UV peak             | `#f9f5f8`   | foreground-muted  | `#504540` |  8.59 | pass     | pass         |
| light | glass over UV peak             | `#f9f5f8`   | foreground-subtle | `#796f6b` |  4.53 | pass     | pass         |
| light | glass over UV peak             | `#f9f5f8`   | link              | `#d84a00` |  3.97 | **fail** | pass         |
| light | glass over ember peak          | `#fdf3ed`   | foreground        | `#0c0604` | 18.41 | pass     | pass         |
| light | glass over ember peak          | `#fdf3ed`   | foreground-muted  | `#504540` |  8.48 | pass     | pass         |
| light | glass over ember peak          | `#fdf3ed`   | foreground-subtle | `#796f6b` |  4.47 | **fail** | pass         |
| light | glass over ember peak          | `#fdf3ed`   | link              | `#d84a00` |  3.92 | **fail** | pass         |
| light | glass over both peaks          | `#faf0f0`   | foreground        | `#0c0604` | 17.93 | pass     | pass         |
| light | glass over both peaks          | `#faf0f0`   | foreground-muted  | `#504540` |  8.26 | pass     | pass         |
| light | glass over both peaks          | `#faf0f0`   | foreground-subtle | `#796f6b` |  4.35 | **fail** | pass         |
| light | glass over both peaks          | `#faf0f0`   | link              | `#d84a00` |  3.82 | **fail** | pass         |

### Failures (reported, no colour changed — PRD §12 q1234 is the owner's call)

- **Everything on glass passes AA for `foreground` and `foreground-muted`**, in both themes, even at the
  stacked peaks.
- **`foreground-subtle` misses 4.5:1 in dark on every ground** (4.03 on glass over canvas, 4.21 on bare
  canvas — the palette's own pair) and falls under 3:1 at the stacked peaks (2.70). In light it passes on
  glass over canvas (4.69) and the UV peak (4.53) and misses at the ember peak (4.47) and stacked (4.35).
  The console uses it for, among others, the operator id in the top bar, the em dash in an empty table
  cell and the planned-task tags in the sidebar.
- **`link` in light misses 4.5:1 everywhere** (3.82–4.11 on glass, 3.99 on bare canvas: the palette's
  own pair, as TASK-117s recorded); it clears 3:1. In dark it passes on glass (7.00–10.44) and only
  misses on the bare ember peak (4.47), where no link is drawn.
- **Text straight on the canvas at a glow peak** (each page's `<h1>` and description): dark muted
  4.14 (UV) and 3.13 (ember) — upper bounds, because the UV peak's centre sits above the viewport and
  the ember peak's below it, and page headings sit at the top of the page, far from the ember glow.
