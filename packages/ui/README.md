# @jeiger/ui

The component base shared by `apps/web` (consumer), `apps/business` (dashboard) and `apps/admin`
(Super Admin). shadcn/ui primitives kept as source in the repository, styled through the tokens in
`@jeiger/config/tailwind/preset.css`.

**Scope:** presentation and accessibility. A component never decides whether the user _may_ do
something — that is the `Decision` from `@jeiger/contracts`, resolved by the caller.

## Components

| Component                     | Built on                       | Why not hand-rolled                                              |
| ----------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| `Button` (+ `buttonVariants`) | `@radix-ui/react-slot`, cva    | `asChild` keeps a navigation target a real link                  |
| `Card` and parts              | —                              | `CardTitle` is an `<h3>`, so a grid of cards has an outline      |
| `Dialog`, `Sheet`             | `@radix-ui/react-dialog`       | Focus trap, focus restore, `aria-modal`, escape/outside dismiss  |
| `Form` and parts              | `react-hook-form`, Radix Label | Generates `htmlFor`/`id`, `aria-describedby`, `aria-invalid`     |
| `Toaster` / `toast`           | `sonner`                       | `aria-live` region; timers pause on hover and focus (WCAG 2.2.1) |
| `Tabs`                        | `@radix-ui/react-tabs`         | WAI-ARIA tabs pattern: roving tabindex, arrow keys               |
| `DataTable`                   | `@tanstack/react-table` v9     | Required `caption`; wrapper scrolls, not the page (WCAG 1.4.10)  |
| `Skeleton`                    | —                              | Announces once as a status, not once per placeholder             |
| `cn()`                        | `clsx`, `tailwind-merge`       | A caller's `className` must beat the component's own default     |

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

`useTable`, `tableFeatures`, `createColumnHelper` and `flexRender` are re-exported so every surface
builds tables against the one pinned version.

## Styling

Import order matters — Tailwind first, then the shared preset, then this package's tokens:

```css
@import 'tailwindcss';
@import '@jeiger/config/tailwind/preset.css';
@import '@jeiger/ui/styles.css';
```

The preset supplies the semantic palette (`--color-brand`, `--color-surface`, `--color-foreground`,
`--color-border`, the four state colours, `--radius-card`), each resolving through a runtime
`--jeiger-*` custom property. `styles.css` adds the interaction tokens (ring, overlay, input,
accent), the dark palette and the dialog/skeleton animations.

Dark mode reassigns only the `--jeiger-*` properties, never the `--color-*` tokens, so a Super Admin
brand override written against `--jeiger-brand` keeps working in both themes. `data-theme="light"`
and `data-theme="dark"` override the OS preference in either direction.

## Accessibility

Linted with the `@jeiger/config/oxlint/a11y.json` rule set — 35 `jsx-a11y` rules at `error`, on top
of the React preset. Every component carries a visible `focus-visible` ring, and
`prefers-reduced-motion` disables the animations (WCAG 2.3.3).

## Scripts

| Script                               | What it does                                 |
| ------------------------------------ | -------------------------------------------- |
| `pnpm --filter @jeiger/ui build`     | `tsc` → `dist` with declarations             |
| `pnpm --filter @jeiger/ui lint`      | oxlint with the a11y rule set                |
| `pnpm --filter @jeiger/ui typecheck` | `tsc --noEmit` over source _and_ tests       |
| `pnpm --filter @jeiger/ui test`      | Vitest + Testing Library in jsdom — 21 tests |
