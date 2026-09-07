# @jeiger/ui

The JEIGER design system: the single source of design truth for `apps/web` (consumer),
`apps/business` (dashboard), `apps/admin` (Super Admin) and — for tokens only — `apps/mobile`
([ADR-012](../../docs/adr/ADR-012-design-system.md)).

Imported by **P04b · TASK-004b** from the Claude Design project
`411fa410-99a3-4930-866b-3f80064b90e5`, on top of the shadcn/ui primitives P03 established. The full
token reference, component inventory and feature-map mapping is in [`DESIGN.md`](./DESIGN.md).

**Scope:** presentation and accessibility. A component never decides whether the user _may_ do
something — that is the `Decision` from `@jeiger/contracts`, resolved by the caller. A component that
hid a control based on a plan would be the client-side plan conditional CLAUDE.md forbids.

## Styling

Import order matters — Tailwind first, then the generated preset, then this package's component styles:

```css
@import 'tailwindcss';
@import '@jeiger/config/tailwind/preset.css';
@import '@jeiger/ui/styles.css';
```

The preset supplies every token; `styles.css` adds only the rules that cannot be a utility on an element
— multi-column masonry whose column count arrives at runtime, the 3D card tilt, and a few
multi-declaration recipes (menu surface, card scrim, skip link).

Dark is the default theme. Absent a `data-theme` attribute the OS preference decides;
`data-theme="dark"` and `data-theme="light"` are an explicit user choice and win in both directions.

**Webfonts are the app's job.** The preset declares Sora, Manrope and JetBrains Mono as families but
loads no faces: use `next/font` on web (self-hosted, no third-party request per page view) and
`expo-font` on mobile.

## Components

Ported from the imported kit — `Icon` `Wordmark` `IconButton` `Badge` `Tag` `Avatar` `Input` `Select`
`Checkbox` `Switch` `RadioGroup` `MasonryGrid` `ProductCard` `CostShareTable` `AppHeader` `SearchBar`
`FilterBar` `BusinessCard` `EventCard` `InvitationSummary` `InvitationDecisionBar`
`CounterProposalPanel` `InvitationOutcome`.

Extended from the P03 base:

| Component                        | Built on                        | Why not hand-rolled                                              |
| -------------------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `Button` (+ `buttonVariants`)    | `@radix-ui/react-slot`, cva     | `asChild` keeps a navigation target a real link                  |
| `Card` and parts                 | cva                             | `CardTitle` is an `<h3>`, so a grid of cards has an outline      |
| `Dialog`, `Sheet`                | `@radix-ui/react-dialog`        | Focus trap, focus restore, `aria-modal`, escape/outside dismiss  |
| `Form` and parts                 | `react-hook-form`, Radix Label  | Generates `htmlFor`/`id`, `aria-describedby`, `aria-invalid`     |
| `Toaster` / `notify`             | `sonner`                        | `aria-live` region; timers pause on hover and focus (WCAG 2.2.1) |
| `Tabs`                           | `@radix-ui/react-tabs`          | WAI-ARIA tabs pattern: roving tabindex, arrow keys               |
| `ProductCard` meatball menu      | `@radix-ui/react-dropdown-menu` | Escape, arrow keys, typeahead, focus return, real submenu        |
| `Switch` `Checkbox` `RadioGroup` | matching Radix primitives       | A real focusable control that participates in a form             |
| `DataTable`                      | `@tanstack/react-table` v9      | Required `caption`; wrapper scrolls, not the page (WCAG 1.4.10)  |
| `cn()`                           | `clsx`, `tailwind-merge`        | A caller's `className` must beat the component's own default     |

### DataTable and TanStack Table v9

v9 registers features **statically** — `tableFeatures({...})` decides whether a table has sorting,
filtering, pagination or selection, and that choice belongs to the screen. So `DataTable` takes a
_built_ table instance; the caller keeps full inference over its own feature set.

```tsx
import { DataTable, createColumnHelper, tableFeatures, useTable } from '@jeiger/ui';

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Participant>();
const columns = helper.columns([helper.accessor('name', { header: 'Participant' })]);

function ParticipantTable({ data }: { data: Participant[] }) {
  const table = useTable({ features, columns, data });
  return <DataTable table={table} caption="Event participants" />;
}
```

## Entry points

| Import                  | Contents                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `@jeiger/ui`            | every component, `cn()`, the money helpers, the token constants                            |
| `@jeiger/ui/tokens`     | the token tree as data — for `apps/mobile` (P34), which has no Tailwind                    |
| `@jeiger/ui/fixtures`   | **demo data for Storybook only.** Not exported from the barrel; a test fails if it ever is |
| `@jeiger/ui/styles.css` | the component stylesheet                                                                   |

## Accessibility

Linted with `@jeiger/config/oxlint/a11y.json` — 35 `jsx-a11y` rules at `error`. Every component carries
a visible `focus-visible` ring, and `prefers-reduced-motion` disables motion at the _token_ level, so no
component has to remember a variant for it to work (WCAG 2.3.3).

The imported source is a visual mock; [`DESIGN.md` §5](./DESIGN.md) lists every place production markup
had to differ and why.

## Scripts

| Script                                     | What it does                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| `pnpm --filter @jeiger/ui build`           | `tsc` → `dist` with declarations                                         |
| `pnpm --filter @jeiger/ui lint`            | oxlint with the a11y rule set                                            |
| `pnpm --filter @jeiger/ui typecheck`       | `tsc --noEmit` over source, stories, tests and the Storybook config      |
| `pnpm --filter @jeiger/ui test`            | Vitest: DOM snapshots + axe per story, plus the token and fixture guards |
| `pnpm --filter @jeiger/ui storybook`       | the reference implementation of the imported kit, in both themes         |
| `pnpm --filter @jeiger/ui build-storybook` | compiles every class the stories name — the CSS build check              |
