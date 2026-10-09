# ADR-068 — RPS timers and notifications: the first window opens on accept, reminders are per seat and re-checked, and the Game dashboard reads both halves

**Status** Accepted · 2026-09-17 · P60 · TASK-060
**References** PRD RPS-3 · RPS-4 · RPS-5 · NOT-2 · PDD §9.1 · PDD §9.2 · PDD §12 · PDD §17 · PDD §18 ·
PDD §21 (`rps.reminders`) · ADR-066 (the RPS domain) · ADR-067 (the RPS room) · ADR-016 (notification
engine) · PRD §12 q247, q341–q345

## Context

P58 built the authoritative game and P59 the room that shows it. Nobody was told anything: six of the
seven `new.rps_*` templates were empty placeholders, `rps.reminders = [10, 1]` was a config row nothing
read, the Grafana Game dashboard was one live queue panel and a note, and PDD §18's "notification burst on
cycle open" was waived to this task.

One gap was underneath all of it. P58 opened cycle 1 only when the room called `start` with both seats
present. A player who accepted a challenge and never opened the room left the game `Created` with no
deadline, so no reminder could be scheduled against it, no forfeit could ever fire, and the event never
confirmed — which PRD §8 says game degradation must not do.

## Decisions

### 1. Accepting a challenge opens the first pick window

Put to the product owner before any code (PRD §12 q341). `GameService.create` inserts the game, takes
the lock every writer takes, and runs `openNextCycle` in the same transaction: the cycle row, the Redis
deadline mirror, the close job and the reminders. PDD §9.1 draws it this way ("Game: cycle 1..N … each
cycle: opens_at = now"), and RPS-4's "notifications at challenge acceptance and at the start of every
cycle" are then one instant for cycle 1.

Consequences worth stating: a no-show forfeits under rules that already exist, so "challenge expiry" (the
prompt's phrase) needs no mechanism of its own; the room's `start` is an idempotent no-op for such a game
(`maybeStart` only asks for a `Created` one) and still opens a game created before P60; the game log's
order is still its `seq` — `cycle_opened` is written as seq 1 inside the transaction and `game_created`
as seq 0 after it. A duplicate accept returns the first game and opens, schedules and announces nothing.

### 2. Reminders are delayed jobs per seat, removed on commit, re-checked on delivery

`RpsReminders.schedule` asks a pure contracts rule, `rpsReminderSchedule`, which offsets fit this window
(strictly after it opened, strictly after now, de-duplicated, earliest first — swept over 92,160
window × now × offset-set combinations), then enqueues one `cycle-reminder` job **per seat per offset**
on `game-forfeit`, beside the close job, keyed by `reminderKey(game, cycle, closesAt, seat, offset)`.

PDD §9.2 says reminders "are cancelled when a pick is committed". Per seat is the only reading that keeps
the opponent's reminder, and per-seat jobs are what make cancellation a real `Queue.remove(jobId)` rather
than a promise. The removal runs **after** the commit's transaction, so a rolled-back commit removes
nothing, and it never fails the commit.

Removal is hygiene; **delivery is the guarantee.** `deliver` locks the game — the lock a commit takes —
and sends only if the game is `InProgress`, the job's cycle is the current one, unresolved, its
`closes_at` equals the job's, the window has not closed, and that seat has not committed. Everything a
removal can miss (Redis blinked, the job was already active, an administrator changed `rps.reminders`
between scheduling and committing so the recomputed keys match nothing) is refused there. The minutes in
the message are the minutes really left, not the offset. This is P47's rule — a delayed job carries the
instant it was scheduled for and acts only if the row still says it — applied a third time.

**Nothing leaves the process while the game row is locked.** The first cycle-open burst run (§5) opened
no window at all: `openNextCycle` held a pooled connection inside its transaction and then composed the
notification, whose event-title read needed a second connection, and a hundred concurrent opens against a
twenty-connection pool waited ~64 s each for connections the others held. `GameService` now wraps every
transaction in `inTransaction`, and every domain event, notification and reminder schedule is registered
with `afterCommit` and runs once the transaction has committed — a rolled-back decision announces
nothing. `deliver` likewise decides under the lock and enqueues after it. What stays inside the
transaction is what must be atomic with the row and re-checks it anyway: the Redis deadline mirror and
the close job. A unit test asserts nothing is announced while a transaction is open (mutation-checked).

The reminders share `game-forfeit` rather than taking a queue: they are timers on the same row, scheduled
and re-checked under the same lock as the close they precede, and `JeigerGameTimerJobsFailing` already
watches that queue.

### 3. What each player is told, and in how many messages

| moment                 | template               | recipients                   |
| ---------------------- | ---------------------- | ---------------------------- |
| accept (cycle 1 opens) | `new.rps_accepted`     | both, one trigger            |
| cycle 2… opens         | `new.rps_cycle_opened` | each player, their own score |
| reminder due           | `new.rps_countdown`    | the seat that has not picked |
| match decided          | `new.rps_result`       | each player, won or lost     |
| outage fallback (P58)  | `new.rps_fallback`     | both, one trigger            |

Cycle 1 has no `new.rps_cycle_opened`: `new.rps_accepted` says the window is open and carries the Play
link, and two messages about one moment would arrive in the same second (q342). The domain event
`rps.cycle_opened` is still published for every cycle.

A sentence that differs per player is a trigger per player (the engine renders one set of variables per
trigger), with the recipient in the idempotency key, and one player's failed enqueue does not silence the
other's. Every notification, like every publish, is logged and never thrown: the state is already
decided in PostgreSQL.

Channels follow RPS-4's "email/SMS/push" (q343): accepted and cycle opened on email, SMS, push and inbox;
the countdown on email, SMS and push — an inbox line saying "one minute left", read an hour later, is
noise. Times are always "N minutes", never a clock time, because the engine does not know the
recipient's zone. Every live message's link is `RPS_PLAY_DEEP_LINK_TEMPLATE` (`/play/{{gameId}}`), which
the engine renders as `https://jeiger.com/play/…` and `jeiger://play/…`; the result and fallback link to
the event, since what still needs attention is who pays.

`new.rps_challenge` and `new.rps_declined` ship copy and a declared payload now, because the prompt names
them, and are fired by P61's accept/reject form (q344). Migration `1789003400000-RpsNotificationCopy`
inserts the channel rows P09 never seeded and fills untouched placeholders, touching nothing an
administrator has saved.

### 4. The Game dashboard reads the room's half and the authority's half

PDD §17's Game row names active rooms, reconnects, forfeits, cycle resolution latency and outage
fallbacks. P59's room reports what players _saw_; nothing reported what was _decided_ when no room was
open — which is exactly the case the forfeit job exists for. `apps/api` therefore gains five instruments
under the `jeiger.game` meter: `cycles.resolved{kind}`, `matches.ended{outcome}`, `fallbacks{reason}`,
`deadline.lag` (seconds from `closes_at` to the job's decision) and `reminders{outcome}`. Every attribute
is a closed set; a game id never is one.

The dashboard has six rows — rooms, cycles and endings, latency, fallbacks, reminders and RPS
notifications, and the timer queue — and the room's forfeit panel sits beside the authority's on purpose:
the gap between them is how often nobody was watching when a window closed.

`test/infra/observability.test.ts` already fails a panel naming a metric nothing emits, but it could only
see `apps/api`'s registry and cannot import another app's source. The game server's declarations (name,
kind, unit, attributes) moved to `@jeiger/contracts` (`game-telemetry.ts`), `apps/game` creates its
instruments from them, and the test derives their Prometheus names through the same `prometheusName()`.
Both directions were mutation-checked: a misspelled series fails, and so does an emitted one nobody
plots.

### 5. The burst is measured through the path production takes

`db:seed:rps-burst` seeds N `Created` games between 2N real accounts whose addresses are sealed with the
real `PiiCipher` and blind index (`load.jeiger.test`, reserved by RFC 2606). `rps-cycle-burst.k6.js`
opens every first window at once through the room's `start` route — the same `openNextCycle` accepting
runs, since no route creates a game before P61 — and `rps-burst-drain.mjs` measures the notification
queues draining beside it and checks that five timers per window were scheduled. A unit test keeps the
probe's queue names and the reminder default in step with the code.

The run (`docs/perf/rps-cycle-burst.md`): 500 windows opened by 100 concurrent callers in 2.8 s, p95
659 ms, 0 failures; the notification queues drained in 19.8 s with 0 failed jobs; 2,500 timers
scheduled; 1,000 inbox messages to 1,000 accounts. It found two defects, both fixed: the pool starvation
in §2, and **`jeiger_api`/`jeiger_worker` had no grant on the `jeiger_game` keyspace**, so every
`rps_game_log` append outside the test suites had been refused (Testcontainers connects as the
superuser) — both grant files now give `SELECT`, `MODIFY` and, for the migration runner, `CREATE`.

It also measured what it could not fix here: **email and SMS to an account are refused `no_address`**,
because the notification engine sends only to addresses a trigger supplies and resolves none from a
`userId` (PRD §12 q247, raised at P46). RPS-4's email and SMS rows exist, render and are tested; they
reach an account once q247 gives the engine a way to read an account's verified address. Push and inbox
deliver today.

## Consequences

- Every game has a deadline from the moment it exists; a match can no longer hang an event.
- An administrator editing `rps.reminders` affects windows opened afterwards; reminders already
  scheduled under the old offsets are refused at delivery once their player commits.
- A best-of-3 where nobody picks early can send each player up to three SMS per window. A preference
  turns the channel off; whether SMS belongs on the countdown by default is q343. Until q247 is resolved
  none of them reaches an account: email and SMS go only to addresses a trigger carries.
- The decision paths still read `rps.double_no_pick` and `rps.outage_grace_minutes` inside the locked
  transaction; on a cold config cache that is a second pooled connection per decision, the same shape as
  the defect in §2 (q345).
- P61 fires `new.rps_challenge` and `new.rps_declined` with the declared payload, and must not send a
  second "accepted" message — `GameService.create` already does.
- P62/P63 open `/play/{gameId}` and `jeiger://play/{gameId}`: the links are in every message now.

## Alternatives considered

- **One reminder job per window for both seats.** Delivery would decide whom to remind, but nothing
  could be removed on commit, since the other player still needs it. Rejected: it turns "cancelled on
  commit" into a promise instead of a removal.
- **Re-checking without removing.** Correct, and simpler. Rejected because PDD §9.2 says cancelled, and
  a reminder job that sits for twenty minutes after its player picked is noise in the one queue that
  pages.
- **Deferring the first window until both players join** (P58's behaviour). Rejected with the product
  owner: it cannot express a deadline for someone who never arrives.
