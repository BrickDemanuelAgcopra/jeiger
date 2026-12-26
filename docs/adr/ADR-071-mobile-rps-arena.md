# ADR-071 — The mobile arena: React Three Fiber on `expo-gl`, one projection for both clients

**Status** Accepted · 2026-09-17 · P63 · TASK-063. **The renderer is superseded** (2026-12-26, TASK-302, PRD §12
q1505): the phone plays the website's own arena in an offline web view; the one projection still holds.
**References** PRD RPS-2 · RPS-3 · RPS-5 · RPS-6 · PDD §9.2 · PDD §9.3 · PDD §12 · PDD §18 · PDD §21
(`rps.render_mode`) · ADR-012 §5 (the design system's game layer) · ADR-066 (the RPS domain) · ADR-067
(the room is a view) · ADR-070 (the web arena) · PRD §12 q351–q353, q355–q358

## Context

P62 shipped the web arena and left two things for the phone: the same contract (join the room with the
API's token, move on the API, nudge the room, reveal when asked) and an open question — whether the Expo
client, on React 19.2, should adopt React Three Fiber now that the web could not (q351). The phone also
has three problems the browser does not: no WebCrypto, no `sessionStorage` to keep a sealed pick in, and
no oscillator to synthesise a sound cue with.

## Decisions

### 1. React Three Fiber on the phone, `three` alone on the web — over one pose

R3F 9.7.0 peers on `react >=19 <19.3` and `scheduler ^0.27`. The app's SDK 57 pins are React 19.2.3 on
scheduler 0.27.0, so R3F installs without an override and its native `Canvas` is the one thing that already
knows how to hand a `WebGLRenderer` an `expo-gl` context and call `endFrameEXP` after every frame. The web
stays on `three` driven by hand (ADR-070 §1) until a stable R3F accepts React 19.3.

Two scene implementations is the cost, and it is bounded: both apply the **same** `ScenePose`, computed
by the **same** `poseFor` — so a difference between them is a difference of geometry, never of meaning. The
phone's scene is a pure `RpsScene` component over a pose; `shapeFor`, `handTarget`, `handPaint` and
`ringFor` are exported and table-tested without a GL context. PRD §12 q355.

### 2. The projection and the render-mode rule move into `@jeiger/contracts`

`toViewState` decides which phase a screen shows and whose seal is drawn; `chooseRenderMode` decides why a
viewer sees the flat arena. Two clients that projected differently would show two players two different
games, which is P56's test for what belongs in the contracts ("could a second copy decide differently?").
`rps-projection.ts` holds both, plus `poseFor`; the web keeps thin wrappers that bind its own skin
catalogue. The contracts answer a skin **id**, and each client resolves it against its own palette — the
web's hex, the phone's theme tokens (ADR-012 forbids a literal colour in the app).

### 3. One set of controls for both arenas — now native too

`RpsPickPanel` in `packages/ui-native` is the three tiles, Commit, Reveal and the emote row, extracted from
`RpsArena2D` exactly as P62 did on the web. The 3D arena composes it under a GL view that is hidden from the
accessibility tree, so VoiceOver, TalkBack and Detox drive the same `testID`s whatever `rps.render_mode`
draws. A refusal from the composer is an `alert` in the panel; a silently failed commit is a forfeited
window.

### 4. The sealed pick waits in memory and the keychain

A commit's pick and nonce must survive until the reveal — up to `rps.cycle_minutes` — and P12b's design
layer said where: "the client app's secure storage". `nonce-store.ts` holds the pair in a module map and
mirrors it through `session/secure-store.ts`, the app's one keychain importer, keyed by game and cycle and
removed once the reveal is accepted. A cold start inside the window finds it again; a second device cannot,
which is q352's open question unchanged. Not a credential, but the one thing an opponent who could read
the phone would want, so it lives in the store this app already audits. PRD §12 q356.

### 5. The commitment is `expo-crypto`, proved both ways

Hermes has no `crypto.subtle`. `commitHash` uses the OS's SHA-256 (`digestStringAsync`, hex) and
`getRandomBytes` for the nonce, both injectable; `test/commitment.test.ts` computes every vector through
the contracts' `rpsCommitHash` and through the phone path — once with Node's digest injected (the preimage
rule) and once with `expo-crypto` mocked (what the OS is asked for) — and lower-cases the answer so the
platform's case can never make a commit the server refuses.

### 6. Sounds are rendered assets, haptics are the OS's vocabulary

`expo-audio` plays a source; it cannot synthesise. `scripts/synthesise-sounds.mjs` renders the web's cue
table into seven PCM WAV files (72 KB together), deterministic, and `test/sounds.test.ts` re-renders every
cue and compares bytes, so the assets cannot drift from the table. Sound honours a remembered mute and never
plays over the silent switch; haptics tap on every cue through `expo-haptics`, whose OS setting is the
viewer's own. Every native call is best-effort — a cue that cannot play never fails the move. PRD §12 q357.

### 7. A push is simulated where the platform allows it

Detox hands an iOS simulator a notification at launch (`userNotification`, the `deepLink` under the
payload's custom keys exactly as `push.processor.ts` sends it); Android has no equivalent, so the spec
opens the URL the tap resolves to, one step later on the same path. Both land on `/play/:gameId`, wait for
the room, tap a tile and commit; the database is then checked for a 64-hex commit and no reveal. Written,
unrun, for `.detoxrc.cjs`'s reason. PRD §12 q358.

### 8. Two build facts found by the gates

- **`ws` on device.** `@colyseus/sdk` imports `ws` for its Node fallback and Metro applies neither `browser`
  nor `exports` conditions a phone would want, so it handed Metro the Node build and its `net`, `tls` and
  `zlib` imports. `metro.config.cjs` resolves `ws` to an empty module; React Native's global `WebSocket` is
  what the SDK uses first.
- **R3F's JSX augmentation under pnpm.** `three-types.d.ts` augments `react`'s `JSX.IntrinsicElements`, but
  TypeScript 7 did not apply it to this app; a sibling `.d.ts` restating it did not either, while a module
  imported for its side effect did (`three-jsx.ts`). The probe and its result are recorded in that file.

## Consequences

- `/play/:gameId` on the phone answers the same three visitors as the web page: signed out (a sign-in that
  returns through a `next` path checked against the deep-link allow-list), signed in but not a player (a
  sentence, never a not-found route), and a player.
- `GET /games/:gameId`, `/room-token`, `/commit` and `/reveal` are called directly with the keychain's
  session — a phone needs no BFF — parsed with the contracts wire schemas and never cast.
- The bundlability gate (`expo export`, both platforms, Hermes) is the executed proof for the native
  modules; no device ran the scene here, and the PDD §18 phone half is discharged by the spec's title with
  the run outstanding.
