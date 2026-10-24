- [x] TASK-024 · 2026-09-10 · SOC-1, INB-1 (touching PROF-5, AUTH-6, MED-1, PLAN-2, FLAG-1, CFG-2, NOT-1) · PDD §4 `social`, §5.1, §14 · feature map §19, §24, §32 · 88 files, listed below · `pnpm lint typecheck test` clean (831 contracts + 3 466 API unit tests), 522 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch, both migration chains applied to the local stack, and the whole surface — friends, blocks, conversations, the rate limiter and the WebSocket handshake — walked by hand against a running `api-core`, which is what found two of the three defects below

  **Files**

  - `packages/contracts/src/`: `social.ts` and `messaging.ts` (new); `config-keys.ts`
    (three `messaging.*` keys extended to twelve, eight `social.*` added),
    `domain-events.ts` (three names), `media.ts` (`conversation` owner type), `index.ts`
  - `packages/contracts/test/`: `social.test.ts` (new); `config-keys.test.ts`, `media.test.ts`
  - `apps/api/src/migrations/`: `1789001700000-CreateSocialTables.ts` (new);
    `cql/messages.ts`, `cql/conversation-timeline.ts` (new); `cql/index.ts`
  - `apps/api/src/modules/social/`: 38 files — `entities/` (6), `friends/` (4),
    `follows/` (5), `blocks/` (6), `messaging/` (11 incl. `retention/`), `inbox/` (2),
    `gateways/` (5), `dto/` (2), plus `social.module.ts`, `social.events.ts`,
    `social.constants.ts`, `social-context.ts`, `social-data-rights.contributor.ts`,
    `README.md`
  - `apps/api/src/modules/profile/`: `privacy/messaging-policy.port.ts` + `.service.ts`,
    `discovery/people-discovery.port.ts` + `.service.ts` (new); `profile.module.ts`
  - `apps/api/src/`: `ws/socket-io.adapter.ts` (new); `bootstrap.ts`, `app.module.ts`,
    `api-worker.module.ts`, `infra/database/entity-registry.ts`,
    `infra/queue/queue.constants.ts`
  - `apps/api/test/`: `modules/social/` (9 files incl. `support/social-fakes.ts`),
    `modules/profile/messaging-policy.test.ts`, `integration/social.integration.test.ts`,
    `integration/messaging.integration.test.ts` (new); `infra/cql-migrations.test.ts`
  - `apps/api/`: `package.json`, `vitest.config.ts`; `pnpm-lock.yaml`
  - `docs/`: `adr/ADR-031-social-graph-and-messaging.md` (new), `adr/README.md`,
    `JEIGER_PRD.md` (§12 questions 84–88, and the §12.1 header, which had not named
    ADR-030 since P23 added questions 79–83 to that table)
  - `Pending_Tasks.md`, `Completed_Tasks.md`

  **Verification**

  - `pnpm lint` — 10/10 tasks, 0 warnings 0 errors.
  - `pnpm typecheck` — 12/12 tasks clean.
  - `pnpm test` — 12/12 tasks: contracts **831/831**, config 59/59, ui 180/180,
    api **3 466 passed / 1 skipped** across 198 files (the skip is P17's real-ffmpeg
    case, unchanged). 210 of those tests are new.
  - `pnpm --filter api test:integration` — **522/522** across 25 files under
    Testcontainers, including the two new suites (46 tests).
  - `pnpm db:migrate` against the local stack — `CreateSocialTables1789001700000`
    applied; `pnpm db:migrate:cql` — `jeiger_social` applied `0001-messages` and
    `0002-conversation-timeline`, its first two tables since the keyspace was created
    in P05.
  - **By hand against a running `api-core` on the local stack.** Register two
    accounts → `GET /friends` refused 403 with `details.reason = flag` while
    `friends_enabled` was off → flag enabled → request/accept round trip →
    `/friends/activity` answers `{items:[],sources:[]}` → open a direct conversation
    with a first message → opening again returns _the same_ thread → reply with a
    `clientToken` → the same token returns the same message id → the thread reads
    back newest-first → mark read, `unreadCount` 0 → both accounts given profiles,
    profile reads 200/200 → **block** → profile reads 404/404, friendship gone,
    follow gone, the existing conversation 403, a friend request and a follow across
    it 404 → unblock → profile reads 200 again and the friendship **stays** gone.
  - **The rate limiter, with the counter read at each step** against the real Redis
    and a real `messaging.message_rate` row of 3/60s: `1 → 2 → 3 → 429 → 429` with
    `details.retryAfterSeconds`, and the counter **staying at 3** through both
    refusals — which is the `DECR`-on-refusal working, and a property a fake asserts
    by construction.
  - **The WebSocket handshake** with a real `socket.io-client` against the running
    gateway: no token and a forged token each `refused by the server`; a valid token
    `connected, joined, and received "over the wire" over the socket` — a message
    `POST`ed over HTTP by the other participant, delivered live.
  - `pnpm audit` — 8 advisories (5 high, all `multer` transitive through
    `@nestjs/platform-express`; plus `uuid` via expo and `adm-zip` via
    `cassandra-driver`). All pre-existing and unchanged; **none of the five packages
    this task installed contributes one.**

  **Three defects, and two of them only a running server could find**

  - **The `friends_enabled` refusal was a 503, and a 503 says nothing.**
    `AllExceptionsFilter` replaces the message of _every_ 5xx with
    `An unexpected error occurred.` — deliberately, so an internal failure cannot
    leak a cause — so the refusal reached the client as a status and nothing else.
    It is now a **403 carrying `details.reason = 'flag'`**, the shape `@Requires()`
    produces when PDD §6 step 1 refuses and one a client already knows to render as
    a hidden control. A 5xx also says "our fault, retry"; a disabled feature is
    neither.
  - **Every brand-new account was unmessageable.** `MessagingPolicyService` read a
    missing `profiles` row as "expressed no preference, deny". But
    `ProfileStore.ensure` writes that row _lazily_, and
    `DEFAULT_PROFILE_PRIVACY.dmControl = 'anyone'` exists precisely because "a
    platform that shipped `none` would deliver a product where no first message is
    possible until every user changes a setting". The fail-closed posture belongs to
    an **error**, not to an **absence**: a store that threw cannot say what the
    setting is; an absent row can. Found by sending a first message by hand.
  - **`FollowStore.follow` reported every insert as new.** It read TypeORM's
    `identifiers`, which is populated from the entity's own primary-key values and
    is therefore non-empty whether or not `ON CONFLICT DO NOTHING` wrote anything.
    It now uses `RETURNING`, which is PostgreSQL's behaviour rather than a driver's:
    a swallowed insert returns no rows. Found by the integration suite.

  **Decisions worth re-reading (ADR-031)**

  - **A friendship is one row per _pair_, normalised** (`CHECK (low < high)`), so two
    people cannot each hold a pending request to the other and "are we friends" is
    one lookup. A follow is one row per _direction_, because following is something
    one party does and the other is not asked about.
  - **Blocking severs and never explains.** The friendship and both follows go in
    the same transaction, and the friendship is _deleted_ rather than moved to
    `removed` — `removed` is a state a later request may reopen after the cool-off,
    and a blocked pair must not keep a path back to a friendship neither of them
    asked for again. `SOCIAL_GRAPH` has no method that could tell the two directions
    of a block apart, and `social.blocked` carries a sorted pair and no reason.
  - **`dm.unlimited` lifts a cap; it does not gate a route.** Feature map §29 sells
    _unlimited_ DMs, so `@Requires('dm.unlimited')` would refuse every free account's
    first message. The full six-step pipeline is consulted with `consume: false` and
    its answer decides whether `messaging.free_dm_daily_limit` applies — so a refusal
    is a 429 with a retry, not a 403 with an upgrade path.
  - **The two safety rate buckets fail closed and the commercial ceiling fails
    open.** A control that opens when its store is unreachable is one an attacker can
    arrange to be absent; a _billing_ ceiling that closed would turn a Redis blip into
    an outage that looks like a payment failure. Both directions are asserted,
    because getting either backwards is invisible until it matters.
  - **Two Cassandra tables PDD §5.1 does not name, each earning its keep.**
    `messages_by_user` is what makes `AUTH-6` erasure possible at all — the thread's
    partition key is the _conversation_ — and `conversation_timeline_position` is
    what stops an inbox showing one conversation once per message ever sent to it,
    because `last_message_at` is a clustering column and cannot be updated in place.
    The integration suite asserts the second by bumping five times and expecting one
    row.
  - **The socket delivers and never writes.** `/ws/chat`'s whole client vocabulary is
    join, leave and typing; a message is a `POST`, so it meets the same validation,
    entitlement, rate-limit and idempotency path as every other mutation. Joining is
    re-authorized every time, because a room name is a conversation id.
  - **`@socket.io/redis-streams-adapter`, on a duplicated connection.** Without a
    cross-process adapter a room lives in one Node process — two participants on
    different pods hold a conversation neither sees, and it works perfectly on a
    single-replica machine. Streams rather than pub/sub because pub/sub needs a
    dedicated subscriber connection; duplicated because its `XREAD` blocks and would
    otherwise sit in front of the event bus's own `XREADGROUP`.
  - **Retention is per conversation and does nothing until configured.**
    `messaging.retention_days` has no catalogued default, so the nightly sweep logs
    once and returns; when set, it deletes whole month-partitions of a dormant
    thread, because Cassandra deletes cheaply only by partition. PRD §12 questions 85
    and 86.
  - **A business thread's `replied` is the platform's to set** and is refused as a
    manual assignment, so an "unanswered leads" number means something. The anti-spam
    heuristic **files rather than refuses** and ships **off**: §24 states no
    thresholds, and one that shipped on would decide on day one that some real
    enquiries are spam, with the business never seeing them.

  **Known and accepted**

  - **No consumer DM or friend request produces a notification.** Feature map §32's
    six trigger families are the closed set `NOTIFICATION_CATEGORIES` derives from
    and none covers either, so this task fires `business.message` (catalogued by P09,
    copy still pending, which produces an answerable `notification_log` refusal) and
    nothing else. Inventing a key or a seventh family would ship a product decision
    as code. PRD §12 question 84.
  - **The coverage floor is failing, and it was failing before this task.** Measured
    deliberately rather than asserted: with **every** file this task added excluded,
    the project sits at 83.32 stmts / **71.99 branches** / **79.13 funcs** / 84.8
    lines — already under the 80 floor on two of the four. With `modules/social`
    measured (its exclusion removed, as that list's own comment instructs) it is
    82.44 / 71.37 / 77.91 / 83.88. The drag is `modules/business` at 20.85%, and
    `search`, `feed` and `event` are still on the exclusion list from P21–P23. The new
    module's own services and controllers are 86–96%; its four **stores** are 2–7%
    because every branch in them is a database semantic — a `GREATEST` deciding a
    race, a `NULLS NOT DISTINCT` index, a Cassandra partition walk — and a fake ORM
    would raise the number without raising assurance, which is the position P10
    recorded for `session.service.ts` and which the 46 integration tests answer.
    Restoring the gate is P35's task and is larger than one prompt.
  - **`ConfigContext.planId` is not resolved** when reading the plan-scoped
    `messaging.free_dm_daily_limit`, so that ceiling resolves at region and global
    scope today. `social-context.ts` records why: the plan is already inside
    `EntitlementResolver`, and a lookup here would be a second, divergent copy of the
    pipeline's own plan resolution.
  - **`collection` and `business` follow targets are unclaimed**, so following either
    is refused with a log line naming the module that has to register — the
    `MediaOwnerRegistry` posture. `FriendActivityRegistry` has no contributors, so
    `/friends/activity` answers `[]` and reports `sources: []`, which is how a client
    tells "nothing to show" from "nothing can contribute". P42 and P43.
  - **`pnpm format:check` still fails on the same pre-existing files P14 and P17–P23
    recorded.** Checked explicitly rather than asserted: `prettier --list-different`
    over the 35 changed files named 28, of which 15 were _already_ unformatted at
    `HEAD` (verified per file against `git show HEAD:<path>`). The other 13 were this
    task's and were formatted; lint, typecheck and the full unit and integration
    suites were re-run afterwards and are unchanged.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
