# ADR-074 — Swipes, the like quota and Backtrack: state in PostgreSQL, history in Cassandra, a quota that is the quota service's, and two decision tables in contracts

**Status** Accepted · 2026-09-17 · P66 · TASK-066
**References** PRD DATE-1 · DATE-2 · AUTH-6 · PLAN-2 · PDD §5.1 (`swipe_actions`, `like_quota:{userId}`) ·
PDD §6 (step 6) · PDD §10 ("Swipes") · PDD §14 · Feature map §15 row 1 · §29 · §38 · §40 · ADR-002
(keyspaces) · ADR-021 (quota periods) · ADR-027 (`product_action_log`) · ADR-066 (an append-only log in
Cassandra) · ADR-073 (the candidate engine) · PRD §12 q7, q34, q372–q380

## Context

PDD §10 gives the feature in one sentence: _Swipes: append to Cassandra `swipe_actions`; like quota is
`INCR like_quota:{userId}` with TTL to next reset; mutual like detection via a Postgres `likes` unique pair
check → `match.created`._ Feature map §15 row 1 adds what a person sees — like (right), pass (left), a daily
like quota with a 24h reset, unlimited likes for a paid tier, Backtrack ("undo left only"), exclusion of
blocked and passed people, pagination — and what an administrator sees: feed config, a quota manager, a reset
scheduler, entitlements, "interaction rules".

P65 left two seams: `CandidateExclusionRegistry` (a `'swipes'` contributor) and `INCOMING_LIKES`
(`NoIncomingLikes` until now). P14 built the quota service PDD §6 describes, whose key builder already calls
itself "PDD §5.1's `like_quota:{userId}`, generalised". The two dating feature keys this task needs —
`dating.likes.unlimited` (boolean) and `dating.backtrack` (boolean) — were catalogued at P14, and
`dating.daily_like_quota` was catalogued at P07 as a plan-scoped config row with **no default** (q7).

Four things the documents leave open: where the current relation between two people lives when the log is in
a store that cannot enforce a pair check; what "24h reset" means to two replicas that must agree; what the
quota does before an administrator has chosen a number; and what exactly Backtrack undoes.

## Decisions

### 1. The relation is one PostgreSQL row per pair; the history is Cassandra, and it holds the backtracks

`dating_swipes(actor_id, target_id, action, created_at, undone_at)` with the pair as its primary key is PDD
§10's `likes` table generalised to both actions — the way `quota:v1` generalised `like_quota` — because the
feed's exclusion needs the passes in the same store as the likes, and one row per pair is what makes the
"unique pair check" a primary key rather than a query. Two CHECKs are the rule in the database:
`action IN ('like','pass')` and `undone_at IS NULL OR action = 'pass'` — a row can never claim an undone
like. No foreign keys, for the reason `quotas.user_id` has none: the data-rights contributor erases both
directions and `ErasureService` deletes the `users` row last.

`swipe_actions ((actor_id), ts, action_id timeuuid)` and `swipes_by_target ((target_id), ts, action_id)` are
the time series beneath it, in the **`core`** keyspace: ADR-002 lists the table under Cassandra and assigns
it no keyspace, and `jeiger_social` exists so the credentials that write a metric cannot read a private
message — an argument against handing the dating write path those credentials. The second table is the
`product_actions_by_user` argument: Cassandra deletes only by primary key, and the rows naming an erased
account sit in other people's partitions. It is also P68's "who liked me, newest first".

The two rows share one `timeuuid`, minted with `SELECT now() AS id FROM system.local` (the `MessageStore`
round trip) and bound to both: `now()` inside a batch is evaluated per statement — verified on Cassandra
5.0.9 — so the `product_action_log` shape, `now()` in each INSERT, writes twins that cannot find each other,
and the erasure that deletes the log row by the index row's id deletes nothing (q380).

A backtrack is a **row** in the log and a **column** in the state: the re-swipe that follows an undo upserts
the pair's row (`action`, `created_at = now`, `undone_at = NULL`), so the log is the only record that the
backtrack happened. The log is append-only by the absence of a code path — two methods, no UPDATE, DELETE or
TRUNCATE against either table anywhere in the module but `AUTH-6` erasure, and a grep test keeps it so (ADR-066's
rule for a log in a store with no constraints). It is written **after** the PostgreSQL commit through an
`afterCommit` queue (the `GameService` shape) and never fails the swipe: the state is the truth, the history
is the record of it.

### 2. The like quota is `QuotaService` under one counter name, with the ceiling resolved across the account's plans

`LikeQuotaService.consume` calls `QuotaService.consume({ featureKey: LIKE_QUOTA_COUNTER_KEY, period: 'daily',
limit })` — the counter is `quota:v1:{user}:dating.likes:d<day>`, `INCR` then `EXPIRE`, failing closed, reconciled
nightly into `quotas` (a text column nothing filters and no console lists; recorded). A second counter
implementation would have been a second reset semantics.

`limit` is `dating.daily_like_quota`, plan-scoped: an account may hold the audience default and a paid plan
at once, so the ceiling is the **highest** value across its active plan ids — the union semantics
`entitlements` already use — each read `plan > region > global`. The plan ids come from one new narrow method,
`EntitlementResolver.planIdsOf(context)`, because `EntitlementMatrixService` is deliberately not exported and
a caller should get the ids and nothing that would let it re-implement the pipeline. (`social-context.ts`
had refused to resolve a plan "until a prompt that owns plan resolution wires it through"; this is that
prompt.)

**Unset at every scope, a like is refused** (503 `unavailable`, `reason: 'unconfigured'`, a log line naming
the key) — q7's posture: guessing a like quota would ship an answer to a product question as behaviour. A
pass never needs the number, and a status read reports the quota as "not configured" (`unlimited: false`,
three `null`s). The staging seed writes **no number**: every staging dater holds `dating.likes.unlimited`
from the entitlement seed, so the ceiling is never read there, and a seeded value would be the first place
anybody looked for the real one; the dating staging contributor reports the key as `deferred` instead.

**"24h reset" is the daily period boundary in `quota.reset_timezone`** (ADR-021, q34): the period start is in
the key, so a reset is a key that does not exist yet, two replicas agree to the second, and PDD §10's "TTL to
next reset" is exactly that TTL. Not a rolling day from the first like, which would need per-account state and
a second clock; recorded (q372).

The bypass is `can('dating.likes.unlimited', { consume: false })` — granted, `limit` is `null` and nothing is
counted. A refusal is 403 `{ reason: 'quota', resetsAt }`, the guard's own shape; a counter that cannot be
reached is 403 `{ reason: 'quota' }` with no `resetsAt`, mirroring the resolver. Consume runs **before** the
transaction (Redis is not a pooled connection, and nothing that needs one runs under a row lock — P60), and the
unit is handed back whenever the write did not happen: a refused pair, an idempotent repeat, a failed write.

### 3. What a swipe does and what Backtrack undoes are two pure decision tables in contracts

`swipeDecision(current, requested)`: no row or an undone pass → **write**; the same live action → **idempotent**
(answered once, nothing spent); the other live action → **`already_swiped`** (409). A like written over a live
pass would make Backtrack pointless, and a pass written over a live like would silently withdraw something P67
may have matched on; only Backtrack reopens a pair.

`backtrackDecision(latest)` reads the actor's **most recent swipe of any kind**: none → `nothing_to_undo`; a
like → `last_swipe_was_like`; a pass already undone → `nothing_to_undo` (no chaining); a live pass → undo.
"Undo left only" is read strictly — the reversible direction, since widening to chains later breaks nothing —
and the alternative reading is recorded (q374). The undone card returns to the feed as the cached ordering
catches up (`dating.candidate_cache_seconds`); the response carries the `targetId` so the client puts it back
on top now, and no `SCAN` is added (q375).

Both live in `@jeiger/contracts` because two surfaces apply them: the API under a lock, and a client deciding
whether to draw a Backtrack button or take a second like.

### 4. Two advisory locks, so a race cannot lose a mutual like or undo the wrong row

Every swipe and every backtrack takes `pg_advisory_xact_lock(hashtextextended(actor_id, 0))`: a backtrack
cannot undo a row that stopped being the latest while it was deciding, and two identical likes cannot both
believe the pair was empty. A like additionally takes the pair lock (`least || greatest`) before its upsert
and before it reads the reverse row — the P44 rule that a rule which reads across rows locks before it
counts — so two people liking each other in the same instant never both answer `mutual: false`. The integration
suite asserts the invariants, not the scheduler.

### 5. One event, one read port, and the exclusion covers likes until a match

`dating.swiped { actorId, targetId, action, mutual }` is published after commit for every like, pass and
backtrack (PDD §14; one name with the payload saying which, the `rsvp.updated` shape). P66 creates no match:
P67 subscribes, and re-verifies through **`DATING_LIKES`** (`isMutualLike`, `hasLiveLike`, `likersAmong`) because
an envelope can arrive late (TASK-061's rule). The same reader is bound to `INCOMING_LIKES`, so the engine's
`likedYou` term now has an answer.

The `'swipes'` exclusion contributor returns every **live** swipe target — a pass **or a like**. PDD §10's
list says "passed", but a like that has not matched yet has no second action available on the card; the
person returns only when a backtrack undoes a pass (q373). A liked person who likes back is P67's match, built
from two rows that are both already excluded.

### 6. The admin console explains; it edits nothing

`GET /admin/dating/feed-rules` (`permission.dating.read`, the P55/P64 non-mutating key per subject, granted to
Community Manager, Customer Support, Trust & Safety and Analytics and derived by the Read-only Auditor) resolves
every figure through `ConfigStore` — the `dating.daily_like_quota` rows with `configured`, the reset schedule,
the two grants, the engine keys — and names where each is edited (`/admin/config`, `/admin/plans`). "Interaction
rules" in §15's admin column names nothing any document defines, so there is no block for it (q376); a
per-account view or reset would be a decision no document names, and `QuotaService` has no reset (q378).

## Consequences

- `dating_swipes` is one row per pair and never deleted but by erasure; the Cassandra pair is the only history
  and the only record of a backtrack. Erasure walks both partitions and the twin rows they name, then the
  partitions, then PostgreSQL both ways; export lists the person's own swipes only — "who liked me" is a
  paywalled product surface (`dating.liked_you.full`).
- Likes are refused everywhere until an administrator writes a `dating.daily_like_quota` row; the admin view
  says so (`configured: false`). Staging is unaffected because its daters hold `dating.likes.unlimited`.
- `quota:v1:…:dating.likes:…` counters are reconciled into `quotas` under a key no console lists (q377).
- The exclusion list grows with every live swipe and goes into the query's `must_not` — bounded by human
  swiping, the same shape as `blockedIdsFor`, and noted as open (q379).
- `Backtrack` needs a matrix cell for `dating.backtrack` before anyone can use it, like every gated capability.
- `EntitlementResolver.planIdsOf` is the first plan-scoped config resolution from a request context; the DM
  ceiling (`social-context.ts`) can take the same path.
- The admin nav's Dating node still borrows `permission.config.read` under TASK-074; the permission its routes
  ask for now exists, and reaches the guard after `db:seed`.

## References

- `packages/contracts/src/dating.ts` — `swipeDecision`, `backtrackDecision`, `LIKE_QUOTA_COUNTER_KEY`, the wire shapes.
- `apps/api/src/modules/dating/swipes/**` — the store, the log, the quota, the rules, the reader, the
  contributor, the two controllers, the staging note.
- `apps/api/src/modules/entitlement/can/entitlement-resolver.service.ts` — `planIdsOf`.
- `apps/api/src/migrations/1789004000000-CreateDatingSwipes.ts`; `apps/api/src/migrations/cql/swipe-actions.ts`.
- `apps/api/test/modules/dating/swipe*.test.ts`, `like-quota.service.test.ts` — the fake-timer reset, the
  Backtrack table, the ordering, the append-only sweep.
- `apps/api/test/integration/dating-swipes.integration.test.ts` — the CHECKs, the two races, erasure.
