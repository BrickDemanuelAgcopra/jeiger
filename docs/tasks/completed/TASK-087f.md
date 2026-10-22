- [x] TASK-087f · 2026-09-24 · EVT-10, PROF-6 · **The TASK-087 phone surfaces** — `apps/mobile`: the
      organizer's Event Boost (`app/events/[eventId]/boost.tsx`, `src/lib/api/ads.ts`,
      `src/lib/boost-view.ts`), the recommend-profile share and landing (`src/components/profile/RecommendPanel.tsx`,
      `app/r.tsx`, `app/settings/recommendations.tsx`, `src/lib/api/recommendations.ts`), and the Instant Match
      dating-code screen and scanner (`app/events/[eventId]/dating-code.tsx`, `app/events/[eventId]/scan.tsx`,
      `src/lib/api/instant-match.ts`), the shared `src/components/CodeQr.tsx` (a required `label`, so the door
      code and the dating code are never confused), entry points in the event, profile and settings screens,
      the camera permission string covering both uses, rules moved to `packages/contracts` (`ads.ts`,
      `profile-recommendation.ts`) with `apps/web` re-exporting them, ADR-111, PRD §12 q686–q689, PDD §12,
      three feature-map rows, the mobile README and CLAUDE.md.

  **The device run, which was the open acceptance item.** The emulator's `10.0.2.2` NAT mangles Metro's
  multipart bundle response (`ProtocolException … 0xd`), so every app loaded from Metro was a black
  screen, `e2e/dating.test.ts` included. The fix takes the bundle off that path instead of chasing the
  transport: `plugins/with-detox.js` now writes
  `debuggableVariants = System.getProperty('detoxEmbedBundle') == 'true' ? [] : ['debug']` into the React
  Native Gradle block, so `-DdetoxEmbedBundle=true` produces a **debug** APK (cleartext, Detox wiring)
  that carries its own `export:embed` bundle; with Metro stopped, RN's dev support finds no packager and
  loads it. Without the property it is RN's own default. `test/detox-plugin.test.ts` asserts the line
  lands in `react {}` and stays idempotent (7 passed; **mutation-checked** — removing the insertion fails
  two). Run as `-c android.attached.debug` against a hand-booted `jeiger_detox` AVD with `adb reverse`
  3001/9000.

  **`e2e/instant-match.test.ts` 6/6 on the emulator** (104.9 s): sign in and open the dating-code screen,
  the code minted only on the button and drawn as a QR, **`CameraView` mounts with the permission
  granted**, a malformed typed code answered the forged-code refusal, Alice's typed code makes a match
  with `matches.origin = 'event_qr'` for the event and **zero `dating_swipes`** for either person, and the
  same code a second time answers the same single match. The first green-environment run failed two
  cases on a **spec bug**, not a product one: under Detox's environment the global `expect` is Detox's
  element matcher, so the database assertions now use `node:assert/strict`. An earlier attempt failed
  all six in `beforeAll` when the fixture's `people` reindex exceeded its 120 s bound; standalone it
  takes 53 s and it passed on every later run. **`e2e/dating.test.ts` 3/3 on the same APK** (101 s),
  which is what proves the embedded-bundle route is general rather than tuned to this spec. The frame
  rule (one `POST` for twelve frames, a Wi-Fi QR ignored) stays a Jest claim, as ADR-111 states: an
  emulator's camera cannot be shown a QR.

  **Gates**: `apps/mobile` typecheck, lint (`check-native-rules`, `check-sdk-pins`) and **281 unit tests**
  (26 suites) green; Prettier clean on every touched file. Earlier in the task: contracts 60 passed in the
  touched files, api 8,307 passed.
