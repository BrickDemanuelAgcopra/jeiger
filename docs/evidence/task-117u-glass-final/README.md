# TASK-117u4 — the darker orange, and liquid glass on every page (evidence)

Owner, 2026-10-21: "Darker orange that sits well with the text. I think it will be good enough. … Roll this
out and implement in all the pages of web and mobile versions." The rule is ADR-012 §6, "The darker orange".

## Tokens (light theme only; dark unchanged)

| Light token          | Before            | After                 |
| -------------------- | ----------------- | --------------------- |
| `brand`              | ember-600         | ember-700             |
| `brand-hover`        | ember-500         | ember-700             |
| `brand-press`        | ember-700         | ember-700 (unchanged) |
| `glass-brand`        | ember-600 at 0.85 | ember-700 at 0.85     |
| `glass-brand-border` | ember-400 at 0.70 | ember-500 at 0.70     |
| `link`               | ember-600         | ember-700             |
| `link-hover`         | ember-700         | ember-700 (unchanged) |
| `uv`                 | uv-600            | uv-700                |
| `uv-hover`           | uv-500            | uv-700                |

UV follows the owner's "darker so it sits well with the text" rule on the sibling accent: its light plate
was 3.25:1 and uv-700 is the step that passes.

## Contrast (WCAG 2.x; 4.5:1 for text)

> **TASK-117v (2026-10-21):** `contrast.mjs` now prints the gated computation in
> `packages/config/src/glass-contrast.ts` (every text token and label, stacked glows gated, exit 1 on a
> failure) and `contrast-output.txt` is its output on the TASK-117v tokens. The tables below are the
> TASK-117u4 figures; the gaps listed as still failing are closed there — see `../task-117v/README.md`.

`pnpm --filter @jeiger/config build && node docs/evidence/task-117u-glass-final/contrast.mjs` — the v3
script (the v3 one, removed at TASK-117v; same layers, grounds and text positions) plus two tables: text
straight on the page, and the light primary / UV labels per ground and placement. The full output is
`contrast-output.txt`. Every dark row is byte-identical to the output before the change.

| Light pair                               | Before | After | AA   |
| ---------------------------------------- | ------ | ----- | ---- |
| bone on `primary`, rest (worst ground)   | 3.44   | 4.81  | pass |
| bone on `primary`, hover                 | 3.65   | 5.29  | pass |
| bone on `primary`, pressed               | 4.16   | 6.29  | pass |
| bone on `uv`, rest (worst ground)        | 3.25   | 4.55  | pass |
| bone on `uv`, hover                      | 3.82   | 5.61  | pass |
| bone on `uv`, pressed                    | 4.12   | 6.27  | pass |
| `link` on the page, canvas               | 3.99   | 6.03  | pass |
| `link` on the page, worst glow peak      | 3.31   | 5.01  | pass |
| `link` on a glass panel, canvas          | 4.09   | 6.18  | pass |
| `link` on a glass panel, worst glow peak | 3.76   | 5.69  | pass |

Primary rest per ground (page / in a glass panel): canvas 4.84 / 4.81, UV glow peak 5.00 / 4.88, horizon
peak 4.95 / 4.88, low UV peak 5.00 / 4.88. UV rest: canvas 4.56 / 4.55, UV peak 4.70 / 4.60, horizon 4.77 /
4.66, low UV 4.70 / 4.60. The "stacked peaks" rows are a bound no pixel reaches (light link on the page
4.16 there, was 2.75).

Still failing, unchanged and outside this decision: dark `foreground-subtle` (2.57–3.61 on glass, 2.11–4.21
on the page) and light `foreground-subtle` over a glow (4.29–4.41 on glass, 3.77–4.01 on the page), and dark
`foreground-muted` straight on the page at the horizon glow's peak (3.83).

## Earlier passes

The PNGs of the earlier passes (TASK-117s events and groups/auth, TASK-117u v1 web/business/admin/mobile, glass v2, liquid glass v3) were removed before the PR to keep the repository small; their READMEs, capture scripts and contrast tables stay in their folders. The side-by-side history (main, v2, v3, final) is the owner's private review page, https://claude.ai/artifact/E5c1cppJDuuE3RUMwU1qbS. Phone and mobile shots here are stored at half resolution.
