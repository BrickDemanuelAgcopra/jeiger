# ADR-066 — The RPS domain: authoritative timers, a shared rulebook, and a game that cannot decide what it costs

**Status** Accepted · 2026-09-16 · P58 · TASK-058
**References** PRD RPS-3 · RPS-5 · RPS-6 (touching RPS-1, RPS-2, CS-2, CS-7) ·
PDD §5.2 `rps_games`/`rps_cycles` · PDD §9.1 · PDD §9.2 · PDD §21 · Feature map §13 ·
ADR-054 (invitation tokens) · ADR-056 (the negotiation write port) · CLAUDE.md (Real-time)

## Context

`src/modules/game/` had been an empty folder with a README since P04, and almost everything
around it already existed: P12b's vocabulary (`RPS_GAME_STATES`, `RPS_PHASES`, `RPS_HANDS`,
`RpsCycleResult`, `RPS_FALLBACK_REASONS`), P07's six `rps.*` config keys, P45's
`EVENT_STATE_TRIGGER_RULES.rps_resolved` and its deliberate refusal to fire `all_accepted`
under `RPS_CHALLENGE`, `apportion()` already returning `share_pct = null` for that scheme,
the `game-forfeit` queue name, the `game` Cassandra keyspace with no migrations in it, six
`new.rps_*` notification templates and three domain events.

So this task filled a shape rather than inventing one. What it had to decide was the handful
of things the shape does not determine — and every one of them turns on the same sentence,
which PDD §9.2 states outright: **the room is a view, not the source of truth**, because the
loser of this game pays for a date.

## Decisions

### 1. The rules are pure functions in `@jeiger/contracts`, not in the service

`packages/contracts/src/rps.ts` holds the state machine (`RPS_GAME_TRIGGER_RULES`,
`nextRpsGameState`), the commit hash (`rpsCommitHash`, `verifyRpsReveal`), who beats whom
(`beats`), what a cycle's picks mean (`resolveCycle`), and when a match is over
(`scoreAfter`, `winsNeeded`, `matchWinner`). `GameService` contains no rule at all: it locks,
re-reads, asks a pure function what follows, writes the answer and appends to the log.

The reason is that **three processes have to agree about who won** — `apps/api`, the Colyseus
server (P59) and the three clients. A rule with two implementations is a rule that can
disagree with itself about who pays, and the disagreement would surface as a bill. The shape
copies `cost-share.ts` and `proposals.ts`, and the machine is `nextEventState`'s shape
deliberately so the two read alike.

`verifyRpsReveal` **returns `false` and never throws**, including on malformed input, so a
forged reveal and a garbage reveal take the same path.

### 2. Seats, not positions — and the mapping exists in exactly two places

PDD §5.2's columns are positional (`p1_commit`, `p2_reveal`) and the domain is seat-named
(`challenger`, `challengee`). The domain uses seats because the `rps.double_no_pick` policy is
**named after a role** (`challengee_wins`): a rule that has to be re-derived from "which one is
p2 again?" at the moment it decides a payment is a rule that will eventually be derived wrong.

The translation lives in the migration's header (the convention) and in `seatColumns()` (the
code), and nowhere else.

### 3. The replay budget is derived, not stored

`rps.double_no_pick = 'replay'` means "replay once, then cancel". That count is derivable:
the cycles of this game whose result reason is `double_no_pick`. A `replays_used` column would
be a second copy of the same fact, and the two copies would be one crash apart from disagreeing.
`doubleNoPickCount()` counts the rows.

### 4. Every deadline is a PostgreSQL column; Redis and BullMQ are mirrors of it

`rps_cycles.closes_at` is the deadline. Redis holds a TTL mirror because PDD §9.2 asks for one
and the room wants a cheap read; a BullMQ delayed job is scheduled for the same instant and
**carries the `closes_at` it was scheduled for**, re-checking it under the game's row lock
before acting — P47's rule, so a superseded job (the cycle resolved early when both revealed)
is a no-op rather than a wrong forfeit. Neither mirror is ever consulted as truth.

Every decision takes `SELECT … FOR UPDATE` on the **game** row before reading or writing a
cycle (P47's parent-first order): a player's reveal, the deadline job and the outage sweep can
all reach the same game at the same instant, and serialising them on the parent is what makes
exactly one of them the decision.

### 5. The game decides who lost; **cost share decides what that costs**

`RPS_BINDING` (`jeiger:costshare:rps-binding`) is declared and implemented in
`modules/costshare` and injected by `modules/game` — ADR-056's arrangement, for the same
reason: a module that must decide what goes into another module's columns gets a write port
from the owner, and the owner keeps the rule. `bindResult` takes a winner and a loser and
nothing else; the 0/100 split, the `rps_resolved` transition and the `event_cost_shares` row
are cost share's.

**A decided game rewrites the scheme, and the database is why.** It reads better for the row to
keep saying `RPS_CHALLENGE` — _a game decided this_ — and that is what this provider did until
the integration suite ran it against the real table. `event_cost_shares_deferred_check` is
`(scheme_code = 'RPS_CHALLENGE') = (organizer_share_pct IS NULL)`, so the code does not record
_how_ the cost was decided but **whether it has been**; a row with a concrete 0/100 still
claiming `RPS_CHALLENGE` would be claiming to wait for a game that had finished. So a result
becomes `CUSTOM` with the split in `custom_shares_json` (exactly as an approved percentage
counter-proposal does at P47) and a fallback becomes `FIFTY_FIFTY` per PDD §9.2. That a _game_
decided it is recorded where nothing can overwrite it: the `rps_resolved` row in the
append-only transition log, and the `rps_games` row itself.

Both methods are idempotent and report `applied: false` with the state they found rather than
throwing: a redelivered job has nothing left to do, and a throw would dead-letter it.

`CostShareModule` became `@Global()` to export this one port — the precedent `EventModule` set
at P44, and for the same reason.

### 6. The outage clock runs from the later of the heartbeat and the start

PDD §9.2's fallback triggers when the game server has been unreachable for
`rps.outage_grace_minutes`. "Unreachable" is `max(lastHeartbeat, startedAt ?? createdAt)`, not
the heartbeat alone — otherwise **every deployment before P59 would fall back instantly**,
because there is no game server to send a heartbeat at all. Reading it this way makes "no game
server has ever existed" the same case as "the game server died", which is what it is.

There are two decision points and both are needed: at a cycle deadline, _before_ forfeiting —
forfeiting a window nobody could play in would punish a player for the platform's outage — and
a scheduled sweep, so a game whose deadline is an hour away does not hold an event open that
long. One property worth stating because a test got it wrong first: with the default
thirty-minute cycles and sixty-minute grace, **fallback-at-deadline is a later-cycle
behaviour**; the sweep covers the rest.

### 7. Two credentials, two mechanisms, neither of them a shared bearer secret in a token

- **The room JWT** is minted through `ROOM_TOKENS` (`jeiger:identity:room-tokens`), a closed
  identity port in the `CONTACT_VAULT`/`CREDENTIAL_VAULT` arrangement — no module injects an
  identity _service_. It is signed with the same Ed25519 key as an access token, so P59
  verifies with the public half and **cannot mint one**; audience `rps-room`, `typ`
  `rps-room+jwt`, TTL from the new `security.room_token_ttl_minutes` row (default 5).
- **The service token** for Colyseus → API is an environment secret (`GAME_SERVICE_TOKEN`)
  checked by `@ServiceToken()` on `@Public()` internal routes, compared over SHA-256 digests so
  a length mismatch is not an oracle. It **refuses every call when the secret is unset** rather
  than treating unconfigured as unguarded — which is the state of every deployment until P59.

**Commit and reveal stay on the player's authenticated routes**, not the internal ones, so a
compromised game server cannot pick on somebody's behalf.

The `@Requires` sweep gained a sixth waiver reason, `service-token`, asserting `@Public()` _and_
`@ServiceToken()`. The player's routes are waived `universal`: an `rps.play` feature key would
be a row every plan has to grant, which is TASK-057 q328's lesson.

### 8. The log is append-only by absence of a code path, and says so

`rps_game_log` is the `game` keyspace's first table, partitioned by `game_id` and clustered by
`seq ASC`. `admin_audit` is immutable because PostgreSQL triggers refuse UPDATE, DELETE and
TRUNCATE; **Cassandra has no triggers**, so the same word has to be bought differently and the
purchase is stated rather than implied:

1. the service exposes `append`, `appendAll` and `entriesFor` — and nothing else;
2. no statement anywhere in the module updates, deletes or truncates the table (a test greps
   the shipped source);
3. `seq` is allocated from **`rps_games.log_seq`**, incremented with `UPDATE … RETURNING`
   inside the transaction that already holds the game row's lock.

Property 3 went through three wrong versions before the integration suite settled it, and each
failure is worth keeping because each is a way an "immutable" log quietly loses entries:

- **A clock cannot do it.** Two commits inside one millisecond are ordinary, and a log whose
  order is ambiguous cannot show who moved first.
- **A derived count cannot do it.** The first implementation reserved eight slots per cycle so
  a cold process could resume — but a cycle holds an unbounded number of entries, because every
  _refused_ reveal is one, and making the server refuse reveals is exactly what an attacker
  does. `api-core` (commits and reveals) and `api-worker` (the deadline job) share nothing but
  the database, so an under-estimate hands two processes the same number — and in Cassandra an
  INSERT at an existing key is an upsert, so one entry silently replaces the other.
- **The allocation must survive the refusal.** A forged reveal is logged and then refused; the
  refusal was a `throw`, which rolled the transaction back — rolling back the `log_seq`
  increment but _not_ the Cassandra write that had already used it. Three forged attempts left
  one row. The rejection now **commits** (it writes nothing else — the reveal columns are
  untouched, so the honest reveal is still accepted) and the refusal is raised outside the
  transaction.
- And `UPDATE … RETURNING` through `manager.query` comes back as `[rows, affected]`, so the
  first CTE-less version handed out `undefined` and every entry landed at seq 0. That is P50's
  rule, restated here because it cost a debugging cycle.

That is narrower than `admin_audit`'s guarantee, and the integration suite says so out loud: it
_performs_ the upsert a hand at `cqlsh` could perform, shows the entry replaced, and thereby
shows what property 3 is actually buying. Nothing in the application can do it; role-scoped
keyspace credentials are what bound who else can.

Every commit, every reveal — **accepted and refused** — and every resolution is appended. A log
of only honest moves could not answer the question it exists for, and `reveal_rejected` is
precisely the entry somebody reviewing a match wants to find.

A failed append never fails the move (`user_audit_trail`'s posture): the authoritative state is
in PostgreSQL either way, and the cost is a gap the dense `seq` makes visible.

### 9. `new.rps_fallback` is a new template, not a borrowed one

PDD §9.2 requires the fallback to notify; PDD §12's trigger family predates that sentence and
has no key for it. Sending `new.rps_result` for a match that produced no result would be a
false statement to the two people about to pay for the date, so the catalogue gained
`new.rps_fallback` with copy that says all three unpleasant things plainly — the match was not
played, the cost is split evenly, the event is going ahead. Recorded as PRD §12 q335 rather
than invented silently.

## Consequences

- P59's Colyseus room has an API to call and nothing to decide. It opens a socket, relays
  commits and reveals to the player routes, and reads state back; if it dies mid-match the
  deadline job and the sweep finish the game without it.
- The cost share of a Date Event under `RPS_CHALLENGE` now always resolves: by a result, by a
  forfeit, or by the fallback. There is no path where an event waits on a game forever.
- `src/modules/game/**` comes off the coverage exclusion list, since it now holds TypeScript.
- **The integration suite earned its place three times over.** It found the scheme-rewrite
  conflict, the sequence allocator's two failure modes and the rolled-back rejection — none of
  which a unit test with a fake store could have shown, because all three are properties of the
  real constraints and the real transaction boundary. PDD §18 asked for this suite; it would
  have been worth writing even if it had not.
- Three questions went to PRD §12 rather than being answered by invention: q333 (a cancelled
  game leaves the event where it stands — no document says a cancellation should move it),
  q334 (a replayed cycle consumes a cycle number but not a best-of slot), q335 (the fallback
  notification above).
