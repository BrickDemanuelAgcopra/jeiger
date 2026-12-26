- [ ] TASK-300 · RPS-2, RPS-8 · **The RPS arena, calm and professional, on the web** (owner, 2026-12-25; PRD §12 q1503). Front-facing trainers on the hand characters, and a quieter arena: `packages/ui/src/game/` (`RpsCharacter`, `RpsRig`, `RpsHand`, `RpsPickPanel`, `RpsHud`) and `apps/web/src/components/play/`, `rps-practice/`. Presentation only: no rule, contract, timing or server change; no new colour. The phone is TASK-297.
- **Acceptance:**
  - Both shoes face the reader, standing, jumping, and on the mirrored seat.
  - The characters are drawn at their own proportions, with their feet on the stage (they were squeezed into a square box).
  - Dark and light theme, reduced motion, desktop and phone width each give a complete arena; the score stays on one line at 360 px.
  - Lint, typecheck and format clean locally; tests on CI.
  - Seen moving on the deployed site.

Part: Part H
