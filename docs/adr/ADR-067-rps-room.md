# ADR-067 — The RPS room: a view that moves nothing, routed by game, alive without Redis

**Status** Accepted · 2026-09-17 · P59 · TASK-059
**References** PRD RPS-2 · RPS-6 · PDD §9.2 · PDD §16 · PDD §17 · PDD §18 · ADR-066 (the RPS domain) ·
ADR-045 (application charts) · CLAUDE.md (Real-time; Data layer) · PRD §12 q336–q340

## Context

P58 built everything a Rock-Paper-Scissors match _is_ — `rps_games`/`rps_cycles`, commit-reveal, the
forfeit job, the append-only log, the cost-share binding — and left `apps/game` a placeholder process
that idled. P59 makes it the Colyseus server PDD §9.2 describes: `RpsRoom`, one per game, two seats,
reconnection, a heartbeat for the outage clock, metrics, a real image and a load result.

The task prompt said the room "persists commits/reveals via P58 internal API". ADR-066 §7, accepted a
day earlier, says the opposite on purpose: commit and reveal stay on the **player's own authenticated
routes**, "so a compromised game server cannot pick on somebody's behalf". The room holds only a
five-minute room JWT, and the only credential that could move for a player is their access token —
which the room-token port's own header forbids handing to this deployable. The two could not both be
true, and the choice was put to the product owner before any code was written (PRD §12 q336).

## Decisions

### 1. The room is a view; a move never passes through it

A client seals its pick, **commits on the API** with its own session, then sends the room `commit`
with `{ cycleNo }` and nothing else; the same for `reveal`. The message means "I have just moved,
look again". The room re-reads `GET /internal/game/rooms/:gameId/state` (new, service-token, excluded
from OpenAPI like its three siblings) and broadcasts the difference.

So nothing this process holds can move for anybody: no access token, no pick, no nonce, no commit
hash. A client that nudges without moving has asked the room to re-read an unchanged row. And because
the room decides nothing, a player can still move while the room is down — the forfeit job and the
outage fallback finish the game without it (ADR-066).

`toRoomView` (`apps/api/src/modules/game/room-view.ts`) is deliberately narrow, because Colyseus sends
one state to **both** players: whether each seat has committed or revealed in the open cycle, never
what; both picks of a cycle only once it is resolved. The contracts schema is `.strict()`, so a field
the API later adds to the view fails the room's parse rather than silently reaching two clients.

### 2. Everything the room shows it can rebuild

`RoomSync` holds the last view and reads again on: create, join, reconnect, a nudge, `closes_at` +
1.5 s then backoff until the job has resolved the window, a failed read (250 ms, 1 s, 3 s), and a slow
safety poll (`GAME_STATE_POLL_SECONDS`). Reads are single-flight — every nudge that arrives during a
read shares one follow-up read. A view with no predecessor announces nothing, so a room rebuilt after
a restart shows the past without replaying a result animation for a match decided an hour ago.

Joining is `joinOrCreate('rps', { gameId })` with the room JWT as auth. The static `onAuth` verifies
the token **locally with the public key** (so forgeries never reach the API), requires its `gid` to be
the game asked for, then asks the API for the seat. A seat holds one session: a second tab is refused,
and `onCreate` refuses a second room for a game that already has one — `filterBy` only finds
_unlocked_ rooms, and a full room is locked. `start` is called once both seats have joined.

`allowReconnection(client, COLYSEUS_RECONNECT_SECONDS)` (300) holds a dropped seat. The room decides
nothing when it expires: a player who never returns misses the window and the job forfeits it.

### 3. One room per game across pods: hash the ingress on the game

Two players are two browsers. The per-browser sticky cookie P38 wired pins each browser to _a_ pod, so
two players land on different pods half the time; with a Redis driver the matchmaker then reserves a
seat on the room's pod and hands the client a socket URL the cookie sends to the other one.

The colyseus Ingress now sets `nginx.org/lb-method: "hash $arg_game consistent"` (`routeByGame`) and
every client request carries `?game=<gameId>` (`RPS_ROOM_ROUTING_PARAM`, asserted against the rendered
chart). `selectProcessIdToCreateRoom` returns the local process, so a room is created on the pod the
hash chose. Verified in the controller's source (`ParseLBMethod` accepts `hash <key> consistent`,
`ValidateDirectiveValue` masks variables) — **not yet demonstrated on the cluster**; P41's successor
release carries that. A pod-count change remaps some games; their rooms are rebuilt on the next join.

### 4. The process listens before Redis answers

Found by running the image with Redis absent. `Server.listen()` binds the port only after the
matchmaker has reached Redis, so the process served nothing — not `/health/live` — and after twenty
reconnect attempts ioredis rejected a promise nobody handled, Node turned it into an exception, and
Colyseus' shutdown hook exited: a Redis outage became a game-server crash loop, exactly the failure
CLAUDE.md's "boot never depends on a store being reachable" exists to prevent.

`startGameServer` owns the HTTP server, listens first, and hands it to Colyseus through `serverless()`,
which binds routes before it waits. `REDIS_URL` is parsed into ioredis options with
`maxRetriesPerRequest: null`, so commands wait for the connection instead of rejecting. Verified on
the image: sixty seconds with no Redis — running, live 200, ready 503; Redis appears — "accepting
matches", no restart. Readiness is "the matchmaker accepts, the API took a heartbeat in the last three
intervals, Redis answers within two seconds".

`serverless()` also installs an unbounded request-body pre-reader; a guard in front of it refuses a
body over 8 KB or a chunked one with 413, installed in the same tick so it holds during an outage too.

### 5. Three Colyseus defaults overridden

- **CORS**: Colyseus reflects any `Origin` with credentials — `*` in all but name. Only
  `CORS_ALLOWED_ORIGINS` is reflected; the WebSocket upgrade refuses a foreign `Origin` with 403.
- **Matchmaking methods**: `create`, `join` and `joinById` are closed; `joinOrCreate` and `reconnect`
  remain. A client that could `create` could open rooms nobody asked for.
- **Message validation**: validated inside the handler and ignored on failure. Registering the schema
  with `onMessage` makes Colyseus close the socket, which is `onDrop` — a seat held five minutes over
  an emote id one build does not know. `maxMessagesPerSecond = 10` still drops a flood.

An **emote is an id** (`^[a-z0-9_]{1,32}$`), relayed to the opponent only and token-bucket limited. A
room relaying free text would be a chat channel between two people outside every moderation step the
messaging module applies (PRD §12 q340).

### 6. Least privilege, and a found defect in the load run

`gameEnvSchema` lost PostgreSQL, Cassandra, the Ed25519 private key and the PII key — TASK-002's guess
at what the room would need. The chart projects `jwt.pub` alone from the key-material Secret
(`keyMaterialItems`), drops the store CA, and seals two values (`REDIS_URL`, `GAME_SERVICE_TOKEN`);
`api-core` gains `GAME_SERVICE_TOKEN`, which P58 left unset by design.

The first 1,000-room run finished every match but had **1,561 state reads refused** (`ECONNREFUSED`)
and a p95 of 21 s for a decided cycle to appear: when every room is nudged at once every room reads at
once, and an unbounded client opened ~2,000 connections. `HttpGameApi` now makes at most 32 calls at
once (body read inside the slot) and `RoomSync` retries a failed read within seconds. Same run: 0
failures, p95 732 ms. `apps/game/load/RESULTS.md` has both.

### 7. Metrics are OpenTelemetry, with no game id in any attribute

`jeiger.game.rooms.active`, `.reconnects{outcome}`, `.forfeits{kind}`,
`.resolution.latency{stage=deadline|observe}`, `.api.errors{operation}`, `.heartbeat.failures`, named
in `metrics.constants.ts`. A meter provider is registered explicitly in `main.ts` — this process has no
HTTP framework to instrument before import, so it needs no `--import` preload. The Game dashboard is
P60's.

## Consequences

- P62 and P63 implement one client contract: move on the API, nudge the room, add `?game=`. The
  design-system components still emit `RpsClientMessage`; the client app turns a `commit` with a hash
  into an API call plus a nudge.
- The room can be killed at any moment and nothing is lost; players reconnect to whichever pod the hash
  now chooses and the room is rebuilt from the API.
- `apps/game/test/support/fake-api.ts` decides with the real contracts rules, so the room is tested
  against P58's semantics without a database. What it does not reproduce — locks, the log, the binding
  — `apps/api`'s own integration suite covers, and a manual run against a real `api-core`, real Redis
  and real PostgreSQL confirmed the wiring (seat resolution, start, `/state` parsing, heartbeat key,
  reconnect).
- Open: the SDK sends the room JWT as a `_authToken` query parameter on the socket URL, which reaches
  ingress access logs (q338); `RoomTokenResponse.url` returns the in-cluster address (q339).
