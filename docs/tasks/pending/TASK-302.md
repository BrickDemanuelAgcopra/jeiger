- [ ] TASK-302 · RPS-2, RPS-8 · **The fight and the crowd in the phone app** (owner, 2026-12-26; PRD §12 q1505). The website's arena built into the app and played offline in a web view: `apps/web/scripts/build-phone-arena.mjs`, `apps/web/src/components/play/phone/`, `apps/mobile/src/components/play/` (`FaceOff`, `RpsArena3D`, `PlayArena`), `packages/contracts/src/rps-phone-arena.ts`. Replaces the React Three Fiber scene. Presentation only: no rule, server or deadline change. The pick tiles' own drawing stays with TASK-297.
- **Acceptance:**
  - The bout, the crowd, the explosion and the winner play in the app from the server's result, as on the website; a test fails when the app's copy is behind.
  - Nothing on the phone names the winner before the arena does: sound, haptic, score, victory animation, result card, who pays.
  - The page loads nothing and navigates nowhere; a device that cannot draw it gets the 2D arena.
  - Lint, typecheck and format clean locally; Vitest and Jest on CI; `expo export` for both platforms.
  - Seen moving in the app on an Android emulator or a phone (the emulator needs the owner's go-ahead, owner rule 2026-10-25).

Part: Part H
