- [x] TASK-003 · 2026-09-06 · PLAN-2, CFG-1, FLAG-1 · PDD §6, §7.3, §8.3, §11, §21 · Feature map §29, §38 · 30 files, listed below · both packages build to `dist` with declarations; 63 + 21 tests; FeatureKey duplicate check passes; lint/typecheck/test/format green across all 9 workspaces

  **Prompt:** P03 · `packages/contracts` and `packages/ui` scaffolds.

  **Files touched**
  - Contracts source: `packages/contracts/src/{primitives,errors,pagination,feature-keys,entitlement,domain-events,config-keys,standard-schema,index}.ts`
  - Contracts tests: `packages/contracts/test/{feature-keys,entitlement,errors,pagination,domain-events,config-keys,standard-schema}.test.ts`
  - Contracts config: `packages/contracts/{package.json,tsconfig.json,tsconfig.test.json,vitest.config.ts,README.md}`
  - UI source: `packages/ui/src/lib/cn.ts`, `src/styles/tokens.css`, `src/components/{button,card,dialog,sheet,form,toast,data-table,skeleton,tabs}.tsx`, `src/index.ts`
  - UI tests: `packages/ui/test/{setup.ts,cn.test.ts,button.test.tsx,form.test.tsx,data-table.test.tsx}`
  - UI config: `packages/ui/{package.json,tsconfig.json,tsconfig.test.json,vitest.config.ts,README.md}`
  - Presets: `packages/config/oxlint/a11y.json` (new), `oxlint/react.json`, `tsconfig/react.json`, `tsconfig/next.json`, `README.md`
  - Docs / repo: `docs/JEIGER_PRD.md` (§12 question 7 + §12.1 row 7), `turbo.json` (stale `test` description)

  **Packages added** — latest stable on 2026-09-06, verified against the registry, all pinned exact:
  contracts — `zod 4.5.4`, `@standard-schema/spec 1.1.0`, `vitest 5.0.0`, `@types/node 26.4.1`, `typescript 7.0.2`.
  ui — `@radix-ui/react-{slot 1.3.3, dialog 1.1.23, tabs 1.1.21, label 2.1.15}`, `@tanstack/react-table 9.2.4`,
  `class-variance-authority 0.7.1`, `clsx 2.1.1`, `tailwind-merge 3.6.0`, `lucide-react 1.41.0`,
  `react-hook-form 7.87.0`, `@hookform/resolvers 5.9.1`, `sonner 2.0.8`; dev `react`/`react-dom 19.2.8`,
  `@types/react 19.2.18`, `@types/react-dom 19.2.7`, `@vitejs/plugin-react 6.1.1`, `jsdom 30.0.1`,
  `@testing-library/{react 16.3.3, dom 10.4.1, jest-dom 7.0.1, user-event 14.6.7}`.
  `pnpm outdated -r` was clean at session start; nothing needed upgrading.

  **APIs verified against installed types, not recalled**
  - zod 4.5.4: `.strict()`/`z.strictObject`, `z.discriminatedUnion`, `z.iso.datetime({offset:true})`, `z.base64url()`,
    `z.int()`, `z.ZodSafeParseResult`, and `z.core.toDotPath` — whose implementation (`v4/core/errors.js:240`) emits
    `participants[1].share_pct`, which the errors test asserts.
  - **`z.record(enum, value)` in zod 4 is exhaustive** — it demanded a decision for all 53 keys. `GET /me/can`
    answers only the keys asked for, so `CanResponseSchema` uses `z.partialRecord`. Caught by a failing test.
  - `@standard-schema/spec 1.1.0`: `Issue.path` is `ReadonlyArray<PropertyKey | PathSegment>`, exactly what
    `toDotPath` accepts; zod implements `~standard` (`zod/v4/core/schemas.d.cts:110`), asserted in a test.
  - **`@tanstack/react-table` v9 is not v8.** There is no `getCoreRowModel()` and no `useReactTable`: features are
    registered statically with `tableFeatures({...})` and the table is built with `useTable(options, selector?)`.
    `getVisibleCells` belongs to `columnVisibilityFeature`, not the core row, so `DataTable` reads it only when
    present and falls back to `getAllCells`. Every shadcn DataTable snippet in circulation targets v8.
  - oxlint 1.81.0 ships 36 `jsx-a11y` rules; the names in `a11y.json` were extracted from the installed
    `configuration_schema.json` rather than assumed.
  - `@testing-library/user-event` has no usable default export under `verbatimModuleSyntax`; the named
    `userEvent` export is used instead.
  - TypeScript 7.0.2 resolves `extends` through a workspace package's `exports` map, so both packages extend
    `@jeiger/config/tsconfig/*` by specifier — the first consumers of the TASK-002 presets.

  **Verification**

  ```
  $ pnpm outdated -r                     → nothing outdated
  $ pnpm run build                       → 2 successful, 2 total; dist/index.d.ts emitted for both   [ACCEPTANCE]
  $ pnpm run lint                        → 9 successful, 9 total (0 warnings, 0 errors; 226 rules on ui)
  $ pnpm run typecheck                   → 9 successful, 9 total
  $ pnpm run test                        → 9 successful, 9 total
      @jeiger/contracts  7 files, 63 tests passed                                                    [ACCEPTANCE]
      @jeiger/ui         4 files, 21 tests passed                                                    [ACCEPTANCE]
      @jeiger/config     2 files, 34 tests passed (unchanged)
  $ pnpm format:check                    → All matched files use Prettier code style!
  ```

  The FeatureKey acceptance criterion is `packages/contracts/test/feature-keys.test.ts`: it asserts
  `new Set(FEATURE_KEYS).size === FEATURE_KEYS.length`, names any duplicate it finds, fixes the count at 53,
  checks the eight keys PDD §6 spells out verbatim are present, and asserts `FEATURE_KEY_META` covers exactly
  the enum — so a key added to one and not the other fails to compile _and_ fails the test.

  **Decisions recorded, not invented**
  - **PRD §12 gains question 7.** Feature map §38 lists three dating rules by description only (daily like quota,
    Discover refresh time, snooze durations) and gives no number for `match.extend_limit` or `dating.weights`.
    The three unnamed rules are not catalogued at all; the two named ones are catalogued with `default: undefined`
    and surface in `CONFIG_KEYS_WITHOUT_DEFAULT`, so the config module will require an administrator value.
    Naming a key or picking a like quota here would have shipped an answer to an open product question.
  - **`FEATURE_KEY_META` classifies each key as `boolean | limit | quota`** because feature map §29 states the
    matrix in exactly those three forms (`groups_max` is a ceiling, `SuperSwipes/wk` is a consumed allowance).
    Collapsing them to booleans would leave the plan builder unable to express "5 groups".
  - **`masonry_featured_ratio` is stored as the integer denominator N of "1 in N"** (default 6, PDD §21 "1/6"),
    documented on the key, so the value stays an integer rather than a float that drifts.
  - **Notification triggers are excluded from `DOMAIN_EVENT_NAMES`.** PDD §12's `event.invitation`,
    `rps.countdown` etc. are the notification engine's vocabulary derived from these events; merging the two
    would make every module a publisher of notification concerns. The 15 names here each cite a PDD section.
  - **`DataTable` takes a built table, not `columns`+`data`.** v9's static feature registration is a per-screen
    choice; taking the instance keeps the caller's inference and lets one component serve every feature set.
  - **`types: ["node"]` moved from the `react` tsconfig preset to `next`.** A browser component library must not
    have Node globals in scope — that is how `process.env` reaches a client bundle; a Next app runs server code
    and does need them. `packages/ui` was the first consumer of the preset, so nothing else was affected.
  - **Three lint rules turned off, each for a false positive, not for convenience:** `react/react-in-jsx-scope`
    (the repo uses the automatic JSX runtime) and `import/no-unassigned-import` (CSS and polyfill imports are
    normal in React) in the `react` preset; `jsx-a11y/control-has-associated-label` in `a11y.json`, which flags a
    plain `<td>` whose content is a component — every TanStack cell would otherwise need a suppression. The other
    35 `jsx-a11y` rules are on at `error`.
  - **The `turbo.json` `test` task declares no `outputs`.** `coverage/**` was tried and warned on all nine
    workspaces because nothing emits coverage yet; it lands with the `apps/api` 80% floor.

  **Left for later prompts, deliberately:** no `entitlement` client SDK (it will be built against
  `CanQuerySchema`); no per-module request/response DTOs — only the cross-cutting shapes; no Storybook;
  `packages/ui` has no consumer yet, so the Tailwind import chain is documented but not exercised by an app build.

  **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
  succeeds. Nothing in this task depends on it.
