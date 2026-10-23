- [x] TASK-063 · 2026-09-17 · PRD RPS-2 (touching RPS-3, RPS-5, RPS-6) · PDD §9.2, §9.3, §12, §18, §21 (`rps.render_mode`, `rps.reminders`, `rps.outage_grace_minutes`) · Feature map §13 · files listed below · `turbo run typecheck` **13/13**, `turbo run lint` **13/13**, `turbo run test` **13/13** (api 333 files · contracts 66 files / 1,378 · web 33 files · ui 14 files · game 5 files · ui-native 318 · mobile **136** (12 suites, 68 → 136) · admin 14 files · business 8 files · config 3 files); `expo export` **both platforms bundle** (ios + android Hermes bytecode, seven WAV assets in the manifest); the PDD §18 gate **31/31** with the phone half now a covering entry; `format:check` clean; `pnpm audit --audit-level=high` 4 moderate, 0 high, 0 critical; **Detox not run** (see below)

  **Prompt:** P63 · **ADR:** `docs/adr/ADR-071-mobile-rps-arena.md` · **PRD §12:** q355–q358 added; q351 narrowed (the phone adopts R3F, the web waits).

  **Compatibility, verified before the first line.** R3F 9.7.0 peers on `react >=19 <19.3`, `scheduler ^0.27`, `expo-gl >=11`, `expo-asset >=8.4`, `expo-file-system >=11`, `react-native >=0.78`. The app's SDK 57 pins are React 19.2.3 on scheduler 0.27.0, so it installs with no override; `expo-gl 57.0.2`, `expo-asset 57.0.17`, `expo-file-system 57.0.7`, `expo-haptics 57.0.3`, `expo-audio 57.0.5`, `expo-crypto 57.0.3` are the matrix's versions and `check-sdk-pins` passes. Two facts only the export found: `@colyseus/sdk`'s `ws` import resolves to the Node build on a phone (Metro applies no `browser` condition) — resolved to an empty module in `metro.config.cjs`; and R3F's JSX augmentation did not apply under TS 7 + pnpm — restated as a module the scene imports (`three-jsx.ts`, probe recorded).

  **What shipped**

  - **One projection for both clients.** `toViewState`, `toResolution`, `poseFor`, `ringFraction` and `chooseRenderMode` moved from `apps/web` into `@jeiger/contracts` (`rps-projection.ts`, 26 new tests); the web keeps thin wrappers binding its skin catalogue. The contracts answer a skin **id**; each client resolves it (web hex, phone theme tokens).
  - **`RpsPickPanel` natively.** Extracted from `RpsArena2D` in `packages/ui-native` (9 tests), so the GL and 2D arenas share one set of tiles, Commit, Reveal, emotes and `testID`s; a composer refusal is an `alert`. Two volume icons added for the mute control.
  - **`/play/[gameId]` on the phone.** Signed out → a sign-in that returns through `next` (checked by `returnPath` against the deep-link allow-list; login and MFA honour it); not a player → a sentence; a player → `GET /games/:id` + `/room-token` + presentation from reads the viewer already has (`presentation.ts`). `PlayArena` is the twin of the web's: `useRpsRoom` (join with the API's token, `?game=` routing, re-join a closed room), a move is API first (`games.ts`: the hash only) then a `{ cycleNo }` nudge, reveal on request once per cycle, `cycle_resolved` / `match_decided` / `emote` parsed with the room schemas, the sheet's sentence is the server's word.
  - **The 3D arena.** `RpsScene` on R3F's native `Canvas` over `expo-gl`: floor, grid, a ring bound to the server's `closesAt`, two primitive hands, a translucent seal, the winner lit and raised; `frameloop="demand"` and snapped poses under reduced motion; `SceneBoundary` turns a GL failure into the 2D arena. The GL view is hidden from the accessibility tree; one polite sentence (`describeScene`) stands in.
  - **The commitment.** `expo-crypto` SHA-256 and CSPRNG, injectable; proved both ways against `@jeiger/contracts/crypto` with Node's digest injected and with `expo-crypto` mocked (SHA-256, hex, case normalised).
  - **The sealed pick.** Memory first, the keychain as the mirror through `session/secure-store.ts` (the one importer; keys `jeiger.v1.rps.<game>.<cycle>`), restored on a cold start, removed once revealed; viewer preferences (mute, 2D) beside it under `jeiger.v1.pref.<name>` as a `useSyncExternalStore` store.
  - **Haptics and sound.** `expo-haptics` per cue; seven WAV cues rendered from the web's table by `scripts/synthesise-sounds.mjs` (72 KB), played by `expo-audio`, never over the silent switch; `test/sounds.test.ts` re-renders every cue and compares bytes.
  - **The Detox journey.** `e2e/play.test.ts`: the invitee signs in, receives the challenge push (iOS `userNotification`; Android the URL the tap resolves to), Play opens, the room connects, a tile is tapped and committed; then the database shows a 64-hex `p2_commit` and no reveal, and a cold start on the universal link finds the seal. Fixtures: `sentRpsChallenge`, `acceptByLink`, `gameIdByEvent`, `openCycle`, `cleanUpGame`, `allowDateEventWithoutMatch` (+ Redis cache drop), `linkParticipantToAccount`.
  - **Purity gate.** `test/rps-purity.test.ts` greps `src/lib/game`, `src/components/play` and `app/play` for `beats|resolveCycle|scoreAfter|matchWinner|winsNeeded|verifyRpsReveal|rpsCommitHash` and any hand-to-hand table.

  **Files touched** (commits `ba0cb42` deps, `1ede306` contracts projection + web wrappers, `2ed43ce` native panel, `491c3c6` icons, `87f32cb` mobile arena, `726bd2f` tests + e2e + gate, `685b9dd` contracts test rename, and the docs commit)

  - Contracts: `packages/contracts/src/rps-projection.ts` (new), `src/index.ts`, `test/rps-projection.test.ts` (new).
  - Web: `src/lib/game/view-state.ts`, `src/lib/game/scene-pose.ts` (wrappers), `src/components/play/play-arena.tsx` (`chooseRenderMode`).
  - ui-native: `src/game/RpsPickPanel.tsx` (new), `src/game/RpsArena2D.tsx`, `src/core/Icon.tsx`, `src/index.ts`, `DESIGN.md`, `test/rps-pick-panel.test.tsx` (new), `test/story-screen.test.tsx`.
  - Mobile: `app/play/[gameId].tsx` (new), `app/(auth)/login.tsx`, `app/(auth)/mfa.tsx`, `src/components/play/{PlayArena,RpsArena3D,RpsScene}.tsx`, `use-rps-room.ts`, `three-jsx.ts` (new), `src/lib/api/games.ts`, `src/lib/game/{commitment,nonce-store,preferences,feedback,presentation,virtual-goods-stub}.ts`, `audio-assets.d.ts`, `src/lib/return-path.ts`, `src/lib/session/secure-store.ts`, `metro.config.cjs`, `scripts/synthesise-sounds.mjs` (new), `assets/sounds/*.wav` (7, new), `package.json`, `README.md`; tests `test/{play-arena,use-rps-room}.test.tsx`, `test/{play-logic,commitment,nonce-store,sounds,rps-purity}.test.ts` (new); `e2e/play.test.ts` (new), `e2e/support/fixtures.ts`.
  - API: `test/quality/testing-strategy.test.ts` (the TASK-063 waiver becomes two covering entries).
  - Docs: `docs/adr/ADR-071-mobile-rps-arena.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q355–q358, `docs/JEIGER_PDD.md` §9.3, `docs/jeiger-feature-map.md` §13, `CLAUDE.md`, `Pending_Tasks.md`.
  - Dependencies: `@react-three/fiber 9.7.0`, `three 0.186.0`, `@types/three 0.186.0`, `expo-gl 57.0.2`, `expo-asset 57.0.17`, `expo-file-system 57.0.7`, `expo-haptics 57.0.3`, `expo-audio 57.0.5`, `expo-crypto 57.0.3`, `@colyseus/sdk 0.18.2`, `ioredis` (dev, e2e). Session-start upgrades: `@colyseus/schema 5.0.33`, `lucide-react-native 1.47.0`, `@aws-sdk/client-s3` + `s3-request-presigner 3.1135.0`, `@types/node 26.6.1` everywhere. Left: the Expo/RN SDK 57 group (pinned by design), `jsdom 30.1.0` (held since P59).

  **Verification**

  ```
  turbo run typecheck                     13/13
  turbo run lint                          13/13 (mobile: oxlint + check-native-rules + check-sdk-pins clean)
  turbo run test                          13/13 — api 333 files · contracts 66 files, 1378 tests ·
                                          ui-native 318 · mobile 136 (12 suites) · web 33 files ·
                                          ui 14 · game 5 · admin 14 · business 8 · config 3
  expo export --platform ios --platform android
                                          ios entry-e44b7cb… (10 MB hbc), android entry-437dcc1… (10 MB hbc),
                                          assets/sounds/{select,commit,reveal,win,loss,draw,emote}.wav bundled
  apps/api test/quality/testing-strategy  31/31 (E2E and Key user flows name apps/mobile/e2e/play.test.ts)
  mobile play-arena.test.tsx              7/7 — 2D for the rule; 3D with the GL view over the same panel;
                                          commit = 64-hex hash on the API + {cycleNo} nudge, pair held and
                                          verified by verifyRpsReveal; reveal answered once when the room
                                          asks, seal forgotten; the sheet says "Rock crushes scissors." then
                                          "The bill's on Ravi."; a 409 shows the server's sentence and
                                          forgets the seal; emote relayed by id; Fallback is a notice
  mobile commitment.test.ts               6/6 both ways vs rpsCommitHash (Node digest injected; expo-crypto mocked)
  mobile sounds.test.ts                   15/15 byte-for-byte against the generator; header checked
  pnpm format:check                       clean
  pnpm audit --audit-level=high           4 moderate, 0 high, 0 critical
  ```

  **Not done, and why**

  - **Detox was not run.** Same blocker as every suite in `apps/mobile/e2e` (`.detoxrc.cjs`): no instrumentation config plugin published for SDK 57, and no emulator or simulator in this environment. The journey is written against the same stack the web spec ran on, and `expo export` for both platforms is the executed proof that the native modules bundle. One unknown a run will settle: whether expo-notifications delivers a Detox `userNotification`'s custom keys as `content.data` (q358).
  - **No device drew the scene.** R3F's native `Canvas` and `expo-gl` are exercised by the bundle, not by a GPU; the arena's decisions are tested against a mocked `Canvas`.
  - **Two scene implementations** (q355): the web stays on hand-driven `three` until a stable R3F accepts React 19.3.
  - **The sound cue table is written twice** (q357): web `sound.ts` and the phone generator, kept in step by reading.
  - **A second device still cannot reveal** what the first sealed (q352, unchanged).
