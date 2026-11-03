- [x] TASK-224 · 2026-11-02 · RPS-2, RPS-6 · PRD §12 q1345 · **The face-off's motion, and a practice arena (owner, 2026-11-02).** The owner called the CSS pump mechanical and approved a spring prototype. Scope (web): the fists swing in toward each other 45°/55°/65° rooted at the base with an elastic bend, hold, throw and land (`face-off-motion.ts`, `SWING_MS`, the sheet waits `SWING_HOLD_MS`); a ring of six sign coins orbits from this viewer's Commit and brings rock, paper, scissors to the front on the beats; the three pick keys light like a piano until the result (≤ ~3 lights a second per key); the winner's sign rains as tiny coins; `/games/practice` plays the same `RpsArena3D` against the house, each round resolved on the server with `resolveCycle`. Acceptance: lint/typecheck/format clean; the face-off unit tests and `face-off-motion.test.ts` green on CI; a practice round walked in a production build.

Part: Part G

## Status (2026-11-02): built, walked locally, awaiting CI and the owner's test on prod

- **Walked** in a local `next build` + `next start` with a stand-in session cookie (no API needed: the round is a Server Action): ring visible 0.1 s after Commit, the key row at the reveal, swing peaks measured **46°, 56°, 66°**, throw 61°, signs at 3.9 s; a draw rained nothing, a win rained 46 coins; keys lit on both the panel tiles and the stand-in row; no page errors.
- **Found by the walk:** a percentage padding on the coin resolved against the ring's width and collapsed the face (fixed: `em`); `size-full` was not in the built CSS (sizes are inline now).
- **Not covered:** the phone's face-off still pumps (TASK-157); a real two-player game on prod needs TASK-169d (no visitor is placed by country, so the US/CA `date_events`/`rps_challenge` targeting reaches nobody and `rps_games` is empty on prod).

## Closed (2026-11-02)

- **Shipped:** v0.7.23 (3b5b00a7, the motion and `/games/practice`), v0.7.24 (27ac4845, Games and Practice RPS in the account menu); deploy runs green, `/games/practice` signed out answers 307 → `/login`.
- **CI:** run 41519800330 green on every job (unit incl. `face-off-clock.test.tsx`, `face-off-motion.test.ts`, `consumer-header.test.tsx`; Playwright).
- **Owner follow-up (after v0.7.24):** the ring was partly hidden under the sticky header, and the front coin should grow half again. `face-off-motion.ts` now swells the coin at the front by `FRONT_GROW` (0.5, `sin(a)^6`, so the neighbours a slot away keep their size) and eases the whole ring down until its highest coin clears `[data-slot="app-header"]` and the arena's top edge; the ring isolates its own stacking. Files: `apps/web/src/components/play/face-off-motion.ts`, `face-off.tsx`, PRD q1345.
