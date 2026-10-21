# TASK-117u2 — Glass v2: visible outline, sheen, glass buttons (evidence)

Owner, 2026-10-21: "I hardly see any difference between the before and after the floating glass. I want to
see the floating glass outline and also in all the buttons of all pages." The rule is ADR-012 §6, "Glass v2".

## Screenshots

`before/` is origin/main (1301b1ae), copied from the earlier evidence folders that captured it
(`task-117u-web/before`, `task-117s-groups-auth/before`, `task-117s-events/before`,
`task-117u-business/before`, `task-117u-admin/before`) — main was not recaptured. `after/` is this branch,
captured from local standalone builds (web `:3150`, business `:3151`, admin `:3152`) against the local
api-core (`:3001`) and database. Phone = 390×844 @2x, desktop = 1440×900. Web shots use the stored
`jg-theme` (`dark`/`light`); business and admin follow the OS preference (Playwright `colorScheme`), as their
before shots did. Names: `<surface>-<screen>-<phone|desktop>-<dark|light>.png`, the same in both folders.

| Shot                | Route                                   | Captured by                |
| ------------------- | --------------------------------------- | -------------------------- |
| `web-home`          | `/`                                     | `capture-web.mjs`          |
| `web-home-scrolled` | `/`, scrolled 700 px (bar over content) | `capture-web.mjs`          |
| `web-search`        | `/search`                               | `capture-web.mjs`          |
| `web-business`      | `/biz/staging-lakeside-loft`            | `capture-web.mjs`          |
| `web-sign-in`       | `/login`                                | `capture-web.mjs`          |
| `web-settings`      | `/settings`, signed in                  | `capture-web.mjs`          |
| `web-event`         | `/events/:id` (sent Meetup), full page  | `capture-web.mjs`          |
| `web-cost-share`    | `/events/:id/edit#cost-share` (draft)   | `capture-web.mjs`          |
| `business-overview` | `/b/:id`                                | `capture-business.spec.ts` |
| `business-products` | `/b/:id/products`                       | `capture-business.spec.ts` |
| `admin-home`        | `/` (Dashboard)                         | `capture-admin.spec.ts`    |
| `admin-list`        | `/businesses/all-pending-claimed`       | `capture-admin.spec.ts`    |

Data: one throwaway consumer (`p117g2 Ava Reyes`) registered through the real form, who made two Meetup
Events through the real forms with `cf-ipcountry: CA` / `cf-ipcity: Toronto` on every request (this local
database's P57 pilot rows offer Meetup creation and the schemes in that region only): a sent one with Sam
and Alex on an equal split, and a draft on Custom % 40/30/30. The estimate box was left empty, so the
amounts read $0.00 where the before set (a different run) showed $132/$186. The business shots seed an
owner and a listing with the business suite's fixtures (prefix `p117g2shot`); the admin shots a
`super_admin` with `seedStaff` and `relaxInternalMfa` (prefix `p117g2admin`). Everything was removed
afterwards (`cleanUpEvents`/`cleanUpAccounts`, the business `cleanUp`, admin `cleanUpAccounts` +
`restoreInternalMfa`). No flag and no plan cell was touched.

Reproduce: `DATABASE_URL=… node --experimental-strip-types docs/evidence/task-117u-glass-v2/capture-web.mjs
http://localhost:3150 [screen…]` (the server must be started with `NEXT_PUBLIC_SITE_URL` equal to its
origin at run time too, or every form post is refused as cross-origin); the two specs say how they are run
in their headers.

## Contrast (WCAG 2.x; 4.5:1 for text)

`node docs/evidence/task-117u-glass-v2/contrast.mjs` (after `pnpm --filter @jeiger/config build`). Every
value comes from the token source; layers are composited in 8-bit sRGB bottom up (canvas → glows → panel →
plate → sheen). The glows are sampled over a phone and a desktop viewport and the brightest on-screen
pixel is used, not the gradient's first stop (both glow centres sit outside the viewport). On-screen peak
alpha:

- dark horizon-glow: 0.425
- dark uv-glow-low: 0.239
- dark uv-glow: 0.304
- light horizon-glow: 0.233
- light uv-glow-low: 0.179
- light uv-glow: 0.186

### Text on a glass panel

The minimum of the panel with no sheen and the panel under the sheen's peak (its top edge).

| Theme | Ground under the panel        | Text token        | Ratio | AA (4.5) |
| ----- | ----------------------------- | ----------------- | ----- | -------- |
| dark  | canvas                        | foreground        | 14.00 | pass     |
| dark  | canvas                        | foreground-muted  | 5.59  | pass     |
| dark  | canvas                        | foreground-subtle | 3.08  | **fail** |
| dark  | canvas                        | link              | 7.98  | pass     |
| dark  | UV glow, on-screen peak       | foreground        | 10.19 | pass     |
| dark  | UV glow, on-screen peak       | foreground-muted  | 4.07  | **fail** |
| dark  | UV glow, on-screen peak       | foreground-subtle | 2.24  | **fail** |
| dark  | UV glow, on-screen peak       | link              | 5.81  | pass     |
| dark  | horizon glow, on-screen peak  | foreground        | 9.10  | pass     |
| dark  | horizon glow, on-screen peak  | foreground-muted  | 3.64  | **fail** |
| dark  | horizon glow, on-screen peak  | foreground-subtle | 2.00  | **fail** |
| dark  | horizon glow, on-screen peak  | link              | 5.19  | pass     |
| dark  | low UV glow, on-screen peak   | foreground        | 10.94 | pass     |
| dark  | low UV glow, on-screen peak   | foreground-muted  | 4.37  | **fail** |
| dark  | low UV glow, on-screen peak   | foreground-subtle | 2.41  | **fail** |
| dark  | low UV glow, on-screen peak   | link              | 6.24  | pass     |
| dark  | all glows, strongest pixel    | foreground        | 9.10  | pass     |
| dark  | all glows, strongest pixel    | foreground-muted  | 3.64  | **fail** |
| dark  | all glows, strongest pixel    | foreground-subtle | 2.00  | **fail** |
| dark  | all glows, strongest pixel    | link              | 5.19  | pass     |
| dark  | glows at their peaks, stacked | foreground        | 6.66  | pass     |
| dark  | glows at their peaks, stacked | foreground-muted  | 2.66  | **fail** |
| dark  | glows at their peaks, stacked | foreground-subtle | 1.47  | **fail** |
| dark  | glows at their peaks, stacked | link              | 3.80  | **fail** |
| light | canvas                        | foreground        | 19.19 | pass     |
| light | canvas                        | foreground-muted  | 8.83  | pass     |
| light | canvas                        | foreground-subtle | 4.66  | pass     |
| light | canvas                        | link              | 4.09  | **fail** |
| light | UV glow, on-screen peak       | foreground        | 18.06 | pass     |
| light | UV glow, on-screen peak       | foreground-muted  | 8.31  | pass     |
| light | UV glow, on-screen peak       | foreground-subtle | 4.38  | **fail** |
| light | UV glow, on-screen peak       | link              | 3.85  | **fail** |
| light | horizon glow, on-screen peak  | foreground        | 17.65 | pass     |
| light | horizon glow, on-screen peak  | foreground-muted  | 8.13  | pass     |
| light | horizon glow, on-screen peak  | foreground-subtle | 4.29  | **fail** |
| light | horizon glow, on-screen peak  | link              | 3.76  | **fail** |
| light | low UV glow, on-screen peak   | foreground        | 18.17 | pass     |
| light | low UV glow, on-screen peak   | foreground-muted  | 8.37  | pass     |
| light | low UV glow, on-screen peak   | foreground-subtle | 4.41  | **fail** |
| light | low UV glow, on-screen peak   | link              | 3.87  | **fail** |
| light | all glows, strongest pixel    | foreground        | 17.65 | pass     |
| light | all glows, strongest pixel    | foreground-muted  | 8.13  | pass     |
| light | all glows, strongest pixel    | foreground-subtle | 4.29  | **fail** |
| light | all glows, strongest pixel    | link              | 3.76  | **fail** |
| light | glows at their peaks, stacked | foreground        | 16.38 | pass     |
| light | glows at their peaks, stacked | foreground-muted  | 7.54  | pass     |
| light | glows at their peaks, stacked | foreground-subtle | 3.98  | **fail** |
| light | glows at their peaks, stacked | link              | 3.49  | **fail** |

### Button and badge labels

The verdict column is the worst over canvas, each glow's on-screen peak and the strongest all-glow pixel,
both on the page and inside a glass panel, with the sheen where the label's glyphs start (zero: a control's
sheen is squeezed into its top half and is gone by 22.5% of its height, and glyphs start at 28% of the
smallest button). "Under sheen peak" puts the glyphs under the sheen's top edge; "Stacked-peak bound"
stacks every glow's peak at one point, which no pixel reaches.

| Theme | Plate                      | Label token       | Ratio | Worst at                           | AA (4.5) | Under sheen peak | Stacked-peak bound |
| ----- | -------------------------- | ----------------- | ----- | ---------------------------------- | -------- | ---------------- | ------------------ |
| dark  | Button primary             | brand-foreground  | 5.00  | canvas, page                       | pass     | 5.96             | 5.78               |
| dark  | Button primary :hover      | brand-foreground  | 5.91  | canvas, page                       | pass     | 6.84             | 6.34               |
| dark  | Button primary :active     | brand-foreground  | 7.13  | canvas, page                       | pass     | 8.00             | 7.13               |
| dark  | Button uv                  | uv-foreground     | 5.30  | canvas, page                       | pass     | 6.41             | 6.00               |
| dark  | Button secondary / outline | foreground        | 13.10 | horizon glow, on-screen peak, page | pass     | 9.10             | 9.46               |
| dark  | Button secondary :hover    | foreground        | 13.59 | horizon glow, on-screen peak, page | pass     | 9.38             | 10.88              |
| dark  | Button ghost               | foreground        | 11.28 | horizon glow, on-screen peak, page | pass     | 7.95             | 7.04               |
| dark  | Button danger              | danger-foreground | 4.85  | horizon glow, on-screen peak, page | pass     | 4.05             | 4.25               |
| dark  | Badge glass                | foreground        | 13.10 | horizon glow, on-screen peak, page | pass     | 9.10             | 9.46               |
| light | Button primary             | brand-foreground  | 3.44  | canvas, in a glass panel           | **fail** | 1.78             | 3.53               |
| light | Button primary :hover      | brand-foreground  | 3.65  | canvas, in a glass panel           | **fail** | 1.84             | 3.74               |
| light | Button primary :active     | brand-foreground  | 4.16  | canvas, page                       | **fail** | 1.99             | 4.16               |
| light | Button uv                  | uv-foreground     | 3.25  | canvas, in a glass panel           | **fail** | 1.69             | 3.36               |
| light | Button secondary / outline | foreground        | 17.65 | horizon glow, on-screen peak, page | pass     | 18.86            | 16.38              |
| light | Button secondary :hover    | foreground        | 16.08 | horizon glow, on-screen peak, page | pass     | 18.05            | 14.90              |
| light | Button ghost               | foreground        | 16.63 | horizon glow, on-screen peak, page | pass     | 18.33            | 14.52              |
| light | Button danger              | danger-foreground | 5.00  | canvas, page                       | pass     | 2.24             | 5.01               |
| light | Badge glass                | foreground        | 17.65 | horizon glow, on-screen peak, page | pass     | 18.86            | 16.38              |

### What fails, and why it is reported rather than fixed

- **Light `primary` and `uv` button labels (3.44 and 3.25).** Bone on **solid** ember-600 is 4.16 and on solid
  uv-600 4.12 — already under 4.5 on origin/main — so no alpha of the contract's colour can pass; a
  translucent plate only lightens it further. The press state (solid brand) is main's 4.16. Not changed: the
  palette is the owner's (PRD §12 q1234). For the owner's decision, computed and **not applied**: the
  already shipped ember-700 at 0.85 would give 4.84 on the page / 4.81 in a glass panel, and uv-700 at
  0.85 4.56 / 4.55.
- **Dark `foreground-muted` on a panel over a glow's brightest pixel (3.64–4.37).** It passes on plain canvas
  (5.59). A more translucent panel (0.42, the contract's 0.35–0.45) lets the glow through; muted text
  passes only where a glow's on-screen alpha is below about 0.22. The glows were kept at today's peak alpha
  (horizon) or a little above (UV 0.38 → 0.42) for that reason.
- **Pre-existing palette pairs:** dark `foreground-subtle` (3.08 on glass over canvas; 4.22 on bare canvas
  on main) and light `link` (4.09; 3.99 on bare canvas on main), and light `foreground-subtle` over a glow
  (4.29–4.41).
- Dark `danger` passes (4.85) only because its plate is 0.70 translucent over the dark canvas: bone on
  **solid** red-500 is 3.61, the pressed/hover state is the same plate with a solid danger rim.
