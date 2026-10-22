# TASK-117u (business) — evidence

Floating glass on the Business/Organizer dashboard (`apps/business`), styling only: no copy, behaviour,
accessible name, id, `data-slot` or test id changed, and no colour value added or changed.

## What changed

- **Backdrop.** `<body>` is `bg-canvas` under the design's two glows, fixed to the viewport so the glass
  reads while scrolling: `bg-[image:var(--gradient-uv-glow),var(--gradient-horizon-glow)] bg-fixed
bg-no-repeat`. The preset has no `--gradient-ember-glow`; its ember glow is `--gradient-horizon-glow`
  (ember 42/43, from the bottom edge), so that is the one used.
- **Shell.** The top bar (dashboard and onboarding), the sidebar and the listing/group/network/organization
  bar are floating glass panels inset 12px from the edges with a 12px gap; the top bar is sticky and the
  sidebar sticks under it and scrolls inside itself.
- **Panels.** `Panel` (every titled section, stat tile, table container and form card on every console
  screen) is `Card variant="glass"`. A `Panel` inside another `Panel` falls back to the outline depth
  (`in-data-glass:` keyed on the outer panel's `data-glass`), so there is no glass inside glass.
- The business picker's cards (listings, groups, networks, organizations), the sign-in form and the kiosk's
  three screens are glass too.
- Every recipe is `@jeiger/ui`'s own `cardVariants({ variant: 'glass' })` (via `src/components/glass.ts`
  for elements that are not a `Card`). Inputs, selects and textareas keep their solid `bg-surface` /
  `bg-surface-sunken`; table cells sit on the panel.

## Screenshots

`capture.spec.ts` (copy it into `apps/business/e2e` to run) seeds one owner and one approved listing with
two products and one inbox thread through `e2e/support/fixtures`, captures, and removes everything it
created. Both builds were standalone servers on `:3142` against the local api-core; the browser emulates
the OS colour scheme (the app follows it on `origin/main` and on this branch).

| Folder    | Build                    |
| --------- | ------------------------ |
| `before/` | `origin/main` (1301b1ae) |
| `after/`  | this branch              |

Screens: `sign-in`, `overview`, `products`, `inbox` (messages), `settings` — each
`<screen>-{desktop,phone}-{dark,light}.png`; desktop 1440×900, phone 390×844 @2x.

## Contrast (WCAG 2.1, 4.5:1 for body text)

`node docs/evidence/task-117u-business/contrast.mjs` — oklch → sRGB with the preset's own gamut mapping
(`packages/config/dist/color.js`), then alpha-composited in sRGB the way the browser blends: glow over
canvas, glass (`--color-glass`) over that. The glow rows use each gradient's **full** stop alpha, which is
a worst case: both centres sit outside the viewport (`85% -15%`, `50% 108%`), so less than the full stop
reaches the visible page. Blur does not change the mean of a smooth gradient.

| Text on…                       | Theme | foreground | muted | subtle   | link     |
| ------------------------------ | ----- | ---------- | ----- | -------- | -------- |
| glass over canvas              | dark  | 18.32      | 7.32  | **4.03** | 10.44    |
| glass over the UV-glow peak    | dark  | 15.19      | 6.07  | **3.34** | 8.66     |
| glass over the ember-glow peak | dark  | 14.02      | 5.60  | **3.08** | 7.99     |
| glass over canvas              | light | 19.31      | 8.89  | 4.69     | **4.11** |
| glass over the UV-glow peak    | light | 18.66      | 8.59  | 4.53     | **3.97** |
| glass over the ember-glow peak | light | 18.41      | 8.48  | 4.47     | **3.92** |

Text drawn straight on the backdrop (page headings and their descriptions, notices outside a panel):

| Text on…            | Theme | foreground | muted    | subtle   | link     |
| ------------------- | ----- | ---------- | -------- | -------- | -------- |
| canvas              | dark  | 19.13      | 7.64     | **4.21** | 10.90    |
| the UV-glow peak    | dark  | 10.35      | **4.14** | **2.28** | 5.90     |
| the ember-glow peak | dark  | 7.84       | **3.13** | **1.72** | **4.47** |
| canvas              | light | 18.73      | 8.62     | 4.55     | **3.99** |
| the UV-glow peak    | light | 16.52      | 7.61     | **4.01** | **3.52** |
| the ember-glow peak | light | 15.75      | 7.25     | **3.82** | **3.35** |

Bold fails 4.5:1. Not changed here (the palette is the owner's, PRD §12 q1234):

- `foreground-subtle` fails in dark on every backdrop, and in light over both glows.
- `link` (ember-600) fails in light on every backdrop.
- Glass **raises** every dark pair over a glow (it darkens what is behind the text), so on the dark theme
  panels read better than the bare page; the bare page's `muted` description text fails at the glow peaks
  (worst case, see above). `subtle` is used for the sidebar's planned-task tags and table dashes.
