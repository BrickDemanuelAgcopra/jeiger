---
paths:
  - 'apps/api/src/modules/game/**'
  - 'apps/game/**'
---

# RPS game engine and the Colyseus room

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **A sequence in a store with no constraints, and a log that must not lose an entry
  (`modules/game`, TASK-058).** In Cassandra an INSERT at an existing primary key is an **upsert**:
  two writers that pick the same key do not collide, one silently replaces the other. So an
  append-only table there is append-only by **the absence of a code path** — three methods, no
  UPDATE/DELETE/TRUNCATE anywhere in the module (a grep test), and a sequence that cannot repeat —
  not by a database guarantee, and the difference is worth writing down where somebody reads
  "immutable". The sequence is a **column on the parent row, bumped with `UPDATE … RETURNING` under
  the lock every writer already takes**, because nothing derivable is safe: counting children means
  guessing how many entries one child can hold, and the unbounded case is always the adversarial one
  (every _refused_ reveal is an entry, and making the server refuse is what an attacker does). Two
  further traps sit on that path — an `UPDATE … RETURNING` through `manager.query` returns
  `[rows, affected]`, so wrap it in a CTE (P50's rule) or every caller gets `undefined`; and **a
  refusal that must be recorded cannot `throw` from inside the transaction that recorded it**, since
  the rollback undoes the allocation but not the write in the other store — record, commit, and
  raise the refusal outside. A rule **three processes must agree about** (the API, the game server,
  the clients) lives in `@jeiger/contracts` as pure functions and nowhere else; the service locks,
  re-reads, asks the function, writes, logs. A **deadline is a column**; Redis TTLs and BullMQ jobs
  are mirrors of it, each job carrying the instant it was scheduled for and re-checking it under the
  parent lock. A **scheme or status code that means "not decided yet" must stop saying so once
  something decides** — `(scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)` is the
  database refusing a row that would claim to be waiting for a finished game; what decided it belongs
  in the append-only transition log, where it cannot be overwritten. A grace period measured from a
  heartbeat runs from **the later of the heartbeat and the thing's own start**, so "that server has
  never existed" is the same case as "it died" rather than an instant fallback on every deployment
  before it ships. Two credentials, two mechanisms: an **asymmetrically signed** short-TTL token the
  other service can verify but not mint, and a shared service secret that **refuses every call when
  it is unset** rather than treating unconfigured as unguarded — and the player's own actions stay on
  the player's authenticated routes, so a compromised service cannot act for somebody.
- **A real-time view over another deployable's truth (`apps/game`, TASK-059).** A process that
  shows state it does not own **moves nothing and holds nothing it could not rebuild**: the RPS room
  re-reads one narrow service-token route (`GET /internal/game/rooms/:gameId/state`, a `.strict()`
  contracts schema carrying _whether_ a seat moved, never _what_) and broadcasts the difference, while
  the player moves on their own authenticated route and sends the room a `{ cycleNo }` nudge — so a
  compromised or restarted room can neither pick for anybody nor lose a match. Reads are
  **single-flight** (nudges during a read share one follow-up), a deadline is looked at `closes_at` +
  slack then backed off until the owner's job has resolved it, and a failed read retries in seconds.
  An outbound client to a shared service is **concurrency-bounded with the body read inside the slot**:
  the 1,000-room load run found that every room re-reading at once refused a third of its connections.
  **Run the image with each dependency absent before calling boot safe** — Colyseus' `listen()` binds
  only after Redis answers and ioredis' default `maxRetriesPerRequest` turned the outage into an
  unhandled rejection and an exit; `startGameServer` listens first and hands the socket to
  `serverless()`. A framework default is a decision someone else made: check CORS (Colyseus reflects
  any Origin with credentials), which RPC methods are exposed, whether invalid input **drops the
  connection** (a seat held five minutes over an unknown emote), and whether bodies are buffered
  unbounded. Two users of one stateful room need **routing by the shared key** (ingress
  `hash $arg_game consistent`), not a per-browser sticky cookie. A payload one user relays to another
  is an **id, never free text**, or it is an unmoderated chat channel. A deployable's env and Secret
  projection are **cut to what it reaches** (`keyMaterialItems: [jwt.pub]`), and a mutation test —
  break the guard, watch the test fail — is what shows a green suite is testing the guard.
- **Timers that talk to people, and a dashboard over two deployables (`modules/game`, TASK-060).** A
  thing that must end must **have its deadline from the moment it exists**: a clock that starts only when
  both parties show up cannot express the one who never does (accepting a challenge now opens cycle 1,
  PRD §12 q341). A **reminder that a person's action cancels is a delayed job per person** keyed by a
  function both the scheduler and the canceller call (`reminderKey`), **removed after the action commits**
  and never failing it — and removal is hygiene, not the guarantee: **delivery locks the parent and
  re-checks** the state, the child, the instant the job carries and whether that person already acted, so a
  removal that missed (Redis blink, active job, an edited offset) sends nothing. Which offsets fit a
  window is a **pure contracts rule** swept exhaustively (`rpsReminderSchedule`). A message whose sentence
  differs per recipient is **one trigger per recipient** with the recipient in the idempotency key, each
  enqueued on its own so one failure cannot silence the other; two messages about one instant are one
  message (q342). Time in copy is **minutes, never a clock time** — the engine does not know the
  recipient's zone. **Nothing that needs a connection runs while a row lock is held**: a notification
  composed inside a `FOR UPDATE` transaction reads through a _second_ pooled connection, and a hundred
  concurrent cycle opens against a twenty-connection pool waited 64 s each until P60's burst run found it —
  register announcements, domain events and follow-up scheduling with `afterCommit` (`GameService.
inTransaction`) so they run after commit, and a rolled-back decision announces nothing. A `{ userId }`
  recipient gets **push and inbox only** until PRD §12 q247 lets the engine resolve an account's address.
  A metric emitted by another deployable that a dashboard test must check goes in
  `@jeiger/contracts` **with its kind and unit** (`game-telemetry.ts`), because an app's test cannot import
  another app's source and the Prometheus name depends on both; mutation-check the sweep in both
  directions. A load probe that restates names it cannot import (a `.mjs` beside a k6 script) gets a
  **unit test that keeps those names true**, or it will report a fast drain of an empty queue.
- **Read models over another module's truth, and a detector that files (`modules/game`, TASK-064).**
  A figure derived from rows is **recomputed, never incremented** (`statsFromOutcomes` over every decided
  game): the domain-event listener and the nightly job then write the same row, and a redelivered
  envelope is harmless. A ranked set is **replaced whole in one transaction** (delete the board row, let
  the entries cascade, insert the next set), so no reader sees two builds at once. The arithmetic
  (`rankStandings` as a total order, ISO-week periods, badge thresholds, the detectors) lives in
  `@jeiger/contracts` and is property-tested; a service reads rows, asks, writes. **A question about
  people goes to the module that owns the answer**, through a port that fails toward showing less: an
  absent port, a failing port and a throwing registry contributor all hide everyone they were asked about,
  and the viewer is told (`viewer.hidden`) rather than shown an empty section. A rule engine that sets what
  an administrator also sets calls `EARNED_BADGES` in **both directions** and lets the port refuse. A scan
  over an append-only log **records its finding first** (a UNIQUE row, so a rescan inserts nothing) and
  files only an inserted row, through trust's rule-originated intake (`TRUST_DETECTIONS`: no reporter, no
  reporter rules), so a case is opened once and a failed filing is a row that says "not filed" rather than
  a finding that vanished. A worker-only module that needs a non-global module's services **imports that
  module with the same options the worker does** (Nest keys a dynamic module on its metadata), and
  `test/composition-roots.test.ts` is what proves it.
- **An economy that must not be a gamble, and a ledger read as text (`modules/game/economy`, TASK-102a).**
  A promise like "no cash-out, no transfer, no paid randomness" is kept by **shapes, not sentences**:
  the ledger's reasons have no `transfer`, no port method names two accounts, the one cross-account write
  (a gift) moves an **item** under the payer's lock with the recipient's `UNIQUE` rolling the spend back,
  and the compliance guard is a pure contracts function run at the administrator's write **and again at the
  till** (a row edited by SQL is still refused) — the integration suite edits a row by hand to prove it. A
  refusal about a _second_ person is **one answer whatever the reason** (`recipient_ineligible` for age,
  flag, block or an unknown birthday), so the caller learns nothing. An age floor that an empty
  `eligibility_rules` table could silently drop is a **hard service check** with the floor restated in code
  (`max(config, 18)`), an unknown age refused. A product amount nobody has decided ships **with no
  default** and the code treats `ConfigValueUnavailableError` as "nothing happens". A per-poll read stays
  at its budget: data that changes between matches (cosmetics) gets **its own route read at join**,
  single-flight, failing to the defaults. And a `bigint` id selected as `id::text AS id` makes a bare
  `ORDER BY id` **sort the text alias** ("10" before "9") — name the table column; it surfaced only when a
  mutation run inserted enough rows to cross a digit boundary, so the regression test crosses one on purpose.
