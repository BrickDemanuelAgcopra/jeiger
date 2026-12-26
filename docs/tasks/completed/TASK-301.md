- [x] TASK-301 · 2026-12-26 · RPS-2, RPS-8 · files: `rps-bout.ts`, `rps-rig.ts`, `hall-crowd.ts`, `hall.ts`, `hall-look.ts`, `face-off-motion.ts`, `face-off.tsx`, both test files (2ee97791, c7fa41f0) · verification: CI runs 51954567762 (full, 50/50 jobs) and 51954564006 green on c7fa41f0; released v0.7.122 (deploy run 51957317989, smoke 29 passed / 0 failed). One practice round watched signed in on jeiger.com, desktop Chrome, 2026-12-26: throw at 1.44 s, explosion at 9.19 s, winner named at 9.38 s, over at 11.96 s; 61 fps, worst frame 67 ms; the arena scrolled from 220 px above the window back under the header. Not checked: a real phone, a live two-player match, a bought arena theme; the light theme was looked at for TASK-300 only.

Opened as: TASK-301 · RPS-2, RPS-8 · **Fight night on the web: bleachers, a cheering crowd, and a bout before the explosion** (owner, 2026-12-26; PRD §12 q1504). `packages/ui/src/game/rps-bout.ts` and `rps-rig.ts`; `apps/web/src/components/play/` (`hall-crowd.ts`, `hall.ts`, `hall-look.ts`, `face-off-motion.ts`, `face-off.tsx`). Presentation only: no rule, contract or server change; no new colour. The phone is TASK-297.

- **Acceptance:**
  - The bout lasts 5 to 10 seconds, and both seats land and duck the same number of blows whoever won.
  - Nobody is named, by word, score or crowd, before the explosion.
  - Desktop and phone width, light theme and reduced motion each give a complete arena; a phone sees the fight after pressing Commit.
  - Lint, typecheck and format clean locally; tests on CI.
  - Seen moving on the deployed site.
