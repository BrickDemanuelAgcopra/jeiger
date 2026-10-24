# TASK-117s PR-3 — evidence

Groups, profile, sign-in/up and settings on the kit's surfaces, as floating glass (owner, 2026-10-21:
"floating glass design on all pages, just make them nice"). Styling only, behind no flag, no token or
colour value changed.

Captured with `docs/evidence/task-117s-groups-auth/capture.mjs` (adapted from PR-1's) against a local
standalone build on `:3120`, the browser reporting an OS **light** preference throughout. Phone = 390×844
@2x, desktop = 1440×900. Themes per shot: `first-visit` (nothing stored → dark), `dark`, `light` (stored
`jg-theme`, the toggle's choice).

| Folder    | What                                                                                           |
| --------- | ---------------------------------------------------------------------------------------------- |
| `before/` | `origin/main` (1301b1ae): groups, group, sign-in, register, forgot-password, profile, settings |
| `after/`  | this branch: the same, plus the public profile (`/u/:id`)                                      |

The signed-in screens use an account registered through the real form with the suite's
`registerThroughForm` (display-name prefix `p117s3`); the group page uses an approved public group planted
with the suite's `seedGroup` (slug prefix `p117s3`), because the groups the local search index still lists
no longer exist in the database. Both are removed at the end of every run (`cleanUpAccounts`,
`cleanUpGroups`). There is no `before/public-profile`: registration writes no `profiles` row, so `/u/:id`
was a 404 in that run; the `after/` run seeds the row with the suite's `seedProfileRow` first.

## What changed

| Route                                               | Change                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `(auth)` layout (every step)                        | `<main>` is a centred `glass` card with `shadow-float`, `max-w-md`, `p-6 sm:p-8`; the kit's solid `Input`s inside                            |
| `/groups`                                           | each result a `glass` card (`p-5`); the search box is the kit's `Input` with its search icon (same id, same sr-only label)                   |
| `/groups/:slug`                                     | the kit's underline tabs drawn on the links (inactive text stays `foreground-muted`); About on a `glass` card; the dues panel a `glass` card |
| `/profile`                                          | each section (details, photos) a `glass` card; fields keep their solid surfaces                                                              |
| `/u/:id`                                            | the identity block (name, bio, badges, stats, completion) a `glass` card; badges are the kit's `Badge`                                       |
| `/settings`                                         | each section link an interactive `glass` card with a chevron `Icon`; the Date Mode section a `glass` card                                    |
| `/settings/{support,wallet,verification/organizer}` | the existing `bg-surface` row boxes become `glass` cards                                                                                     |

The glass is `cardVariants({ variant: 'glass' })` from `@jeiger/ui`: `rounded-card border border-border-strong
bg-glass backdrop-blur-glass inset-shadow-edge shadow-lg`. No glass is nested in glass; boxes inside a card
(the profile's location fieldset, Date Mode's effects note, badges, inputs) stay opaque.

## Contrast (WCAG AA, 4.5:1 for text)

Computed from the token source (`packages/config/src/tailwind-preset.ts`), oklch → sRGB, alpha composited in
sRGB. `glass` is `regolith-100 / 0.62` (dark) and `bone / 0.72` (light). "Over the glow peak" composites the
glass over the canvas with the UV glow at its full alpha (`uv-500 / 0.38` dark, `uv-400 / 0.18` light), which
is the worst case — the glow fades out quickly below the header. `backdrop-blur` averages the backdrop and
does not change these means.

| Text on glass       | Dark, over canvas | Dark, over glow peak | Light, over canvas | Light, over glow peak |
| ------------------- | ----------------- | -------------------- | ------------------ | --------------------- |
| `foreground`        | 18.34             | 15.22                | 19.32              | 18.67                 |
| `foreground-muted`  | 7.36              | 6.11                 | 8.89               | 8.59                  |
| `foreground-subtle` | **4.05**          | **3.36**             | 4.68               | 4.52                  |
| `link`              | 10.47             | 8.69                 | **4.11**           | **3.98**              |
| `danger`            | 5.30              | **4.40**             | 5.19               | 5.02                  |

Opaque pairs this PR puts on these pages:

| Pair                                                              | Dark     | Light    |
| ----------------------------------------------------------------- | -------- | -------- |
| `foreground-muted` / `surface-muted` (`Badge`)                    | 6.48     | 7.53     |
| `foreground` / `surface-sunken` (input value)                     | 13.19    | 12.30    |
| `foreground-subtle` / `surface-sunken` (placeholder, kit `Input`) | **2.91** | **2.98** |
| `brand-foreground` / `brand` (button)                             | 7.17     | **4.16** |

The bold cells fail AA. None is fixed here: no colour was changed (the owner chose the shipped palette, PRD
§12 q1234). Where they appear:

- `foreground-subtle` on dark glass — `/groups` member counts, the public profile's stat labels, the
  photo-upload hint on `/profile`. The same text was 4.22:1 on the bare dark
  canvas before (already failing, q1234); on glass it is 4.05:1, and 3.36:1 where a card sits under the glow.
- `link` on light glass — the group-card titles on `/groups` (18px semibold, below the large-text size).
  3.99:1 on the bare light canvas before; 4.11:1 on glass, 3.98:1 under the glow.
- `danger` on dark glass under the glow peak — a form error in the auth card on a phone, where the card can
  sit under the glow. 5.30:1 elsewhere.
- The placeholder pair is the kit `Input`'s own (already on `/login`, `/register` and the header search);
  `/groups` now uses it too (its old hand-rolled input used the browser's default placeholder colour).
  It fails 1.4.3 as placeholder text; it is the kit's, so it is recorded here rather than changed.
- The light button pair is the design's own (q1234).
