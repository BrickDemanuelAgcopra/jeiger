# ADR-070 — The web arena: a scene that decides nothing, drawn without React Three Fiber

**Status** Accepted · 2026-09-17 · P62 · TASK-062 · §1 (`three`) superseded for the web by TASK-298 (PRD §12 q1502, 2026-12-25)
**References** PRD RPS-2 · RPS-3 · RPS-5 · RPS-6 · PDD §9.2 · PDD §9.3 · PDD §21 (`rps.render_mode`) ·
ADR-012 §5 (the design system's game layer) · ADR-066 (the RPS domain) · ADR-067 (the room is a view) ·
ADR-068 (timers and notifications) · ADR-069 (the challenge lifecycle) · PRD §12 q336–q340, q351–q354

## Context

By P61 every live game message deep-linked to `/play/{gameId}` and the page was a placeholder. P12b had
already shipped the design-system layer (`RpsArena2D`, `RpsHud`, `RpsResultSheet`, `CountdownRing`) over the
`RpsViewState` contract — deliberately without a socket, a nonce or a timer — and ADR-067 had fixed the
client's contract with the room: move on the API, nudge the room, add `?game=`. P62 is the glue: join the
room, project its absolute state for one seat, seal and reveal through the API, draw the 3D scene the PRD
asks for, and fall back to 2D where the rule or the device says so.

## Decisions

### 1. `three` directly, with React Three Fiber's shape and none of its code

PRD RPS-2 and PDD §9.3 name React Three Fiber. Its latest stable (9.7.0) caps React at `<19.3` because it
ships its own reconciler on `scheduler@0.27`, and this app runs React 19.3 on `scheduler@0.28`; the only R3F
that accepts 19.3 is an alpha. CLAUDE.md allows neither an alpha nor a peer override — an override would put
two schedulers under one renderer, the same failure P56 refused for Detox.

So the scene is `three@0.186.0` driven from one hook (`use-three-scene.ts`), with R3F's discipline kept on
purpose: a pure `poseFor(viewState)` (`scene-pose.ts`, a table test) and a scene that only _applies_ a pose.
Swapping in R3F when it takes React 19.3 touches that one file. The hands are primitives — no model, no
loader, nothing fetched, nothing for the CSP to allow. PRD §12 q351.

### 2. One set of controls for both arenas

`RpsPickPanel` (new in `packages/ui`) is the radio group, Commit, Reveal and the emote row, extracted from
`RpsArena2D`. The 3D arena composes it over an `aria-hidden` canvas. `rps.render_mode` decides what is drawn
behind a pick, never how a pick is made: the keyboard path (roving radio focus, Space, Enter), the
screen-reader path and the Playwright selectors are the same DOM in both modes. The spec picks the way a
keyboard user does — the painted face sits over the radio, so a pointer click lands on the tile.

### 3. A move is API first, room second, and the panel shows a refusal

`compose` seals the pick (`sha256(pick || nonce)` over WebCrypto, tested **both ways** against the contracts'
node implementation), posts the hash to `POST /api/games/:id/commit`, and only then returns the message;
`onMessage` nudges the room with `{ cycleNo }` and nothing else. A refused commit is an alert in the panel
and the seal is forgotten — a silently failed commit is a forfeited window. The three BFF routes are named
routes under `guarded()`/`unguarded()`, mirror the API's status, and never hand the browser the session token.

### 4. Reveal on request

PDD §9.2's "the room requests reveals" is the phase flipping to `reveal`. The arena answers it once per cycle
on its own when this tab holds the seal, and leaves the Reveal button as the hand-driven path if that answer
is refused. The first Chromium run showed why the order matters: a commit that completes a cycle is
followed by two reveals, a resolution and the next window inside two seconds, so nothing in the client may
assume the cycle it committed to is still the cycle on screen.

### 5. The nonce lives in memory and `sessionStorage`

The pair has to survive from commit to reveal — up to `rps.cycle_minutes`. Memory carries the normal case;
`sessionStorage` (tab-scoped, not `localStorage`, holding no token) carries a reload, keyed by game and
cycle and removed once the reveal is accepted. PRD §12 q352 records the choice and its threat model.

### 6. Which arena, and why

2D is drawn when `rps.render_mode` says so, when the viewer prefers reduced motion (a scene that idles and
tweens is motion, WCAG 2.3.3), when WebGL 2 is missing (`createScene` returns `null`), or when the viewer
chose it. The last is a remembered preference, not a rule; nothing reads `deviceMemory` or a user agent.
Preferences and mute are `useSyncExternalStore` stores over `localStorage`, so the server and the client
hydrate the same markup. PRD §12 q353.

### 7. The client rules are a read, and the room's state is parsed

`GET /games/:gameId` now carries `rules` — `rps.render_mode`, `rps.reminders`, `rps.outage_grace_minutes` —
as a narrow read on the module that owns the keys, so no client holds a product rule. The room's synced
state is read as a snapshot and parsed with `RpsRoomStateSnapshotSchema` before anything is drawn; the wire's
`''` becomes `null` there. Every outcome the arena shows is the room's `winner` (or the API's `outcome`)
projected through `cycleResultFor`; `test/unit/rps-purity.test.ts` fails the build if `beats`,
`resolveCycle`, `matchWinner`, `scoreAfter` or `winsNeeded` is ever imported by the client.

### 8. Two things the CSP sweep found

- `@jeiger/contracts` exported `rpsCommitHash` from its barrel over `node:crypto`. A browser bundle importing
  the barrel carried Next's `crypto` polyfill, whose `util` dependency `eval`s a generator probe — on **every**
  route, because the polyfill landed in a shared chunk. The two node-only helpers now live in
  `@jeiger/contracts/crypto`, a subpath the API, the game server's test support and the web's tests import,
  and the barrel imports no node builtin.
- The Colyseus SDK match-makes with an HTTP POST to the socket host before the upgrade, and `connect-src`
  matches by scheme: `wss://host` does not admit `https://host`. `buildCsp` now adds the HTTP twin of the
  socket origin.

Left open (q354): Radix's scroll lock injects a `<style>` without the request nonce whenever a Sheet opens,
which the report-only policy logs on every result sheet — and on every other Sheet in the app.

## Consequences

- `/play/{gameId}` is a public route that renders a sign-in sentence for a visitor without a session (the
  deep link is followed from an email) and a sentence for a signed-in stranger; never `notFound()`.
- Presentation (names, title, stake) is composed from reads the viewer already has — the organizer's event,
  cost share and participant list; the invitee's invitation — and nothing the game decides by. A missing
  display name renders as "Player"; the invitation's `organizerName` is the content service's answer.
- The e2e needs the game server as well as the API and skips with the commands otherwise; CI starts
  `apps/game` beside `api-core` and keeps its log.
- P63 (the mobile client) implements the same contract with the same projection (`toViewState`) and the
  same `@jeiger/contracts/crypto` boundary; `RpsPickPanel` has no native twin yet.
