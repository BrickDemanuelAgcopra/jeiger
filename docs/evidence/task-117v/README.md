# TASK-117v — AA on glass, and the web's accessibility fallbacks (evidence)

The prod reviewer's gate on PR #123 (2026-10-21): every text row passes 4.5:1 on the liquid glass, the web
gets the reduced-transparency / more-contrast / forced-colours fallbacks the phone already had, PRD q1234 is
updated, and the superseded v2/v3 evidence folders are gone. The rule and its reasons are ADR-012 §6,
"AA on glass" and "When the reader asks for less glass".

## Levers (no new hue or chroma; every value an existing ramp step or a shipped colour at an alpha)

| Token (theme)                     | Before (450d2f84)            | After                              |
| --------------------------------- | ---------------------------- | ---------------------------------- |
| `foreground-muted` (dark)         | regolith-600                 | regolith-700                       |
| `foreground-subtle` (dark)        | regolith-500                 | regolith-700 (shares `muted`)      |
| `link-hover` (dark)               | ember-400                    | ember-300 (hover is the underline) |
| `foreground-subtle` (light)       | regolith-500                 | regolith-400 (shares `muted`)      |
| `horizon-glow` (dark)             | ember-500 0.5, ember-600 0.2 | 0.3, 0.12                          |
| `uv-glow` / `uv-glow-low` (dark)  | uv-500 0.42 / 0.24           | 0.25 / 0.14                        |
| `horizon-glow` (light)            | ember-400 0.3                | 0.21                               |
| `uv-glow` / `uv-glow-low` (light) | uv-400 0.24 / 0.18           | 0.17 / 0.13                        |

The glows are capped at 60% (dark) and 70% (light) of their alphas, same hues and ellipses. Glass fill
density (`glass`, `glass-control`) is unchanged. The phone's Reduce Transparency danger control is the
outlined one (`danger` on `surface`); it was bone on opaque `danger`, **3.61** dark / 5.25 light.

## How it is computed and gated

`packages/config/src/glass-contrast.ts` composites, in 8-bit sRGB, canvas → glows → [glass panel, its lens
and inner light] → plate → plate lens → inner light → label, for every text token and every glass label,
over the bare canvas, each glow's on-screen peak, the strongest pixel, and all three glows' peaks stacked
(gated, though no pixel reaches it). Web viewports 390x844 and 1440x900; phone screens 360x640, 390x844,
430x932 and 844x390 (TASK-117u4's phone script used each glow's first stop instead). Placements: page,
glass panel (12px probes under the lens and inner light), nested outline panel, solid `surface` /
`surface-muted`, the phone's `GlassSurface` blurred and unblurred and its glass `Card`, every control plate
on the page and in a panel (rest, hover, pressed, every size, top / middle / bottom of the glyphs) and the
opaque fallbacks. No row is large text: every minimum is 4.5.

- CI: `packages/config/test/glass-contrast.test.ts` (web) and `packages/ui-native/test/glass-contrast.test.ts`
  (phone, platform alphas imported from `theme.ts`) fail on any gated row under 4.5:1.
- Print: `node docs/evidence/task-117u-glass-final/contrast.mjs` and `…-mobile/contrast.mjs` (after
  `pnpm --filter @jeiger/config build`): every row, exit 1 on a failure; `--before` prints the 450d2f84
  tokens, `--compare` the tables below. Full outputs: `../task-117u-glass-final/contrast-output.txt`,
  `../task-117u-glass-final-mobile/contrast-output.txt`, `web-before.txt`, `mobile-before.txt`.

**Gated rows:** web 644, phone 564. **Before:** 51 web and 52 phone rows under 4.5:1. **After:** 0 and 0.

**Open, reported and not gated:** the status and accent colours used as text (`danger`, `success`,
`warning`, `brand`, `uv`): 59 web and 75 phone rows under 4.5:1 after (84 web before). Light `warning` is
2.97:1 and light `success` 4.12:1 even on the bare canvas. Closing them needs a step of those hues the
palette does not have — the owner's call (PRD §12 q1234).

Reading the BEFORE column: it is the same computation on the 450d2f84 tokens. The web `(fallback)` rows
did not exist before TASK-117v, and the phone's `danger, reduced transparency` rows show the new outlined
control in both columns (its real before is the 3.61 / 5.25 above).

## Web: before / after (worst ground per row)

| Theme | Placement / control                     | Text / label       | Before (worst ground)                 | After (worst ground)                  | AA   |
| ----- | --------------------------------------- | ------------------ | ------------------------------------- | ------------------------------------- | ---- |
| dark  | page                                    | foreground         | 5.34 (glows at their peaks, stacked)  | 8.78 (glows at their peaks, stacked)  | pass |
| dark  | glass panel                             | foreground         | 8.71 (glows at their peaks, stacked)  | 10.98 (glows at their peaks, stacked) | pass |
| dark  | nested outline panel                    | foreground         | 10.41 (glows at their peaks, stacked) | 13.15 (glows at their peaks, stacked) | pass |
| dark  | solid surface                           | foreground         | 17.78 (opaque)                        | 17.78 (opaque)                        | pass |
| dark  | solid surface-muted                     | foreground         | 16.21 (opaque)                        | 16.21 (opaque)                        | pass |
| dark  | page                                    | foreground-muted   | 2.13 (glows at their peaks, stacked)  | 5.76 (glows at their peaks, stacked)  | pass |
| dark  | glass panel                             | foreground-muted   | 3.48 (glows at their peaks, stacked)  | 7.21 (glows at their peaks, stacked)  | pass |
| dark  | nested outline panel                    | foreground-muted   | 4.16 (glows at their peaks, stacked)  | 8.64 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                           | foreground-muted   | 7.10 (opaque)                         | 11.68 (opaque)                        | pass |
| dark  | solid surface-muted                     | foreground-muted   | 6.48 (opaque)                         | 10.65 (opaque)                        | pass |
| dark  | page                                    | foreground-subtle  | 1.17 (glows at their peaks, stacked)  | 5.76 (glows at their peaks, stacked)  | pass |
| dark  | glass panel                             | foreground-subtle  | 1.92 (glows at their peaks, stacked)  | 7.21 (glows at their peaks, stacked)  | pass |
| dark  | nested outline panel                    | foreground-subtle  | 2.29 (glows at their peaks, stacked)  | 8.64 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                           | foreground-subtle  | 3.91 (opaque)                         | 11.68 (opaque)                        | pass |
| dark  | solid surface-muted                     | foreground-subtle  | 3.57 (opaque)                         | 10.65 (opaque)                        | pass |
| dark  | page                                    | link               | 3.04 (glows at their peaks, stacked)  | 5.00 (glows at their peaks, stacked)  | pass |
| dark  | glass panel                             | link               | 4.96 (glows at their peaks, stacked)  | 6.26 (glows at their peaks, stacked)  | pass |
| dark  | nested outline panel                    | link               | 5.93 (glows at their peaks, stacked)  | 7.50 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                           | link               | 10.13 (opaque)                        | 10.13 (opaque)                        | pass |
| dark  | solid surface-muted                     | link               | 9.24 (opaque)                         | 9.24 (opaque)                         | pass |
| dark  | page                                    | link-hover         | 2.43 (glows at their peaks, stacked)  | 5.00 (glows at their peaks, stacked)  | pass |
| dark  | glass panel                             | link-hover         | 3.96 (glows at their peaks, stacked)  | 6.26 (glows at their peaks, stacked)  | pass |
| dark  | nested outline panel                    | link-hover         | 4.73 (glows at their peaks, stacked)  | 7.50 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                           | link-hover         | 8.09 (opaque)                         | 10.13 (opaque)                        | pass |
| dark  | solid surface-muted                     | link-hover         | 7.37 (opaque)                         | 9.24 (opaque)                         | pass |
| dark  | page                                    | danger             | 1.54 (glows at their peaks, stacked)  | 2.54 (glows at their peaks, stacked)  | open |
| dark  | glass panel                             | danger             | 2.52 (glows at their peaks, stacked)  | 3.18 (glows at their peaks, stacked)  | open |
| dark  | nested outline panel                    | danger             | 3.01 (glows at their peaks, stacked)  | 3.81 (glows at their peaks, stacked)  | open |
| dark  | solid surface                           | danger             | 5.14 (opaque)                         | 5.14 (opaque)                         | open |
| dark  | solid surface-muted                     | danger             | 4.69 (opaque)                         | 4.69 (opaque)                         | open |
| dark  | page                                    | success            | 2.31 (glows at their peaks, stacked)  | 3.79 (glows at their peaks, stacked)  | open |
| dark  | glass panel                             | success            | 3.76 (glows at their peaks, stacked)  | 4.75 (glows at their peaks, stacked)  | open |
| dark  | nested outline panel                    | success            | 4.50 (glows at their peaks, stacked)  | 5.69 (glows at their peaks, stacked)  | open |
| dark  | solid surface                           | success            | 7.69 (opaque)                         | 7.69 (opaque)                         | open |
| dark  | solid surface-muted                     | success            | 7.01 (opaque)                         | 7.01 (opaque)                         | open |
| dark  | page                                    | warning            | 2.82 (glows at their peaks, stacked)  | 4.64 (glows at their peaks, stacked)  | open |
| dark  | glass panel                             | warning            | 4.60 (glows at their peaks, stacked)  | 5.80 (glows at their peaks, stacked)  | open |
| dark  | nested outline panel                    | warning            | 5.50 (glows at their peaks, stacked)  | 6.95 (glows at their peaks, stacked)  | open |
| dark  | solid surface                           | warning            | 9.39 (opaque)                         | 9.39 (opaque)                         | open |
| dark  | solid surface-muted                     | warning            | 8.56 (opaque)                         | 8.56 (opaque)                         | open |
| dark  | page                                    | brand              | 1.99 (glows at their peaks, stacked)  | 3.27 (glows at their peaks, stacked)  | open |
| dark  | glass panel                             | brand              | 3.24 (glows at their peaks, stacked)  | 4.09 (glows at their peaks, stacked)  | open |
| dark  | nested outline panel                    | brand              | 3.88 (glows at their peaks, stacked)  | 4.90 (glows at their peaks, stacked)  | open |
| dark  | solid surface                           | brand              | 6.63 (opaque)                         | 6.63 (opaque)                         | open |
| dark  | solid surface-muted                     | brand              | 6.04 (opaque)                         | 6.04 (opaque)                         | open |
| dark  | page                                    | uv                 | 1.97 (glows at their peaks, stacked)  | 3.24 (glows at their peaks, stacked)  | open |
| dark  | glass panel                             | uv                 | 3.22 (glows at their peaks, stacked)  | 4.06 (glows at their peaks, stacked)  | open |
| dark  | nested outline panel                    | uv                 | 3.84 (glows at their peaks, stacked)  | 4.86 (glows at their peaks, stacked)  | open |
| dark  | solid surface                           | uv                 | 6.57 (opaque)                         | 6.57 (opaque)                         | open |
| dark  | solid surface-muted                     | uv                 | 5.99 (opaque)                         | 5.99 (opaque)                         | open |
| dark  | Button primary                          | brand-foreground   | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| dark  | Button primary :hover                   | brand-foreground   | 5.91 (canvas)                         | 5.91 (canvas)                         | pass |
| dark  | Button primary :active                  | brand-foreground   | 7.13 (canvas)                         | 7.13 (canvas)                         | pass |
| dark  | Button uv                               | uv-foreground      | 5.30 (canvas)                         | 5.30 (canvas)                         | pass |
| dark  | Button uv :hover                        | uv-foreground      | 6.44 (canvas)                         | 6.44 (canvas)                         | pass |
| dark  | Button uv :active                       | uv-foreground      | 7.07 (canvas)                         | 7.07 (canvas)                         | pass |
| dark  | Button secondary / outline              | foreground         | 9.46 (glows at their peaks, stacked)  | 12.49 (glows at their peaks, stacked) | pass |
| dark  | Button secondary :hover                 | foreground         | 10.88 (glows at their peaks, stacked) | 13.12 (glows at their peaks, stacked) | pass |
| dark  | Button secondary :active                | foreground         | 10.88 (glows at their peaks, stacked) | 13.12 (glows at their peaks, stacked) | pass |
| dark  | Button ghost                            | foreground         | 7.04 (glows at their peaks, stacked)  | 10.44 (glows at their peaks, stacked) | pass |
| dark  | Button ghost :hover                     | foreground         | 10.88 (glows at their peaks, stacked) | 13.12 (glows at their peaks, stacked) | pass |
| dark  | Button danger                           | danger-foreground  | 4.25 (glows at their peaks, stacked)  | 4.82 (glows at their peaks, stacked)  | pass |
| dark  | Button danger :active                   | danger-foreground  | 4.25 (glows at their peaks, stacked)  | 4.82 (glows at their peaks, stacked)  | pass |
| dark  | Badge glass                             | foreground         | 9.46 (glows at their peaks, stacked)  | 12.49 (glows at their peaks, stacked) | pass |
| dark  | Chip glass                              | foreground         | 9.46 (glows at their peaks, stacked)  | 12.49 (glows at their peaks, stacked) | pass |
| dark  | Chip glass :hover                       | foreground         | 10.88 (glows at their peaks, stacked) | 13.12 (glows at their peaks, stacked) | pass |
| dark  | Segmented muted trigger                 | foreground-muted   | 3.78 (glows at their peaks, stacked)  | 8.20 (glows at their peaks, stacked)  | pass |
| dark  | Sidebar current row                     | foreground         | 9.46 (glows at their peaks, stacked)  | 12.49 (glows at their peaks, stacked) | pass |
| dark  | Button primary (fallback)               | brand-foreground   | 7.13 (opaque)                         | 7.13 (opaque)                         | pass |
| dark  | Button uv (fallback)                    | uv-foreground      | 7.07 (opaque)                         | 7.07 (opaque)                         | pass |
| dark  | Button danger (fallback)                | danger             | 5.14 (opaque)                         | 5.14 (opaque)                         | pass |
| dark  | neutral control, chip, badge (fallback) | foreground         | 17.78 (opaque)                        | 17.78 (opaque)                        | pass |
| dark  | Segmented muted trigger (fallback)      | foreground-muted   | 7.10 (opaque)                         | 11.68 (opaque)                        | pass |
| dark  | Chip selected                           | foreground-inverse | 19.13 (opaque)                        | 19.13 (opaque)                        | pass |
| light | page                                    | foreground         | 12.93 (glows at their peaks, stacked) | 14.28 (glows at their peaks, stacked) | pass |
| light | glass panel                             | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | nested outline panel                    | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | solid surface                           | foreground         | 19.53 (opaque)                        | 19.53 (opaque)                        | pass |
| light | solid surface-muted                     | foreground         | 16.39 (opaque)                        | 16.39 (opaque)                        | pass |
| light | page                                    | foreground-muted   | 5.95 (glows at their peaks, stacked)  | 6.58 (glows at their peaks, stacked)  | pass |
| light | glass panel                             | foreground-muted   | 7.54 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | nested outline panel                    | foreground-muted   | 7.54 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | solid surface                           | foreground-muted   | 8.99 (opaque)                         | 8.99 (opaque)                         | pass |
| light | solid surface-muted                     | foreground-muted   | 7.55 (opaque)                         | 7.55 (opaque)                         | pass |
| light | page                                    | foreground-subtle  | 3.14 (glows at their peaks, stacked)  | 6.58 (glows at their peaks, stacked)  | pass |
| light | glass panel                             | foreground-subtle  | 3.98 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | nested outline panel                    | foreground-subtle  | 3.98 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | solid surface                           | foreground-subtle  | 4.74 (opaque)                         | 8.99 (opaque)                         | pass |
| light | solid surface-muted                     | foreground-subtle  | 3.98 (opaque)                         | 7.55 (opaque)                         | pass |
| light | page                                    | link               | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | pass |
| light | glass panel                             | link               | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | nested outline panel                    | link               | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | solid surface                           | link               | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | solid surface-muted                     | link               | 5.28 (opaque)                         | 5.28 (opaque)                         | pass |
| light | page                                    | link-hover         | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | pass |
| light | glass panel                             | link-hover         | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | nested outline panel                    | link-hover         | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | solid surface                           | link-hover         | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | solid surface-muted                     | link-hover         | 5.28 (opaque)                         | 5.28 (opaque)                         | pass |
| light | page                                    | danger             | 3.48 (glows at their peaks, stacked)  | 3.84 (glows at their peaks, stacked)  | open |
| light | glass panel                             | danger             | 4.41 (glows at their peaks, stacked)  | 4.58 (glows at their peaks, stacked)  | open |
| light | nested outline panel                    | danger             | 4.41 (glows at their peaks, stacked)  | 4.58 (glows at their peaks, stacked)  | open |
| light | solid surface                           | danger             | 5.25 (opaque)                         | 5.25 (opaque)                         | open |
| light | solid surface-muted                     | danger             | 4.41 (opaque)                         | 4.41 (opaque)                         | open |
| light | page                                    | success            | 2.84 (glows at their peaks, stacked)  | 3.14 (glows at their peaks, stacked)  | open |
| light | glass panel                             | success            | 3.60 (glows at their peaks, stacked)  | 3.75 (glows at their peaks, stacked)  | open |
| light | nested outline panel                    | success            | 3.60 (glows at their peaks, stacked)  | 3.75 (glows at their peaks, stacked)  | open |
| light | solid surface                           | success            | 4.30 (opaque)                         | 4.30 (opaque)                         | open |
| light | solid surface-muted                     | success            | 3.61 (opaque)                         | 3.61 (opaque)                         | open |
| light | page                                    | warning            | 2.05 (glows at their peaks, stacked)  | 2.27 (glows at their peaks, stacked)  | open |
| light | glass panel                             | warning            | 2.60 (glows at their peaks, stacked)  | 2.70 (glows at their peaks, stacked)  | open |
| light | nested outline panel                    | warning            | 2.60 (glows at their peaks, stacked)  | 2.70 (glows at their peaks, stacked)  | open |
| light | solid surface                           | warning            | 3.10 (opaque)                         | 3.10 (opaque)                         | open |
| light | solid surface-muted                     | warning            | 2.60 (opaque)                         | 2.60 (opaque)                         | open |
| light | page                                    | brand              | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | open |
| light | glass panel                             | brand              | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | open |
| light | nested outline panel                    | brand              | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | open |
| light | solid surface                           | brand              | 6.29 (opaque)                         | 6.29 (opaque)                         | open |
| light | solid surface-muted                     | brand              | 5.28 (opaque)                         | 5.28 (opaque)                         | open |
| light | page                                    | uv                 | 4.15 (glows at their peaks, stacked)  | 4.58 (glows at their peaks, stacked)  | open |
| light | glass panel                             | uv                 | 5.26 (glows at their peaks, stacked)  | 5.47 (glows at their peaks, stacked)  | open |
| light | nested outline panel                    | uv                 | 5.26 (glows at their peaks, stacked)  | 5.47 (glows at their peaks, stacked)  | open |
| light | solid surface                           | uv                 | 6.27 (opaque)                         | 6.27 (opaque)                         | open |
| light | solid surface-muted                     | uv                 | 5.26 (opaque)                         | 5.26 (opaque)                         | open |
| light | Button primary                          | brand-foreground   | 4.81 (canvas)                         | 4.81 (canvas)                         | pass |
| light | Button primary :hover                   | brand-foreground   | 5.29 (canvas)                         | 5.29 (canvas)                         | pass |
| light | Button primary :active                  | brand-foreground   | 6.29 (canvas)                         | 6.29 (canvas)                         | pass |
| light | Button uv                               | uv-foreground      | 4.55 (canvas)                         | 4.55 (canvas)                         | pass |
| light | Button uv :hover                        | uv-foreground      | 5.61 (canvas)                         | 5.61 (canvas)                         | pass |
| light | Button uv :active                       | uv-foreground      | 6.27 (canvas)                         | 6.27 (canvas)                         | pass |
| light | Button secondary / outline              | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | Button secondary :hover                 | foreground         | 14.90 (glows at their peaks, stacked) | 15.51 (glows at their peaks, stacked) | pass |
| light | Button secondary :active                | foreground         | 14.90 (glows at their peaks, stacked) | 15.51 (glows at their peaks, stacked) | pass |
| light | Button ghost                            | foreground         | 14.52 (glows at their peaks, stacked) | 15.64 (glows at their peaks, stacked) | pass |
| light | Button ghost :hover                     | foreground         | 14.90 (glows at their peaks, stacked) | 15.51 (glows at their peaks, stacked) | pass |
| light | Button danger                           | danger-foreground  | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| light | Button danger :active                   | danger-foreground  | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| light | Badge glass                             | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | Chip glass                              | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | Chip glass :hover                       | foreground         | 14.90 (glows at their peaks, stacked) | 15.51 (glows at their peaks, stacked) | pass |
| light | Segmented muted trigger                 | foreground-muted   | 7.54 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | Sidebar current row                     | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | Button primary (fallback)               | brand-foreground   | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | Button uv (fallback)                    | uv-foreground      | 6.27 (opaque)                         | 6.27 (opaque)                         | pass |
| light | Button danger (fallback)                | danger             | 5.25 (opaque)                         | 5.25 (opaque)                         | pass |
| light | neutral control, chip, badge (fallback) | foreground         | 19.53 (opaque)                        | 19.53 (opaque)                        | pass |
| light | Segmented muted trigger (fallback)      | foreground-muted   | 8.99 (opaque)                         | 8.99 (opaque)                         | pass |
| light | Chip selected                           | foreground-inverse | 19.53 (opaque)                        | 19.53 (opaque)                        | pass |

web, after: 644 of 644 gated rows pass 4.5:1; 0 fail. 59 open (status-colour) rows under 4.5:1, reported and not gated.

## Phone: before / after (worst ground per row)

| Theme | Placement / control                      | Text / label       | Before (worst ground)                 | After (worst ground)                  | AA   |
| ----- | ---------------------------------------- | ------------------ | ------------------------------------- | ------------------------------------- | ---- |
| dark  | page                                     | foreground         | 5.34 (glows at their peaks, stacked)  | 8.78 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (blurred)                   | foreground         | 8.71 (glows at their peaks, stacked)  | 10.98 (glows at their peaks, stacked) | pass |
| dark  | GlassSurface (unblurred)                 | foreground         | 13.06 (glows at their peaks, stacked) | 13.96 (glows at their peaks, stacked) | pass |
| dark  | glass Card                               | foreground         | 15.38 (glows at their peaks, stacked) | 16.35 (glows at their peaks, stacked) | pass |
| dark  | solid surface                            | foreground         | 17.78 (opaque)                        | 17.78 (opaque)                        | pass |
| dark  | solid surface-muted                      | foreground         | 16.21 (opaque)                        | 16.21 (opaque)                        | pass |
| dark  | page                                     | foreground-muted   | 2.13 (glows at their peaks, stacked)  | 5.76 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (blurred)                   | foreground-muted   | 3.48 (glows at their peaks, stacked)  | 7.21 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (unblurred)                 | foreground-muted   | 5.22 (glows at their peaks, stacked)  | 9.17 (glows at their peaks, stacked)  | pass |
| dark  | glass Card                               | foreground-muted   | 6.14 (glows at their peaks, stacked)  | 10.74 (glows at their peaks, stacked) | pass |
| dark  | solid surface                            | foreground-muted   | 7.10 (opaque)                         | 11.68 (opaque)                        | pass |
| dark  | solid surface-muted                      | foreground-muted   | 6.48 (opaque)                         | 10.65 (opaque)                        | pass |
| dark  | page                                     | foreground-subtle  | 1.17 (glows at their peaks, stacked)  | 5.76 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (blurred)                   | foreground-subtle  | 1.92 (glows at their peaks, stacked)  | 7.21 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (unblurred)                 | foreground-subtle  | 2.87 (glows at their peaks, stacked)  | 9.17 (glows at their peaks, stacked)  | pass |
| dark  | glass Card                               | foreground-subtle  | 3.38 (glows at their peaks, stacked)  | 10.74 (glows at their peaks, stacked) | pass |
| dark  | solid surface                            | foreground-subtle  | 3.91 (opaque)                         | 11.68 (opaque)                        | pass |
| dark  | solid surface-muted                      | foreground-subtle  | 3.57 (opaque)                         | 10.65 (opaque)                        | pass |
| dark  | page                                     | link               | 3.04 (glows at their peaks, stacked)  | 5.00 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (blurred)                   | link               | 4.96 (glows at their peaks, stacked)  | 6.26 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (unblurred)                 | link               | 7.44 (glows at their peaks, stacked)  | 7.96 (glows at their peaks, stacked)  | pass |
| dark  | glass Card                               | link               | 8.77 (glows at their peaks, stacked)  | 9.32 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                            | link               | 10.13 (opaque)                        | 10.13 (opaque)                        | pass |
| dark  | solid surface-muted                      | link               | 9.24 (opaque)                         | 9.24 (opaque)                         | pass |
| dark  | page                                     | link-hover         | 2.43 (glows at their peaks, stacked)  | 5.00 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (blurred)                   | link-hover         | 3.96 (glows at their peaks, stacked)  | 6.26 (glows at their peaks, stacked)  | pass |
| dark  | GlassSurface (unblurred)                 | link-hover         | 5.94 (glows at their peaks, stacked)  | 7.96 (glows at their peaks, stacked)  | pass |
| dark  | glass Card                               | link-hover         | 6.99 (glows at their peaks, stacked)  | 9.32 (glows at their peaks, stacked)  | pass |
| dark  | solid surface                            | link-hover         | 8.09 (opaque)                         | 10.13 (opaque)                        | pass |
| dark  | solid surface-muted                      | link-hover         | 7.37 (opaque)                         | 9.24 (opaque)                         | pass |
| dark  | page                                     | danger             | 1.54 (glows at their peaks, stacked)  | 2.54 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (blurred)                   | danger             | 2.52 (glows at their peaks, stacked)  | 3.18 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (unblurred)                 | danger             | 3.78 (glows at their peaks, stacked)  | 4.04 (glows at their peaks, stacked)  | open |
| dark  | glass Card                               | danger             | 4.45 (glows at their peaks, stacked)  | 4.73 (glows at their peaks, stacked)  | open |
| dark  | solid surface                            | danger             | 5.14 (opaque)                         | 5.14 (opaque)                         | open |
| dark  | solid surface-muted                      | danger             | 4.69 (opaque)                         | 4.69 (opaque)                         | open |
| dark  | page                                     | success            | 2.31 (glows at their peaks, stacked)  | 3.79 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (blurred)                   | success            | 3.76 (glows at their peaks, stacked)  | 4.75 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (unblurred)                 | success            | 5.64 (glows at their peaks, stacked)  | 6.03 (glows at their peaks, stacked)  | open |
| dark  | glass Card                               | success            | 6.65 (glows at their peaks, stacked)  | 7.07 (glows at their peaks, stacked)  | open |
| dark  | solid surface                            | success            | 7.69 (opaque)                         | 7.69 (opaque)                         | open |
| dark  | solid surface-muted                      | success            | 7.01 (opaque)                         | 7.01 (opaque)                         | open |
| dark  | page                                     | warning            | 2.82 (glows at their peaks, stacked)  | 4.64 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (blurred)                   | warning            | 4.60 (glows at their peaks, stacked)  | 5.80 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (unblurred)                 | warning            | 6.90 (glows at their peaks, stacked)  | 7.37 (glows at their peaks, stacked)  | open |
| dark  | glass Card                               | warning            | 8.12 (glows at their peaks, stacked)  | 8.64 (glows at their peaks, stacked)  | open |
| dark  | solid surface                            | warning            | 9.39 (opaque)                         | 9.39 (opaque)                         | open |
| dark  | solid surface-muted                      | warning            | 8.56 (opaque)                         | 8.56 (opaque)                         | open |
| dark  | page                                     | brand              | 1.99 (glows at their peaks, stacked)  | 3.27 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (blurred)                   | brand              | 3.24 (glows at their peaks, stacked)  | 4.09 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (unblurred)                 | brand              | 4.87 (glows at their peaks, stacked)  | 5.20 (glows at their peaks, stacked)  | open |
| dark  | glass Card                               | brand              | 5.73 (glows at their peaks, stacked)  | 6.09 (glows at their peaks, stacked)  | open |
| dark  | solid surface                            | brand              | 6.63 (opaque)                         | 6.63 (opaque)                         | open |
| dark  | solid surface-muted                      | brand              | 6.04 (opaque)                         | 6.04 (opaque)                         | open |
| dark  | page                                     | uv                 | 1.97 (glows at their peaks, stacked)  | 3.24 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (blurred)                   | uv                 | 3.22 (glows at their peaks, stacked)  | 4.06 (glows at their peaks, stacked)  | open |
| dark  | GlassSurface (unblurred)                 | uv                 | 4.82 (glows at their peaks, stacked)  | 5.16 (glows at their peaks, stacked)  | open |
| dark  | glass Card                               | uv                 | 5.68 (glows at their peaks, stacked)  | 6.04 (glows at their peaks, stacked)  | open |
| dark  | solid surface                            | uv                 | 6.57 (opaque)                         | 6.57 (opaque)                         | open |
| dark  | solid surface-muted                      | uv                 | 5.99 (opaque)                         | 5.99 (opaque)                         | open |
| dark  | primary, rest                            | brand-foreground   | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| dark  | primary, pressed                         | brand-foreground   | 7.13 (canvas)                         | 7.13 (canvas)                         | pass |
| dark  | uv, rest                                 | uv-foreground      | 4.97 (canvas)                         | 4.97 (canvas)                         | pass |
| dark  | uv, pressed                              | uv-foreground      | 7.07 (canvas)                         | 7.07 (canvas)                         | pass |
| dark  | danger, rest                             | danger-foreground  | 4.25 (glows at their peaks, stacked)  | 4.82 (glows at their peaks, stacked)  | pass |
| dark  | danger, pressed                          | danger-foreground  | 4.25 (glows at their peaks, stacked)  | 4.82 (glows at their peaks, stacked)  | pass |
| dark  | neutral (and chip, off), rest            | foreground         | 9.46 (glows at their peaks, stacked)  | 12.49 (glows at their peaks, stacked) | pass |
| dark  | neutral (and chip, off), rest, unblurred | foreground         | 15.38 (glows at their peaks, stacked) | 16.35 (glows at their peaks, stacked) | pass |
| dark  | neutral (and chip, off), pressed         | foreground         | 16.21 (canvas)                        | 16.21 (canvas)                        | pass |
| dark  | glass Badge, rest                        | foreground         | 9.04 (glows at their peaks, stacked)  | 11.86 (glows at their peaks, stacked) | pass |
| dark  | glass Badge, rest, unblurred             | foreground         | 14.67 (glows at their peaks, stacked) | 15.68 (glows at their peaks, stacked) | pass |
| dark  | chip, on, rest                           | foreground-inverse | 19.13 (canvas)                        | 19.13 (canvas)                        | pass |
| dark  | primary, reduced transparency            | brand-foreground   | 7.13 (opaque)                         | 7.13 (opaque)                         | pass |
| dark  | primary, reduced transparency, pressed   | brand-foreground   | 4.80 (opaque)                         | 4.80 (opaque)                         | pass |
| dark  | uv, reduced transparency                 | uv-foreground      | 7.07 (opaque)                         | 7.07 (opaque)                         | pass |
| dark  | uv, reduced transparency, pressed        | uv-foreground      | 8.97 (opaque)                         | 8.97 (opaque)                         | pass |
| dark  | danger, reduced transparency             | danger             | 5.14 (opaque)                         | 5.14 (opaque)                         | pass |
| dark  | danger, reduced transparency, pressed    | danger             | 5.14 (opaque)                         | 5.14 (opaque)                         | pass |
| dark  | neutral, reduced transparency            | foreground         | 16.21 (opaque)                        | 16.21 (opaque)                        | pass |
| dark  | neutral, reduced transparency, pressed   | foreground         | 13.17 (opaque)                        | 13.17 (opaque)                        | pass |
| light | page                                     | foreground         | 12.93 (glows at their peaks, stacked) | 14.28 (glows at their peaks, stacked) | pass |
| light | GlassSurface (blurred)                   | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | GlassSurface (unblurred)                 | foreground         | 18.52 (glows at their peaks, stacked) | 18.68 (glows at their peaks, stacked) | pass |
| light | glass Card                               | foreground         | 18.52 (glows at their peaks, stacked) | 18.68 (glows at their peaks, stacked) | pass |
| light | solid surface                            | foreground         | 19.53 (opaque)                        | 19.53 (opaque)                        | pass |
| light | solid surface-muted                      | foreground         | 16.39 (opaque)                        | 16.39 (opaque)                        | pass |
| light | page                                     | foreground-muted   | 5.95 (glows at their peaks, stacked)  | 6.58 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (blurred)                   | foreground-muted   | 7.54 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (unblurred)                 | foreground-muted   | 8.53 (glows at their peaks, stacked)  | 8.60 (glows at their peaks, stacked)  | pass |
| light | glass Card                               | foreground-muted   | 8.53 (glows at their peaks, stacked)  | 8.60 (glows at their peaks, stacked)  | pass |
| light | solid surface                            | foreground-muted   | 8.99 (opaque)                         | 8.99 (opaque)                         | pass |
| light | solid surface-muted                      | foreground-muted   | 7.55 (opaque)                         | 7.55 (opaque)                         | pass |
| light | page                                     | foreground-subtle  | 3.14 (glows at their peaks, stacked)  | 6.58 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (blurred)                   | foreground-subtle  | 3.98 (glows at their peaks, stacked)  | 7.84 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (unblurred)                 | foreground-subtle  | 4.49 (glows at their peaks, stacked)  | 8.60 (glows at their peaks, stacked)  | pass |
| light | glass Card                               | foreground-subtle  | 4.49 (glows at their peaks, stacked)  | 8.60 (glows at their peaks, stacked)  | pass |
| light | solid surface                            | foreground-subtle  | 4.74 (opaque)                         | 8.99 (opaque)                         | pass |
| light | solid surface-muted                      | foreground-subtle  | 3.98 (opaque)                         | 7.55 (opaque)                         | pass |
| light | page                                     | link               | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (blurred)                   | link               | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (unblurred)                 | link               | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | pass |
| light | glass Card                               | link               | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | pass |
| light | solid surface                            | link               | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | solid surface-muted                      | link               | 5.28 (opaque)                         | 5.28 (opaque)                         | pass |
| light | page                                     | link-hover         | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (blurred)                   | link-hover         | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | pass |
| light | GlassSurface (unblurred)                 | link-hover         | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | pass |
| light | glass Card                               | link-hover         | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | pass |
| light | solid surface                            | link-hover         | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | solid surface-muted                      | link-hover         | 5.28 (opaque)                         | 5.28 (opaque)                         | pass |
| light | page                                     | danger             | 3.48 (glows at their peaks, stacked)  | 3.84 (glows at their peaks, stacked)  | open |
| light | GlassSurface (blurred)                   | danger             | 4.41 (glows at their peaks, stacked)  | 4.58 (glows at their peaks, stacked)  | open |
| light | GlassSurface (unblurred)                 | danger             | 4.98 (glows at their peaks, stacked)  | 5.02 (glows at their peaks, stacked)  | open |
| light | glass Card                               | danger             | 4.98 (glows at their peaks, stacked)  | 5.02 (glows at their peaks, stacked)  | open |
| light | solid surface                            | danger             | 5.25 (opaque)                         | 5.25 (opaque)                         | open |
| light | solid surface-muted                      | danger             | 4.41 (opaque)                         | 4.41 (opaque)                         | open |
| light | page                                     | success            | 2.84 (glows at their peaks, stacked)  | 3.14 (glows at their peaks, stacked)  | open |
| light | GlassSurface (blurred)                   | success            | 3.60 (glows at their peaks, stacked)  | 3.75 (glows at their peaks, stacked)  | open |
| light | GlassSurface (unblurred)                 | success            | 4.07 (glows at their peaks, stacked)  | 4.11 (glows at their peaks, stacked)  | open |
| light | glass Card                               | success            | 4.07 (glows at their peaks, stacked)  | 4.11 (glows at their peaks, stacked)  | open |
| light | solid surface                            | success            | 4.30 (opaque)                         | 4.30 (opaque)                         | open |
| light | solid surface-muted                      | success            | 3.61 (opaque)                         | 3.61 (opaque)                         | open |
| light | page                                     | warning            | 2.05 (glows at their peaks, stacked)  | 2.27 (glows at their peaks, stacked)  | open |
| light | GlassSurface (blurred)                   | warning            | 2.60 (glows at their peaks, stacked)  | 2.70 (glows at their peaks, stacked)  | open |
| light | GlassSurface (unblurred)                 | warning            | 2.94 (glows at their peaks, stacked)  | 2.97 (glows at their peaks, stacked)  | open |
| light | glass Card                               | warning            | 2.94 (glows at their peaks, stacked)  | 2.97 (glows at their peaks, stacked)  | open |
| light | solid surface                            | warning            | 3.10 (opaque)                         | 3.10 (opaque)                         | open |
| light | solid surface-muted                      | warning            | 2.60 (opaque)                         | 2.60 (opaque)                         | open |
| light | page                                     | brand              | 4.16 (glows at their peaks, stacked)  | 4.60 (glows at their peaks, stacked)  | open |
| light | GlassSurface (blurred)                   | brand              | 5.28 (glows at their peaks, stacked)  | 5.49 (glows at their peaks, stacked)  | open |
| light | GlassSurface (unblurred)                 | brand              | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | open |
| light | glass Card                               | brand              | 5.97 (glows at their peaks, stacked)  | 6.02 (glows at their peaks, stacked)  | open |
| light | solid surface                            | brand              | 6.29 (opaque)                         | 6.29 (opaque)                         | open |
| light | solid surface-muted                      | brand              | 5.28 (opaque)                         | 5.28 (opaque)                         | open |
| light | page                                     | uv                 | 4.15 (glows at their peaks, stacked)  | 4.58 (glows at their peaks, stacked)  | open |
| light | GlassSurface (blurred)                   | uv                 | 5.26 (glows at their peaks, stacked)  | 5.47 (glows at their peaks, stacked)  | open |
| light | GlassSurface (unblurred)                 | uv                 | 5.94 (glows at their peaks, stacked)  | 5.99 (glows at their peaks, stacked)  | open |
| light | glass Card                               | uv                 | 5.94 (glows at their peaks, stacked)  | 5.99 (glows at their peaks, stacked)  | open |
| light | solid surface                            | uv                 | 6.27 (opaque)                         | 6.27 (opaque)                         | open |
| light | solid surface-muted                      | uv                 | 5.26 (opaque)                         | 5.26 (opaque)                         | open |
| light | primary, rest                            | brand-foreground   | 4.81 (canvas)                         | 4.81 (canvas)                         | pass |
| light | primary, pressed                         | brand-foreground   | 6.29 (canvas)                         | 6.29 (canvas)                         | pass |
| light | uv, rest                                 | uv-foreground      | 4.55 (canvas)                         | 4.55 (canvas)                         | pass |
| light | uv, pressed                              | uv-foreground      | 6.27 (canvas)                         | 6.27 (canvas)                         | pass |
| light | danger, rest                             | danger-foreground  | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| light | danger, pressed                          | danger-foreground  | 5.00 (canvas)                         | 5.00 (canvas)                         | pass |
| light | neutral (and chip, off), rest            | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | neutral (and chip, off), rest, unblurred | foreground         | 18.52 (glows at their peaks, stacked) | 18.68 (glows at their peaks, stacked) | pass |
| light | neutral (and chip, off), pressed         | foreground         | 16.39 (canvas)                        | 16.39 (canvas)                        | pass |
| light | glass Badge, rest                        | foreground         | 16.38 (glows at their peaks, stacked) | 17.03 (glows at their peaks, stacked) | pass |
| light | glass Badge, rest, unblurred             | foreground         | 18.51 (glows at their peaks, stacked) | 18.67 (glows at their peaks, stacked) | pass |
| light | chip, on, rest                           | foreground-inverse | 19.53 (canvas)                        | 19.53 (canvas)                        | pass |
| light | primary, reduced transparency            | brand-foreground   | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | primary, reduced transparency, pressed   | brand-foreground   | 6.29 (opaque)                         | 6.29 (opaque)                         | pass |
| light | uv, reduced transparency                 | uv-foreground      | 6.27 (opaque)                         | 6.27 (opaque)                         | pass |
| light | uv, reduced transparency, pressed        | uv-foreground      | 6.27 (opaque)                         | 6.27 (opaque)                         | pass |
| light | danger, reduced transparency             | danger             | 5.25 (opaque)                         | 5.25 (opaque)                         | pass |
| light | danger, reduced transparency, pressed    | danger             | 5.25 (opaque)                         | 5.25 (opaque)                         | pass |
| light | neutral, reduced transparency            | foreground         | 16.39 (opaque)                        | 16.39 (opaque)                        | pass |
| light | neutral, reduced transparency, pressed   | foreground         | 12.30 (opaque)                        | 12.30 (opaque)                        | pass |

phone, after: 564 of 564 gated rows pass 4.5:1; 0 fail. 75 open (status-colour) rows under 4.5:1, reported and not gated.

## The web fallbacks (`packages/ui/src/styles/tokens.css`)

- `prefers-reduced-transparency: reduce` and `prefers-contrast: more`: `.jg-glass` → opaque `surface`,
  `border-strong`, `backdrop-filter: none`, `background-image: none`, inner light cleared, rim hidden;
  `jg-glass-brand` solid `brand`, `jg-glass-uv` solid `uv`, `jg-glass-danger` `danger` on `surface`; the
  `<body>` glows and the web's `glass-backdrop` layer off.
- `forced-colors: active`: the same removals, in `Canvas` / `CanvasText` / `ButtonFace` / `ButtonText`.
  Chromium's UA alone drops the gradients but keeps `backdrop-filter: blur(25px)` and a translucent
  `rgba(…, 0.5)` background (probe, 2026-10-21), so the block is needed.
- Tests: `packages/ui/test/glass-fallback.test.ts` (the kit stylesheet compiled through Tailwind after the
  preset: the three media blocks, the `.jg-glass` / `::before` / tone rules, unlayered, the tone classes on
  `Button` / `IconButton`); `apps/web/e2e/glass-fallback.spec.ts` (Chromium, `/login`: by default the card
  is translucent and blurred; under each of the three media the card has `backdrop-filter: none`,
  `background-image: none`, an opaque background and no rim, and the glows are off. Reduced transparency
  goes through CDP `Emulation.setEmulatedMedia`, since Playwright 1.64's `emulateMedia` has no
  `reducedTransparency`; the spec asserts `matchMedia` matches first).

## Screenshots (`after/`)

Re-captured 2026-10-21 with `../task-117u-glass-final/capture-web.mjs`, `capture-business.spec.ts` and
`capture-admin.spec.ts` (`CAPTURE_OUT`), against this branch's own standalone builds on :3160 (web), :3161
(business) and :3162 (admin), with the local api-core on :3001. Phone shots (390x844 @2x) are stored at half
resolution.

| Files                                                | Screen                            |
| ---------------------------------------------------- | --------------------------------- |
| `web-home-{phone,desktop}-{dark,light}.png`          | consumer home                     |
| `web-sign-in-{phone,desktop}-{dark,light}.png`       | sign in                           |
| `web-settings-{phone,desktop}-{dark,light}.png`      | settings                          |
| `web-event-{phone,desktop}-{dark,light}.png`         | a sent Meetup Event (full page)   |
| `business-overview-{phone,desktop}-{dark,light}.png` | business overview                 |
| `admin-home-{phone,desktop}-{dark,light}.png`        | admin dashboard                   |
| `web-sign-in-desktop-dark-forced-colors.png`         | sign in, `forced-colors: active`  |
| `web-sign-in-desktop-dark-contrast-more.png`         | sign in, `prefers-contrast: more` |
| `web-home-desktop-dark-contrast-more.png`            | home, `prefers-contrast: more`    |

The last three are `capture-fallbacks.mjs`. Mobile: the phone derives the new tokens unchanged (dimmer
glows, lighter secondary text in dark, regolith-400 `subtle` in light); Jest and the contrast rows cover it,
and no emulator screenshots were taken for this task.
