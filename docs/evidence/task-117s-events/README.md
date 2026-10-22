# TASK-117s PR-2 — evidence (events surfaces)

The Claude Design consumer-web kit on the events routes, styling only, behind no flag: the create-event
form (`/events/new`), the event page (`/events/:id`), the cost-share panel (`/events/:id/edit#cost-share`),
the invitation answer page (`/i/:id?t=`, with the counter-proposal panel open, and `/i/:id/answered`) and
My events (`/events`). With the owner's 2026-10-21 addition ("floating glass design on all pages"), every
content panel on these routes is the kit's **glass** card (`cardVariants({ variant: 'glass' })`), the page's
one primary panel lifted to `shadow-float`; anything inside a glass panel (a theme product, a comment, a venue
result, the counter-proposal panel) is the kit's solid `default` card, never glass in glass, and every input
stays solid. Reference: Storybook `Events/Cost sharing and invitations` and `Kits/Consumer web`.

Captured with `node docs/evidence/task-117s-events/capture.mjs <origin> <label> <state.json> <data.json>
[screen…]` against a local standalone build on `:3110`, the browser reporting an OS **light** preference
throughout. Phone = 390×844 @2x, desktop = 1440×900; `event`, `invitation` and `invitation-counter` are
full-page shots.

| Folder    | What                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------- |
| `before/` | `origin/main` (1301b1ae): event-new, event, cost-share, invitation, invitation-counter, my-events |
| `after/`  | this branch: the same six, plus `invitation-answered` (after only)                                |

Themes per shot: `first-visit` (nothing stored: dark), `dark` and `light` (stored `jg-theme`).

**The data.** A throwaway organizer (`p117se Ava Reyes`) made through the real forms, with the edge's
`cf-ipcountry: CA` / `cf-ipcity: Toronto` on every request (this local database's P57 pilot rows offer
Meetup creation and the schemes in that region only): a sent Meetup Event with two participants on an Equal
split ($132), a planted link for one of them (`plantInvitationLink`, the e2e's stand-in for the mailbox), and
a draft Meetup Event on Custom % (40/30/30 of $186). The `after/` set was taken from a second, identical run
of that setup (same titles, names, date and amounts; the first run's session had expired), and both runs were
removed afterwards with `cleanUpEvents('p117se')` and `cleanUpAccounts('p117se')`. No flag, config row or
plan cell was touched.

Two things the shots show that this PR does not change: the kit's `EventCard` with no cover image draws white
title text over a light striped placeholder in the light theme (My events, before and after alike — a
`packages/ui` question, left alone here); and the sticky header is translucent, so a full-page shot shows
the page under it.

## Contrast (WCAG AA, 4.5:1 for text)

Reproduce with `node docs/evidence/task-117s-events/contrast.mjs`.

Computed from the token source (`packages/config/src/tailwind-preset.ts`, as generated into
`tailwind/preset.css`), oklch → sRGB with gamut clipping, alpha composited in gamma-encoded sRGB as a browser
paints it. "Glass over canvas" is `--jg-glass` composited over `--jg-canvas`; "glass over the UV-glow peak" is
the glass over the glow's strongest point (`--jg-gradient-uv-glow`'s colour at its own alpha over canvas).
`backdrop-blur` does not change a flat backdrop's colour, so these are the effective panel colours. Check
values: the dark `inverse / foreground` row equals PR-1's `foreground / canvas` (19.15), as it must.

| Pair                                                      | Dark     | Light    |
| --------------------------------------------------------- | -------- | -------- |
| foreground / glass over canvas                            | 18.34    | 19.32    |
| foreground / glass over the UV-glow peak                  | 15.22    | 18.67    |
| muted / glass over canvas                                 | 7.36     | 8.89     |
| muted / glass over the UV-glow peak                       | 6.11     | 8.59     |
| subtle / glass over canvas                                | **4.05** | 4.68     |
| subtle / glass over the UV-glow peak                      | **3.36** | 4.52     |
| link / glass over canvas                                  | 10.47    | **4.11** |
| link / glass over the UV-glow peak                        | 8.69     | **3.98** |
| foreground / surface (tiles, tables)                      | 17.81    | 19.56    |
| muted / surface (tile and table captions)                 | 7.15     | 9.00     |
| foreground / surface-muted (kind rows, chips, table rows) | 16.14    | 16.36    |
| muted / surface-muted (kind hints, table header labels)   | 6.48     | 7.53     |
| foreground / brand-soft over glass (the chosen kind)      | 15.05    | 16.47    |
| muted / brand-soft over glass (the chosen kind's hint)    | 6.04     | 7.58     |
| foreground-inverse / foreground (the selected list chip)  | 19.15    | 19.56    |

The bold pairs fail AA, and all three are the design's own known failures carried onto glass, not new
colours (PRD §12 q1234: dark subtle/canvas 4.22, light link/canvas 3.99): `subtle` on these pages is the
kit's own `InvitationSummary` labels ("When", "Venue"…), and links are the event page's and invitation page's
inline links. Nothing new is drawn in `subtle`: where this PR restyles the cost-share form's table header
after the kit's `CostShareTable`, it uses `muted` (6.48 / 7.53) instead of the kit's `subtle`, which would
have been a new failing pair on `surface-muted`. The UV-glow rows use the glow as it ships; the shared backdrop
is being enriched separately (ember + UV), and those rows should be recomputed against it. Colours unchanged:
the owner chose this palette.
