# TASK-117s PR-1 — evidence

Shell + home: dark-first by default, the page on `canvas` under the UV glow, the kit's hero.
Reference: Storybook `Kits/Consumer web → MasonryHome` (`kit/`).

Captured with `node docs/evidence/task-117s/capture.mjs <origin> <label> [screen…]` against a local
standalone build (`:3100`), `masonry_home_v2` enabled, the browser reporting an OS **light** preference
throughout. Phone = 390×844 @2x, desktop = 1440×900.

| Folder    | What                                                       |
| --------- | ---------------------------------------------------------- |
| `before/` | `origin/main` (d5389611): home, card menu open, sign-in    |
| `after/`  | this branch: home, card menu open, sign-in, search, groups |
| `kit/`    | the Claude Design kit as drawn (Storybook), dark + light   |

Themes per shot: `first-visit` (nothing stored: now **dark**, was light under an OS light preference),
`dark` and `light` (stored `jg-theme`, the toggle's choice — still wins).

Local cards carry no images (seed data), so the media area shows the placeholder gradient. With 12
equal-height cards CSS column balancing fills 4 of the 5 desktop columns; that is the column ladder from
`feed.columns`, not a layout bug.

## Contrast (WCAG AA, 4.5:1 for text)

Computed from the token source (`packages/config/src/tailwind-preset.ts`), oklch → sRGB.

| Pair                              | Dark      | Light    |
| --------------------------------- | --------- | -------- |
| foreground / canvas               | 19.15     | 18.72    |
| muted / canvas                    | 7.69      | 8.62     |
| subtle / canvas                   | **4.22**  | 4.53     |
| link / canvas                     | 10.93     | **3.99** |
| brand-foreground / brand (button) | 7.17      | **4.16** |
| foreground at the UV-glow peak    | 10.37     | —        |
| muted at the UV-glow peak         | **~4.16** | 7.60     |
| link at the UV-glow peak          | 5.92      | **3.51** |

The bold pairs fail AA. They are the design's own Ember values, unchanged here: PR-1 is styling only and
the owner is choosing the palette (TASK-117t, "don't choose colours yourself"). The chosen palette must
clear every row; the a11y spec's known-defect contrast test stays pinned to the light theme until then.
