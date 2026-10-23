- [x] TASK-004b · 2026-09-06 · CLAUDE.md (Frontend, Dependencies) · PDD §2, §7, §8.3 · Feature map §0, §5, §6, §9, §11, §12, §38 · PRD §12 (gains question 9) · 66 files, listed below · design system imported from Claude Design; `pnpm --filter @jeiger/ui build|lint|typecheck|test` green (80 tests, 25 story snapshots, axe clean on every story); Storybook renders the consumer-web kit from fixtures in both themes; grep test proves the token file is the only place colours and lengths are defined; lint/typecheck/test/format green across all 11 workspace tasks

  **What was imported.** Claude Design project `411fa410-99a3-4930-866b-3f80064b90e5`, read through the
  `DesignSync` MCP (`/design-login`). Files read: `styles.css` · `tokens/{fonts,colors,typography,spacing,effects,base}.css`
  · `components/_load.js` · `components/core/{Icon,Wordmark,Button,IconButton,Badge,Tag,Avatar}.jsx` ·
  `components/forms/{Input,Select,Checkbox,Switch,Tabs,Radio}.jsx` ·
  `components/overlay/{Dialog,Toast}.jsx` · `components/commerce/{Card,ProductCard,MasonryGrid,CostShareTable}.jsx`
  · `ui_kits/_data.js` · `ui_kits/consumer-web/{index.html,ConsumerWebApp.jsx,README.md}`. Three further
  kits were read for the components the task names that exist only as kit compositions — the business/venue
  result card, the event card and the invitation-form pieces: `ui_kits/event-form/EventFormApp.jsx`,
  `ui_kits/invitation-form/InvitationFormApp.jsx`, `ui_kits/consumer-mobile/ConsumerMobileApp.jsx`.
  Nothing was written back to the project.

  **Tokens — one typed source, generated CSS** (`packages/config`)

  - **`src/tailwind-preset.ts`** (new, ~740 lines) is now the single place any colour, size, radius,
    shadow or motion value is written: the ember/uv/regolith ramps, the dark and light semantic maps, the
    type scale and composite roles, spacing, radii, control heights, depth, blur, 3D, motion, atmosphere
    and the masonry defaults. `buildPresetCss()` emits the stylesheet deterministically.
  - **`tailwind/preset.css`** is regenerated from it by `scripts/emit-preset-css.mjs`, wired into `build`.
    Committed, because Tailwind v4 resolves `@import` before any JavaScript runs. A test compares the
    committed file to `buildPresetCss()`, so a hand-edit fails rather than silently forking the values.
    Added to `.prettierignore` — `pnpm format` reformatting a generated file would fail that same test.
  - **Two-level indirection replaces TASK-002's one:**
    `--color-surface: var(--jeiger-surface, var(--jg-surface))`. `--jg-*` is the theme value the light
    blocks reassign; `--jeiger-*` is the Central Settings override (feature map §38) and sits _outside_
    those blocks, so a brand override now survives a light/dark flip. Under TASK-002 the theme blocks
    reassigned the same property the CMS writes, and clobbered it.
  - Every namespace was **verified against the installed `tailwindcss@4.3.3` CLI before use**, not assumed:
    `--color-*`, `--text-*` + `--text-*--line-height`, `--leading-*`, `--tracking-*`, `--font-*`,
    `--font-weight-*`, `--radius-*`, `--shadow-*`, `--inset-shadow-*`, `--blur-*`, `--ease-*`,
    `--perspective-*`, `--animate-*`, `--breakpoint-*`, `--container-*`, `--spacing`, `@utility`, and
    `duration-(--custom-prop)` / `h-(--custom-prop)` / `bg-(image:--custom-prop)` for the values that have
    no namespace of their own.

  **Components** (`packages/ui/src/components/`) — 23 ported, 5 P03 primitives extended in place
  (`Button`, `Card`, `Dialog`, `Tabs`, `Toast`), none duplicated. New: `icon` `wordmark` `icon-button`
  `badge` `tag` `avatar` `input` `select` `checkbox` `switch` `radio-group` `masonry-grid` `product-card`
  `cost-share-table` `app-header` `search-bar` `filter-bar` `business-card` `event-card`
  `invitation-summary` `invitation-decision-bar` `counter-proposal-panel` `invitation-outcome`, plus
  `lib/money.ts` (integer minor units — no float ever represents an amount) and `src/tokens.ts`.

  **Fixtures** `src/fixtures/consumer-kit.ts` — `ui_kits/_data.js` as typed ESM, reachable only through
  `@jeiger/ui/fixtures`. `test/fixtures.test.ts` fails if it ever reaches the barrel.

  **Reference implementation** `pnpm --filter @jeiger/ui storybook` (Storybook 10.6.0, react-vite,
  addon-a11y, telemetry off). Six story files; `Kits/Consumer web → MasonryHome` is
  `ui_kits/consumer-web/index.html` rebuilt from the package's own components and fixtures. A `data-theme`
  toolbar renders every story in both themes.

  **Verification executed**

  - `pnpm --filter @jeiger/config test` → 46 passed (2 files): preset compiles under the real Tailwind CLI;
    committed CSS matches `buildPresetCss()`; both indirection layers, the composite type roles and the
    `@theme static` values survive; reduced motion collapses at the token level; no third-party font request.
  - `pnpm --filter @jeiger/ui test` → **80 passed (7 files), 25 snapshots**. Includes 25 story DOM snapshots
    and 25 `axe-core` audits, all clean.
  - `pnpm --filter @jeiger/ui build-storybook` → "Storybook build completed successfully". The compiled
    sheet carries `--color-brand: var(--jeiger-brand, var(--jg-brand))`, `type-h1`, `type-label`,
    `jg-masonry`, `jg-tilt`, `jg-menu-item`, `rounded-button`, `backdrop-blur-glass`, `shadow-glow-uv`,
    `perspective-scene`, the `[data-theme=light]` block and the `prefers-reduced-motion` block (66 KB).
  - **Browser check** at 1500×1000 against the dev server, both themes: the glass sticky header, ⌘K search,
    Date Mode switch, ember hero, filter chips and the masonry all match the imported kit. Hover reveals
    Share / Visit Site / More and hides the Featured badge; the meatball opens Like · Wishlist · Rate ·
    Gift this · Create Event ▸ Meetup Event / Date Event; the Create Event dialog renders segmented
    Meetup/Date tabs, the theme chip, venue/date/participant fields, the scheme radio row and the
    apportionment table — $48 product + $24 venue = $72.00 split 40/30/30 as $28.80 / $21.60 / $21.60.
  - Root: `pnpm lint` 9/9 tasks, 0 warnings 0 errors · `pnpm typecheck` 11/11 · `pnpm test` 11/11
    (config 46, contracts 63, api 85, ui 80 = **274 tests**) · `pnpm format:check` clean.
  - `pnpm outdated -r` → nothing outdated. New dependencies pinned exact:
    `storybook` `@storybook/react-vite` `@storybook/addon-a11y` 10.6.0 · `vite` 8.2.2 · `axe-core` 4.13.0 ·
    `tailwindcss` / `@tailwindcss/cli` / `@tailwindcss/vite` 4.3.3 · `@radix-ui/react-dropdown-menu` 2.1.24
    · `react-checkbox` 1.3.11 · `react-switch` 1.3.7 · `react-radio-group` 1.4.7 · `react-avatar` 1.2.6.
    `@jeiger/config` moved from `devDependencies` to `dependencies`, since `tokens.ts` imports it at runtime.

  **Defects the port found and fixed** (each caught by a check, not by reading)

  - `axe` rejected the kit story: the feed's `<h3>` product titles skipped a level under the page `<h1>`.
    Heading level is now a prop on `ProductCard`, `BusinessCard` and `EventCard` — a card cannot know its
    own depth.
  - The Tailwind `@apply` probe found `animate-content-in` and `animate-skeleton` in the P03 `Sheet` and
    `Skeleton`: both named animations the token rewrite had removed, and both would have rendered unstyled
    in silence. A `fade-in` token was added and the two components re-pointed.
  - The browser check found the skip link painting as an orange sliver above the header — it was hidden by
    translating it out of a positioned ancestor that has no `overflow: hidden`. Now hidden by clipping.
  - The browser check found unselected radios reading as _filled discs_ on a light card, which is the one
    thing an unchecked radio must not look like. The well is now transparent.

  **Accessibility added over the imported mock** (which is a visual mock, not production markup)

  - `ProductCard`'s meatball is a Radix menu — Escape, arrow keys, typeahead, focus return, a real
    submenu. The imported version is a positioned `div` with no keyboard path.
  - Card actions reveal on `group-focus-within` as well as `group-hover`, so tabbing in shows them.
  - One stretched control per card, so twenty results are twenty tab stops for "open this", not eighty.
  - `Tag`'s remove control is a sibling button; the imported one nests interactive content inside a button.
  - `Switch`, `Checkbox`, `RadioGroup` are Radix primitives: a real focusable control, one tab stop per
    group with working arrows, and participation in a form. The imported ones put a `role` on a
    `<span tabIndex={0}>`.
  - Hints and errors wired through `aria-describedby`, `aria-invalid` set, errors `role="alert"`.
  - `aria-current="page"`, real `href`s and a skip link in `AppHeader`; the imported nav used `href="#"`
    and signalled the current section with a background colour alone.
  - Live regions are `<output>`; `prefers-reduced-motion` is handled once at the token level.
  - Colour is never the only channel: state badges carry a dot _and_ a label, an unbalanced apportionment
    says so in words, a verified avatar states it in hidden text.

  **Documented decisions**

  - `docs/adr/ADR-012-design-system.md` — `packages/ui` is the single source of design truth for web,
    business, admin and (tokens only) mobile.
  - PRD §12 gains **question 9**: feature map §6 puts "column/breakpoint config" under Super Admin but
    names no key and gives no numbers. Nothing was added to `CONFIG_KEYS`; the ladder ships as an
    overridable default in `src/tokens.ts` that `MasonryGrid` writes to CSS custom properties, so P23 can
    supply live values with no change here. §12.1 gains the matching working-default row.
  - `packages/ui/DESIGN.md` — token reference, component inventory, feature-map §5/§6/§9/§11/§12 mapping,
    the deviations, the a11y changes and the check matrix.

  **Deviations from the imported CSS, both deliberate and documented**

  - px → rem for the type scale and the 4px grid. Identical at a 16px root, so rendering stays
    pixel-faithful, but it honours the reader's browser font size (WCAG 1.4.4).
  - Composite type roles are `@utility` classes, not the `font:` shorthand copied into each component's
    inline style — which is what keeps CLAUDE.md's "no inline styles that bypass tokens" true.
  - Webfont faces are **not** loaded by the preset. A nested `@import url(…)` lands after Tailwind's own
    rules in the compiled sheet, where CSS ordering makes it invalid, and it would put a fonts.gstatic.com
    request on every page view. Apps self-host with `next/font`; Storybook uses `preview-head.html`.

  **Known and accepted**

  - **Snapshots are structural, not pixel.** jsdom has no layout engine or webfonts, so they capture markup
    and class lists — enough to catch a dropped `aria-current`, a `<button>` turned `<div>`, or a changed
    token, but not a purely visual change. `axe`'s `color-contrast` rule is disabled in the Vitest run for
    the same reason (it would measure a page with no stylesheet) and runs in the Storybook a11y addon
    instead. Pixel baselines wait for P28, where Playwright is already in the toolchain per CLAUDE.md.
  - The `@apply` class-resolution check covers `src/components/` and `src/lib/`. `src/stories/` is excluded
    because it mixes markup with domain literals — `'map-pin'` the icon is indistinguishable from
    `'map-pin'` the class — so the stories' own classes are covered by `build-storybook` instead, which
    compiles them for real.
  - jsdom does not implement `<search>`, so the test run prints one React warning about an unrecognised
    tag. The element has been Baseline-available since late 2023, and the a11y rule set requires it:
    `no-redundant-roles` rejects `role="search"` on `<search>` and `prefer-tag-over-role` rejects it on a
    `<div>`, so both alternatives are lint errors. Test-environment limitation, not a markup defect.
  - Storybook's `react-docgen-typescript` mode crashes against the pinned TypeScript 7 (`Cannot read
properties of undefined (reading 'fileExists')` — it uses the compiler's legacy API). `react-docgen`
    is used instead; prop tables still come from the components.
  - ADR-011 is unassigned: the task prompt names ADR-012 for the design system, so the number is left for
    TASK-005 rather than renumbering a record that is already cited.
  - **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns
    and succeeds. Nothing here depends on it.

  **Files (66)**

  - Created (30): `packages/config/src/tailwind-preset.ts`, `packages/config/scripts/emit-preset-css.mjs`;
    `packages/ui/src/tokens.ts`, `packages/ui/src/lib/money.ts`,
    `packages/ui/src/fixtures/consumer-kit.ts`;
    `packages/ui/src/components/{icon,wordmark,icon-button,badge,tag,avatar,input,select,checkbox,switch,radio-group,masonry-grid,product-card,cost-share-table,app-header,search-bar,filter-bar,business-card,event-card,invitation-summary,invitation-decision-bar,counter-proposal-panel,invitation-outcome}.tsx`
    (23); `packages/ui/.storybook/{main.ts,preview.tsx,storybook.css,preview-head.html,css.d.ts}`;
    `packages/ui/src/stories/{tokens,core,forms,feed,events,consumer-web-kit}.stories.tsx`;
    `packages/ui/test/{tokens.test.ts,fixtures.test.ts,stories.test.tsx}` plus
    `test/__snapshots__/stories.test.tsx.snap`; `packages/ui/DESIGN.md`;
    `docs/adr/ADR-012-design-system.md`.
  - Modified (36): `packages/config/{package.json,src/index.ts,tailwind/preset.css,test/tailwind.preset.test.ts,README.md}`;
    `packages/ui/{package.json,tsconfig.json,tsconfig.test.json,README.md,src/index.ts,src/styles/tokens.css}`;
    `packages/ui/src/components/{button,card,dialog,tabs,toast,sheet,skeleton}.tsx`;
    `packages/ui/test/button.test.tsx`; `docs/JEIGER_PRD.md`; `docs/adr/README.md`; `.gitignore`;
    `.prettierignore`; `Pending_Tasks.md`; `Completed_Tasks.md`; `pnpm-lock.yaml`.
