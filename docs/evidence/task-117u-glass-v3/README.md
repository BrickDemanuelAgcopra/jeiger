# TASK-117u3 — Liquid glass v3: a specular rim, a lens, inner light, no distortion (evidence)

Owner, 2026-10-21: "Can you do liquid glass without distorting the text and make them jibe with the overall
theme?" The rule is ADR-012 §6, "Liquid glass v3". Nothing in the recipe refracts, displaces or filters
anything readable; the liquid look is light only (rim, lens, inner light).

## Screenshots

`after/` is this branch, captured from local standalone builds (web `:3150`, business `:3151`, admin
`:3152`) against the local api-core (`:3001`) and database, with the same scripts, routes, viewports and file
names as `../task-117u-glass-v2/` (whose `before/` is origin/main and whose `after/` is Glass v2), so the
owner can compare main / v2 / v3 file by file. Phone = 390×844 @2x, desktop = 1440×900. Web shots use the
stored `jg-theme`; business and admin follow the OS preference (Playwright `colorScheme`).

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

Close-ups (`capture-closeups.mjs`, desktop 1440×900 at deviceScaleFactor 2, no account):
`closeup-primary-<theme>.png` (the sign-in page's primary button), `closeup-secondary-<theme>.png` (the
search page's "Use my location", a neutral button) and `closeup-panel-<theme>.png` (the top-left corner of
the sign-in panel). Zoomed, the labels are rendered exactly as on a solid plate: no blur, no displacement.

Data: as v2, with prefixes `p117g3` (web), `p117g3shot` (business) and `p117g3admin` (admin): one consumer
registered through the real form who made two Meetup Events through the real forms (`cf-ipcountry: CA`),
the business suite's seeded owner and listing, and a seeded `super_admin` with `relaxInternalMfa`. Every
row was removed afterwards by the scripts' own clean-up (`cleanUpEvents`/`cleanUpAccounts`, business
`cleanUp`, admin `cleanUpAccounts` + `restoreInternalMfa`). No flag, config row or plan cell was touched.
The estimate box was left empty, so amounts read $0.00, as in v2.

Reproduce: `DATABASE_URL=… node --experimental-strip-types docs/evidence/task-117u-glass-v3/capture-web.mjs
http://localhost:3150`; `node docs/evidence/task-117u-glass-v3/capture-closeups.mjs http://localhost:3150`;
the two specs say how they are run in their headers. Each server must be started with
`NEXT_PUBLIC_SITE_URL` equal to its origin, at build and at run time.

## Contrast (WCAG 2.x; 4.5:1 for text)

`node docs/evidence/task-117u-glass-v3/contrast.mjs` (after `pnpm --filter @jeiger/config build`). Every
value comes from the token source. Layers are composited in 8-bit sRGB bottom up: canvas → glows → glass
panel fill → panel lens → panel inner light → plate → plate lens → plate inner light. The rim is a 1px ring
at the element's edge and never under a glyph. The lens and the inner light are evaluated **at the text's
own position**: a label at the top, middle and bottom of its font-size box for every Button size (32/40/48/
56 px) and Badge size (20/24 px); panel text 12px below the top edge (in the tallest, 80px, lens box) and
12px above the bottom edge. "Under lens peak" puts the text under the lens's brightest pixel (the very top
edge, where no text sits) as a stricter bound; "Stacked-peak bound" stacks every glow's peak at one point,
which no pixel reaches. Glows: the brightest on-screen pixel over a phone and a desktop viewport.

**Against v2** (`../task-117u-glass-v2/README.md`, same grounds and pairs): no pair is lower. Dark panel
text rises everywhere (the panel fill is 0.50, was 0.42), which fixes v2's dark `foreground-muted` over a
glow (3.64–4.37 → 4.68–5.45). Light panel text and every button/badge label in both themes is equal to v2.

```text
On-screen glow peaks (alpha of the brightest sampled pixel)
- dark horizon-glow: 0.425
- dark uv-glow-low: 0.239
- dark uv-glow: 0.304
- light horizon-glow: 0.233
- light uv-glow-low: 0.179
- light uv-glow: 0.186

```

### Text on a glass panel

| Theme | Ground under the panel        | Text token        | Ratio | AA (4.5) | Under lens peak |
| ----- | ----------------------------- | ----------------- | ----- | -------- | --------------- |
| dark  | canvas                        | foreground        | 16.41 | pass     | 9.08            |
| dark  | canvas                        | foreground-muted  | 6.56  | pass     | 3.63            |
| dark  | canvas                        | foreground-subtle | 3.61  | **fail** | 2.00            |
| dark  | canvas                        | link              | 9.35  | pass     | 5.18            |
| dark  | UV glow, on-screen peak       | foreground        | 12.93 | pass     | 7.00            |
| dark  | UV glow, on-screen peak       | foreground-muted  | 5.16  | pass     | 2.80            |
| dark  | UV glow, on-screen peak       | foreground-subtle | 2.84  | **fail** | 1.54            |
| dark  | UV glow, on-screen peak       | link              | 7.37  | pass     | 3.99            |
| dark  | horizon glow, on-screen peak  | foreground        | 11.70 | pass     | 6.54            |
| dark  | horizon glow, on-screen peak  | foreground-muted  | 4.68  | pass     | 2.61            |
| dark  | horizon glow, on-screen peak  | foreground-subtle | 2.57  | **fail** | 1.44            |
| dark  | horizon glow, on-screen peak  | link              | 6.67  | pass     | 3.73            |
| dark  | low UV glow, on-screen peak   | foreground        | 13.64 | pass     | 7.48            |
| dark  | low UV glow, on-screen peak   | foreground-muted  | 5.45  | pass     | 2.99            |
| dark  | low UV glow, on-screen peak   | foreground-subtle | 3.00  | **fail** | 1.64            |
| dark  | low UV glow, on-screen peak   | link              | 7.77  | pass     | 4.26            |
| dark  | all glows, strongest pixel    | foreground        | 11.70 | pass     | 6.54            |
| dark  | all glows, strongest pixel    | foreground-muted  | 4.68  | pass     | 2.61            |
| dark  | all glows, strongest pixel    | foreground-subtle | 2.57  | **fail** | 1.44            |
| dark  | all glows, strongest pixel    | link              | 6.67  | pass     | 3.73            |
| dark  | glows at their peaks, stacked | foreground        | 8.71  | pass     | 5.13            |
| dark  | glows at their peaks, stacked | foreground-muted  | 3.48  | **fail** | 2.05            |
| dark  | glows at their peaks, stacked | foreground-subtle | 1.92  | **fail** | 1.13            |
| dark  | glows at their peaks, stacked | link              | 4.96  | pass     | 2.93            |
| light | canvas                        | foreground        | 19.19 | pass     | 19.53           |
| light | canvas                        | foreground-muted  | 8.83  | pass     | 8.99            |
| light | canvas                        | foreground-subtle | 4.66  | pass     | 4.74            |
| light | canvas                        | link              | 4.09  | **fail** | 4.16            |
| light | UV glow, on-screen peak       | foreground        | 18.06 | pass     | 19.38           |
| light | UV glow, on-screen peak       | foreground-muted  | 8.31  | pass     | 8.92            |
| light | UV glow, on-screen peak       | foreground-subtle | 4.38  | **fail** | 4.70            |
| light | UV glow, on-screen peak       | link              | 3.85  | **fail** | 4.13            |
| light | horizon glow, on-screen peak  | foreground        | 17.65 | pass     | 19.39           |
| light | horizon glow, on-screen peak  | foreground-muted  | 8.13  | pass     | 8.93            |
| light | horizon glow, on-screen peak  | foreground-subtle | 4.29  | **fail** | 4.71            |
| light | horizon glow, on-screen peak  | link              | 3.76  | **fail** | 4.13            |
| light | low UV glow, on-screen peak   | foreground        | 18.17 | pass     | 19.38           |
| light | low UV glow, on-screen peak   | foreground-muted  | 8.37  | pass     | 8.92            |
| light | low UV glow, on-screen peak   | foreground-subtle | 4.41  | **fail** | 4.70            |
| light | low UV glow, on-screen peak   | link              | 3.87  | **fail** | 4.13            |
| light | all glows, strongest pixel    | foreground        | 17.65 | pass     | 19.39           |
| light | all glows, strongest pixel    | foreground-muted  | 8.13  | pass     | 8.93            |
| light | all glows, strongest pixel    | foreground-subtle | 4.29  | **fail** | 4.71            |
| light | all glows, strongest pixel    | link              | 3.76  | **fail** | 4.13            |
| light | glows at their peaks, stacked | foreground        | 16.38 | pass     | 19.25           |
| light | glows at their peaks, stacked | foreground-muted  | 7.54  | pass     | 8.86            |
| light | glows at their peaks, stacked | foreground-subtle | 3.98  | **fail** | 4.67            |
| light | glows at their peaks, stacked | link              | 3.49  | **fail** | 4.10            |

### Button and badge labels (rest / hover / pressed)

| Theme | Plate                      | Label token       | Ratio | Worst at                           | AA (4.5) | Under lens peak | Stacked-peak bound |
| ----- | -------------------------- | ----------------- | ----- | ---------------------------------- | -------- | --------------- | ------------------ |
| dark  | Button primary             | brand-foreground  | 5.00  | canvas, page                       | pass     | 7.05            | 5.71               |
| dark  | Button primary :hover      | brand-foreground  | 5.91  | canvas, page                       | pass     | 7.90            | 6.30               |
| dark  | Button primary :active     | brand-foreground  | 7.13  | canvas, page                       | pass     | 7.95            | 7.13               |
| dark  | Button uv                  | uv-foreground     | 5.30  | canvas, page                       | pass     | 7.61            | 5.91               |
| dark  | Button uv :hover           | uv-foreground     | 6.44  | canvas, page                       | pass     | 8.72            | 6.67               |
| dark  | Button uv :active          | uv-foreground     | 7.07  | canvas, page                       | pass     | 8.08            | 7.07               |
| dark  | Button secondary / outline | foreground        | 13.10 | horizon glow, on-screen peak, page | pass     | 6.27            | 9.46               |
| dark  | Button secondary :hover    | foreground        | 13.59 | horizon glow, on-screen peak, page | pass     | 6.41            | 10.88              |
| dark  | Button secondary :active   | foreground        | 13.59 | horizon glow, on-screen peak, page | pass     | 9.48            | 10.88              |
| dark  | Button ghost               | foreground        | 11.28 | horizon glow, on-screen peak, page | pass     | 5.60            | 7.04               |
| dark  | Button ghost :hover        | foreground        | 13.59 | horizon glow, on-screen peak, page | pass     | 6.41            | 10.88              |
| dark  | Button danger              | danger-foreground | 4.85  | horizon glow, on-screen peak, page | pass     | 3.32            | 4.25               |
| dark  | Button danger :active      | danger-foreground | 4.85  | horizon glow, on-screen peak, page | pass     | 4.05            | 4.25               |
| dark  | Badge glass                | foreground        | 13.10 | horizon glow, on-screen peak, page | pass     | 6.27            | 9.46               |
| light | Button primary             | brand-foreground  | 3.44  | canvas, in a glass panel           | **fail** | 1.12            | 3.53               |
| light | Button primary :hover      | brand-foreground  | 3.65  | canvas, in a glass panel           | **fail** | 1.13            | 3.74               |
| light | Button primary :active     | brand-foreground  | 4.16  | canvas, page                       | **fail** | 2.19            | 4.16               |
| light | Button uv                  | uv-foreground     | 3.25  | canvas, in a glass panel           | **fail** | 1.11            | 3.36               |
| light | Button uv :hover           | uv-foreground     | 3.82  | canvas, page                       | **fail** | 1.12            | 3.86               |
| light | Button uv :active          | uv-foreground     | 4.12  | canvas, page                       | **fail** | 2.04            | 4.12               |
| light | Button secondary / outline | foreground        | 17.65 | horizon glow, on-screen peak, page | pass     | 19.38           | 16.38              |
| light | Button secondary :hover    | foreground        | 16.08 | horizon glow, on-screen peak, page | pass     | 19.21           | 14.90              |
| light | Button secondary :active   | foreground        | 16.08 | horizon glow, on-screen peak, page | pass     | 17.59           | 14.90              |
| light | Button ghost               | foreground        | 16.63 | horizon glow, on-screen peak, page | pass     | 19.26           | 14.52              |
| light | Button ghost :hover        | foreground        | 16.08 | horizon glow, on-screen peak, page | pass     | 19.21           | 14.90              |
| light | Button danger              | danger-foreground | 5.00  | canvas, page                       | pass     | 1.16            | 5.01               |
| light | Button danger :active      | danger-foreground | 5.00  | canvas, page                       | pass     | 2.50            | 5.01               |
| light | Badge glass                | foreground        | 17.65 | horizon glow, on-screen peak, page | pass     | 19.38           | 16.38              |

### What still fails, and why it is reported rather than fixed

- **Light `primary` and `uv` labels (3.44 and 3.25 at rest, 4.16 / 4.12 pressed).** Unchanged from v2: bone on
  solid ember-600 is 4.16 and on solid uv-600 4.12 on origin/main, so no alpha of the shipped colour passes.
  The orange is the owner's open decision (PRD §12 q1234); not changed here.
- **Dark `foreground-subtle`** (3.61 on glass over canvas, 2.57–3.00 over a glow; v2 3.08 / 2.00–2.41) and
  **light `link`** (4.09; v2 4.09) and **light `foreground-subtle` over a glow** (4.29–4.41; v2 the same):
  the shipped palette's own pairs, each equal to or better than v2.
- The stacked-peak rows are a bound no pixel reaches.
