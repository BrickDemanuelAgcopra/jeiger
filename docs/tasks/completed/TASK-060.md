- [x] TASK-060 · 2026-09-17 · PRD RPS-3, RPS-4, NOT-2 (touching RPS-2, RPS-5) · PDD §9.1, §9.2, §12, §17, §18, §21 (`rps.reminders`) · Feature map §13, §32 · files listed below · `turbo run lint typecheck test` 33/33 (api 6,294 + 1 skipped, contracts 1,340, game 42, ui 278, web 252, admin 222, business 189, config 67, ui-native 309); api integration **39 files, 743 passed + 6 skipped** (whole suite) and RPS 9/9 after the final change; game integration 19/19; cycle-open burst: 500 windows / 100 concurrent callers in 2.8 s, p95 659 ms, 0 failures, queues drained in 19.8 s, 2,500/2,500 timers, 1,000 inbox messages; `format:check` clean; `pnpm audit --audit-level=high` 4 moderate, 0 high, 0 critical

  **Prompt:** P60 · **ADR:** `docs/adr/ADR-068-rps-notifications.md` · **PRD §12:** q341–q345 added, q343 records the dependency on q247.

  **A decision taken with the product owner before any code.** P58 opened cycle 1 only when the room called `start` with both seats present, so a player who accepted and never opened the room left the game `Created` forever: no deadline, no reminder, no forfeit, an event that never confirms. **Decided: accepting opens the first pick window** in the transaction that creates the game (q341), as PDD §9.1 draws it. That is also the prompt's "challenge expiry": a no-show forfeits under the existing rules. The room's `start` is an idempotent no-op for such a game and still opens one created before P60.

  **Files touched**

  - Contracts (new): `src/game-telemetry.ts` (the game server's metric declarations, so the API's dashboard test can check them), `test/rps-reminders.test.ts`. Amended: `src/rps.ts` (`rpsReminderSchedule`, `RPS_REMINDER_MAX_OFFSET_MINUTES`, `RPS_PLAY_DEEP_LINK_TEMPLATE`), `src/notification-templates.ts` (six RPS templates implemented: variables, channels per RPS-4), `src/index.ts`, `test/notification-templates.test.ts`.
  - API (new): `modules/game/reminders/rps-reminders.service.ts`, `modules/game/game-metrics.ts`, `migrations/1789003400000-RpsNotificationCopy.ts`, `infra/database/scripts/seed-rps-burst-fixture.ts` (`db:seed:rps-burst`). Amended: `modules/game/game.service.ts` (cycle 1 at create, `inTransaction`/`afterCommit`, cancel-on-commit, metrics), `game.events.ts` (accepted, cycle opened per player, countdown, result per player), `game.jobs.ts` (`CYCLE_REMINDER_JOB`, `reminderKey`), `game-forfeit.processor.ts`, `game.module.ts`, `notification/seed/rps-copy.ts` (six templates' English copy), `notification/seed/notification-template-defaults.ts`, `telemetry/metrics.constants.ts` (five `jeiger.game.*` instruments, `METER_NAMES.game`), `package.json`.
  - API tests (new): `test/modules/game/{rps-reminders,game-events,game-metrics}.test.ts`, `test/load/rps-cycle-burst.k6.js`, `test/load/rps-burst-drain.{mjs,d.mts,test.ts}`. Amended: `test/modules/game/game.service.test.ts` (cycle 1 at accept, cancel on commit, metrics, nothing announced inside a transaction), `support/game-fakes.ts`, `test/integration/rps.integration.test.ts` (real BullMQ: schedule, remove per seat, refuse a survivor; log test updated for two entries at birth), `test/infra/observability.test.ts` (game-server series known and swept), `test/quality/testing-strategy.test.ts` (burst waiver discharged), `test/modules/notification/{seed-and-dto,controllers}.test.ts`.
  - Game: `src/telemetry/{metrics.constants,metrics}.ts` (declarations from contracts); `test/support/fake-api.ts` (games open at accept, `openedAtAccept: false` for the old shape), `test/integration/rps-room.integration.test.ts` (two new tests; the helper waits for both seats).
  - Infra: `infra/observability/dashboards/jeiger-game.json` (filled: rooms, cycles and endings, latency, fallbacks, reminders and notifications, timers), `02-verify.sh` (two game probes), `docs/OBSERVABILITY.md`; **`infra/local/init/cassandra/01-roles-keyspaces.cql` and `infra/k8s/data/base/cassandra/roles-keyspaces.cql`** (`jeiger_api`/`jeiger_worker` grants on `jeiger_game`); `.gitignore`.
  - Docs: `docs/adr/ADR-068-rps-notifications.md`, `docs/adr/README.md`, `docs/perf/rps-cycle-burst.md`, `docs/JEIGER_PRD.md` §12 q341–q345, `docs/jeiger-feature-map.md` §13 and §32, `CLAUDE.md`.
  - Dependencies (exact, latest, from `pnpm outdated`): `file-type` 22.1.0 → 22.1.1 and `@nestjs/throttler` 6.6.0 → 6.7.0 (api), `lucide-react` 1.46.0 → 1.47.0 (ui). Held: the Expo/RN group (SDK 57 matrix) and `jsdom` 30.1.0 (P59's two `packages/ui` failures).

  **Verification**

  ```
  npx turbo run lint typecheck test    Tasks: 33 successful, 33 total
  pnpm --filter api test               330 files, 6294 passed | 1 skipped (after the last change)
  api test:integration (whole)         39 files, 743 passed | 6 skipped — includes the new migration
  api rps.integration (after last)     9 passed: reminders delayed in real BullMQ at T-20/T-29 min,
                                       the committer's two removed and the opponent's still delayed,
                                       a surviving reminder refused `skipped_committed`, the guest's
                                       sent, a resolved window's `skipped_stale`
  apps/game test:integration           2 files, 19 passed (a game opened at accept is joined without
                                       `start`; a pre-P60 `Created` game is still started by the room)
  k6 rps-cycle-burst (500 / 100 VUs)   0 failed, avg 536 ms, p95 659 ms, max 820 ms, 2.8 s total
  rps-burst-drain                      drained 19,846 ms, peak 924 pending, 0 failed,
                                       timers 2,500 of 2,500; PostgreSQL: 1,000 inbox rows to
                                       1,000 accounts over 18.4 s, each linking /play/{gameId}
  mutation checks                      afterCommit forced inline → the "nothing inside the
                                       transaction" test fails; a misspelled or unplotted game series
                                       → observability test fails both ways; `fireAt >= opens` → the
                                       reminder sweep fails (only after adding a `now` before the open)
  pnpm format:check                    clean
  pnpm audit --audit-level=high        4 moderate, 0 high, 0 critical
  ```

  **Three defects found by running things rather than reading them**

  1. **The first burst run opened nothing: a pool deadlock this task introduced.** Each `openNextCycle` held a pooled connection under `FOR UPDATE` and then composed its notification, whose event-title read needed a second connection. With 100 concurrent callers against `DATABASE_POOL_MAX=20`, every request waited ~63.8 s and k6 recorded 500/500 failures. P58's fallback notification had the same shape. **Fix:** `GameService.inTransaction` plus `afterCommit`. Domain events, notifications, reminder scheduling and metrics now run after commit, so a rolled-back decision announces nothing. `RpsReminders.deliver` decides under the lock and sends after it. Same run afterwards: p95 659 ms, 0 failures.
  2. **`jeiger_api` and `jeiger_worker` had no permissions on `jeiger_game`.** `api-core` and the worker have written `rps_game_log` since P58, but both grant files gave the keyspace only to the room's role. So every append outside the test suites was refused and logged, and `db:migrate:cql` could not create the table locally. Testcontainers connects as the superuser, which is why no suite saw it. Both grant files now grant `SELECT`, `MODIFY` and (for the migration runner) `CREATE`, and the local cluster was granted by hand before the run.
  3. **The reminder sweep could not see one of its own rules.** Mutating `fireAt > opens` to `>=` passed, because every swept `now` was at or after the open, so "after now" implied "after the open". Adding a `now` five minutes before the open made the mutation fail. The sweep was also rewritten to collect violations and assert once (12.9 s → 0.4 s), after it timed out under a loaded `turbo` run.

  **Decisions worth keeping**

  - **Reminders are delayed jobs per seat per offset** on `game-forfeit`, keyed by `reminderKey()`, which both the scheduler and the canceller call. A commit removes only the committer's jobs (after its transaction commits, never failing it). **Delivery is the guarantee:** it locks the game and sends only for an in-progress game, the current unresolved cycle, the same `closes_at`, a window still open and a seat that has not committed. Minutes in the message are the minutes really left.
  - **Cycle 1 has no `new.rps_cycle_opened`**, because `new.rps_accepted` says the window is open and carries the Play link (q342). The domain event is still published for every cycle. **A per-player sentence is a per-player trigger** (cycle opened with the player's own score, result won or lost), each enqueued separately so one failure cannot silence the other.
  - **The dashboard reads both halves.** The room reports what players saw, and five new API instruments report what was decided whether or not a room was open: cycles by kind, match endings, fallbacks, deadline lag by outcome, reminders by fate. The game server's declarations moved to contracts because the API's dashboard test cannot import another app's source.
  - **`new.rps_challenge` and `new.rps_declined` ship copy and a declared payload for P61 to fire** (q344). Challenge expiry is the invitation's own expiry, which already tells the organizer.

  **Not done, and why**

  - **Email and SMS do not reach an account.** Every RPS trigger goes to `{ userId }` recipients, and the notification engine sends email and SMS only to addresses a trigger supplies (PRD §12 q247, open since P46). The burst logged `email`/`sms` `no_address` for all 1,000 accounts while inbox delivered, so today RPS-4 reaches players by push and inbox. The rows, copy and tests exist. Resolving q247 needs an identity port and an engine change with PII implications, which is a task of its own, not a side effect of this one (q343).
  - **Configuration is still read under the lock in P58's decision paths** (`rps.double_no_pick`, `rps.outage_grace_minutes`). On a cold cache that is the same second-connection shape as defect 1. It was not triggered by an opening burst, and is recorded rather than fixed without a measurement (q345).
  - **Reminders firing were not load-tested** (delayed 20+ minutes), and neither were more than one `api-core` replica or a deadline burst.
  - **No Grafana screenshot** (q218, unchanged). The dashboard is checked by the observability test, not rendered.
  - **Environment notes, recorded because they changed state:** `jeiger-k3s` was stopped during the integration and burst runs with the product owner's agreement and restarted after each. The local `notification.email_provider_order` row was switched to `smtp` for the burst and restored to `["sendgrid", "brevo"]`. The burst fixture was removed with `CLEAN=1`. Stale Testcontainers containers from failed attempts in this session were removed.
