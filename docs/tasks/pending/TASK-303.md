- [ ] TASK-303 · RPS-2, RPS-8 · **The phone's pick buttons match the fighters** (owner, 2026-12-26; PRD §12 q1506). `packages/ui-native/src/game/RpsCharacter.tsx` and `RpsHand.tsx` redrawn from the website's glove, whose poses, outlines and palette steps move to `packages/contracts/src/rps-hand-pose.ts`. Presentation only.
- **Acceptance:**
  - Tile, result sheet, history row and 2D arena show the arena's glove on the phone; the website's own drawing is unchanged.
  - No snap between acts, breath and sway out of step, uneven blinks, faces cross-fade; reduced motion keeps only the faces; no timers (`rps-purity`).
  - Lint, typecheck and format clean locally; Vitest and Jest on CI.
  - Seen on a real phone by the owner.

Part: Part H
