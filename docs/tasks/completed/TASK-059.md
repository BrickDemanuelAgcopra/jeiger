- [x] TASK-059 · 2026-09-17 · PRD RPS-2, RPS-6 · PDD §9.2, §16, §17, §18 · Feature map §13 · files listed below · `turbo run lint typecheck test` 33/33 green (api 6,235 + 1 skipped, contracts 1,333, game 42, ui 278, web 252, admin 222, business 189, config 67); game integration 17/17 (real server, real sockets, two SDK clients); api RPS integration 8/8 against real PostgreSQL + Cassandra; 1,000 concurrent rooms played to a result with 0 errors; image run read-only with Redis absent and recovered; manual full-stack run against real api-core + Redis + PostgreSQL; `format:check` clean; `pnpm audit --audit-level=high` 4 moderate, 0 high, 0 critical

  **Prompt:** P59 · **ADR:** `docs/adr/ADR-067-rps-room.md` · **PRD §12:** q336–q340 added.

  **A decision taken with the product owner before any code.** The prompt said the room "persists commits/reveals via P58 internal API"; ADR-066 §7 kept moves on the player's own routes so a compromised game server cannot pick for anybody, and the room only ever holds a five-minute room JWT. Asked; the answer was **the room is a view** (q336). Clients commit/reveal on `POST /games/:id/*` and nudge the room with `{ cycleNo }`; the room re-reads a new service-token `GET /internal/game/rooms/:gameId/state` and broadcasts the difference.

  **Files touched**

  - Contracts (new): `src/rps-room.ts` (`RpsRoomViewSchema`, `rpsRoomPhase`, nudge/emote schemas, `RPS_ROOM_NAME`, `RPS_ROOM_ROUTING_PARAM`, room-token audience/typ, service-token header), `test/rps-room.test.ts`. Amended: `src/index.ts`.
  - API (new): `modules/game/room-view.ts`. Amended: `game.service.ts` (`roomView`), `internal/game-internal.controller.ts` (`GET rooms/:gameId/state`), `identity/tokens/room-token.service.ts` and `common/guards/service-token.guard.ts` (names from contracts), `.env.example` (`GAME_SERVICE_TOKEN`). Tests: `test/modules/game/game.service.test.ts`, `test/integration/rps.integration.test.ts`, `test/contract/openapi-contract.e2e.test.ts` (fourth deliberate exclusion), `test/infra/helm-chart.test.ts` (routing hash, public-key-only projection, shared token), `test/quality/testing-strategy.test.ts` (TASK-059 load waiver discharged to `apps/game/load/rooms.load.ts`).
  - Game (new): `src/server.ts`, `src/rooms/{rps-room,room-sync,rps-state}.ts`, `src/api/{game-api.client,heartbeat}.ts`, `src/auth/room-token-verifier.ts`, `src/redis-options.ts`, `src/logger.ts`, `src/telemetry/{otel,metrics,metrics.constants}.ts`; `test/{room-sync,rps-state,room-token-verifier,game-api.client,redis-options}.test.ts`, `test/integration/{rps-room,boot-without-redis}.integration.test.ts`, `test/support/{fake-api,player}.ts`; `load/{rooms.load,server-process}.ts`, `load/RESULTS.md`, `load/results/*.json`; `vitest.config.ts`, `tsconfig.{test,load}.json`. Rewritten: `src/main.ts`, `package.json`, `README.md`, `.env.example`. Removed: `src/index.ts`.
  - Config: `packages/config/src/env.schema.ts` — `gameEnvSchema` is now service + Redis + issuer + public key paths + `gameServerEnv` (`API_INTERNAL_URL`, required `GAME_SERVICE_TOKEN`, `GAME_HEARTBEAT_SECONDS`, `GAME_STATE_POLL_SECONDS`); PostgreSQL, Cassandra, private key, PII key and `COLYSEUS_MONITOR_ENABLED` removed.
  - Infra: `infra/docker/colyseus.Dockerfile` (contracts in the build, real `HEALTHCHECK`), `images.json`, `docker-compose.apps.yml`; Helm `values.yaml` (colyseus keys cut, `keyMaterialItems: [jwt.pub]`, `storeCa: false`, `routeByGame`, `GAME_SERVICE_TOKEN` on api-core and colyseus), `templates/ingress.yaml` (`nginx.org/lb-method: "hash $arg_game consistent"`), `templates/_helpers.tpl` (key items, heartbeat/poll keys), snapshots, `docs/SECRETS.md`; `.gitignore` (`.load-dist/`).
  - Docs: `docs/adr/ADR-067-rps-room.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q336–q340, `docs/jeiger-feature-map.md` §13, `CLAUDE.md`.
  - Dependencies (exact, latest): `@colyseus/core` 0.18.14, `@colyseus/schema` 5.0.32, `@colyseus/ws-transport` 0.18.2, `@colyseus/redis-presence` 0.18.4, `@colyseus/redis-driver` 0.18.2, `jose` 6.2.12, OpenTelemetry at `apps/api`'s pins; dev `@colyseus/sdk` 0.18.2, `vitest` 5.0.1, `ws` 8.21.3, `@types/ws` 8.18.1. From `pnpm outdated`: `@google/genai` 2.23.0 and `@nestjs/throttler` 6.6.0 taken; **`jsdom` 30.1.0 held back at 30.0.1** — it fails two `packages/ui` menu tests (`product-card.test.tsx`) deterministically, confirmed by testing both versions; the Expo/RN group stays on the SDK 57 matrix.

  **Verification**

  ```
  npx turbo run lint typecheck test   Tasks: 33 successful, 33 total
  apps/game test:integration          2 files, 17 passed — best-of-3 over commit-reveal with a
                                      wiretap proving no pick/hash crossed early; forged reveal
                                      → 409 and room unchanged, honest reveal still wins; drop +
                                      reconnect keeps session, seat and state, intruder refused;
                                      room rebuilt from the API identical; forfeit job visible;
                                      refused tokens (forged, foreign, expired, wrong typ/aud,
                                      stranger); one room per game; second tab refused; CORS
                                      allow-list; closed matchmaking methods; WS Origin 403; 413;
                                      emote relay; live-not-ready while the matchmaker cannot start
  apps/api rps.integration            8 passed (real PostgreSQL + Cassandra)
  pnpm --filter @jeiger/game load     1,000 rooms / 2,000 clients held 30 s and played to a result:
    -- --rooms 1000                   0 errors; join p95 390 ms; cycle visible p95 732 ms;
                                      RSS 113 → 301 MB (load/RESULTS.md)
  docker run --read-only colyseus     60 s, Redis absent: running, live 200, ready 503, 0 restarts;
                                      Redis started → "accepting matches", no restart; USER node
  full stack (manual, local)          real api-core + game + Redis + PostgreSQL: stranger and
                                      foreign token refused; both seats → real start opened a
                                      30-min window (rps_cycles row); /state parsed; heartbeat
                                      key written; reconnect kept the session; seed row removed
  infra/helm/jeiger/verify.sh         snapshots match both environments
  pnpm format:check                   clean
  pnpm audit --audit-level=high       4 moderate, 0 high, 0 critical
  ```

  **Four defects found by running things rather than reading them**

  1. **The first 1,000-room run refused 1,561 state reads** and took p95 21 s to show a decided cycle: every room nudged at once read at once through an unbounded client. `HttpGameApi` now makes ≤32 calls at once with the body read inside the slot; `RoomSync` retries in 250 ms / 1 s / 3 s. Same run after: 0 failures, p95 732 ms.
  2. **The image served nothing and then exited while Redis was down.** `Server.listen()` binds after the matchmaker reaches Redis, and ioredis' `maxRetriesPerRequest: 20` produced an unhandled rejection Colyseus' shutdown hook turned into an exit. `startGameServer` listens first and hands the socket to `serverless()`; `REDIS_URL` becomes options with `maxRetriesPerRequest: null`.
  3. **`serverless()` buffers request bodies without a limit**, from before the matchmaker is ready. A guard installed in the same tick refuses >8 KB or chunked bodies with 413 (mutation-tested).
  4. **A schema passed to `onMessage` makes Colyseus close the socket on invalid input** — a seat held five minutes over an unknown emote. Validation moved into the handlers; invalid messages are ignored.

  Plus two found by reading Colyseus' source: matchmaking CORS reflects any Origin with credentials (now an allow-list), and a per-browser sticky cookie cannot keep two players of one game on one pod (now a consistent hash on `?game=`). One test guard was mutation-checked and found untested — the one-session-per-seat rule was only exercised through room locking — and gained its own test.

  **Not done, and why**

  - **The Game dashboard.** Metrics are emitted (`src/telemetry/metrics.constants.ts`); filling `jeiger-game.json` is P60's.
  - **The routing hash on a real cluster** — verified against the NGINX Inc. controller's source only (q338). Needs two replicas on staging.
  - **Moves through real `api-core` in the full-stack run.** Player routes need real access tokens and a real challenge, which is P61; moves are covered by the fake API (real contracts rules) and `apps/api`'s own integration suite.
  - **Room JWT in access logs** — the SDK puts it in the socket URL's query string (q338); **`RoomTokenResponse.url` is the in-cluster address** (q339). Both recorded, neither changed: each is a choice between two reasonable designs.
  - **`api-core`'s own load under 1,000 rooms' traffic** (≈11k state reads, 8k moves in ~40 s) — a k6 concern, P60.
