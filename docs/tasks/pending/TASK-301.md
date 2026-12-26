- [ ] TASK-301 · RPS-2, RPS-8 · **Fight night on the web: bleachers, a cheering crowd, and a bout before the explosion** (owner, 2026-12-26; PRD §12 q1504). `packages/ui/src/game/rps-bout.ts` and `rps-rig.ts`; `apps/web/src/components/play/` (`hall-crowd.ts`, `hall.ts`, `hall-look.ts`, `face-off-motion.ts`, `face-off.tsx`). Presentation only: no rule, contract or server change; no new colour. The phone is TASK-297.
- **Acceptance:**
  - The bout lasts 5 to 10 seconds, and both seats land and duck the same number of blows whoever won.
  - Nobody is named, by word, score or crowd, before the explosion.
  - Desktop and phone width, light theme and reduced motion each give a complete arena; a phone sees the fight after pressing Commit.
  - Lint, typecheck and format clean locally; tests on CI.
  - Seen moving on the deployed site.

Part: Part H
