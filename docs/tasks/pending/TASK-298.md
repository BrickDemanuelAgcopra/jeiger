- [ ] TASK-298 · RPS-2, RPS-8 · **The RPS round as a show, on the web** (owner, 2026-12-25; PRD §12 q1502). The approved motion probe on `/play/[gameId]` and `/games/practice`: the chosen sign swells to twice its size, the two signs tussle, explode into little falling signs, and the winner climbs out, in a hall with depth. Scope: `packages/ui/src/game/` (`RpsCharacter`, `RpsRig`, `RpsHand`, `RpsPickPanel`) and `apps/web/src/components/play/` (`hall.ts`, `hall-look.ts`, `face-off-motion.ts`, `face-off.tsx`, `rps-arena-3d.tsx`). Presentation only: no rule, contract or server change; the phone is TASK-297.
- **Acceptance:**
  - Win, loss and draw each play from the server's result; no winner is named before the explosion, and a draw explodes nothing.
  - The opponent's sign is never drawn before the reveal, and this viewer's unsent choice never leaves the tab.
  - Reduced motion, a missing canvas and the 2D preference each still give a complete arena.
  - Lint, typecheck and format clean locally; unit tests on CI.
  - Seen moving on the deployed site at desktop and phone width.

Part: Part H
