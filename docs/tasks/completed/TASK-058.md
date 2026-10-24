- [x] TASK-058 · 2026-09-16 · PRD RPS-3, RPS-5, RPS-6 (touching RPS-1, RPS-2, CS-2, CS-7) · PDD §5.2 `rps_games`/`rps_cycles`, §9.1, §9.2, §18, §21 · Feature map §13 · 51 files, listed below · 6,226 unit tests green across 326 files, 7 new RPS integration tests green against real PostgreSQL + Cassandra, lint/typecheck/format clean, `pnpm audit --audit-level=high` clean

  **Prompt:** P58 · **ADR:** `docs/adr/ADR-066-rps-domain.md` · **PRD §12:** q333, q334, q335 added.

  **What shipped.** `src/modules/game/` had been an empty folder with a README since P04, and everything around it already existed: P12b's vocabulary, P07's six `rps.*` config keys, P45's `rps_resolved` trigger and its deliberate `deferred` refusal, the `game-forfeit` queue name, the `game` keyspace with no migrations in it, six `new.rps_*` templates and three domain events. This fills it — `rps_games`/`rps_cycles` per PDD §5.2, the `Created → InProgress → Finished | Cancelled | Fallback` machine, commit-reveal, the forfeit and double-no-pick policies, authoritative deadlines, the append-only Cassandra log, the cost-share binding, the outage fallback, and the two credentials `apps/game` (P59) will need.

  **Files touched**

  - Contracts (new): `packages/contracts/src/rps.ts` (the whole rulebook as pure functions), `packages/contracts/test/rps.test.ts` (41 tests). Amended: `src/index.ts`, `src/config-keys.ts` (`security.room_token_ttl_minutes`), `src/notification-templates.ts` and `test/notification-templates.test.ts` (`new.rps_fallback`).
  - Migrations (new): `1789003300000-CreateRpsTables.ts`, `cql/rps-game-log.ts` (the `game` keyspace's first). Amended: `cql/index.ts`.
  - Module (new): `modules/game/` — `game.module.ts`, `game.service.ts`, `rps-game.store.ts`, `rps-game-log.service.ts`, `game.events.ts`, `game.jobs.ts`, `game-errors.ts`, `game-forfeit.processor.ts`, `games.controller.ts`, `dto/game.dto.ts`, `entities/rps-game.entity.ts`, `internal/game-internal.controller.ts`, `internal/game-internal.dto.ts`, `outage/game-heartbeat.service.ts`, `outage/outage-sweep.scheduler.ts`.
  - Ports (new): `modules/costshare/binding/rps-binding.{port,provider}.ts`, `modules/identity/tokens/room-token.{port,service}.ts`. Guard (new): `common/guards/service-token.guard.ts`. Copy (new): `modules/notification/seed/rps-copy.ts`.
  - Amended: `app.module.ts`, `api-worker.module.ts`, `costshare.module.ts` (now `@Global()`), `identity.module.ts`, `infra/database/entity-registry.ts`, `notification/seed/notification-template-defaults.ts`, `packages/config/src/env.schema.ts` (`GAME_SERVICE_TOKEN`, `CASSANDRA_KEYSPACE_GAME`).
  - Tests (new): `test/modules/game/{game.service,rps-binding,rps-game-log}.test.ts` and `support/game-fakes.ts`, `test/common/service-token.guard.test.ts`, `test/integration/rps.integration.test.ts`.
  - Gates amended: `vitest.config.ts` and `test/coverage-exclusions.test.ts` (`src/modules/game/**` is measured now that it holds TypeScript), `test/requires-sweep.e2e.test.ts` (sixth waiver reason `service-token`), `test/contract/openapi-contract.e2e.test.ts` and `openapi-surface.json`, `test/infra/cql-migrations.test.ts`, `test/quality/testing-strategy.test.ts`, `test/modules/notification/seed-and-dto.test.ts`.
  - Docs: `docs/adr/ADR-066-rps-domain.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 (q333–q335), `docs/jeiger-feature-map.md` §13, `CLAUDE.md`.
  - Dependencies: no new packages. `pnpm outdated` at session start was the Expo/RN group (pinned to the SDK 57 matrix by design) plus the patches taken here — `@anthropic-ai/sdk` 0.125.0 → 0.126.0, `@aws-sdk/client-s3` and `s3-request-presigner` 3.1133.0 → 3.1134.0, `openai` 7.15.0 → 7.17.0.

  **Verification**

  ```
  pnpm --filter api test          326 files, 6226 passed | 1 skipped
  pnpm --filter api               39 files, 741 passed | 6 skipped — the whole suite,
    test:integration              of which 7 are rps.integration.test.ts: forged reveal,
                                  timer job with no room, superseded job, fallback at
                                  deadline, outage sweep, log read-back, log upsert
  npx turbo run lint typecheck    23 tasks, 0 warnings and 0 errors
  pnpm format:check               all matched files use Prettier code style
  pnpm audit --audit-level=high   4 moderate, 0 high, 0 critical
  ```

  **Three defects the integration suite found that no unit test could have.** All three are properties of the real constraints or the real transaction boundary, and each is recorded in ADR-066 with its reasoning rather than only its fix.

  1. **The binding wrote a scheme the table refuses.** `bindResult` kept `scheme_code = 'RPS_CHALLENGE'` on a result, on the reasoning that the scheme records _how_ the cost was decided. `event_cost_shares_deferred_check` is `(scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)` — the code records **whether** it has been decided. A result now becomes `CUSTOM` (as an approved percentage counter-proposal does at P47) and a fallback `FIFTY_FIFTY`; that a _game_ decided it lives in the append-only transition log, where nothing can overwrite it.
  2. **The log's sequence allocator could hand two processes the same number.** The first version reserved eight slots per cycle so a cold process could resume, but a cycle holds an unbounded number of entries — every _refused_ reveal is one, and making the server refuse reveals is what an attacker does. `api-core` and `api-worker` share nothing but the database, and in Cassandra an INSERT at an existing key is an upsert, so an under-estimate silently replaces an entry in the table that exists to prove a match was fair. It is now `rps_games.log_seq`, bumped with `UPDATE … RETURNING` under the lock every writer already takes.
  3. **A refusal that must be recorded cannot `throw` from inside the transaction that recorded it.** The rollback undid the `log_seq` allocation but not the Cassandra write that had already used it, so three forged reveals left one row. The rejection now commits — it writes nothing else, so the player's commit stays unspent and their honest reveal is still accepted — and the refusal is raised outside the transaction. (A fourth, smaller trap on the same path: `manager.query` returns `[rows, affected]` for a bare `UPDATE … RETURNING`, so it needs a CTE — P50's rule — and without one every entry landed at seq 0.)

  **Decisions worth keeping**

  - **Every rule is a pure function in `@jeiger/contracts`.** Three processes — the API, P59's Colyseus server, three clients — must agree about who won, and a rule with two implementations can disagree about who pays.
  - **Seats, not positions.** `rps.double_no_pick = 'challengee_wins'` is named after a role; PDD §5.2's `p1`/`p2` mapping exists in the migration header and in `seatColumns()`, nowhere else.
  - **The replay budget is derived** from cycles whose reason is `double_no_pick` — a counter would be a second copy of the same fact. `log_seq` is a column for the opposite reason: nothing derivable answers it safely.
  - **The outage clock is `max(lastHeartbeat, startedAt ?? createdAt)`**, so "no game server has ever existed" — every deployment until P59 — is the same case as "it died" rather than an instant fallback. With 30-minute cycles and a 60-minute grace, fallback-at-deadline is a later-cycle behaviour; the scheduled sweep covers the rest.
  - **Two credentials, two mechanisms.** The room JWT is Ed25519 through `ROOM_TOKENS`, so P59 verifies with the public half and cannot mint one; `@ServiceToken()` refuses **every** call while `GAME_SERVICE_TOKEN` is unset. Commit and reveal stay on the player's authenticated routes, so a compromised game server cannot pick for somebody.
  - **`new.rps_fallback` was added rather than borrowed** (q335): `new.rps_result` for a match that produced no result would be a false statement to the two people about to pay for the date.
  - **PDD §18's commit-reveal waiver is discharged**, so `testing-strategy.test.ts` names four covering titles instead of TASK-058.

  **Not done, and why**

  - **No room, no client, no reminders.** `apps/game` is P59, the countdown reminders and Game dashboard P60, the challenge lifecycle from the Date Event form P61. What ships here is the state the room is a view over.
  - **Six of the seven `new.rps_*` templates are still placeholders.** The rule is "copy ships with the prompt that fires the trigger", and P58 fires exactly one.
  - **`GAME_SERVICE_TOKEN` is set in no deployment**, so the three internal routes refuse every call. That is the intended posture until P59 deploys with the secret, and `service-token.guard.test.ts` asserts it.
  - **`pnpm --filter api db:migrate` was not run against the dev database.** The integration suite applies `CreateRpsTables` and the CQL migration itself, dropping and rebuilding the schema to do it; a separate local migrate would only repeat that.
  - **Nine app-bootstrapping e2e suites were unrunnable for most of this session** because Docker Desktop had been wedged for three days — `docker ps` itself hung for 120 s. That is PRD §12 q332 in practice: `api-core` will not listen while Redis is unreachable and says nothing while it waits. Confirmed as pre-existing by reproducing the identical hang on a stashed tree at HEAD; after restarting Docker Desktop all nine pass.
