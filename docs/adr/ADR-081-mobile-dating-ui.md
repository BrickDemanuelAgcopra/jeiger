# ADR-081 — The phone's dating UI, and Detox on Android

**Status** Accepted · 2026-09-18 · P73 · TASK-073
**References** PRD DATE-1…DATE-7 · SOC-2 · VER-1 · GEO-3 · Feature map §15, §19, §30 · PRD §12 q418, q439–q445,
q167 (resolved), q358 · ADR-080 (web dating UI) · ADR-071 (mobile RPS arena) · ADR-064 (mobile Phase-2 parity)

## Context

P72 built the dating surface on the web. The phone needed the same surface, plus what only a phone does:
a gesture deck, a camera selfie, push-driven alerts and the placeholders store billing (TASK-078) will
replace. TASK-073's acceptance is a Detox journey — and no Detox suite in this repository had ever run.

## Decisions

### 1. One reading of a match, in contracts

`firstMoveKey`, `timerRunning`, `minutesLeft`, `splitMinutes`, `creditsOf`, `resetsAtOf` and `isPipelineStep`
moved from `apps/web/src/lib/dating-view.ts` to `@jeiger/contracts` (`dating-presentation.ts`, with
`FIRST_MOVE_KEYS` swept against every status, mover, bypass and lock). A second copy could tell the two
clients different things about one match; the web keeps a re-export.

### 2. The phone reads the API the way the web does

`src/lib/api/dating.ts` parses every answer with its contracts schema. A read is `T`, `null` (404/400: the
section is missing) or a `Refused` carrying `can()`'s step; `refusalOf` gives a write's step, sentence and a
quota's `resetsAt`. Screens draw `mode` as "Turn on Date Mode" and every other step as an upgrade notice
worded by the step. No plan name appears; no `can()` is asked before a write the API gates itself.

### 3. The gesture is a gesture; the decision is the API's

`SwipeCard` is a pan (gesture-handler + reanimated). `swipeIntent` — a pure function, swept for symmetry —
decides like, pass or spring back from distance and velocity; its thresholds are gesture constants, not
config (q443). The Pass and Like buttons call the same `onSwipe`: they are how a screen reader, switch
access and `tap()` reach the deck. The card stays until the API takes the swipe; a quota refusal brings
it back with when likes return. "It's a match" lives in the dating layout (the P72 rule), because the
card that caused it is gone by the time it is shown.

### 4. Pushes nudge, the API answers

The dating notices carry a `deepLink` and nothing else. A foreground push whose link is a dating path
makes every mounted dating screen re-read (`refresh.ts`, `useDatingRead`), and an open match chat re-reads
its match when the other person's message arrives on the chat socket — which is how the first-move lock
lifts in front of the person (q445). Taps already route through the deep-link allow-list; the routes
mirror the web's so one stored path opens the same screen on both.

### 5. A match chat is the match's decision, drawn

The chat reads its match: the panel says who writes first, the countdown, Away, the Opening Moves;
`chat.writable === false` replaces the composer with the lock sentence. Every extra — GIF by id,
Question Game by key or text, an AAC/M4A voice note uploaded as `conversation` media with
`purpose: 'voice'` — goes through the one `send()`. A `review_warn` refusal offers "Send anyway", which
resends **the same words and `clientToken`** with `reviewAcknowledged`.

### 6. Phone-only capabilities stay narrow

The selfie is an in-app front `CameraView` with EXIF off, not a picker that would offer the gallery. Share
Date hands the once-returned link to `Share.share` and keeps nothing. The GPS fix is one per session, on
opening the deck, with permission, and silent when location is off (q439). A spent credit shows a caption
where the buy button will go (q440). Permissions are asked when used, never at launch.

### 7. Detox on Android is a local config plugin

`plugins/with-detox.js` restates Detox's documented Android setup for the SDK 57 template (repository,
runner, `androidTest` dependency, keep rules, `DetoxTest.java`), idempotent and skipped for `production`,
in place of `@config-plugins/detox` (`expo@^53`). The AVD is `DETOX_AVD`; `EXPO_PUBLIC_E2E=1` silences
LogBox, whose toast took the test's taps; the e2e Babel caller preserves env reads; Android permission
sheets are answered with `pm grant`. `e2e/dating.test.ts` — swipe → match → locked chat → Alice writes →
reply stored across a cold start — passed 3/3 on three consecutive runs.

## Consequences

- **The first run found two startup crashes on Android** (q441): `@colyseus/schema` needs
  `FinalizationRegistry` (polyfilled for Hermes), and evaluating `@react-three/fiber/native` threw (now
  deferred into the arena's error boundary, falling back to 2D). Because Expo Router evaluates every route
  at startup, each one took down every screen, and `expo export` — bundling, not executing — could not
  show it. **A native dependency is proven by a run on a device, not by a bundle.**
- The cold-start session carries no user; `myUserId()` falls back to `/me/profile` (q444).
- Four older suites share the fixed infrastructure and remain unrun (q442); iOS needs macOS.
- Native Jest suites got a 20 s per-test bound: under `turbo run test` beside the API, renders took 6–9 s.
