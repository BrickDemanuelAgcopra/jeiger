# RPS notification burst on cycle open — P60 · TASK-060

PDD §18: "Load: … notification burst on cycle open." Recorded 2026-09-17.

## What was measured

500 RPS games, each between two real accounts, had their first pick window opened **at the same moment**
by 100 concurrent callers. Opening a window is one transaction in `GameService.openNextCycle`: insert the
cycle, mirror the deadline in Redis, schedule the close job; then, **after commit**, schedule four
countdown reminders (`rps.reminders = [10, 1]` × two seats) and trigger `new.rps_cycle_opened` once per
player. The notification worker fans each trigger out to email, SMS, push and inbox.

Two halves, two tools:

- **k6** (`apps/api/test/load/rps-cycle-burst.k6.js`) drives
  `POST /api/v1/internal/game/rooms/:gameId/start` with the service token and measures how long a window
  takes to open while the other 499 open.
- **The drain probe** (`apps/api/test/load/rps-burst-drain.mjs`) watches BullMQ from beside it: how long
  the notification queues take to empty, whether any job failed, and whether every timer was scheduled.

The route is the room's `start`, because no route creates a game before P61. Since P60 accepting a
challenge opens cycle 1 itself; `start` on a `Created` game runs the same `openNextCycle`.

## Environment

|             |                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host        | Windows 11, Docker Desktop, 16 CPUs / 15.5 GiB to the Docker VM                                                                                              |
| Stores      | `infra/local` compose stack (PostgreSQL + PostGIS, Redis, Cassandra, OpenSearch, Mailpit)                                                                    |
| Processes   | one `api-core` (`dist/main.js`, `DATABASE_POOL_MAX=20`), one `notification-worker` (`dist/notification.js`), both with OTel                                  |
| Not running | `api-worker` (the reminders are delayed 20 and 29 minutes and the closes 30), `jeiger-k3s` (stopped for the run, restarted after)                            |
| Fixture     | `GAMES=500 pnpm --filter api db:seed:rps-burst`: 500 `Created` games, 1,000 accounts with addresses sealed by the real `PiiCipher`, under `load.jeiger.test` |
| k6          | `grafana/k6` in Docker, `VUS=100`, `shared-iterations` over the 500 ids                                                                                      |

## Result

```
k6   rps_cycle_open_failed   0.00%  (0 of 500)
     rps_cycle_open_ms       avg 536 ms · med 513 ms · p90 651 ms · p95 659 ms · max 820 ms
     total                   500 windows in 2.8 s (180 opens/s)
     thresholds              rate==0 ✓   p(95)<1500 ✓

drain  drained true · drainedMs 19,846 · peakPending 924 · failed 0
       timersAdded 2,500 · timersExpected 2,500   (500 closes + 2,000 reminders)
```

Checked in the stores afterwards, not taken from the probe:

- `rps_cycles`: 500 rows, `opens_at` spread over 2.7 s.
- `inbox_items`: **1,000 `new.rps_cycle_opened` rows for 1,000 distinct accounts**, written over 18.4 s,
  each linking `https://…/play/{gameId}`.
- `notification_log` (sampled): `inbox sent`; `email`, `sms`, `push` `no_address`.
- `api-core`: no error lines from the run; `rps_game_log` appends succeeded (see the second defect below).

The probe's `completed` counts (837 dispatch, 954 inbox) are **not** job totals: `KEEP_COMPLETED` keeps
the newest 1,000 per queue, so a delta across a burst this size undercounts. The inbox rows are the count.

## What the numbers do not cover

**Email and SMS were refused as `no_address`, by design of the engine rather than of the load.** The
notification engine sends email and SMS only to addresses the trigger supplies, and resolves nothing from
a `userId`: PRD §12 q247, raised at P46 for account participants. Every `{ userId }` trigger in the
platform shares it, and `modules/game` has no port to read an account's address. So this run measures
dispatch, per-channel refusal logging and inbox delivery under burst, not provider throughput; push was
`no_address` because the fixture accounts have no devices. P09's pipeline suite covers provider
adapters, and `notification-pipeline.integration.test.ts` covers delivery to Mailpit. **RPS-4's email and
SMS reach an account only once q247 is resolved** (PRD §12 q343).

**Not measured:** the reminders firing (delayed 20+ minutes, one job each, re-checked under the lock),
the room's view of the burst (P59's run covers 1,000 rooms), and more than one `api-core` replica.

## The first run failed, and why that was the point

The first run, before the fix, opened **nothing**: 500 of 500 requests failed after ~63.8 s each, and
the notification queues never saw a job.

`openNextCycle` held a pooled connection inside its locked transaction and then, still inside it,
composed the notification, whose event-title read (`invitationFacts`) needed a **second** connection.
With 100 concurrent callers and a 20-connection pool, twenty transactions held every connection and each
waited for one more. Nothing could move until acquire timeouts broke the wait. P58's fallback
notification had the same shape but fires rarely enough never to show it.

The fix (ADR-068 §2) is that `GameService` runs every announcement — domain events, notifications, the
reminder scheduling — **after** its transaction commits (`inTransaction` / `afterCommit`), and
`RpsReminders.deliver` decides under the lock but sends after it. A unit test asserts nothing is
announced while a transaction is open, and was mutation-checked: forcing `afterCommit` to run
immediately fails it.

The same run found a second, older defect: **`jeiger_api` and `jeiger_worker` had no permissions on the
`jeiger_game` keyspace**. `api-core` and the worker have written `rps_game_log` since P58, and the grant
files still gave the keyspace only to the room's role — so outside the test suites every append was
refused and logged (the log is best-effort, and nothing reads it yet), and the table did not even exist
on the local stack, because `db:migrate:cql` runs as `jeiger_api` and was refused too. Both roles now get `SELECT`,
`MODIFY` and, for `api-core`'s migration runner, `CREATE` — in `infra/local` and `infra/k8s`. The
integration suites never saw this because Testcontainers connects as the superuser.

## Reproducing it

```bash
pnpm infra:up
pnpm --filter api build && pnpm --filter api db:migrate && pnpm --filter api db:migrate:cql
GAMES=500 pnpm --filter api db:seed:rps-burst            # writes test/load/rps-burst-games.json

# terminal 1 and 2, from apps/api — GAME_SERVICE_TOKEN must match in api-core and k6, and the
# JWT key paths must be set if .env predates them (`pnpm --filter api keys:dev` writes the keys)
export JWT_ED25519_PRIVATE_KEY_PATH=.keys/jwt.key JWT_ED25519_PUBLIC_KEY_PATH=.keys/jwt.pub
GAME_SERVICE_TOKEN=local-burst pnpm start
node --env-file-if-exists=.env --import ./dist/telemetry/otel.js dist/notification.js

# terminal 3 — start the probe first
GAMES=500 node --env-file-if-exists=apps/api/.env apps/api/test/load/rps-burst-drain.mjs

# terminal 4
docker run --rm -i --add-host=host.docker.internal:host-gateway \
  -v "$PWD/apps/api/test/load:/load" -w /load \
  -e BASE_URL=http://host.docker.internal:3001 -e GAME_SERVICE_TOKEN=local-burst -e VUS=100 \
  grafana/k6 run /load/rps-cycle-burst.k6.js

CLEAN=1 GAMES=500 pnpm --filter api db:seed:rps-burst     # remove the fixture
```

A rerun of the seed resets the games to `Created` and deletes their cycles, so the burst can be
repeated. The close and reminder jobs a run leaves in `game-forfeit` are harmless after `CLEAN=1`: each
re-reads its game, finds none, and completes having done nothing.
