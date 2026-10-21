# TASK-117u (web) — floating glass, evidence

Owner, 2026-10-21: "Include floating glass design in all the pages for web and mobile versions. Just make
them nice." This folder is the consumer web half. The rule is ADR-012 §6 "Floating glass".

Captured with `node docs/evidence/task-117u-web/capture.mjs <origin> <label>` against local standalone
builds: `before/` = `origin/main` (1301b1ae) on `:3131`, `after/` = this branch on `:3130`, both against the
same local api-core (`:3001`) and database, `masonry_home_v2` as it was locally (enabled, unchanged). Phone =
390×844 @2x, desktop = 1440×900; the browser reports an OS **light** preference, so `first-visit` is the
dark default and `dark`/`light` are the stored toggle choice.

| Screen              | Route                                            | Note                                      |
| ------------------- | ------------------------------------------------ | ----------------------------------------- |
| `home`              | `/`                                              | masonry (kit photo cards keep their look) |
| `home-scrolled`     | `/`, scrolled 700 px                             | cards under the floating bar              |
| `search`            | `/search`                                        | kit business cards keep their look        |
| `business`          | `/biz/staging-lakeside-loft`                     | About, products, hours, venue as glass    |
| `business-scrolled` | same, scrolled 500 px                            | the bar over the page                     |
| `product`           | `/products/5eed0002-0000-4000-8000-000000000000` |                                           |
| `plans`             | `/plans`                                         | plan cards as glass                       |
| `legal`             | `/legal/terms`                                   | not published locally: the sentence       |
| `notifications`     | `/notifications`, signed in                      | empty inbox sentence as glass             |
| `messages`          | `/messages`, signed in                           | a new account has no conversations        |

The signed-in shots use one throwaway account per run (`P117u …`, `@example.test`), removed afterwards with
the e2e fixture `cleanUpAccounts('P117u')`.

Two things the shots show that this task did not cause and did not change: the business page's product
heading renders its raw ICU message (`{count, plural, …}`) on `main` too, and local seed data has no images,
so photo cards show the placeholder.

## Contrast on the effective glass (WCAG AA 4.5:1 for text)

`node docs/evidence/task-117u-web/contrast.mjs` — every value from the token source (`packages/config`
dist), oklch → sRGB through the package's own gamut-mapped converter, translucent layers composited in 8-bit
sRGB bottom up: `canvas` → glow at its peak (the gradient's first stop at its stated alpha) → `glass`. The
horizon glow's centre sits below the viewport, so its stop alpha is an upper bound.

| Theme | Background                           | Text token        | Ratio | AA (4.5) |
| ----- | ------------------------------------ | ----------------- | ----- | -------- |
| dark  | glass over canvas                    | foreground        | 18.32 | pass     |
| dark  | glass over canvas                    | foreground-muted  | 7.32  | pass     |
| dark  | glass over canvas                    | foreground-subtle | 4.03  | **fail** |
| dark  | glass over canvas                    | link              | 10.44 | pass     |
| dark  | glass over UV-glow peak              | foreground        | 15.27 | pass     |
| dark  | glass over UV-glow peak              | foreground-muted  | 6.10  | pass     |
| dark  | glass over UV-glow peak              | foreground-subtle | 3.36  | **fail** |
| dark  | glass over UV-glow peak              | link              | 8.70  | pass     |
| dark  | glass over ember (horizon) glow peak | foreground        | 13.98 | pass     |
| dark  | glass over ember (horizon) glow peak | foreground-muted  | 5.59  | pass     |
| dark  | glass over ember (horizon) glow peak | foreground-subtle | 3.08  | **fail** |
| dark  | glass over ember (horizon) glow peak | link              | 7.97  | pass     |
| light | glass over canvas                    | foreground        | 19.35 | pass     |
| light | glass over canvas                    | foreground-muted  | 8.91  | pass     |
| light | glass over canvas                    | foreground-subtle | 4.70  | pass     |
| light | glass over canvas                    | link              | 4.12  | **fail** |
| light | glass over UV-glow peak              | foreground        | 18.63 | pass     |
| light | glass over UV-glow peak              | foreground-muted  | 8.58  | pass     |
| light | glass over UV-glow peak              | foreground-subtle | 4.52  | pass     |
| light | glass over UV-glow peak              | link              | 3.97  | **fail** |
| light | glass over ember (horizon) glow peak | foreground        | 18.42 | pass     |
| light | glass over ember (horizon) glow peak | foreground-muted  | 8.48  | pass     |
| light | glass over ember (horizon) glow peak | foreground-subtle | 4.47  | **fail** |
| light | glass over ember (horizon) glow peak | link              | 3.92  | **fail** |

The failing pairs are the shipped palette's own — dark `foreground-subtle` already measured 4.22 and light
`link` 3.99 on bare `canvas` (TASK-117s README) — and belong to the palette AA question the owner holds. No
colour was changed here. `foreground-subtle` is used for captions and hints, `link` for inline links.
