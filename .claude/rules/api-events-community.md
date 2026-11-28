---
paths:
  - 'apps/api/src/modules/event/**'
  - 'apps/api/src/modules/costshare/**'
  - 'apps/api/src/modules/rsvp/**'
  - 'apps/api/src/modules/group/**'
  - 'apps/api/src/modules/restaurant/**'
---

# Events, cost share, invitations, RSVPs, tickets, groups, venue bookings, templates

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **Events (`modules/event`, TASK-043).** An event is **one kind** (`events.type`, `EVENT_TYPE_RULES`:
  each kind's `event.create.<type>` key and flag) **plus `format` and `is_paid` columns**; create and
  copy use the `@Requires({ anyOf, select })` body selector, and a secondary capability a route cannot
  gate (online, hybrid, paid) is a service-side `EntitlementResolver.can()` that refuses with the
  pipeline's own reason (`EventCapabilities`). Publication is `status`; PDD §8.1's `state` is left
  to cost-share. Two narrow cross-module ports were added and are the pattern to copy:
  **`CONTACT_VAULT`** (identity) seals a non-account contact with `PiiCipher` plus the
  `users.email_index` blind index, so no other module ever holds the cipher; **`GROUP_EVENTS`**
  (group, `@Global()`) answers a group's status, visibility and active members. A cap is counted
  under `SELECT … FOR UPDATE` on the parent row, and a per-actor anti-spam counter fails closed.
- **Venue bookings and inbox routing (`modules/restaurant`, TASK-044).** Something another module
  must put **into the business inbox** goes through `BUSINESS_THREADS` (social): `openSystemThread`
  keyed on `(subjectType, subjectId)` — idempotent by `conversations_subject_key` — then
  `postSystemLine`; the business side is always `permission.inbox.manage` at the business, never
  a list the caller supplies. A module that needs **facts about an event** asks a read port on the
  event module (`EVENT_BOOKINGS`), never `events`. A **rule that sums across rows** (capacity)
  takes `pg_advisory_xact_lock(hashtextextended(<scope id>, 0))` before counting — a row lock on
  one booking cannot protect a sum. A capability the platform exercises later on the user's
  behalf (the venue request) is asked with the service-side `can()` **when the user makes the
  choice** (binding the venue), not when the platform acts. Consumers on the event bus share one
  connection: `EventBusRegistry` creates every group before any loop starts (PRD §12 q233).
- **Negotiation (`modules/costshare`, TASK-045).** A module that must **decide what goes into another
  module's columns** gets a write port from the owner that knows no rule - `EVENT_NEGOTIATION`:
  `lockForNegotiation` (row `FOR UPDATE` + children) and `applyNegotiation(patch, manager)` inside the
  decider's transaction - and the decision itself is **pure functions over contract tables**
  (`EVENT_STATE_TRIGGER_RULES`, `PARTICIPANT_TRIGGER_RULES`, `apportion`), property-tested with
  `fast-check`. A catalogue row's "plan required" is a **feature key asked through `can()`**, and a
  region list is data matched against the request's country - never a plan or a country in code. Inputs
  a rule does not take are **refused as structured field errors** (`{field, code, message, party}`),
  not ignored. A delayed job that moves state carries the value it was scheduled for and **re-checks it
  under the lock** before acting.
- **Invitation links (`modules/costshare/invitations`, TASK-046).** A mailed single-use credential is
  **minted inside the transaction that makes it meaningful** (`mintInvitationToken`: `randomBytes(32)`
  base64url, only `sha256` stored), handed to the sender **after commit**, and never put on a domain
  event, a log line or an inbox row — push/inbox deep-link to the session-authenticated route
  instead. Look it up **scoped to its parent** (a real token under another id is a forged token) and
  answer forged/foreign **404**, spent **409** (`invitation_used`), expired **410**
  (`invitation_expired`) — in that order, and **again under the parent's row lock**, where the
  spent marker is written. A URL a template emits raw (`{{{inviteUrl}}}`, because Handlebars escapes
  `=` for SMS) is built only from validated parts (`buildInviteUrl`). A secret in a query string
  goes into `SENSITIVE_KEYS`, which feeds both pino and OTel's `redactedQueryParamsServer`. A
  public token route is `@Public()` + `InvitationThrottle()` + `@RequiresIdempotencyKey()` on the
  answer, waived `signed-callback` in the `@Requires` sweep. Copy for a template whose rows may
  already exist as placeholders is filled with `fillTemplatePlaceholders` (untouched rows only).
- **Decision loops and windows (`modules/costshare/negotiation`, TASK-047).** A decision on a child
  row (a `proposal_rounds` round) locks the **parent first** (`lockForNegotiation`), then the child
  `FOR UPDATE`, and re-reads status **and window** under both - two decisions end as one 200 and
  one 409. A step that asks somebody to act gives them a **whole window** and extends the parent's
  deadline to meet it; the superseded delayed job stays harmless because every job carries the
  instant it was scheduled for. When two delayed jobs can fall due **at the same instant** (a
  child's window and the parent's extended deadline), the parent's job performs the child's due
  work first through the **same shared method** (`lapseRound`), so the outcome never depends on
  BullMQ order - prove it with a fake-clock test whose queue is `setTimeout` running the real
  processor. A counter more than one module produces (`jeiger.event.funnel`) lives with its
  recorder in `modules/analytics` (`EventFunnelRecorder`): one closed-label step per call, written
  with its `analytics_events` row after commit.
- **RSVPs and aggregates about people (`modules/rsvp`, TASK-048).** A list another module must
  _extend_ without being read (the calendar's attending list) is a **registry in the owning module**
  (`EventAttendanceRegistry`: `register({name, eventIdsFor})`), not a port the owner injects — a
  registry keeps a composition root that lacks the contributor (the indexer) resolvable, and a
  contributor that throws is left out. A plan **limit that bounds a setting** rather than a count
  (`attendees.max` → capacity) is read off the guard with `@Entitlement()` on the route that sets
  it. A figure **about people** (insights) comes from a port that answers **public answers only**
  (`PROFILE_ATTRIBUTES`), goes through `aggregateCounts` with a config cohort
  (`rsvp.insights_min_cohort`: rows under k summed into `suppressed`, the whole distribution
  `null` below k), and leaves the viewer out. A shared queue's worker **fails** a job name it does
  not know rather than completing it.
- **Recurrence, online links and external calendars (`modules/event`, TASK-049).** A **repeating
  thing is materialised rows**, not a rule every reader expands: `event_series` holds the RRULE and
  each occurrence is an ordinary `events` row (`series_id`, `occurrence_starts_at` unique per series)
  created to a horizon under the series row lock, so no other module learns what a series is. Expand
  a rule **in the event's IANA zone** with `rrule-temporal` (`recurrence-engine.ts`), and validate a
  rule's parts yourself — the library ignores unknown parts and out-of-range values. A **value only
  some viewers may see gets one decision service** (`EventOnlineAccess.accessFor`) that every surface
  — page, `.ics`, feed, Google copy — asks; lists never carry it. A **third-party credential JEIGER
  must reuse** is sealed through a closed identity port (`CREDENTIAL_VAULT`, one AAD per column),
  never a plaintext column; its editable half is a config row (`integrations.oauth`) and its secret
  an environment value, unavailable (not broken) without it. A **calendar outside JEIGER is
  reconciled, not replayed**: compute what it should hold, diff against what was written
  (`calendar_sync_items` + content hash), and let every trigger just enqueue "sync this person".
  A module's **background workers that must not run in every process importing the module** go in a
  sibling module imported by `api-worker` alone (`EventJobsModule`). A bearer token in a URL (the
  `.ics` feed) is 256 bits, stored as SHA-256, rotated by issuing a new one, and travels as a
  parameter already in `SENSITIVE_KEYS`.
- **Comments, discussions, chat and read models (`modules/event`, `modules/group`, TASK-050).** A **post
  somebody can delete** keeps a bodiless tombstone while replies hang off it (`COMMUNITY_POST_STATUSES`,
  CHECK "published ⇔ text"), counts are **recomputed in the write's transaction**, and a module's
  `UPDATE … RETURNING` is **wrapped in a CTE** or TypeORM hands back `[rows, count]`. A **report with a
  second reader** (the organizer) files with trust through `TRUST_REPORTS` first and keeps its own queue row
  with the case id; `trust.action` `remove_content` is consumed by the module that owns the row. A
  **conversation whose membership is another module's rule** is a social port (`EVENT_CHATS`) the owner calls
  after deciding, joined on demand, with nobody holding `owner`. **One definition of a relation many surfaces
  ask** gets its own service (`EventAttendees`: link, album, reviews, chat). A registry gains an **optional
  hook** rather than a second registry when an owner needs one more answer (`canContribute`, `mayReview`),
  absent meaning the old behaviour and a throw meaning no. A **read model fed by other modules**
  (`GroupSignalRegistry`) **rejects when a source throws**, so an outage keeps yesterday's row instead of
  scoring zeros; its arithmetic is a pure function in contracts, property-tested. A **rule engine that sets
  what an administrator also sets** goes through a port that never overrides a person's decision
  (`EARNED_BADGES`), and an administrator's revocation is a column the engine's upsert never writes.
- **A lifecycle across two modules that already depend one way, and a safety default nobody can answer
  yet (`modules/game`, `modules/event`, TASK-061).** When module A must act on B's decision but A already
  depends on B through a port (game → cost share via `RPS_BINDING`), A **subscribes to B's domain event**
  instead of B calling A. The subscriber re-asks every precondition through B's ports, because a message
  can arrive late. It calls an **idempotent** create and **rethrows** when the effect would otherwise be lost
  for good (`RpsChallengeListener`). A notification listener, by contrast, logs and acknowledges. Prove
  at-least-once by delivering the same envelope twice in the integration suite. **A timer on the parent
  must stop applying once a child process owns the outcome**: `invite_expired` skips an accepted challenge.
  Otherwise a live match can be expired out from under its own result. A **safety rule whose answer
  belongs to a later module** is a registry in the module that enforces it (`DateEventMatchRegistry`). With
  the rule on and nothing registered, it **refuses**. Ask it at the write that creates the row and again at
  the act that uses it, the second time **before** any row lock. **Copy a later task must change in rows
  already seeded enabled** goes through `refreshSeededTemplateCopy` (only `version = 0 AND updated_by IS
NULL`), never an unconditional UPDATE.
- **A queue for a scarce thing, and a credential that is shown rather than stored (`modules/rsvp`,
  TASK-086a).** When a feature adds a _state_ to something that already has one, ask whether the new
  state is the same kind of fact: somebody **in a queue has not answered** and somebody **checked in
  did** — so the queue is its own table and attendance is its own column, and the enum three other
  rules read (`RSVP_STATUSES`, its transition table, the capacity sum and a literal database CHECK)
  does not grow. A **temporary claim on inventory must be counted while it is live** or two people are
  offered one seat; count it in the same sum as the real thing, decide "live" by comparing the
  deadline to **the caller's own `now`**, and the delayed job becomes bookkeeping rather than the
  guarantee — which also means every capacity check on the path must be passed that same `now`, or a
  passer-by takes the seat the queue was holding (found by a test, not by review). Put the promotion
  in **one pass** called inside the lock by every write that can free a place; it **returns** what
  happened and the caller tells people after commit. The pass runs before the capacity check even on
  an ordinary Yes, so **the queue beats a walk-up** — state that, because it is the feature. An
  **ordering several surfaces read** is a pure contracts function, and its weight has **no default**:
  at zero the queue is first come, first served and the perk an entitlement sells changes nothing
  nobody asked for. Resolve that entitlement **at the join and on the person's own read**, never in a
  fan-out over the queue — nothing needing a connection may run under a lock. A **capability §29 sells
  no tier of** is a flag with an empty `gates` list, asked in the service, at the act that _begins_
  something and not at the acts that finish work already begun. A **code somebody shows at a door** is
  ADR-054's bearer credential **replaced on every ask** — that, not a signature, is what makes a
  forwarded screenshot stop working, and a check-in is a write so the scanner is online anyway. And a
  **catalogue folded into a compound CHECK or an index predicate is a catalogue nobody is watching**:
  `check-catalogues.test.ts` matches only the plain `col IN (${list(X)})` form, so write those
  statuses **literally** and pin them with a test — a literal plus a failing test forces an explicit
  migration, where an interpolation quietly gives a fresh database one rule and every older one
  another.
- **Money a module outside `commerce` takes, and a second book over one room (`modules/rsvp/tickets`,
  TASK-086b).** When a feature **PDD §4 files outside `commerce`** must charge somebody, money leaves
  through ports (`LEDGER`, `STRIPE_GATEWAY`, `FEE_ENGINE`, and a new narrow `PAYOUT_ACCOUNTS`
  answering only "may this owner be paid, and where") and the outcome comes back as a **domain
  event** the owner publishes (`ticket.payment.updated`, `AdPaymentAnnouncer`'s arrangement) — never
  an import back. The listener **re-reads the ledger row** rather than trusting the payload and
  **rethrows**, because money has arrived and somebody is owed something; and the envelope is not the
  guarantee — a delayed job carrying the instant it was scheduled for, a sweep and the buyer's own
  read all call one idempotent `settle` that asks `LEDGER.findById`. Attaching a Stripe **customer**
  means reading another module's table, so an on-session checkout creates a customerless intent and
  the buyer enters a card each time. A **thing bought is the thing that already exists**: a settled
  ticket order writes the buyer's `rsvps` row rather than inventing a per-attendee row, so capacity,
  the attendee list, the QR and the door list keep working and the status catalogue does not grow;
  the party is **recomputed from every settled order**, and a guest cap that bounds plus-ones does
  not bound a party somebody paid for. An **unpaid order holds the places it is for** and the hold
  **expires by being read** (P86a's mechanism), so a headcount already summing two tables sums three
  under the one advisory lock; the capacity check is at **checkout**, and a payment that settles past
  a lapsed hold is **honoured and logged** — money taken and a seat not given is the worse failure.
  A discount is the **one** arithmetic the platform has (`applyCoupon`), applied to the **eligible
  lines only**; a bad code rides the quote as a rejection rather than refusing a sale, while a code
  that runs out **between** the quote and the order under the lock _is_ a refusal. §29 selling the
  organizer's capability and **not** the buyer's means `@Requires()` on one half and a
  service-asked flag on the other, and a **fee exemption is asked of the person who pays the fee**. A
  figure a page sums is **counted once**: a refunded order is already out of the collected total, and
  subtracting the refund again turns one refund into two. Three things only a build and a real
  database find: a **backtick inside a template literal ends the string** (so a SQL comment uses `--`
  and no backtick); an **`UPDATE … RETURNING` through `manager.query` returns `[rows, affected]`**,
  so a count off it is always 2 unless it is wrapped in a CTE — P50's rule, written into this
  module's own ADR and then broken in it; and a **`@Public()` route under a class-level
  `@ApiBearerAuth()`** publishes a bearer requirement the contract sweep refuses, so the annotation
  moves to each authenticated method.
- **A catalogued name that is not a row, and versions nothing else keeps (`modules/event/templates`,
  TASK-087b).** A value in a kind catalogue may be a **capability name rather than a kind**:
  `EVENT_TYPES` carried `template` because `EVENT_TYPE_RULES` is where `event.create.template` is
  paired with its flag, and leaving `events.type` able to hold it meant `eventTypeTakesRsvps` said
  `true` for a blueprint — an event with a capacity, a waitlist and a door, and no start. The fix is
  a second, narrower list (`CREATABLE_EVENT_TYPES`) feeding the re-created CHECK, the new table's
  CHECK and the RSVP list; **narrowing a catalogue-built CHECK needs its own migration** for the
  reason widening one does (P75), and only the plain `col IN (${list(X)})` form is watched. When a
  feature is "save this and reuse it", **do not invent what it may hold**: `POST /events/:id/copy`
  had already decided what carries from one event to the next, so the body is that field set, minus
  the kind (a column, because the route resolves a key before parsing) and the group (a live event's
  `group_id` exists; a blueprint's may not). Nulls are **dropped** on the way into `create`, whose
  input spells absence `?:` and branches on `!== undefined`. A **version counter is enough only
  where something else keeps the bodies** — `notification_templates` has `admin_audit`, and an
  _organizer's_ edit writes no audit row, so this needs `ai_prompts`' immutable row per version; the
  number is a **sequence on the parent** bumped under the lock, never a count of children, through a
  CTE (P50). A route gating the capability to **use** blueprints is not the capability to create
  what one produces: ask the produced kind's key **service-side, before any lock**, with the
  pipeline's own reason — a template is a set of saved answers, never a set of saved permissions,
  so the create it calls re-verifies the venue, the themes and the group against today. Editing and
  deleting what you already made carry no `@Requires()` (the event module's own posture), and the
  provenance row is written **after** the commit and allowed to fail, because a missing count is
  cheaper than an event that did not happen. And the console for a feature whose every switch lives
  elsewhere **resolves and explains** rather than offering a second editor. Two things only a run
  found: **a row-value `IN (:...pairs)` cannot be bound** — TypeORM expands an array of arrays
  into an anonymous composite and node-postgres refuses it, so "these (id, version) pairs" joins
  against `unnest($1::uuid[], $2::int[])`, and the **full** `test:integration` is what said so
  about a one-query optimisation added after the targeted run was green; and a **test whose own
  `{ timeout: N }` waits exceed its `testTimeout` can only pass by being fast**, so one more module
  in a barrel every test imports is enough to break it — when a failure looks like somebody else's,
  stash and re-run against the committed build, and remember that one passing run is luck rather
  than evidence.
- **Something the platform itself runs, through a staff console (`modules/event/official`, TASK-088c).**
  When a kind of row belongs to **the platform rather than a person** (an official community event),
  three consumer-shaped assumptions break at once, and each needs its own fix. **Editing belongs to a
  permission, not to whoever created the row**: `EventAccess.canEdit` answers the kind with
  `permission.community.manage` alone. Every surface asking "editor?" then follows for free: RSVP
  consoles, the door, and P88a's broadcasts. That is why "platform broadcasts" needed no new
  registry entry. **A staff act asks the switch, never the staff member's plan.** `@Requires`
  resolves the caller's plan, and `events.per_month` spends their allowance, so the row is created
  and published only by an `@AdminOnly()` + `@RequiresPermission` console that marks the actor
  (`EventActor.staff`), every other door refuses the kind, and the capabilities are asked at
  `can()`'s **flag step alone** (`FlagsService.allowsFeature`) for the **row's** country, refusing in
  `RequiresGuard`'s shape. **Money that would route through a person is refused, not invented**:
  a paid or venue-booked official event would pay or charge `organizer_user_id`, i.e. one
  employee. Refuse the fields in the console's DTOs (`OmitType`, so the pipe 400s) **and** in the
  service for every route, because the kind decides and not the door. And **live-walk the console**:
  Nest answers a `@Post` transition 201, so a route documenting 200 needs `@HttpCode(OK)`.
- **A role that must reach the subjects beneath its own (`modules/config/rbac`, `modules/group/networks`,
  TASK-100a).** When a grant at a parent (a network) must answer questions asked at its children (the
  network's groups), **do not copy the grant onto each child** — every join, leave, suspension and admin
  change becomes a row to keep in step, and a missed one is a stranger who still runs a group — and do not
  teach the pure `grantAllows` a hierarchy. Put **one hook in `RbacService.can`**: after the exact answer
  says no, the pure `grantsReachingChildren` (contracts) picks the caller's grants whose role scope is in
  `PARENT_ROLE_SCOPES` and that carry the permission. With none, **no query runs**, so nobody without such
  a grant pays. Otherwise ask `RbacScopeParentRegistry.parentsOf(scopeId)`, which the owning module
  contributes in its `onModuleInit` ("the approved networks this group is active in"). A throwing lookup
  answers **no**, and the platform-wide question never goes through a parent. Every surface that already
  asks "may this person run this group" then follows **with no edit**. Prove that with the **real**
  `RbacService` (the RBAC suite's fake repository), the real registry and the real surfaces
  (`GroupViewerService`, the media owner, `EventAccess`), **mutation-checked** by disabling the hook.
  Make reach a property of the parent's **state** (approved, active), not of the grant, so a suspension
  takes it away and a reinstatement gives it back with no grant touched. A join that hands one party power
  over another's subject needs **both owners' consent**: the parent invites, and the child's owner accepts
  through the one permission only they hold (`permission.group.transfer`), which the reached role never
  carries. A one-per-child rule is a **partial unique index**, with the service's check only improving
  the message and the index's `23505` mapped to the same 409. Found only by the integration run: a new
  entity must also join **`infra/database/entity-registry.ts`** (`ENTITIES`) — `TypeOrmModule.forFeature`
  alone gives a real DataSource "No metadata for NetworkRow" — and a test helper named `join` shadows
  `node:path`'s `join` in a suite that imports it.
- **A row that belongs to several parents at once (`modules/event/network`, `group/networks`, TASK-100b).**
  When something must live in **several** of the subjects every surface already asks about (a network
  event in several groups), keep the one column those surfaces read (`group_id`) and set it to a **home**
  parent listed first beside the full list (`network_group_ids`): a surface nobody updated then applies at
  least one parent's rule and fails toward privacy. Compose the per-parent rule as a **pure contracts
  function** (`networkEventAudience`, property-tested) and put every question about the row — create,
  publish, edit, view, host, announce, list, index — in **one service** that `EventAccess` delegates to,
  so the page, RSVPs, comments, media and calendars follow unedited; mutation-check the one delegation.
  Re-check "every parent still accepts this" at the act that publishes, not only at create. A guard like
  `isNetworkEvent` tests column **types**, not `!== null`: hand-built fixtures and old projections carry
  `undefined`. **A CHECK whose comparison can be NULL passes** — `group_id = ids[1]` with a null home or an
  empty list — so `COALESCE(…, false)` it, give each CHECK one fact, and build each refused state in the
  integration suite (that is how both were found). An audience "each person once" across several parents
  is one `WITH` shared by count, page, `among` and export, paged `SELECT DISTINCT … ORDER BY id` on the
  keyset, proved at every page size from one with somebody whose rows straddle a page boundary. And for
  the second time: a test helper named **`join` shadows `node:path`'s `join`** in an integration suite —
  name it `joinNetwork`. A column added to `events` must also join the **twelve suites that hand-list the
  event migrations** (grep `CreateEventTables1789002500000`), and a migration that also touched another
  module's table (`organizer_broadcasts`) had to be split so they could apply it.
- **Replacing a vocabulary stored as JSON, and rules that must name what they refuse (`modules/rsvp/forms`,
  TASK-100d).** When a new catalogue **replaces** an old one inside JSON columns, do not migrate the rows: the
  release before parses them with its closed enum, so a rewritten row breaks a rollback. **Upgrade on read**
  (a `z.preprocess` for old bodies plus the entity's column transformer for old rows) and **write in the oldest
  vocabulary that can say it** (`writeQuestion`), so while the new capability's flag is off every row on disk is
  one the previous release reads — turning the flag on is the forward-only step, and the ADR says so. Prove both
  directions against the real table (raw `INSERT` of the old JSON, then `jsonb_array_elements` on what the
  store wrote) and mutation-check the writer there, because a unit test calling the function never sees the
  transformer. **Rules a client must show beside a control are pure contracts functions whose every refusal
  names its field** (`checkRegistrationAnswers`), and the property test is exactly that sentence: random forms
  validate, random answer sets are accepted or name a field that exists. A service-side policy only **gathers
  inputs** (config, flag, another module's port) so the write, the answer and the read cannot disagree. A
  category **another module already gates by region** (the dating fields) is asked of that module through a
  narrow port (`SENSITIVE_FIELD_REGIONS.offeredIn`), fails closed to "all refused", and is not looked up at
  all when nothing declares one. A keyword rule is a **declaration** the organizer must make, not a
  classifier. **Retention anchored on a date another module owns** (an event's end) finds candidates by the
  owner's-side bound it does own (the RSVP deadline, which an end can never precede), keyset-pages them, and
  asks the port per candidate — a not-yet-due candidate is skipped, never re-read forever. **The one export
  allowed to carry a kind of data** is a separate route with its own config policy (roles, sensitive columns),
  audited with counts only, and every other export is left untouched.
- **A recurring charge another module owns (`modules/rsvp/dues`, TASK-103a).** Money that **renews while
  nobody is there** needs the payer's saved card, which only commerce knows — so the owner asks for a **narrow
  seller port** (`DUES_BILLING`: saved-card off-session, default-card on-session, refund Stripe-first) built
  on the shared `PlatformChargeService` told a **payee and a fee**, never a read of `billing_profiles`.
  Model **one charge per billed period** with `UNIQUE (parent_id, period_start)` and open it with
  `INSERT … ON CONFLICT DO NOTHING`, so a job and the sweep reaching one member at once charge it once; set
  the new period's retry instant to **now** at insert, so a crash between commit and the attempt is picked
  up by the retry half of the sweep instead of lost. An attempt is **in flight** while the charge cites its
  ledger row: claim under the row lock only when nothing is, record a failure **only for the attempt still
  cited** (the webhook's echo of a decline you already recorded is then a no-op), and **refund** a success
  that lands on a period already paid or voided rather than keeping it. Retries are **offsets from the
  instant the period fell due** (a slow job must not push every later retry back), and a spent schedule
  leaves the period **open** — "unpaid" is a state, not a deletion. A periodic date is calendar months
  **anchored on a day** (`duesPeriodEnd`), or a 31st drifts to the 28th for ever. A capability answer the
  payer must be present for (`fee.exempt`) is asked when they are and **stored for the off-session renewal**.
  A refund that races a payout **clears the payout's due instant under the lock first**, asks Stripe, and
  restores it on refusal. And a catalogued cron nobody registered is a sweep that never runs: P86b's
  `ticket.sweep_cron` was found unscheduled — register every `*_sweep_cron` in the module's scheduler.
- **A figure many pages show, and money pooled toward one payout (`modules/rsvp/fundraising`, TASK-103b).**
  When several readers (a public totals bar, the organizer's page, the payout) must agree on one number,
  **define it once as a pure contracts function** (`fundraisingTotals`) and make the store's SQL aggregate
  its twin, then **prove the twin in the integration suite with random rows written to the real tables**
  (`fc.asyncProperty`, a fixed seed, ~25 runs, reset per run) compared against the function over the rows
  read back — mutation-check it by changing a `FILTER`, a `DISTINCT` fallback and a subquery's status, each
  of which must turn it red. Count every payment once with **two defences**: an idempotent `settle` that
  moves the row only where the contracts table allows (a redelivered webhook is then a no-op) and
  `UNIQUE (transaction_id)`. A payout that **pools** many payments reads its amount **inside the claim, under
  the lock the payment and the refund also take**, so a late payment is either in the transfer or refunded as
  money for nothing; a refund that races it sets a per-row **hold column** under that lock (the pooled twin of
  dues' cleared due instant), and the claim waits while any row holds one, with a sweep lifting holds a crash
  left. A closed pool with nothing owed **leaves the payout sweep** (`payout_due_at = NULL`) and a late
  payment puts it back, or the sweep re-reads it for ever. Privacy a person asked for (**anonymous**) is
  dropped in the **view mapper** for every audience but themselves and the id-only admin list, and the name
  lookup is never handed their id — the test asserts the lookup's arguments, not just the output.
- **Saving the terms is not sending them (`costshare`, TASK-143, PRD §12 q1237).** `apportion()` takes
  `requireParties`: `false` where the terms are saved and the Draft table is drawn (Organizer covers all and
  Equal then pass with the organizer alone at 100%), the default `true` at Send. Never relax Send: a cost
  share is never sent to fewer than two people. A planning figure the organizer types
  (`event_cost_shares.planned_headcount`) is never billed — Send splits over the invited list. **A new
  column on a table an integration suite borrows needs its migration in every suite that hand-lists
  migrations** (six suites list `CreateCostShareTables1789002700000`; `grep -rl` the class name), or the
  entity selects a column the test database does not have. A suite whose last test runs an older
  migration's `down`/`up` recreates the table without the new column: put new cases before it.
- **A conflict the database refuses without an extension, and a precondition another module owns
  (`modules/restaurant` courts, holds and court payments, TASK-241a–g).** When two bookings may not share a
  physical thing (a cell of a gym laid out as a full court, two halves or four pickleball courts), store **one
  row per held cell** and let `EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)` refuse the overlap with
  `23P01` — `cell_key` is the point `int8range` of a space-unique identity number times the cell stride, so
  the built-in range GiST class does it and **no `btree_gist`** (a superuser install on every environment;
  migrations here never create extensions). An exclusion constraint cannot see the clock, so a hold's rows are
  **deleted under the venue lock before any insert** while the booking reads as expired by its deadline. The
  free-unit arithmetic the calendar offers is the constraint's predicate in contracts (`freeVenueUnits`), swept
  against it. A **precondition on publishing that another module owns** (a court still unpaid) is a
  dependency-free registry in the event module (`EventPublishGuardRegistry`) the owner registers into; a guard
  that throws does not refuse. A new fact that would otherwise be a column on `businesses`, `events` or
  `reviews` (ten, twelve and two suites hand-list their migrations) goes in **its own table** keyed by the row
  (`business_venue_modes`, `venue_booking_payments`, `review_verified_bookings`).
- **A line for a scarce thing that already has a hold (`modules/restaurant` lane waitlist, TASK-243n).** When
  the thing a line waits for already has a **temporary claim** every reader counts (a `held` booking with
  expiring cell holds), an offer **is** that claim made for the head of the line — not a second reservation
  kind — so the calendar, the hold and the exclusion constraint keep the lane from a walk-up with no edit,
  "never offer a lane still held" is just reading the live cell holds at the pass's `now`, and claiming or
  lapsing is the hold's own lifecycle. Nothing that frees a lane calls the line: the pass is triggered by the
  owner's **domain event** (`venue.booking.updated`: ended statuses now, a hold at its deadline via a delayed
  job keyed on booking and deadline), an offer-expiry job, a leave and the sweep — and it reads the venue as it
  is under the venue lock, so a stale trigger is harmless. Facts from other modules (the event, lane rules) are
  read **before** the lock; inside it the pass settles offers first (from the booking's state through one pure
  `venueWaitlistOfferOutcome`), then closes entries whose event moved, then offers down the pure order
  (`venueWaitlistOffers`, which feeds each offer's cells to the next entry). The head is told once, keyed on the
  entry.
