# @jeiger/game

The Colyseus server for the RPS Challenge — `RpsRoom`, one room per game (PDD §9.2; P59 · TASK-059;
ADR-067).

**The room is a view.** It persists nothing and decides nothing: `apps/api` owns the game, the pick
window, the forfeit job and the result (ADR-066). The room reads
`GET /api/v1/internal/game/rooms/:gameId/state` and pushes what changed to both players.

## The client contract (P62, P63)

1. `GET /api/v1/games/:gameId/room-token` with the player's session → a five-minute room JWT.
2. Connect with `@colyseus/sdk`: `joinOrCreate('rps', { gameId })`, the room JWT as the auth token, and
   `?game=<gameId>` on every request (`RPS_ROOM_ROUTING_PARAM` — the ingress routes on it).
3. To pick: seal `sha256(pick‖nonce)` locally, `POST /games/:gameId/commit` **on the API**, then send
   the room `commit` with `{ cycleNo }`. When `phase` is `reveal`, `POST /games/:gameId/reveal` on the
   API, then send `reveal` with `{ cycleNo }`. The pick and nonce never go to the room.
4. `emote` with `{ emote: '<id>' }` — an id matching `^[a-z0-9_]{1,32}$`, relayed to the opponent.
5. Listen for `cycle_resolved`, `match_decided`, `cancelled`, `fallback`, `emote`. Never compute a
   result: every outcome arrives decided.
6. On a drop, `client.reconnect(room.reconnectionToken)` within 300 s keeps the seat.

State (`src/rooms/rps-state.ts`) is seat-named — `challenger`/`challengee` — and a client projects it
onto "me" and "them".

## Layout

| Path                              | What                                                                                |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `src/main.ts`                     | Entry point: env, telemetry, key, Redis, `startGameServer`, heartbeat               |
| `src/server.ts`                   | `startGameServer` — listens before Redis answers; CORS, matchmaking and body guards |
| `src/rooms/rps-room.ts`           | `RpsRoom`: auth, seats, reconnection, messages                                      |
| `src/rooms/room-sync.ts`          | When the room re-reads its game, and what changed                                   |
| `src/rooms/rps-state.ts`          | The synced schema and `applyView`                                                   |
| `src/api/`                        | `HttpGameApi` (bounded, parsed) and the heartbeat                                   |
| `src/auth/room-token-verifier.ts` | Room JWT verification with the public key only                                      |
| `src/telemetry/`                  | OpenTelemetry instruments (`metrics.constants.ts`)                                  |
| `test/support/fake-api.ts`        | An API over real HTTP deciding with the real `@jeiger/contracts` rules              |
| `load/`                           | The 1,000-room harness and `RESULTS.md`                                             |

## Scripts

| Script                                            | What it does                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------- |
| `pnpm --filter @jeiger/game build`                | `tsc` to `dist/`                                                       |
| `pnpm --filter @jeiger/game start`                | `node dist/main.js` (needs the env in `.env.example`)                  |
| `pnpm --filter @jeiger/game test`                 | Unit tests                                                             |
| `pnpm --filter @jeiger/game test:integration`     | A real server, real sockets, two SDK clients, the fake API — no Docker |
| `pnpm --filter @jeiger/game load -- --rooms 1000` | The load harness; see `load/RESULTS.md`                                |
| `pnpm --filter @jeiger/game lint` / `typecheck`   | oxlint / `tsc --noEmit` over `src`, `test`, `load`                     |

## Running it locally

`pnpm infra:up`, `pnpm --filter api keys:dev`, set the same `GAME_SERVICE_TOKEN` in `apps/api/.env` and
`apps/game/.env` (copied from `.env.example`), start `api-core`, then `pnpm --filter @jeiger/game build
&& pnpm --filter @jeiger/game start`.
