# CLAUDE.md — JEIGER

JEIGER merges local business discovery (Yelp), groups/events (Meetup) and dating (Bumble) into one platform,
plus four proprietary features: Pinterest-style product masonry home feed, product-driven Meetup/Date Events,
cost-share proposal/counter-proposal workflow, and a server-authoritative 3D Rock-Paper-Scissors game whose
loser pays the date. Surfaces: Consumer (web + iOS/Android), Business/Organizer Dashboard, Super Admin.

**Source of truth — read before any feature work:** `docs/JEIGER_PRD.md` (what: ~120 requirements with IDs
`AUTH-*`…`MON-*`, P0/P1/P2), `docs/JEIGER_PDD.md` (how: modules, schema, `can()` pipeline, state machines,
RPS design, config keys), `docs/jeiger-feature-map.md` (41 sections, Consumer/Dashboard/Admin/Source columns).
If scope changes: update the feature map first, then PRD and PDD, then code. Never invent requirements —
if a behaviour is not in these docs, ask or record it under PRD §12 Open Questions.

## Workflow (solo developer = Claude)

- Claude is the only developer and its own reviewer. Every task ends with a self-review pass: re-read the diff,
  run `pnpm lint typecheck test`, confirm behaviour against the cited PRD ID, and hunt for hallucinations —
  verify every import, decorator, config key and CLI flag against installed `node_modules` or official docs.
- Never mark a task done without executed proof (test output, build log, applied migration).
- Work one task at a time from `Pending_Tasks.md`. On completion move it to `Completed_Tasks.md` with date,
  PRD IDs, files touched and verification evidence. Both live in repo root and are updated after every task.
- Run `/clear` when a context cycle is reached (task finished, or context ≥ ~70% full) before starting the next
  task. After clearing, re-read this file, both task files, and the PRD/PDD sections for the next task.
- Conventional Commits with PRD ID: `feat(costshare): counter-proposal rounds [CS-6]`. Small diffs.
- When a new reusable pattern emerges (guard, decorator, hook, query helper, workflow), add it to this file.

## Monorepo (Turborepo + pnpm) — mirrors PDD §16 deployables

```
apps/api         NestJS 12 modular monolith → images api-core, api-worker (erasure + export jobs),
                 notification-worker, indexer
apps/game        Colyseus RPS server (`RpsRoom`)             apps/mobile     React Native (Expo) iOS + Android
apps/web         Next.js 16 consumer (web-consumer)          apps/business   Next.js 16 dashboard (web-business)
apps/admin       Next.js 16 Super Admin (web-admin)          packages/contracts  zod schemas, feature keys, DTO types
packages/ui      shared React (Tailwind + shadcn/ui)         packages/config     eslint/ts/tailwind presets
infra/           Dockerfiles, Helm charts, k8s               docs/               PRD, PDD, feature map, ADRs
```

`pnpm dev|build|lint|typecheck|test|test:integration|test:e2e|db:migrate|db:seed`. `test` is unit-only and
needs nothing running; `test:integration` starts Postgres/Redis/Cassandra/OpenSearch with Testcontainers and
needs Docker. Never run e2e/migrations against non-local DBs — `db:migrate` enforces this itself and refuses
a non-local `DATABASE_URL` unless `ALLOW_REMOTE_MIGRATIONS=true`.

## Dependencies

- Always install the **latest stable** from the registry (`pnpm add pkg@latest`); pin exact versions (no `^`/`~`).
  Run `pnpm outdated` at session start and upgrade compatible packages; for NestJS majors run
  `nest upgrade --dry-run` first. Node current LTS, TypeScript strict, ESM (`"type": "module"`).
- Before using any package API, read its installed README/types — never rely on memorised signatures.

## Backend — NestJS 12 (`apps/api`)

- One module per PDD §4 row, `src/modules/<name>/`: identity, profile, taxonomy, geo, business, feed, search,
  group, event, costshare, game, rsvp, dating, content, social, services, restaurant, commerce, entitlement,
  monetization, ads, trust, notification, ai, cms, flags, config, analytics. Modules communicate through
  service interfaces or domain events on Redis Streams (`business.updated`, `event.published`, `rps.result`…);
  never import another module's repository or read its tables.
- Config: `@nestjs/config` v4 with validated schema; runtime values only via `ConfigService`. v4 gives
  config files precedence over `process.env` — never set defaults that mask env overrides. Product rules
  (`rps.best_of`, `rps.cycle_minutes`, `event.counter_proposal_max_rounds`, `costshare.pct_steps`,
  `masonry_featured_ratio`, `gift.expiry_days`… PDD §21) live in the `config` table, never in code.
- Validation: `class-validator` DTOs + global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true,
transform: true })`. Schemas shared with web/mobile live in `packages/contracts` (zod, `.strict()`) and may
  be applied at Nest boundaries via Standard Schema.
- Auth: global `JwtAuthGuard`; opt out only with `@Public()`. OIDC, short-lived access tokens, rotating refresh
  tokens with reuse detection, device binding; Argon2id passwords; Ed25519 signing keys.
- Authorization: `@Roles()` + `RolesGuard` for RBAC (16 internal roles, business/organizer roles), and
  `@Requires('event.create.date')` on every mutating endpoint, which runs the PDD §6 `can()` pipeline
  (flag → geo → mode → entitlement → role → quota). Never branch on plan names or regions in code.
- Global: `helmet`, explicit CORS allow-list, `@nestjs/throttler` (stricter on `/auth/*`, OTP, invitations,
  `/games`), URI versioning `/api/v1`, `ClassSerializerInterceptor`, pino JSON logs with PII redaction,
  `@nestjs/swagger` (dev/staging only), Terminus health, OpenTelemetry via `@nestjs/observe`.
- Routes use `path-to-regexp` v8 syntax (`/users/*path`, `/:id?`) — no bare `*`.
- Data (PDD §5.1): PostgreSQL + PostGIS = transactional truth; Cassandra = high-write time series
  (`swipe_actions`, `feed_impressions`, `messages`, `rps_game_log`, `user_audit_trail`); Redis = sessions,
  OTP, quotas, rate limits, `masonry_seed`, entitlement cache, BullMQ; OpenSearch = all search indexes.
  Parameterized queries only; versioned reversible migrations; never `synchronize: true`.
- **Data layer (`apps/api/src/infra`, TASK-005).** Every store client is constructed there and nowhere else:
  `DataSource` (TypeORM), `CassandraService.for(keyspace)` (prepared statements only — the driver client is
  not reachable from domain code), the three Redis roles via `@InjectRedis('cache'|'queue'|'streams')`,
  `OpenSearchService.nameOf(index)`, `StorageService` signed URLs, `QueueService.add()` +
  `JeigerWorkerHost`, and `EventBusPublisher.publish()` + `@OnDomainEvent()`. All are `@Global()`, so a
  module injects what it needs without importing anything. Three rules hold across them: **boot never
  depends on a store being reachable** (connect, log, carry on; `/health/ready` gates traffic — a pod that
  crash-loops on a database blip turns a short outage into a rolling restart), **each service depends on a
  narrow port** in `*.types.ts` rather than a driver's whole surface so unit tests supply a small fake, and
  **`Idempotency-Key` is handled globally** — add `@RequiresIdempotencyKey()` to make it mandatory on a
  payment or invitation endpoint.
- **Product rules and admin audit (`modules/config`, TASK-007).** Every configurable rule is read with
  `ConfigStore.get('<key>', ctx)` — `@Global()`, typed per key, resolving **brand > plan > region > global**
  and then the catalogued default. The catalogue (`packages/contracts/src/config-keys.ts`) is the only place
  a key, its schema, its default and the source of that default are written; adding a rule means adding it
  there, then seeding it via `insertConfigDefaults`. Never read the `config` table from another module, and
  never keep a product rule in a constant. Every admin mutation calls
  `AuditService.record({...}, manager)` **inside its own transaction** — `admin_audit` is append-only,
  enforced by database triggers on UPDATE, DELETE and TRUNCATE — and every admin route carries `@AdminOnly()`
  (P13 replaces the placeholder guard behind it with `@Roles()` + `RolesGuard`).
- **Feature flags (`modules/flags`, TASK-008).** Step 1 of the `can()` pipeline. A gated capability is
  checked with `FlagsService.isOn('<flag_key>', ctx)` or, from `can()`, `allowsFeature('<feature.key>', ctx)`
  — `@Global()`, so inject it and import nothing. The catalogue
  (`packages/contracts/src/flag-keys.ts`) is the only place a flag key exists; a new flag means a catalogue
  entry, then a `feature_flags` row seeded **off** by `insertFlagDefaults`. Never read `feature_flags` or
  `targeting_json` from another module — the exported surface answers yes or no, and a module that could see
  the rule would end up branching on a country or a plan inside it. States: `disabled` never;
  `enabled`/`beta`/`rollout` only when targeting matches, which is AND across dimensions, OR within one, and
  **a dimension the context cannot answer does not match**. Every failure resolves a flag off. `/admin/flags`
  is `@AdminOnly()` and audited; `/flags/evaluate` is public and returns resolved booleans only.

- **Notifications (`modules/notification`, TASK-009).** Everything JEIGER tells anyone goes through
  `NotificationsService.trigger({templateKey, recipients, variables, idempotencyKey})` — `@Global()`,
  one method, so inject it and import nothing. It **enqueues and returns**; a caller never waits on a
  provider. The catalogue (`packages/contracts/src/notification-templates.ts`) is the only place a
  template key exists, and a new trigger means a catalogue entry, then a row seeded **off and empty**
  by `insertTemplateDefaults`, then copy written through `/admin/notifications/templates` (versioned,
  audited). Never read `notification_templates`, `notification_preferences`, `suppression_list` or
  `inbox_items` from another module. Two rules decide whether anything is sent: **suppression always
  wins**, and **a preference wins unless the catalogue marks the template `transactional`** (only the
  Account family is). Every refusal — suppressed, throttled, capped, opted out, no template, no
  address, out of audience — is a `notification_log` row, so "why did this user not get it?" is
  answerable. Rendering is Handlebars then MJML and happens at _dispatch_, so a channel job carries
  finished text. Provider order is `notification.email_provider_order` filtered to the adapters whose
  credentials exist; SMS is Twilio in production and a console sink everywhere else. `api-core`
  triggers, `notification-worker` delivers: `NotificationModule.forRoot({processors})` is the split,
  and its `BullModule.registerQueue` is what makes a `@Processor()` an actual BullMQ worker — without
  it every job waits forever and nothing says so.

- **Identity (`modules/identity`, TASK-010).** Who a request is comes from the global `JwtAuthGuard`, which
  puts a `Principal` (`id`, `userType`, `status`, `emailVerified`, `sessionId`, `roles`) on `request.user`;
  read it with `@CurrentUser()`. No module injects anything from this folder — the one exported service,
  `IdentityService.authenticate()`, exists for the guard. Never read `users`, `user_credentials`,
  `user_sessions`, `refresh_tokens`, `user_devices` or `user_tokens` from another module.
  **Email and phone are a column pair**: an AES-256-GCM `*_encrypted bytea` (AAD = the column name) plus a
  keyed `*_index` blind index that is the only way to look an account up — so `findByEmail` goes through
  `UserStore` and nothing else decrypts. All four keys are HKDF subkeys of one mounted file
  (`PII_ENCRYPTION_KEY_PATH`); a clean checkout runs `pnpm --filter api keys:dev` once, and key material is a
  **boot-time** dependency (unlike a store, a missing signing key is a deployment that can never work).
  **A session is a refresh-token family**: rotation on every use, and a token presented twice revokes the
  whole family — because there is no way to tell the legitimate client from whoever else holds a copy. That
  revocation must commit _outside_ the transaction that rejects the request. Revocation is also a Redis
  marker the guard checks per request, so revoke-all is immediate; it **fails open** on an unreachable
  Redis, bounded by the access-token TTL. Access tokens are Ed25519 JWTs whose `kid` is derived from the
  key, so rotation is a volume remount; they carry identity and nothing that goes stale. Argon2id
  parameters are constants (a security control, like the throttle buckets); `security.password_min_length`
  and the `auth.registration_*` rules are config rows, and no code branches on a country name.
- **Phone, OTP, social and CAPTCHA (`modules/identity`, TASK-011).** An account holds an **address, a
  number, or both — never neither**, enforced by `users_identifier_check` and by `UserStore.NewUser`'s
  union type, so `AUTH-1`'s "email _or_ phone" is a database rule rather than a service's memory.
  A one-time code lives in Redis as a **keyed hash** with the number as a ciphertext beside it, under
  keys named only by challenge id or blind index — a Redis snapshot yields nothing. There are **five
  OTP limits and they are not the same limit**: wrong guesses, copies of a challenge and the gap
  between them are per challenge and all reset when a caller starts over, which is why
  `auth.otp_max_per_phone_per_hour` and `auth.otp_max_per_ip_per_hour` exist on top and why those two
  **fail closed**. The SMS goes through `NotificationsService.trigger({channels:['sms']})`; the voice
  fallback is `VoiceOtpService`, the one synchronous thing the notification module exports, and it is
  deliberately not a fifth channel. A social identity is the provider's **`sub`**, never the address,
  and an **unverified provider address may not adopt an existing account** — that refusal is an
  account-takeover boundary, not a nicety. OAuth _secrets_ are environment values and only the
  editable half (`enabled`, client id, endpoints, scopes) is the `oauth.providers` row; a provider
  whose secret is not deployed resolves **disabled** rather than broken. The CAPTCHA is
  `@RequiresCaptcha('<action>')` plus `security.captcha_required_on`, and it **fails closed** — the
  escape hatch is one config write to `security.captcha_provider = 'none'`.
- **Second factors, deletion and data rights (`modules/identity`, `infra/data-rights`, TASK-012).**
  A login that needs a second factor answers a **challenge and no tokens** — `POST /auth/login`
  returns `AuthSessionResponse` _or_ `MfaChallengeResponse`, never both, so 2FA is not a screen a
  client can skip. The TOTP secret is the one credential that is **encrypted rather than hashed**
  (`PiiCipher`, AAD `user_totp.secret`) because the server recomputes codes from it; a code works
  once (`last_used_counter`), and a passkey whose _non-zero_ signature counter fails to advance is
  refused as a clone. `auth.business_2fa` governs business accounts, consumers are always optional,
  and the platform **refuses to remove an account's last credential** — that is where `AUTH-4`'s
  biometric-fallback semantics live (`user_passkeys.device_type`/`backed_up`).
  **Erasure and export go through `DataRightsRegistry`** (`infra/data-rights`, `@Global()`), not
  through a service that knows every table: a module holding personal data calls
  `register({name, erase, exportFor})` in its own `onModuleInit`, and the two methods are one
  interface so a module cannot implement one and forget the other. Erasure deletes PostgreSQL
  **last** and writes the append-only `admin_audit` receipt **before** it, so a failure leaves an
  account that is still findable. **The registry is built from whatever the process instantiated:
  a module absent from `api-worker.module.ts` is a module whose rows survive an erasure, silently.**
  `AUTH-8`'s activity trail is `user_audit_trail` in Cassandra, written best-effort so a history
  failure never fails the thing it records; `privacy.location_history_lawful_basis` is region-scoped,
  **fails closed**, and its decision is written on every row — never an IP address, in any form.
- **Roles, admin enforcement and impersonation (`modules/config/rbac`, `modules/identity/admin`,
  TASK-013).** Who may do what is one question with one answer: `RbacService` — `@Global()`, so inject
  it and import nothing. The catalogue (`packages/contracts/src/rbac.ts`) is the only place a role,
  a permission or a cell of the matrix exists; `roles`/`permissions`/`role_permissions` are **upserted**
  from it on every deploy (unlike `config` and `feature_flags`, whose rows are administrator decisions)
  so an auditor with `psql` reads the same matrix the code enforces, and `/admin/roles` offers no write.
  Never read `roles`, `role_permissions`, `user_roles` or `eligibility_rules` from another module.
  **Every admin route carries `@AdminOnly()` _and_ names its permission** —
  `@RequiresPermission('permission.config.edit')`, or `{ scopeParam: 'businessId' }` for a business,
  group or network — because `@AdminOnly()` alone is sixteen roles wide, and because the Read-only
  Auditor is **derived** as every internal permission whose `mutating` flag is false, so a mutating
  permission added later is already outside its grant. `test/admin-routes.e2e.test.ts` sweeps the
  shipped router and fails a route that forgot either. A permission is always asked _at a scope_:
  `scope_id NULL` means every scope, which is how the Super Admin works with no special case.
  `Principal.roles` is read per request and **fails closed**, never stamped into a token. Impersonation
  is a real `user_sessions` row with **no refresh token**, needs a reason (400 without one), refuses an
  internal-role holder, and cannot reach a gated route — its `imp`/`act` claims are the banner, and
  `DELETE /me/impersonation` is deliberately outside `@AdminOnly()`.
- **Modes and the `can()` mode step (`modules/profile`, `modules/entitlement`, TASK-011).** Date Mode
  is `profiles.dating_enabled` and therefore lives in `profile`, not `identity`: a table two modules
  write is what the module rule forbids. Its precondition arrives as `Principal.phoneVerified`, so
  `profile` never reads `users`; its _effects_ are the `dating.mode_off_effects` row rather than
  branches across three modules; and it announces `user.mode_changed` rather than calling the modules
  that react. PDD §6 step 3 is a **registry** — `ModeEligibilityRegistry` in `modules/entitlement` —
  because "Date Mode on? category venue-capable?" spans two modules; a contributor calls
  `register({mode, gates, eligible})` in its own `onModuleInit`, a key nothing claims is eligible,
  every claiming hook must pass, and a hook that cannot answer **denies**. **Step 2 is the same shape**
  (`GeoEligibilityRegistry`, TASK-013) and carries **age** as well as country, because `DENY_REASONS` is
  closed by PDD §6 — an age denial is a `geo` denial. `eligibility_rules` ships empty, `deny` wins over
  `allow`, and a `deny` rule whose dimension the context cannot answer still denies.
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
- **Consoles over a scoped role family (`apps/business` groups, TASK-051).** A dashboard scoped to one subject reads a
  **`GET /me/<subjects>`** route that resolves permissions **at each subject** (`/me/businesses`, `/me/groups`),
  draws its navigation from nodes naming **permissions, never roles** (`lib/group-nav.ts`, tested against the
  catalogue), and re-reads that list in every Server Action (`authoriseGroup`) before writing. A UI read that
  the API cannot answer is **added as a narrow read on the owning module** (`members/me`, the group events list in
  `modules/event`), never inferred client-side. Responses are **parsed with the contracts wire schema** — a schema
  nothing parses with drifts silently (`GroupSchema` described the row until P51). A privacy decision the API made
  (`hiddenForViewer`, `memberCount: null`) is **rendered as a notice**, never as an empty section. A spec that
  spans two apps runs each person in their own browser context against `WEB_E2E_BASE_URL` and skips with the
  commands when the second app is not serving. An entitlement cell is its kind's shape — a `limit` is
  `{ "limit": n }`, and a bare number is ignored with a log line.
- **Server-backed forms over per-entity rules (`apps/web` events, TASK-052).** When a form's options are answered
  **per entity** (the schemes a `can()`-filtered catalogue allows for _this_ event) or its rows are **children of the
  entity** (participants under a cost share), create the draft first and make each section **its own Server Action
  that saves itself**, locking by the entity's state. Render the option list the API sent, never a contracts default;
  read limits from a narrow read on the owner (`GET /events/form-rules`) or the view (`pctSteps`). A structured 400
  keeps its row: map `{field, party}` to `shares.<party>` and render the message **inside that row** with
  `aria-describedby`; share the wording and money arithmetic with the server through contracts
  (`notInStepsMessage`, `allocateMinor`). **An action whose success changes what the current page renders navigates
  with `redirect()` itself** — a client effect waiting for the answer is unmounted by the re-render the answer causes.
  Key a form on what makes it a different form (its parties), not on a value its own save changes. Playwright targets
  `.filter({ visible: true })`: Next keeps the previous route mounted and hidden after a redirect.
- **Two consoles over one record, and a read model's arithmetic (`apps/business` bookings, TASK-054).**
  When **two permissions answer two different questions about one row**, build **two entry points named after
  the permission each one's API routes ask for** - never one screen that hides half its controls
  (`permission.reservation.manage` decides a venue booking, `permission.inbox.manage` sees its thread), share
  one card component between them, and for a viewer holding only the weaker one **replace the buttons with a
  sentence naming the permission** rather than drawing a control that 403s. Assert the split as a property of
  the shipped RBAC catalogue in a unit test, so nothing ever names a role. A **figure a screen computes about
  rows it already read** (occupancy) is a **pure function in contracts** restating the owner's SQL predicate and
  swept against a naive reference - added only when the list's filter already guarantees the rows are present
  (an overlap-shaped `from`/`to`), never a per-row route; it is a **view**, and the refusal stays the API's
  under its lock. Dates that belong to a **place** are local dates in that place's IANA zone, resolved with the
  hours engine's own `localDateOf`/`instantOfZoned` - no second date implementation, `now` a parameter, DST
  weeks tested. A **rule another surface owns** is **explained, not edited**: resolve every figure through
  `ConfigStore` and `RbacService` so the panel cannot drift, and record the "should this be editable here?"
  question rather than inventing the editor. A **literal route beside a parameterised one** (`/routing` next to
  `/:bookingId`) is declared first **and a test asserts the order**.
- **A console over rows five modules own (`apps/admin` community, TASK-055).** When one console reads several
  modules' tables, **split the read permission from the decision** and give the reads a **non-mutating**
  catalogue entry (`permission.community.read` beside `permission.community.manage`) — that is what makes the
  Read-only Auditor, derived as every non-mutating internal permission, able to see a console at all, and it
  is one key for the whole subject rather than one per module. A nav node's permission must be **what its
  routes actually ask**: a group- or business-scoped key on an internal section is invisible to every operator
  and nothing catches it, because a nav permission only decides what to offer. Build the console **read-only
  wherever no document names a decision** — an event, a negotiation round, a venue booking and an RSVP each
  have an owner with a lock and an audit trail, and a console that acted for them would be a transition with
  no honest actor — and say so on the screen. Several §40 screens that differ only by a filter are **one
  route, one query builder and one preset table** read by both the page and its test; a list carries **both**
  state columns when a row has two (`status` vs PDD §8.1's `state`) and **never** a value with its own
  decision service (the online bundle). A screen §40 gives no node goes on a **page that already exists** —
  the nav catalogue is compared to the document by a test, and an invented child breaks the only thing keeping
  it honest. A child whose _feature_ is a later task **names that task** instead of rendering an empty table.
  Cross-module lists keep the module rule: the **owner filters and pages its own table** through a narrow port
  (`EVENT_NEGOTIATION.listNegotiations`) and the caller decorates the page from its own, one batch each. Two
  facts bite on the first real run: a repeated query parameter arrives as a **string** when there is one of it,
  so an array DTO field needs the `@Transform` that wraps a scalar; and a new permission reaches the guard
  only after **`db:seed`**, which upserts the RBAC catalogue.

- **Pages opened by a mailed single-use link (`apps/web` invitations, TASK-053).** The link is the identity: the page
  reads the token route **without the session** (a signed-in visitor following a forwarded link is not the
  recipient), and a session that _is_ the recipient is redirected to the in-app page first, leaving the link unspent.
  Reading never spends; the answer does. The token goes back **in the form body** (CSRF + same-origin, no session
  required), and success `redirect()`s to a page that **reads nothing and carries no token**, with its query values
  checked against closed lists. The page is `noindex` + `referrer: no-referrer`, and each refusal (not found, spent,
  expired) is a sentence rather than `notFound()`. One form component serves link and app (`mode` picks the action and
  the hidden binding) and draws its actions and fields from the server's form description. A countdown first paints
  from a server-supplied `now` (identical hydration) and is not a live region. The e2e stands in for the mailbox by
  planting a token of the minted shape on the row (`plantInvitationLink`).
- **A rule two surfaces apply, and a runtime that cannot run it (`packages/contracts`, `apps/mobile`, TASK-056).**
  A **pure rule the web and the phone both apply** moves into `@jeiger/contracts` and the app keeps a thin
  re-export plus what is genuinely its own (typed routes, `FormData` readers) — the bar is whether a second copy
  could _decide differently_: an eight-line money formatter may have a sibling (`packages/ui-native/src/lib/money.ts`),
  a reader of a counter-proposal may not. **Verify a JavaScript builtin against the engine, not the spec**: Hermes
  has no dependable `Intl.DateTimeFormat.prototype.formatToParts`, so a zone offset is read one numeric field per
  `format()` call and a test computes it **both ways** where both exist, rather than trusting that the rewrite
  agrees. A **native picker chooses numbers, not instants** — seed it with a local-constructed `Date` and read it
  back with the local getters, so the device's zone cancels and no `timeZoneName` puts the wall clock in a native
  implementation's hands. An **idempotency key belongs to the decision**, minted when the person commits and reused
  on retry; minted inside the sender it is the same as having none. On a phone every response is **parsed, never
  cast** (a bad shape in a recycled list cell is a red screen, not a visibly broken page), and a **404 is a missing
  section while a 403 keeps `can()`'s reason**. A **capability the OS delivers** (a universal link) is proved by a
  unit test of the parse and the absent `Authorization` header, because the e2e that would cover it cannot run.
- **Gating a phase, and piloting a capability (`apps/api/test/quality`, `infra/release`, TASK-057).**
  A list a design document states and nothing checks is a list that rots: PDD §18's scenarios and
  PRD §7's flows are now a **test that reads the documents** — each row's phrase must appear verbatim
  in the section it cites, subtracting every claimed phrase from a bullet must leave nothing but
  punctuation, a covering suite must contain the title it claims, and **a waiver names a task that is
  still open in `Pending_Tasks.md`**, so completing that task fails the gate until the suite it
  promised exists. Run `test:integration` at a phase gate **even when no prompt needed it**: thirteen
  correct "nothing I changed needs it" decisions added up to three weeks of silent breakage. A suite
  that builds its schema from a **hand-listed subset of migrations** will drift the first time another
  module adds a column to a table it borrows. A test about a **constraint** constructs the state the
  constraint refuses rather than relying on which seeded rows happen to be in it. A **concurrency test
  asserts the invariant, not the scheduler** — `Promise.all` makes requests concurrent, not
  simultaneous, so "exactly one 201" is a claim about the machine while "every success is the same
  charge" is a claim about the code. **Restricting a capability to a pilot market is one
  `geo_feature_rules` row**, and three of its properties are invisible from a console: a kind with no
  flag was never off (so this is a restriction, not an enable), one `allowed: true` row makes the key
  an **allow-list** that removes it everywhere else, and a caller whose country the edge did not
  supply is **refused**. Verify a market rule by asking `can()` for a real person **inside, outside
  and with no country** — a 200 from the admin write proves none of it — and give the reversal the
  same three probes.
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
- **A real-time client over a view, and a package two runtimes import (`apps/web` play, TASK-062).**
  A **browser-consumed package exports no node builtin from its barrel**: `@jeiger/contracts` pulled
  `node:crypto` into every route's shared chunk through `rpsCommitHash`, and Next's polyfill for it
  `eval`s — the node-only helpers are a subpath (`@jeiger/contracts/crypto`) and the browser twin
  (`lib/game/commitment.ts`) is tested **both ways** against it. A **client that shows a server's truth
  decides nothing**: the room's absolute state is parsed (`RpsRoomStateSnapshotSchema`, `''` → `null`)
  and projected for one seat by a pure function (`toViewState`, using `cycleResultFor` on the room's
  `winner`), and `test/unit/rps-purity.test.ts` greps the client for `beats|resolveCycle|matchWinner…`.
  A move is **API first, room second**: `compose` posts to a named BFF route and returns the message only
  on success (a refusal is the panel's alert and the seal is forgotten), `onMessage` nudges the room with
  `{ cycleNo }`; and a commit that completes a cycle is followed by reveals, a resolution and the next
  window inside two seconds, so nothing assumes the cycle it committed to is the cycle on screen.
  **"Reveal on request"** is the phase flipping to `reveal`, answered once per cycle when this tab holds
  the seal, with the button as the hand-driven path. The seal waits in memory mirrored to
  `sessionStorage` (`nonce-store.ts`, PRD §12 q352), never `localStorage`. A **3D scene in a React tree
  without R3F** (its stable release refuses this React, PRD §12 q351) keeps R3F's shape — a pure
  `poseFor(state)` table-tested without WebGL, a hook that only applies a pose — and composes the **same
  DOM controls as the 2D arena** (`RpsPickPanel`), so keyboard, screen reader and Playwright do not
  depend on `rps.render_mode`; the e2e picks a tile by focus + Space, because the painted face sits over
  the radio. The 2D fallback is the config row, reduced motion, a `null` WebGL 2 context or a remembered
  preference — never `deviceMemory` (q353); preferences and mute are `useSyncExternalStore` stores over
  `localStorage` so both sides hydrate alike. The SDK's room JWT goes on `client.http.authToken`, never
  through its `signIn…` helpers (they write `localStorage`), every request carries `?game=`, and the hook
  reads its callbacks through a ref so a caller's inline function cannot re-join the room. `connect-src`
  admits the socket host's **HTTP twin** (the SDK match-makes over HTTP first; schemes do not cross).
  A **client rule is a read on the owner** (`GET /games/:gameId` `rules`), and the e2e that needs a
  second deployable skips with its commands and CI starts it beside `api-core`.
- **A second client over the same contract, and a library one runtime can take (`apps/mobile` play, TASK-063).**
  When a second surface must **project the same truth**, the projection moves to `@jeiger/contracts` before
  the second copy is written (`toViewState`, `poseFor`, `chooseRenderMode` in `rps-projection.ts`): the test is
  whether a second copy could _decide differently_ — which phase to show, whose seal to draw — and a client
  keeps only what is genuinely its own (a skin catalogue, bound in through a resolver the contracts ask for).
  A **library the web cannot take may be exactly right for the phone**: check the peer set against the
  _app's_ pins, not the workspace's (R3F 9.7 peers `react <19.3` + `scheduler ^0.27`; the SDK 57 pins are
  both), and bound the cost of two implementations by having both apply one pure pose. A **control the
  screen reader and Detox drive must be one tree in both render modes** (`RpsPickPanel`, natively too), with
  the GL view hidden from the accessibility tree. A **secret the design layer refused to hold** (the sealed
  pick) goes through the app's one keychain importer, keyed by what makes it distinct (game, cycle) and
  removed by the act that spends it. A **primitive that exists on two runtimes** (SHA-256) is proved both
  ways against the contracts' node implementation, with the OS call injectable and its case normalised. A
  **cue the web synthesises** is a rendered asset on the phone, generated by a committed script and checked
  byte for byte by a test, so the asset cannot drift from its table. Two facts only the gates find: Metro
  applies neither `browser` nor `exports` conditions a phone wants, so a Node fallback import (`ws`) is
  resolved to an empty module in `metro.config.cjs`; and a `.d.ts` augmentation that does not take under
  TS 7 + pnpm does take as a module imported for its side effect — record the probe where the workaround
  lives. **Run `expo export` for both platforms before calling a native dependency bundlable**, and say
  plainly which gate a device would have added.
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
- **A read model over another module's facts, an index that is maintained but never searched, and a
  tier that is data (`modules/dating`, TASK-065).** When a document's rows belong to another module, the
  **owner of the decision** ("what is a candidate") registers the source and the **owner of the rows**
  answers a narrow facts port (`DATING_PROFILES`) that applies the visibility rule in SQL and **throws** on
  a failed read — a document built from a hollow read matches nothing, or everything, and a thrown load is
  redelivered. Two meanings that shared one config row are separated: `search.index_rules.people` says
  whether the indexer _maintains_ the candidate index, and `PUBLIC_SEARCH_TYPES` keeps `/search` off it
  **in code**, because a privacy boundary must not be one administrator click away. A shared strict
  mapping is not a reason to add fields: every catalogue answer rides `attributes.<bucket>.<field key>`,
  and the engine's own leaves are named once in contracts (`PEOPLE_FIELDS`) so the builder and the query
  cannot spell them differently; a value that drifts (an age) is stored as what does not (a birthdate as
  days) and translated at query time by a pure function swept against the reference. **A filter tier is a
  catalogue flag** (`profile_fields.premium`), not a list in code, so the nine fields a document prices are
  a seed and a migration on untouched rows; a filter with its own region gets **its own feature key**
  (`filters.ethnicity`) so `eligibility_rules` confines it and the matrix prices it, and it ships closed.
  A premium filter is **refused on the write route** (`@Requires`) and **dropped on the read route** — a
  page is not the place for a 403. Ranking is a pure contracts function of a **recomputable seed**
  (`utcDay:viewerId`): nothing to mint, a lost cache costs one identical recomputation, a cursor carries
  its seed. Exclusions are applied **to the query and again to the cached page**, so a block never needs a
  `SCAN`; a failing exclusion source fails the page, a failing visibility contributor hides. When one
  process (the indexer) lacks a module another half needs (`SocialModule`), split the module along the
  deployables (`DatingIndexModule` / `DatingModule`) rather than inject `@Optional()` what the engine
  requires. And when a `DROP SCHEMA` suite needs PostGIS, it recreates the extension itself.
- **Swipes, a quota that already exists, and a rule two surfaces apply (`modules/dating`, TASK-066).** A
  **relation the feed excludes on and a pair check decides** is one PostgreSQL row per pair with the rule in
  its CHECKs (`dating_swipes`: two actions, an undone row is a pass); the **time series beneath it** is
  Cassandra, written **after commit** through an `afterCommit` queue, best-effort, append-only by the absence
  of a code path (a grep test allows DELETE in the data-rights contributor alone), keyed a second time by the
  other person so `AUTH-6` can find the rows — and the log, not the state, is where an undo is a row. **Do not
  write a second counter**: a daily like quota is `QuotaService.consume` under one exported counter name
  (`LIKE_QUOTA_COUNTER_KEY`), period `daily`, the boundary in `quota.reset_timezone`; a **plan-scoped config
  row** is resolved as the highest value across `EntitlementResolver.planIdsOf(context)`, and a key with no
  default **refuses** (503 `unconfigured`) rather than invents, with the staging seed reporting it `deferred`
  rather than writing a number. Consume **before** the transaction, release whenever the write did not
  happen, and mirror the guard's refusal shape (403 `{reason:'quota', resetsAt}`). A **decision a client also
  draws** (`swipeDecision`, `backtrackDecision`) is a pure contracts table; the service takes the **actor
  advisory lock** for every write and the **pair lock** before reading the reverse row, so a race cannot lose
  a mutual like or undo a row that stopped being the latest. A mutation another module reacts to is **one
  event with the payload saying which** (`dating.swiped`) plus a **read port** the subscriber re-verifies
  through (`DATING_LIKES`); an admin console over rules it does not own **explains and names the editor**.
- **A conversation kind another module governs, a rule shipped as "nobody", and a refusal after a
  settlement (`modules/dating` matches, `modules/social`, TASK-067).** A conversation whose _rules_ belong
  to another module gets **a port to open it and a registry to gate it**: `MATCH_CHATS` (the `EVENT_CHATS`
  split — the owner decides that there is a match and who is in it, social stores the thread) plus
  `ConversationRulesRegistry`, asked on **every send and every typing event** for `GATED_CONVERSATION_KINDS`,
  which **refuses a gated kind nobody registered** and a contributor that throws — a locked kind with no
  lock is the bypass the "catalogued, not creatable" note exists to prevent, and a chat that showed
  "typing…" would leak the lock. A **rule written against catalogue keys nobody has chosen ships as no
  rule** (`match.first_move_rules: { rules: [] }` — either may move first; the gender option lists ship
  empty), evaluated **both ways** so a rule that names both sides names nobody, and the answer is **stored
  on the row at creation** so a later profile edit does not move a match's goalposts. A rule input a module
  must read **whatever its visibility** (gender, orientation, an Opening-Move count) leaves the owner
  through a **named method that answers no more than the decision needs** (`matchFactsOf`). Creation across
  a crash is made idempotent by **one conditional attach whose success runs the effects**
  (`attachConversation … WHERE conversation_id IS NULL RETURNING`): the redelivered event finishes it and
  never doubles a notification. A decision made **after settling a lapsed deadline under the lock returns
  the refusal and raises it outside the transaction** — a throw would roll the settlement back with it
  (P58 again). A migration that touches **another module's table** (template copy) is **its own file**
  beside the table's, so a module-only integration suite applies the table alone. A **timer another module
  pauses** (`user.mode_changed`) resumes by exactly the pause and **only when both parties are back**.
- **A credit two sources grant, one counter, and a gate a pack must pass (`modules/commerce/wallet`,
  `modules/dating/consumables`, TASK-068).** When a plan **grants an allowance of something a person can also
  buy**, both land in **one counter** — the wallet: the `quota` cell's weekly answer becomes an **expiring grant
  lot** at the first touch of the period (`walletGrantKey` unique), spent before a pack, and `QuotaService`
  never counts the key (a second counter is a second reset semantics). A route spending such a credit carries
  **no `@Requires()`** (which would refuse a Free buyer at `plan`) and is waived **`wallet`**: `WALLET.spend`
  asks `can()` itself, refusing at flag/geo/mode/role and treating plan/quota as "no grant". Keep **lots, a
  snapshot and an append-only ledger** under one per-account advisory lock and state the invariant as a pure
  function (`walletViolations`) run over the real rows; **settle expiry lazily on every touch** so the sweep is
  bookkeeping. Two PostgreSQL facts bit: `INSERT … ON CONFLICT DO UPDATE` **checks the CHECKs on the row it
  proposes**, so a debit upsert on `balance >= 0` always fails — update then insert under the lock; and a
  refusal after a settlement is raised outside the transaction (P58). A purchase is **recorded pending before
  the provider**, credited on the webhook **once** (unique on the transaction), and a webhook that beats the
  checkout claims the row by metadata the server set. A premium **view** of people is **a different response
  shape, not a blur** — the blurred shape carries no identifying fact and `.strict()` refuses one. A **boost
  multiplies `(1 + score)`** so it lifts a pool that scores zero. A **daily set** is stored per day keyed by a
  pure `dayOf(local, refreshTime)`, drawn by the first read; the job only warms it.
- **A link that shows another module's live truth, and a draft seeded from a relation (`modules/dating`
  share-date, `modules/event` drafts, TASK-069).** A shareable page that must stay "updatable" **stores the key,
  not the content**: `date_shares` holds a token hash and an owner, and every read asks the owner's narrow port
  (`EVENT_DATE_FACTS`), so a venue change is what the next viewer sees and the expiry (`shareDateExpiresAt`) is
  recomputed from the live slot — there is no copy to go stale and no sync job to lag. The token is ADR-054's
  recipe (256 bits, SHA-256 stored, `t` in `SENSITIVE_KEYS`), **shown once**: a change notice to the same people
  carries no link, and "one live link per owner and subject" is a partial unique index with minting revoking the
  last under an advisory lock. A **safety feature §29 sells no tier of** has no feature key: gate it with a flag
  whose targeting is the geo rule plus a domain rule, waive the route `universal`, and never gate the revoke. When
  a module needs **one more answer from a registry it already asks** (who is the other seat of this match), add an
  **optional hook** that fails closed (none, a throw or a disagreement = no), store the answer on the draft, and
  **re-ask the rule at the act that uses it** (conversion, then send). A column that becomes nullable gets a
  CHECK naming the legal sources, and a unique index over it becomes `NULLS NOT DISTINCT`; every integration
  suite that hand-lists migrations and maps the entity needs the new one (nine did). The `apps/web` jest-dom
  matchers are extended onto web's own `expect` (`test/setup.ts`, types in `test/jest-dom-vitest.d.ts`) while
  `@jeiger/ui`'s jsdom hold splits vitest into two peer instances. **A new `@OnDomainEvent` class is one more
  consumer parked on the shared `streams` connection**; shutdown therefore halts every loop and disconnects that
  connection before awaiting them, or `app.close()` grows by a `BLOCK` window per consumer.
- **A decision a person or a vendor makes about a person, and a rule that is a region's precondition
  (`modules/trust/verification`, `modules/profile`, TASK-070).** A **badge another module decides** goes through a port
  on the owner of `user_badges` (`VERIFICATION_BADGES`) whose rule is stated: an engine that re-runs never overrides a
  person (`EARNED_BADGES`), a **new decision about a new attempt** is the newer decision (verification). **Nothing is
  decided by a machine until an administrator says so** — a threshold that is a false-accept rate ships `null` and
  every item reaches the queue with the score beside it; a vendor with no document behind it is a **port with a
  `none` adapter**, and an outage is "a person decides", never a refusal. **One open attempt per subject** is a
  partial unique index, and a **provider session id is unique**, which is what makes a redelivered webhook stale
  under the row lock; call the provider **before** inserting the attempt so a refused provider costs no retry.
  Verify a signed webhook against the **raw body** (`rawBody: true`) in constant time, accept the vendor's
  documented prefix, parse its payload **non-strict** (a vendor adds fields) and store only what a rule needs — a
  birth date is read to answer "under age on the day" and dropped. **A region's precondition of a mode** is a flag
  whose `countries` targeting is the region, asked in **both** places: the toggle (a `blockedReason`) and a
  **mode hook** over the same gated keys, so somebody already inside when the region opted in is gated too — the
  mode step now receives the request's country for it, and a request with no country resolves the flag off
  (recorded, q411). **Where somebody appears is not where their rules come from**: a virtual location (Travel Mode)
  moves the candidate origin and the document, never the country. A **detector over a device's reports keeps the
  minimum** (one point, a TTL from config, only where the lawful basis allows), records its finding under a
  per-day UNIQUE before filing, and answers the caller the same receipt whatever it found. Biometric evidence is
  **ordinary media with a private owner type** the public-types schema refuses, shown to a reviewer through a narrow
  signed-URL port. A lockfile change can move which of two vitest peer instances jest-dom links to — the
  `expect.extend` + restated-types fix is per package (`apps/web` P69, `@jeiger/ui` P70).
- **A safety model before persist, a structured message, and a mode read per viewer (`modules/social`,
  `modules/dating/visibility`, TASK-071).** A **machine judgement about a person's words** is one service behind a
  port (`MESSAGE_REVIEW`) that every surface carrying those words asks — the chat send path and the Note hook — so
  two surfaces cannot judge by two rules. It runs **after the shape and the dedupe and before any allowance or
  write**, so a refusal costs nothing and leaves no row. Its thresholds are false-positive rates and **ship
  `null`**, and with none set the model is **never asked** (a fresh deployment sends no private text to a vendor);
  a model that cannot answer (no prompt, refusal, timeout, prose) is a **config decision** (`onUnavailable`), and
  a synchronous caller bounds the wait itself (`ai.timeout_ms` is a generation bound). Log the outcome and score,
  **never the text**. A **message with structure** is a kind plus a `payload` the server builds from **ids and keys
  only** (a GIF re-resolved by provider id at the configured rating, a voice note that must be an `audio` item on
  that conversation, a catalogue question frozen in the sender's locale) — one JSON column parsed on every read,
  unreadable reads as `null`, cleared by the tombstone. A **line the platform writes on somebody's behalf** is not a
  move: no gate, no allowance, and the domain event names the message kind so a timer's listener can skip it. A
  **Cassandra column added to a live table** is `ALTER TABLE … ADD IF NOT EXISTS` in its own migration (5.0's no-op
  form keeps the "every statement idempotent" rule). A **visibility rule that depends on the viewer** (Incognito:
  seen by the people you liked) cannot be an index field — decide it **at read time on every page, cached or
  fresh**, beside the index hide for the rule that does not depend on the viewer (Snooze), and fail the page when
  it cannot be read. **Two reasons to pause one window** are one resume condition over both people's state (in
  Date Mode _and_ unsnoozed), so whichever reason lifts last resumes; which reason holds it is derived, not stored.
  A **plan-granted mode that must end with the plan** re-asks `can()` on `subscription.changed` **and again after
  the entitlement cache TTL**, because the listener that invalidates that cache runs in no guaranteed order. A
  consumer a publisher's payload never fed is a bug the unit test's hand-built envelope hides — assert the
  **published** payload (`message.sent` never carried `senderId`; P67's backstop was dead).
- **A consumer surface over a dozen gated routes (`apps/web` dating, TASK-072).** Reads live in one
  `lib/server/<area>.ts` whose `read()` **parses with the contracts wire schema** and answers `T`, `null`
  (404/400: a missing section) or a `Refused` that **keeps the pipeline's step** (403/409/503) — so a page draws
  "turn Date Mode on" for `mode` and `UpgradeNotice` (worded by the step, never by a plan; a denial's
  `upgradePath` is a plan id, not a page) for the rest. Actions return the step as `code` and scalar facts in
  `ActionFailure.details` (a quota's `resetsAt`). **An outcome that must survive the re-render that removes its
  card** ("It's a match") is published to a provider in the section's **layout**, which revalidation does not
  remount. **A signed-in control gated by a flag** reads `myFlagsOf()` (`lib/server/flags.ts`: session + edge
  headers, per request) — `cachedPublicFlags()` is the anonymous answer and resolves a country-targeted or beta
  flag off. **A conversation whose rules another module owns** shows that module's decision as a lock sentence
  instead of a composer that would 403; extras go through the **one** send action as ids and keys, and a
  review warning's "send anyway" resends **the same attempt** (words and `clientToken`). An assertion after a
  send checks the message **after a reload** — an optimistic bubble is on screen whether or not it was stored
  (P72 found a missing CQL migration that way). `pnpm --filter api db:migrate:cql` is a separate step from
  `db:migrate`.
- **A blocking read owns its connection (`infra/event-bus`, TASK-072 follow-up, PRD §12 q432).** Redis serves one
  connection's commands strictly in order, so anything parked on `BLOCK` delays every command queued behind it.
  `EventBusRegistry` gives **each consumer a `duplicate()` of the `streams` connection** (the publisher already had
  one): 23 consumers sharing one socket had made a domain event wait 3.5–6 min for its listener; now it is
  milliseconds (`match.created` 98 ms after the like). Shutdown halts every loop, **disconnects each consumer
  connection**, then awaits the loops. Anything new that blocks on Redis (`BLPOP`, `XREAD … BLOCK`, a BullMQ-style
  worker) gets its own duplicate with the same `error` listener — never a shared role connection.
- **A phone surface over gated routes, and a native dependency proven on a device (`apps/mobile` dating,
  TASK-073).** A rule the web and the phone both _say_ about a record moves to contracts first
  (`dating-presentation.ts`), and the phone's reads mirror the web's `Read<T>`: parsed, `null` for a missing
  section, `Refused` keeping `can()`'s step. **A gesture decides what a finger meant, never what the act
  does**: a pure, swept `swipeIntent` plus buttons sending the same action, the card kept until the API takes
  it. **A push nudges and the API answers**: a foreground push whose `deepLink` is the area's path re-reads the
  mounted screens (`refresh.ts`); nothing is patched from a push. A capability the phone exercises silently
  (the GPS fix) **must never raise a system sheet** — check services first and pass the "no dialog" option.
  **`expo export` proves a bundle, not a runtime**: Expo Router evaluates every route at startup, so one
  module that throws on import (Hermes has no `FinalizationRegistry`; R3F's native entry) is a crash of every
  screen — load a heavy native graph inside the error boundary that already falls back, polyfill what Hermes
  lacks before the importer, and **run it on an emulator** (`plugins/with-detox.js`, the README's recipe)
  before calling a native dependency done. A Detox run on Android needs its permission sheets answered with
  `pm grant`, LogBox off (`EXPO_PUBLIC_E2E=1`), and `replaceText` over a fresh keyboard.
- **Consoles over rules other surfaces own (`apps/admin` Dating, Verification, TASK-074).** A console for a
  feature whose every figure is a config row, a flag or a plan cell is **explained, then edited through the
  editor that already owns it**: the page reads the owner's explained view (`/admin/dating/*`), shows the same
  keys through `SettingsScreen` (`keys` for an exact list), the flags read-only with targeting, and the grants
  by name — all from **one typed table** (`lib/dating-consoles.ts`, `satisfies` the catalogues, swept with one
  home per key). A queue filter that must survive a decision (**under-age escalations**) is a **query, not a
  status** (`?underage=true`, every status unless narrowed). A decision that stops its own form rendering
  **redirects** with a closed-list outcome (`?decided=<status>`), the P52 rule. An admin e2e that seeds
  accounts with `freshAccount(prefix)` needs an **email-safe prefix** (`p74dating-alice`, never a space).
- **A gate walks the flow in the configuration it will ship in (Phase 3 gate, TASK-075).** Every earlier
  spec had turned a safety rule off to reach its subject, so five defects sat in the seams between them:
  walk the key flow **once with every default on** (the match rule, the region's verification) **and the
  edge's headers present** — added by a `context.route` on the web origin only, because `extraHTTPHeaders`
  also decorates the cross-origin game-server matchmake and trips its CORS. **Every hop forwards the edge
  headers**: a Server Action or a `can()` client that calls the API without `forwardedFromHeaders()` judges
  a region- or city-targeted capability from nowhere (`edge-forwarding.test.ts` sweeps it). **A rule that
  is a precondition of a mode is asked by every surface the mode governs**, not only by the feature keys the
  mode hook claims — the deck and likes carry no key (`viewerFactsOf(userId, now, place)`). **A state change
  a second process decides announces the same domain event the first path does**, after commit, or every
  listener misses that branch (`RPS_BINDING.announceConfirmed` → `event.confirmed` → the venue booking). **A
  page opened from a link is tested signed out.** A pilot is a command with `can()` probes as two real
  people (`pilot-date-events.sh`: verified in a pilot city allowed, unverified `mode`, elsewhere `flag`),
  and a staging release resets it (q457) — run it after each deploy. Coins stay behind
  `docs/legal/VIRTUAL-GOODS-SIGNOFF.md`, and both pilot scripts fail when `virtual_goods` is on.
  **A CHECK built from a live catalogue (`${list(X)}`) never widens on a long-lived database** —
  every test database is fresh, so only staging shows it: changing such a catalogue needs a migration
  that drops and re-adds the constraint (`RpsBadgeKeys`, `WidenDriftedCatalogueChecks`), and
  `test/quality/check-catalogues.test.ts` fails CI until the snapshot is updated beside one. **A new
  deployable, or the first real image of one, is a release event**: its Secret keys reach the rehearsal
  through `fleet-secrets.sh` and its health through `smoke.sh`, and both had to be taught `colyseus`.
- **Money held for somebody else, and a bearer code that is redeemed for it (`modules/commerce/gifts`,
  TASK-076a).** When the platform takes money now and pays a third party later, **refuse the sale unless the
  payee can be paid** (a payouts-enabled Connect account) — money held for a payee that may never exist is a
  liability with no owner. **Fix the terms on the row at sale** (price, fee, commission and the fee row cited),
  so a later `fee_schedule` edit cannot move a bargain already struck; resolve regional fees for the payer's
  request country. A **decision commits before money moves**: lock → re-read → transition table → write +
  append-only transition row → commit → transfer/refund/announce, each money call keyed by what it pays for
  (`gift-payout:<id>`, `gift-refund:<id>`) so a console retry reuses the recorded row. Two machines when two
  things can fail separately (`status` vs `payout_status`: the person has their product even if the transfer
  failed). A **redeemable code** is a CSPRNG value, stored only as SHA-256 (unique), sent where only its owner
  reads it (email/SMS, never push or inbox) and **rotated to reveal** in the app; redemption is scoped to the
  redeemer (a code for another business is the same 404 as none) and throttled in the token-guessing bucket.
  A deadline with a money outcome (breakage) is **settled on every touch** under the row lock, the sweep is
  bookkeeping, and the policy ships as the reversible, consumer-protective choice (refund) until someone
  decides otherwise. A new PII column sealed through `CONTACT_VAULT` needs the field on **both**
  `ContactField` and `PiiField` (and the vault picks email vs phone by the field's suffix). A new BullMQ
  queue is a `QUEUE_NAMES` entry **and** an `api-worker` `queues` claim in `values.yaml` (`verify.sh
--update`). On Windows, a Python patch must open files with `newline=''` or it rewrites them CRLF.
- **Money owed for another module's decision, collected over days (`modules/commerce/settlements`, TASK-077a).**
  A flow that charges people for what another module decided **reads the decision through a read port the owner
  defines** (`COST_SHARE_SETTLEMENT`, `VENUE_BOOKING_FACTS`) and **fixes the terms when it opens** — the total, the
  parties, the deposit, the stream, the policy — so a later edit cannot move money already owed. Its deadlines are
  **columns** (`charge_due_at`, `payout_due_at`, `pay_by`, `next_retry_at`, `next_reminder_at`); a delayed job mirrors
  the two that need precision and carries the instant, and one sweep reads the rest, so no per-reminder job has to be
  found and removed. **Every server-confirmed attempt is a new PaymentIntent and a new ledger row** (the failed one is
  evidence); an intent the payer's browser confirms stays `pending` through a failed card, because Stripe lets them try
  again on it — advancing it to `failed` would refuse the success that follows. A **bearer link that must be re-sent is
  re-minted** (only the hash is stored, so the old link dies with each ask), and money that **arrives for something no
  longer open is refunded**, keyed on the transaction, never kept. An **undecided reversal counts against its parent but
  does not close it**: a chargeback marks the charge `disputed` and `LedgerService.closeDispute` recomputes it from what
  is still live (q472) — a status the processor can still reverse must never be a terminal one.
- **A purchase a third party already made, and its notifications (`modules/commerce/store`, TASK-078).** When a
  store (App Store, Play) takes the money before JEIGER hears of it, **record what was sold, never refuse it**: map
  the product through the catalogue whatever the plan's status (`planForStoreProduct`), and treat every door —
  the phone's verify, a restore, each store's webhook — as **one decider applying state, not events**: re-derive
  the subscription from what the store says now, key it on the store's own id (`(store, store_original_id)`),
  and refuse only a snapshot older than the stored `store_state_at`, so order and replays stop mattering. A
  signed receipt is a **bearer credential until bound**: hand the store an opaque per-account token
  (`store_accounts.app_account_token`) that it signs back, and let `ownerOf` answer for all four doors (first
  presenter owns a tokenless one, q491). **Verification stays outside the port and runs unmodified in tests**:
  Apple's `SignedDataVerifier` against committed public roots, fed a chain the suite generates with Apple's
  policy OIDs (`test/support/apple-signing.ts`); a Pub/Sub push's OIDC token through `OAuth2Client` with the
  suite's own key — and check the token was minted **for the configured service account**, not just by Google.
  A vendor library may refuse to build what the docs imply (no production verifier without the app id) — find
  out from the library, not the docs. A catalogue that feeds a CHECK gained a value (`revoke`) → its own
  migration file beside the table (`WalletRevokeReason`), so suites that only borrow the billing table need not
  apply the wallet's. On the phone, a native store SDK is **imported inside a `try`** and **one session per
  signed-in account** holds the account token and the only listener; the server records before
  `finishTransaction`, and a pending purchase is never finished.
- **One decision service behind every surface that sells a slot, and money in two funding shapes
  (`modules/ads`, TASK-079).** When several pages must show something another module sells per viewer — a
  sponsored unit — the seller exports **one `@Global()` port** (`SPONSORED_UNITS`) the page owners inject
  **`@Optional()`** and only _label_ with (`sponsored: true` + a tracking id); they never rank, filter or price. A
  registry in the page's module is the wrong shape when that module is neither global nor in every composition
  root (the feed). What depends on the viewer or on a moving budget is **placed after the slice** of any cached
  ordering, never cached with it (`interleaveSponsored`). A figure charged per event is accrued in **milli-minor
  integers** (`chargeMillis`) and rounded down once, at the invoice; a Redis budget is **taken, then given back
  on overshoot** (`INCRBY`/`DECRBY`, `takeUpTo`) rather than read-then-written. A served thing's **random id is
  its click's only credential**, looked up in Redis for the window; an invalid click is counted, never charged,
  and answered identically. An address is never stored: viewer keys hash over a **per-day random salt kept only
  in Redis**. A capability a business buys but a _person's_ card pays for names a **billing member**
  (`permission.billing.manage`) through a commerce port (`AD_BILLING`); **postpaid** spend is invoiced for
  _completed_ local days under the payer's lock, charged after commit, and a decline stops the service
  (`past_due`) rather than retrying; **prepaid** purchases keep their intent open through a browser-side decline
  and refund money that arrives for something already cancelled (the ADR-085 rules). A number no document
  states (auction weights, budget bounds) has **no default and a closed or empty shipped state**, so a fresh
  install sells and serves nothing until an operator decides.
- **A capability the other party holds, asked at the act (`modules/services`, TASK-080).** When a consumer
  exercises something a **business** buys (`raq`: receiving a quote request), the consumer's route carries **no
  `@Requires()`** (waived `universal`) and the business's capability is asked **service-side of each business,
  at the act**: `EntitlementResolver.can({ userId: owner, audience: 'business', roles, categoryIds, country },
key, { consume: false })` — one question answering flag, `TAX-4` category and plan in the pipeline's order,
  a throw being "no". Its facts come from a narrow read port on the owner of the rows (`SERVICE_PROVIDERS`),
  and every such question runs **before** the row lock (P60); the decision under it is a **pure contracts
  function over the verdicts** (`planLeadDistribution`) with a unique key as the last word. The dashboard side
  carries `@Requires(key)` only on taking on work, never on saying no. A **figure measured from an act** (first
  response) is **one conditional update** fed by every door that can answer (the quote route and a
  `message.sent` listener on the lead's thread), and the rate is recomputed, never incremented. A **consumer's
  location** is rounded before it is stored and a business's view builder simply has no field for it. A
  **concurrency test forces the overlap** it is about — a store wrapper that pauses inside the transaction —
  and is mutation-checked: without the pause, `Promise.allSettled` never overlapped and a removed lock passed.
- **Two books over one room, and a hold that frees itself (`modules/restaurant`, TASK-081a).** When two
  features draw on **one scarce thing** (a restaurant's covers: reservations and P44's venue bookings), they
  take the **same advisory lock** and each counts the other under it — one lock key, one predicate, asserted
  in both directions and **mutation-checked** by removing it. A capacity rule about a _span_ is **peak
  concurrent occupancy**, not a sum of overlapping rows: an 18:00 and a 20:00 sitting both overlap a 19:00
  request without ever being in the room together; a sweep line in contracts, swept against the naive
  definition. The slots a page offers and the refusal a write gives are **one function** (`reservationSlots`
  is `reservationFit` over a date), so "offered" and "accepted" cannot drift — a property test says so for
  arbitrary bookings. A **temporary claim on inventory expires by being read**: `held` counts only while
  `hold_expires_at` is ahead, so the sweep is bookkeeping and a confirmation that finds it lapsed settles it,
  commits, and raises the refusal **outside** the transaction (P58). Terms a person agreed to are **copied
  onto the row** when they agree (the policy at confirmation), and a fee **no `MON-2` stream prices is
  recorded, never charged** (q537) — a card held through a commerce port is what lets a later prompt collect
  it. A **line of people** is one lock, a pure order, a head told **once** (`front_notified_at`), and a
  claim window timed out by a job carrying the `notified_at` that opened it; a bearer status link whose hash
  is all that is stored is **re-minted with every message**, so the newest SMS is the one that works (P77). A
  **model that quotes a number** is asked once, at the act, with **numbers only** in the prompt, bounded by
  its own timeout and clamped to the heuristic's ceiling — never on a public read, where a per-page-view cost
  is one nobody decided. A **device is not a person**: `@Public()` to the JWT guard, a token guard that is
  the whole of its authentication (waived `device` in the sweep, asserted by naming the guard), and the
  business's `can()` re-asked per request. And a **push deep link is a path**, never a variable holding a
  URL: `DeepLinkTemplateSchema` refuses the latter and the row is read as having no link at all — sixty-eight
  seeded rows from earlier prompts are in that state (q541).
- **Two surfaces over one module, and the routes a notification already names (`apps/business`
  Reservations, `apps/web` Reserve, TASK-081b).** When the API's **seeded copy already links** to a
  path, that path is a contract between things that never import each other — the copy, the web's
  routes and the phone's deep links — so it moves into `@jeiger/contracts` as a helper, the announcer
  builds from it, and a test holds the seed to it (q541 was exactly a link that silently pointed
  nowhere). A screen draws a control **only where the owning service would accept it**: the action
  tables are derived from the same transition tables and the same `noShowAllowed` the service asks
  under its row lock, and the unit test sweeps every status against both — a hand-written list agrees
  today and drifts on the next transition. **Taking on new work is gated and clearing what you already
  have is not**, so a lapsed plan still lets a business finish tonight; a form whose `can()` step needs
  context the API puts on the _write_ alone is drawn unconditionally and the write answers. A rule the
  surface may not edit is **explained** through a narrow read on the owner, resolved for _this_ row's
  region, never copied into the app. A **device is not a person**: its own route group, public to the
  proxy, the token in an `HttpOnly` path-scoped cookie (never `localStorage`) and carried to the API by
  a **named** `ApiRequest` field rather than an arbitrary header bag; its actions skip the membership
  guard but still check CSRF and same-origin, because the browser attaches that cookie to a cross-site
  POST. A secret the API stores only as a hash is rendered **once, from the action's own result** — a
  revalidation re-reads a route that no longer has it. Four traps the gates caught: a **function prop**
  does not cross the server/client boundary; a `'use client'` file cannot declare a server action
  inline (share one `useActionState` across many small forms); a design-system utility that exists in
  one app may not exist in another (each app's real-Tailwind test is why); and **`fill()` focuses
  before it sets**, so a grid filled with `Promise.all` races and lands empty. Above all: **run the
  flow in a browser** — the console looked complete and saved nothing, because no account is ever
  promoted to the `business` audience (q543), which is the account half of q216 and applies equally to
  `venue.book`, `raq` and the rest of the dashboard.
- **A capability that is a rendering decision, and a timer whose key must change (`modules/business`
  page, TASK-082a).** When a plan sells **how a page looks** rather than what its owner may do, the
  entitlement is asked **service-side on the owner's plan** (`audience: 'business'` named explicitly, so
  q543's unpromoted account is not the blocker) and the projection simply **stops rendering** the
  columns — never clears them, so buying the plan again brings the logo back and the toggle is not
  destructive. A capability §29's matrix does not name gets **no new key**: the catalogued one whose
  audience already spans both surfaces does the job (`branding` = logo + CTA + slideshow on a listing,
  logo + website on a group), and a key the matrix does not list is a requirement nobody wrote. A
  permission's `gates` may only carry a key whose audience is exactly `['business']` — an
  organizer-reachable key passes step 5 for everyone, and `@RequiresPermission` says who while
  `@Requires` says whether the plan sells it. A **click stays on JEIGER**: a "custom CTA" is a label
  over the closed `BUSINESS_ACTIONS` set, never a URL, and it hides itself when the action it names is
  unavailable. **A delayed job's idempotency key must carry the instant it was scheduled for** —
  `QueueService.add` turns the key into BullMQ's `jobId` and BullMQ _silently ignores_ an `add` whose id
  exists, so keying on the row alone makes a reschedule a no-op with no error anywhere; keyed on both,
  the stale job finds a row that disagrees and does nothing, and removing it is hygiene. Two job names
  that can fall due together share **one `settle`** applying them in a fixed order under one lock, and
  the transition is **one conditional `UPDATE … RETURNING` in a CTE**, so a redelivery, a sweep and two
  workers reduce to "exactly one matched". A **sweep** is warranted where the failure is silent —
  nobody watches a screen for a post that never went live — and is bookkeeping calling the same method.
  A fan-out **reads** another module's list through a port (never a registry), pages it by **keyset**
  because an offset page over a table being written skips people, **throws** on a failed read, and sends
  **one trigger per page** — P60's per-recipient rule is about a sentence that differs per recipient.
  P50's "report with a second reader" **drops to just the enforcement listener** when the author is the
  subject: a queue on the business's own console would hand the accused the complaints. Two traps the
  gates caught and a reviewer would not: a CHECK saying `(status = 'published') = (published_at IS NOT
NULL)` refuses an _expired_ row that did go live, and a window measured against `published_at` refuses
  a post whose job ran late — measure against the instant the **author** chose. And a **backtick inside
  a template literal ends the string**, so SQL comments in a migration use `--`.
- **Surfaces over an API nothing had called yet (`apps/business` Posts, Portfolio, group Branding and
  Sponsors, TASK-082b).** Building the first caller is what finds out whether an API works, and four
  things were wrong in ways no unit test could see. **Two controllers can shadow each other**: Nest
  matches in declaration order and does not fall through, so a dashboard `GET /x/:ownerId/posts`
  registered after a `@Public()` `GET /x/:idOrSlug/posts` is answered by the _visitor's_ route — 200,
  wrong projection, `?status=` refused as a property that should not exist. That is P54's rule across
  **controllers**, and `test/route-shadowing.e2e.test.ts` now holds every method+pattern pair in the
  shipped router to a list with its reason. **A flag with an empty `gates` list has nobody to ask it**:
  a route carrying no `@Requires()` is a route the guard never runs, so the flag must be asked in the
  service (`flagOn`, the `AdServerService` precedent) or the capability ships on. **A CHECK that reads
  "a tombstone has no body" is an implication, never an equivalence** — the reverse refuses a title-only
  row — and it takes its own migration, because a CHECK is created once and every test database is
  fresh. **A contract stated on a shared DTO binds every route that takes it**: "an instant already past
  publishes now" was true of `create` and not of `update`, and the fix is to call the same `settle` the
  delayed job calls rather than to write a second path. On the surfaces themselves: a **`.strict()`
  schema nothing parses with has already drifted** (P51 again — two fields and a whole missing post
  schema); a **rule the console may not edit is read from the owner** (`…/page/portfolio/rules`) rather
  than restated; a **control that offers nothing must say why**, and where the only way to get something
  is an upload the screen has to carry one (a group has no gallery screen, so its Branding screen owns
  the uploader); a **row's "edit" link is labelled Edit**, not the same words as the form's submit, or a
  spec — and a person — clicks the wrong one; and **`fill()` before a client navigation lands types into
  the screen being replaced**, so the save that follows submits the unchanged row and every message says
  success (P81b's rule, second sighting). Above all: **run the flow in a browser**, and when something
  fails, prove whose it is — stash the branch and re-run against the committed build before calling a
  failure pre-existing.
- **A capability §29 sells no tier of, and a model that must show its working (`modules/content/qa`,
  TASK-083a).** When a feature's _only_ per-category control is a closed list that refuses it
  (`CATEGORY_ELIGIBILITY_KEYS` is `TAX-4`'s five), **do not add a sixth feature key**: §29's matrix
  sells no tier, so the key would refuse every account at `can()`'s `plan` step rather than gate
  anything (q543, one prompt later). The feature owns its rule as a config row plus a pure contracts
  function that **restates the existing semantics** (`qaCategoryAllows` ≡ `evaluateCategoryEligibility`:
  empty is no rule, non-empty is an allow-list over the path, an unestablished path is refused), and
  **only the write asks it** — turning a category off must stop new content, not hide what people
  already wrote. Its flags then gate nothing, so per P82b the **service** asks them with `isOn()` and
  every mutating route is waived `universal`. A route whose gate is an `ai_prompts` row's own
  `feature_key` gets its own waiver reason (`ai-prompt`) with teeth: the controller must _say_ it runs
  through `AI_ENGINE`, so a route that stops running a prompt and keeps the waiver fails the sweep.
  **A grounded answer is only grounded if a citation resolves**: tag each source (`L1`, `R1` — never a
  uuid a model must retype), and refuse an answer whose citations name nothing supplied, because an
  invented source reads exactly like a real one; drop unknown tags but refuse an empty set, and collapse
  every other failure — off, unregistered, refused, too slow, prose — into the **one** `available:
false` a reader could act on. Send the model public text and nothing about a person, excerpt **per
  line** where the block's tail is its most answerable part (hours), and let a count of `0` switch a
  whole source off without switching the feature off. A label about who is talking is **derived per
  read** (`assignmentsAt`), never frozen on the row, and is the _role's_ catalogue label rather than a
  free-text job title the subject wrote. A report whose subject is the thing complained about has **no
  second reader** (P50's queue drops to the enforcement listener alone), and erasure **tombstones**
  rather than deletes wherever the row is the root of other people's words. Two things only a real
  database finds: a new entity absent from `ENTITIES` throws on the first `getRepository` while every
  boot test stays green, and a grounding half that was never excerpted — so **mutation-check the test
  that caught it** and make the fixture long enough to fail without the fix.
- **A vendor's query shape, an index whose mapping must change, and a floor that counts the wrong
  thing (`modules/search`, `modules/ai`, TASK-083b).** **Probe the engine before designing the
  feature**: a `knn` clause with the administrator's weights as boosts runs and does not blend, because
  BM25 is unbounded and a vector score is not — and three facts found on the cluster decided everything
  else. A `hybrid` query with **no** normalization pipeline returns its sub-queries _concatenated_, with
  sentinel scores and the same document twice, so the pipeline travels **inline with every query**
  rather than being a stored one somebody could delete; with **one** sub-query and `min_max` it scores
  everything `1.0`, so a zero-weighted blend must never reach that shape; and it **refuses `_score`
  beside any other sort**, so `search_after` is impossible and the cursor is an offset. A **second
  ordering of one query is a second ordering**: the mode goes into `fingerprintOf`, or flipping a
  setting mid-scroll resumes a stranger's ordering at this reader's position — and a cursor whose
  inputs cannot be reproduced **ends the scroll**, because resuming the other ordering is a lie about
  what is on screen and re-serving page one reads as a jump to the top. **A setting that shapes an
  index is not a setting that shapes a query**: a `dynamic: 'strict'` mapping _rejects the whole
  document_ over one unknown field, so turning a mapping switch on and running an in-place reindex does
  not fail to add the field — it stops indexing every row it touched. The rebuild that can change a
  mapping buys its alias swap back by **dual-writing through a second alias** (the marker lives in the
  store's own metadata, so there is nothing to keep in step), and closes its one cache race **by
  arithmetic** — wait twice the cache lifetime before walking, and prove it with **two service
  instances**, because one instance clears its own cache and would pass either way. A **non-idempotent
  job is `UnrecoverableError` on any failure**, which is how a job that cannot offer what
  `JeigerWorkerHost` retries for stays honest. **Every model call on a hot read path is cached by a
  normalised key, bounded by the _caller's_ own race, and degrades to what the platform did before** —
  and check the port actually offers that bound: `embed` takes no caller timeout while `transcribe`
  does. A call **§29 sells no tier of** names a `null` feature key (`AiGateKey`) rather than inventing
  one that would refuse everybody at `plan`; `null` skips `can()` and nothing else, and what replaces it
  is on the route where a reviewer sees it — a session and a bucket sized for a _vendor bill_. A waiver
  reason shared by sixty routes **cannot assert what is specific to one**, so assert it in the module's
  own test. **A refusal cached to stop a run asking again must be cleared by every caller that walks a
  corpus**, or one outage silences a pod for its lifetime. And a floor over an aggregate that carries
  no account id counts **searches, not searchers**: it is not k-anonymity, it cannot be without
  attributing a query to somebody, and saying so is the difference between a privacy rule and a
  privacy claim — the scrubber is the half no count can do.
- **A ranking a vendor computes, and a second contributor seam (`modules/search`, TASK-083c).** When the
  thing that decides an order runs **inside another system**, the formula does not go in
  `@jeiger/contracts` — `scoreMasonryCandidate` is there because `apps/api` and the admin preview both
  apply it, while a copy of a Lucene `function_score` could be applied to nothing and could only ever
  disagree with what decides. **Probe the engine before choosing the shape**, and five facts did: a decay
  function on a document **missing the field scores 1.0** (not zero, not excluded — so a listing with no
  address wins "near me"), the `exists` guard that fixes it only works while **some** function matches
  (`function_score` falls back to a neutral 1.0 otherwise, which is also what makes an always-matching
  `{weight: 1}` base the thing that turns `Σ` into `1 + Σ`), `field_value_factor` with `missing: 0` does
  **not** have that problem, a **filter-only query scores 0.0** (so a browse must **add** the terms where
  a text search **multiplies** by them — multiplying, because bounded terms added to unbounded BM25 is
  ADR-092's trap again), and `function_score` **cannot wrap** a `hybrid` but **can be** one of its
  sub-queries. A ranking **wraps**: it touches `_score` and never the result set, so every filter and the
  `search_after` cursor keep working. A **weight has no default and a scale does** — a weight is an
  invented ordering, a scale cannot change a result while its weight is zero — so the shipped state builds
  no wrapper at all and is byte for byte the query that ran before. A term the documents carry **no signal
  for** is left out of the `.strict()` schema and written up as an open question, because a lever that
  does nothing whatever it is set to is worse than a missing one. Anything **viewer-dependent enters the
  cursor's fingerprint** beside the mode, hashed — a reader who joins a group has changed their own
  ordering, and a cursor that listed their topics would be a shareable link disclosing them. The viewer
  input is a **second contributor registry** on the module (`ViewerAffinityRegistry` beside
  `SearchDocumentRegistry`), answering in the vocabulary the index actually carries, with a throwing
  contributor **left out** (`EventAttendanceRegistry`'s posture, not `GroupSignalRegistry`'s: less
  personalisation, never a failed search) — and a vocabulary nobody has bridged is not bridged by guessing.
- **A shelf whose name is a promise, and a relation the data cannot support (`modules/search/discovery`,
  TASK-083e).** When a document names a feature and states nothing about it, the work is mostly deciding
  what **not** to invent. A browse shelf is a **pool** and an **order**, and they must stay apart: the pool
  is a filter and is what the shelf's name promises ("new", "near", "popular"), the order is the
  administrator's weights applied _inside_ it — so turning `popularity` up cannot silently reorder Hot &
  New by popularity, which is exactly what pinning each shelf's own term at weight one would do the moment
  anybody tuned anything. A **filter-only query scores `0.0`**, so "no weights" cannot mean "no ordering
  clause" or the shelf comes back in document-id order: unweighted, it is a `random_score` seeded from
  `(shelf, region, day)` — `HOME-1`'s "random across businesses" generalised — and the fallback is chosen
  by asking whether the wrapper was **actually built** (`ranked !== pool`) rather than by re-deriving the
  condition, which is what catches "weights are set but every weighted term is unanswerable here". A seed
  carries the **shelf** (two shelves on one page must not visibly agree) and not the **viewer** (with
  nothing weighted there is no personalisation to express, and seeding on an account makes an
  unpersonalised shelf _look_ personal). A **second set of scales is two answers to one question**: "how
  far is nearby" already has one per market, so a new pool reads `ranking.scales`, and a second weights key
  reuses the **same schema object** rather than a copy of its fields, so a term refused in one place is
  refused in both for one reason. When the obvious implementation of a feature **requires data the platform
  deliberately does not keep** — "people also search for" over an aggregate with no account or session id —
  compute the honest neighbour from public rows (two phrases are related when their _results_ overlap),
  say so on the type, the route and the table's `COMMENT`, and let "it needs no erasure contributor" be the
  test of the claim rather than a convenience. A **ranked set is replaced whole in one transaction**, so a
  phrase that fell below the floor stops being answered. A shelf **has no cursor**: promising a position in
  an ordering that rotates daily and moves when a reader joins a group is a promise nothing can keep. A
  safety rule found to be **narrower than its description** (`scrubPii` misses a five-digit phone prefix,
  so `/search/suggest` has always published one) is **pinned by a test that fails when it is fixed** and
  raised as a question — not widened inside a prompt that owns one of its callers.
- **Building the first caller of an API (`apps/web`/`business`/`admin` Q&A, search, discovery,
  TASK-083d).** Four defects shipped past typecheck, lint and the unit suites, and each had a **green
  assertion over it** — so the rule is the old one with teeth: **run the flow in a browser, and assert
  the thing the server stored rather than the text on screen**. `getByText(<answer>)` matched the
  composer's own textarea while the page still said "No answers yet"; the assertion is the answer
  **card**, and a console decision is checked in the **row**. **`revalidatePath` refreshes nothing on a
  dynamic, uncached page** — there is no cache entry and the router keeps its payload — so a Server
  Action whose write the page must show calls `redirect()` (P52). Its sibling: **a form whose success
  removes it cannot report that success**, and the three instances have three different right answers —
  redirect to the page (the form survives), a **closed-list outcome in the URL** the _page_ renders (the
  form unmounts with the row it decided), or **nothing at all** (the thing itself arrives, and a
  "Saved." that never renders is copy to delete). **A capability the header denies fails silently**:
  `Permissions-Policy` still said `microphone=()`/`geolocation=()` under a comment promising a grant
  "when those features ship", so `getUserMedia` rejected and `getCurrentPosition` took the error path,
  for ever, with nothing in any log — grant `(self)` (the browser still asks) and assert in the CSP spec
  both the grants **and** that the rest stay closed. **`Number(null)` is `0`**: presence and finiteness
  are different questions, and a coordinate read without asking the first put every reader on Null
  Island. A new band, shelf or panel is **added to** the page it lives on, never substituted for it —
  replacing `/search`'s results with browse took the filter panel and the result count with them. A
  client component using **`useSearchParams` needs a `<Suspense>` boundary this repo does not have** (a
  `loading.tsx` chunk ships without the CSP nonce), and without it the section simply does not render:
  take the address bar as a prop. `getByRole`'s `name` is a **substring** match, so two controls whose
  names contain one another are one problem for the spec and for a screen reader — rename, do not
  `.first()`. A **rule two surfaces apply** is a pure function in the module that owns the vocabulary
  (`pinInterpretation` in `lib/search-params.ts`, where **explicit wins over inferred**), mutation-checked.
  A **rule a composer may not set** is read from the owner (`…/qa/rules`), because a `.strict()` list
  response cannot answer "may I write?" and a config limit far below the wire ceiling turns a form built
  from the ceiling into a 400. A nav node names **what its routes actually ask** — Q&A asks no
  permission, so its node names none and the test says why three nodes are ungated. And two suite-level
  costs: `THROTTLE_BUCKETS.auth` is **twenty logins a minute**, so a spec signs in once per file and a
  suite already at the ceiling breaks a _different_ spec with a 429 that looks like a navigation
  timeout; and a failure blamed on your branch is **proved** by checking out the earlier source and
  running it (the reindex script fails identically on both).
- **A machine that judges a person, and a threshold that can be measured (`modules/trust/detections`,
  TASK-085b).** A detector's two acts are **annotate a queue** and **open a case**, and enforcement is
  neither: state that as a type the outcome has nowhere to put an action in, plus a **grep sweep** over
  the folder for `EnforcementService`, `RESTRICTIONS` and the `trust.action` event (P58's "by the absence
  of a code path"), because an absence is what a later prompt removes by accident. Both deciding keys
  ship with **no default**, and the "is anything configured?" question is asked **before the model is
  reached** and **narrowed by the subject**, so the shipped state is "no text left the building" rather
  than "the answer was discarded". Count the switches that ship **closed** and say so — `ai.enabled`
  defaults to `true` (ADR-034's kill-switch argument), so "four off-switches, all off" is one door too
  many and P85a's header already said it. **The set of detectors a scorer may consider is an argument,
  never a default**: one detector's subjects overlapping another's is enough for a prompt's answer to
  file under the wrong model _and_ consume the per-day row the real detector needed — a comment saying
  "that cannot reach here" is not the guard, the argument is. **An excerpt is cut from the original**:
  slicing the string you normalised to search returns the needle by definition, so the quotation a
  moderator reads becomes the model's re-typing rather than what the author wrote — keep an index map.
  And when a candidate list is one source while the header names three, the missing ones are usually
  where the feature earns its keep (a detector opens a case with no report, so "reported accounts" is
  the one population a detector-driven scan must not be limited to). A new detector composes into the seam the deterministic rules already
  fill (`{provide: POLICY_SCAN, useExisting: PolicyDetectorPass}`) — the rules run first and their
  findings stand, and no caller changes. A **detector may not speak about a subject its catalogue row
  does not list**, applied twice (the prompt is only told the ones that apply, and the outcome drops the
  rest); a scan whose subject **does not exist yet** annotates and can never file, because there is
  nothing for a case to be about. A model's **quotation is located in the text and dropped when it is not
  there**, keeping the finding — an invented quote reads exactly like a real one to the moderator
  deciding the case. The finding is **recorded before the case and once per UTC day**, carries the
  threshold that was in force rather than only the score, carries **no text**, and a failed filing leaves
  a row that says so. A rule that is **arithmetic rather than a prompt** is a pure contracts function
  normalised into the same 0…1 threshold map, with working weights and **no deciding number**, versioned
  in a table with `ai_prompts`' two indexes and shipped **empty** so the catalogued weights score and the
  row records `model_version NULL`. Facts about an account come from a port that answers **numbers, never
  rows** and never an IP in any form, and **a fact that cannot be read raises nothing**. Score only the
  people the module has already heard about — "is this complaint part of a pattern?" is a question a
  machine may ask; "who looks suspicious?" is not. And because a threshold nobody can measure is a guess,
  every case decision **derives** a verdict on the detections that opened it — after the commit, never
  able to fail it — a person's explicit mark overrules a derived one and never the reverse (a `WHERE` on
  the upsert, not a read-then-write), and a rate nobody has judged is **`null`, never zero**.
- **One finding two modules read, and three rules that ship differently (`modules/content/reviews`,
  TASK-085c).** When a module needs a judgement another module already made, read **the answer it
  already computed** rather than the row it wrote: `ReviewService.scanText` had the `PolicyScanResult`
  in hand, so `reviews.recommended` is decided from it — `trust` decides whether a **case** opens,
  `content` decides how its own row displays, and the per-day `ON CONFLICT DO NOTHING` that makes
  `trust_detections` a good queue record would have made a second edit look like a clean scan. A rule
  whose number decides **against** somebody ships with **no config row at all** (`moderation.thresholds`'
  posture, third sighting), and an unset key is read through a `try`/`catch` as "no rule", never as an
  outage; a rule that only **grants** may ship working numbers, and does, because both earlier badge
  engines do — with hysteresis, because a badge that flickers night to night is worse than none. **A
  person's decision outranks a machine's as a condition on the write** (`WHERE
recommendation_decided_by IS NULL`), never a read-then-write, and the _reason_ a machine turned
  somebody down goes on the **admin** response and the `AUTH-6` export but never the public one — a
  score beside a name is an accusation. A **pool and an order stay apart** (P83e again): the pool is
  what the feature's name promises, every weight ships zero, and with nothing weighted the pick is a
  **seeded draw reporting a null score**, so no console can claim a ranking nobody configured; the row
  stores the **key, never a copy**, has no cursor, and gains **no `region` parameter** that would always
  fall back. A registry-shaped engine reads what the account already holds through **one narrow read
  added to the port it already calls** (`EARNED_BADGES.heldAmong`) rather than a table of booleans
  `user_badges` already holds, and its population is _actors in the window_ **∪ _current holders_**, or
  nothing ever lapses. Two things only building it found: a `.strict()` wire schema **nobody had ever
  embedded** had required `updatedAt` since P22 while no mapper sent it (P51, fourth sighting), and a
  `@Global()` module must **export** a service before its own worker-only jobs module can inject it —
  `test/composition-roots.test.ts` is what says so.
- **Reading a document's columns literally, and a link that is the identity (`modules/restaurant/surveys`,
  TASK-085d).** When a feature map row gives a Business column that says only "View dashboard", that is a
  **screen you do not build**: the questions become a config row (`survey.template`, region-scoped, edited
  in Central Settings) and the obvious guess — a per-business editor with a table, a service and a gate —
  is a requirement nobody wrote. §29's matrix selling no tier means **no feature key** (a key no plan
  grants refuses everybody at `plan`, q543's fourth sighting): the capability is a flag whose `gates` list
  is empty, asked **in the service** (P82b) at the acts that decide something — the send and the venue's
  read — and **never on the route a guest already holds a link for**, because turning a capability off
  stops new sends rather than stranding somebody. A **mailed bearer link that is the whole identity**
  follows ADR-054 with one addition: **reading never spends it**, so a forged token is 404, an _expired_
  one still reads and says so, and only the answer is 409/409-family — re-checked under the row lock. A
  notification carrying such a token has **no push and no inbox channel**: the two things a push could
  carry are a token in an `inbox_items` row and a deep link to a signed-in page that often cannot exist.
  A **rule that decides what a survey asked** is frozen on the row at send (P67), so editing the template
  never re-tallies answers under questions nobody saw. **Two model calls run in the worker, never on a
  read path**, behind four switches of which three ship closed, told the words and the numbers and nothing
  about the person; a **summary quoting words nobody wrote is refused whole** (P85b's evidence rule applied
  to a paragraph). Figures are a pure contracts function, recomputed never incremented, **`null` rather
  than `0`** before anybody answers, with **no minimum cohort** when the figures are about the _business_
  rather than about people, and a commentless response counted **silent, not neutral**. A send is made
  idempotent by a **UNIQUE on the parent** rather than a lock; its delayed job carries the instant it was
  scheduled for (P82a); and an expiry that only makes a column agree rides an **existing** sweep rather
  than earning a cron. And a **vocabulary behind a CHECK must be its own constraint** in the plain
  `col IN (${list(X)})` form — `check-catalogues.test.ts` watches only that shape, so folding it into a
  compound rule silently leaves the catalogue unwatched. And **run the flow against a live
  `api-core`**, which is the third prompt running where that found something no gate could: the
  survey's expiry answered `410` with `"code": "internal_error"`, because `CODE_BY_STATUS` maps eight
  statuses and never had `GONE` — so every expired invitation, gift code, pay link and Q&A window has
  told its client the platform broke, since P19 (q628).
- **Consoles over features that ship switched off, and the refresh nobody had measured (`apps/admin`,
  TASK-085e).** A **`PlannedPanel` naming a task is read as a promise, and nobody checks it** against
  `Pending_Tasks.md`: two of P84d's three were wrong a prompt later, so a panel now names a task **or an open
  question** (`PlannedPanel`'s `question`), because sending an operator to read a task that does not own a
  feature is worse than naming nothing. A console over a feature whose deciding numbers ship **unset** must say
  **"nothing is being asked"** rather than show an empty table — "the platform is quiet" and "no threshold
  exists" have different remedies — and must render an unmeasured rate as **blank, never zero**, which is the
  most misleading number such a screen can show. A screen that **reads several modules' rows and decides
  nothing** draws none of the owning desk's verbs and links to it instead (asserted by sweeping the page for
  them), and its **pure vocabulary** — labels, the readers that narrow a hand-edited query to "no filter", the
  href a redirect lands on — goes in a non-`server-only` module so a test can hold it to the shipped catalogue
  in **both** directions. A config **prefix cannot be half-owned**: rows edited under one (`trust.`, `review.`)
  stay with that screen and are _explained_ elsewhere through `ELSEWHERE`, whose test reads the owning page and
  asserts the prefix is really there. A console **built inside an unbuilt section** is the established pattern
  (Money has five, Enterprise one), pinned by its own `nav.test.ts` assertion so nobody tidies it away. **A UI
  read the API cannot answer is a narrow read on the owner** — `/admin/badges` and `…/:badgeKey/holders`
  existed as a sentence in a controller header since P18 and as a `plannedIn` since P31 — and a list about
  people answers **numbers and a display name**, never an address. And two things only a browser found.
  **`revalidatePath` and `redirect` each do nothing alone** on a dynamic page whose action returns to the URL
  it is already on: the first has no cache entry to expire, the second is a navigation the router serves from
  its cached segment — so an action whose write the current page must show does **both** (P83d's rule,
  sharpened; where the destination differs, the navigation alone suffices). And **a `.strict()` response schema
  nobody parses with has already drifted**, for the fifth time: P85c's widened `GET /admin/reviews` had been
  failing this console's parse since the day it shipped, rendering "could not be read" where the queue should
  be, because a read that degrades to a notice never throws (q630).
- **A cover that is a cover, a link that is the identity, and a screen with no verb on it (`apps/web`,
  `apps/business`, TASK-085f).** A **cover over a picture is not a blur over it**: blurring the real `<img>`
  downloads it, decodes it and leaves it one devtools toggle away, so the covered state renders the ladder's
  **narrowest** rung and the real picture is **not in the document** until somebody asks — the assertion an
  e2e can make, and the one "it looks blurred" cannot. The server's decision (`media.sensitive`) rides on the
  one type every surface draws a photograph through (`ResolvedImage`), required so a caller that drops it
  cannot compile, and **absent reads as covered**: this reader does not parse, and a safety control fails
  towards covering. Each of the row's other three affordances is drawn **only where it is true** — report
  everywhere (the `media` reason catalogue, not the review one), **block** only where the owner is an account
  (`ownerType: 'profile'`), **delete** only where the surface knows the viewer may, because the wire does not
  say (P54 again) — and a surface with nowhere to put any of them (a card, a cover, a search thumbnail)
  **drops** the item rather than drawing it unasked (q633). A cover's controls render in **both** states:
  somebody who does not want to look is the person most likely to want to report. A covered tile is **not**
  the button that opens the lightbox — a button inside a button is invalid HTML, and opening the viewer on a
  picture nobody asked to see is the thing the cover exists to prevent. Reveal state is held by the **gallery**
  so the grid and the viewer agree, and written down nowhere (q634).
  A **mailed link with no signed-in twin** (a party of four has one reservation and four opinions) is read
  signed out, `noindex` + `referrer: no-referrer`, its three ends three sentences and never `notFound()`; its
  form is built from the **row's frozen template** and the action re-reads that template **from the API**
  rather than trusting one the browser sent — reading never spends the token, so the extra round trip is
  free. One module owns the control names, the `FormData` reader and the API's own `field` paths
  (`ratings.<aspect>`, `nps`, `answers.<id>`), because a form and a reader that disagree lose an answer
  silently; it is proved against `validateSurveyAnswer` rather than against string literals. An **empty
  control is no answer, never a zero.**
  A dashboard §16 gives the Business column **"View dashboard"** and nothing else is a screen with **no verb
  on it** — asserted by sweeping the page for `button` and `form` — and every unmeasured figure is a dash and
  a sentence, never `0.0`. Two reasons for an absent paragraph get two sentences: "not enough answers yet" is
  something waiting fixes, "nothing is being produced" is a configuration decision, and saying the first for
  the second invites a venue to wait for something that is never coming.
  And the one only a live API could show: **a route that "answers `null`" answers an empty body.** Nest
  serialises a `null` return as `200` with zero bytes, `readJson` turns that into `undefined`, and a reader
  testing `=== null` falls through to its schema parse and error-boundaries the landing page (q632). Ask the
  running API what a route actually sends — `curl -w 'status=%{http_code} len=%{size_download}'` — before
  believing a handler's return type.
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
- **The first caller of an API, and three ways a route can be unreachable (`apps/web` RSVPs,
  `apps/mobile`, `apps/admin`, TASK-086c).** An **organizer console belongs where the API
  authorises it**: `EventAccess.canEdit` is the organizer _or_ `permission.event.edit` at the
  event's **group**, and an event need not have a group — so the queue, the door and the ticket
  catalogue live in `apps/web` beside `/responses` and `/money`, because a `/g/:groupId` console
  could not reach a Date Event or a standalone one. A **`@Public()` route may not carry
  `@CurrentUser()`**: the parameter decorator runs before the handler and throws, so the guard
  admits a visitor the parameter then refuses — take `@Req() request: RequestWithPrincipal` and
  read `request.user?.id ?? null`. A **query parameter is a string**, so a numeric DTO field
  without `@Type(() => Number)` answers 400 to every caller that pages and 200 to one that does
  not. All three shipped, and no unit test, contract digest or route sweep models "what does a
  request with no `Authorization` header get" — `public-routes.e2e.test.ts` and
  `query-dtos.test.ts` do now. Above all: **a feature nobody can turn on is a feature nobody
  has.** `RSVP-1`..`RSVP-4` were unreachable from any browser for three independent reasons —
  no surface could create a kind that takes RSVPs (`/events/new` was built from the _draft_
  keys, and `eventTypeTakesRsvps` excludes exactly those two), nothing could publish a kind with
  no cost share (`SendPanel` publishes as half of _Send invitations_), and `PUT …/rsvp-settings`
  had **no caller at all**, so `waitlist_enabled` could only be turned on with `psql`. Each half
  was correct alone. A form whose read is a 404 until the write happens must **be the write**,
  and what decides whether to draw it is the contract (`eventTypeTakesRsvps`), not the 404.
  A control is drawn from the **transition table** the service asks, and a **held place is
  judged by the instant, not the status** — an offer and a checkout hold expire by being read,
  so the server's `now` is rendered and passed down rather than taken from a browser. A bearer
  credential in a QR is the **bare token**, never a URL, and the scanner is a **typed field with
  a camera beside it**; a capability the header denies (`camera=()`) fails silently, so
  `Permissions-Policy` is granted and asserted in both directions. A **native payment SDK is not
  done until it has run on a device**, so the phone prices a ticket and opens the web checkout.
  And **run `test:integration` at a gate that does not need it** (P57's rule, third sighting): a
  suite that builds its schema from a **hand-listed subset of migrations** drifts the moment
  another module touches a table it borrows — P86b made `RsvpStore.headcount` read
  `event_ticket_orders` and added the migration to its own integration file and not to the one
  whose every capacity assertion now needs it, where the symptom was a **deadlock** and a pair of
  errors rather than "relation does not exist".
- **An advertiser who is a person, and a ranking term that already exists (`modules/ads`, TASK-087a).**
  When a module's one buyer becomes two, the widening is a **column and two CHECKs**, not a second
  engine: `ad_campaigns` names a business **or** an organizer, and everything postpaid —
  `advertisers`, billing members, invoices, `past_due` — stays the business's, because a person buys
  one prepaid package on-session with their own card, the way a gift and a ticket already do. The
  asymmetry is the design; writing it as a table in the ADR is what stops a later prompt widening the
  half that should not be. A rule that reads "at most one owner" must say **why** it is not an
  exclusive-or: `AUTH-6` cannot delete a row an append-only log references, so erasure **cancels then
  detaches**, and `(business_id IS NOT NULL OR organizer_user_id IS NOT NULL OR status =
'cancelled')` is that sentence in SQL. "One winner per business" becomes one winner per
  **advertiser**, namespaced by owner type — a business id and an account id must never collide. A
  capability §29's matrix sells no tier of gets **no feature key** (q543, sixth sighting) and no
  audience-mismatched borrow (`ads.campaigns` is `audience: ['business']`): a flag with an empty
  `gates` list, asked in the service, on top of the flag for the system it belongs to, and asked
  **only at the act that begins something** — listing and cancelling are never gated, because a
  switch turned off must stop new purchases rather than strand money already spent. Who may buy is
  answered by the **port the module already injects** (`EVENT_BOOKINGS.factsFor().organizerUserId`),
  and "anybody who may edit it" is a different permission from "anybody who may spend on it" — a
  question to record, not to guess. **A new signal reuses the term that exists**: `SRCH-4` names six
  ranking weights and q572 already refused a seventh, so a boost writes the same `featured` field
  `masonry.featured.buy` does, asked through a narrow `@Optional()` port that **never throws** — not
  featured is the ranking the platform already had, while a thrown read would take an event out of
  search because an advertisement could not be checked. Both ends of the window must reindex or the
  signal is left on by a timer nobody ran, so the domain event carries the **promoted subject** (the
  indexer cannot ask which event a campaign promotes without reading `ad_campaigns`). Two things only
  a live `api-core` shows: a **new flag key reaches the database only after `db:seed`**, and a
  process that asked for it before that caches the absent row as _off_ for the cache TTL — so a
  capability that refuses after the switch is flipped is a stale record, not a bug, and a restart is
  the probe that tells you which. And the whole refusal chain is worth walking with `curl` in order
  (flag → package on sale → priced here → ownership → live → cap → row → payment): it is how this
  prompt saw the row written and then cancelled by `closeUnpaid` when Stripe was unconfigured, which
  is the "row first, so a payment can never arrive for nothing" rule actually happening.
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
- **A screen over a service-asked flag, an entity whose primary key is not unique, and a 503 that
  is indistinguishable from a crash (`apps/web` Boost and Recommend, `apps/admin` Advertising,
  TASK-087e).** A capability gated **in the service** (P82b) leaves its read routes ungated, so a
  screen that only read the catalogue would draw a whole purchase form and refuse the submit: it
  asks `GET /flags/evaluate` for itself (`myFlagsOf`, session **and** edge headers, because a
  country-targeted flag resolves off for a request from nowhere), requires **every** flag the
  service requires, and lets the flag decide what to _draw_ while the write decides what _happens_
  — the two disagree for the cache's lifetime and the panel words that window. A rule a second
  surface will apply moves to contracts **before** the second copy exists, and one that restates an
  owner's SQL must be **the owner's predicate, not a plausible paraphrase**: `liveBoostCount` counts
  four statuses and "not terminal" is a fifth and a sixth (`rejected`, `suspended`) — the first
  draft was wrong that way. A refusal carrying a **number the app cannot read**
  (`ads.organizer_boosts_max`) is left **unworded** so the API's own sentence shows; a **5xx**,
  conversely, arrives with no message and no reason at all — `AllExceptionsFilter` strips both on
  purpose, so a module's deliberate `ServiceUnavailableException` reads as "an unexpected error
  occurred" and is logged as unhandled (q680) — and the honest thing a surface can do is word the
  **status** ("nothing was charged"). Three things only a live `api-core` and a real browser found.
  **An entity whose `@PrimaryColumn` is not unique in its table is silently deduplicated by
  TypeORM's identity map**: `ad_package_prices` keys on `(package_id, country)` with a nullable
  `country`, so a package priced in two markets answered **one** price and the buyer's own market
  was charged the global one — money, shipped at P79, invisible because every test priced a package
  once (q681; read raw rows through `manager.query` and construct the two-price state in a test).
  A **key added to a catalogue is not added to the console that explains it** unless somebody does
  it (`ads.organizer_boosts_max` was missing from `EXPLAINED_KEYS`). And a **bearer link whose route
  needs a session** is the one that is _not_ public: the proxy carries the recipient through sign-in
  and back with the link unspent (reading never spends it), a **401 is the session rather than the
  link** and gets its own sentence, and the token now rides `/login?next=` — so that page sets
  `referrer: no-referrer` (q683). When a pending line names a surface an earlier decision has
  already refused — a group editor may not spend the organizer's money (q660) and the group console
  has no per-event screen (q657) — **build nothing and record why** (q682) rather than inventing a
  console no document names. A console for a catalogue that **ships empty** goes in even inside an
  unbuilt section (the Money precedent, pinned by `nav.test.ts`'s `builtOrphans`), because a feature
  nobody can turn on is a feature nobody has; it asks the **read** permission its routes ask, draws
  its forms on the **mutating** one, and reuses the sibling console's price-line parser rather than
  a second copy of one format.
- **A callback that fires per frame, a second credential at one subject, and a card that stays in
  the browser (`apps/mobile` Boost, Instant Match, recommendations, TASK-087f).** A **native
  callback is not a press**: `onBarcodeScanned` fires many times a second while a code is in frame,
  so the screen arms once and disarms **synchronously in a `useRef`** before it sends anything — a
  state update scheduled by the first frame has not landed by the second, and twelve `POST`s of one
  code answer the person holding it with somebody else's `code_used`. What counts as a candidate is
  the **owner's own** shape check (`looksLikeDatingCode`, the regex the service applies before any
  lookup), and anything else is **ignored in silence**: a scanner that complained about every poster
  in the room would be unusable. A **second credential at one subject** shares the drawing and never
  the component's name: `CodeQr` takes a **required** `label` with no default, so a caller must say
  which of the door code and the dating code it is showing, and each keeps its own screen and its
  own words. Both mint on a **button**, never on focus, because asking again replaces the hash and a
  screen that minted on return would kill the code in somebody's hand. **The card stays in the
  browser** for the third time (q474, q656, now q688): a route that answers a Stripe client secret
  needs an SDK this app does not carry, so the screen draws **no purchase form at all** — two forms
  for one purchase, one of which cannot finish it, is worse than one — and everything that needs no
  card (the catalogue, the statuses, Cancel) stays native and ungated. A **link a person shares is
  the `https` one**: a `jeiger://` URL in a friend's messaging app is an unclickable string for
  everybody who has not installed the app, which leaves `appUrl` with no caller on any surface
  (q686). A **screen gated by a service-asked flag asks the flag itself** (P87e's rule, second
  sighting) and says so when it is off rather than vanishing. **State what a device proves and what
  it cannot, in both files**: an emulator's camera cannot be shown a QR and no back door may be
  added for one, so the frame rule is a mutation-checked Jest test and the device proves the
  permission, that `CameraView` **mounts** (`expo export` proves a bundle, not a runtime) and that a
  typed code writes `origin = 'event_qr'` with zero `dating_swipes`. A permission string is **one
  string for every use** — a sentence naming only the selfie, on a build that also scans a stranger's
  code, is a promise the app does not keep. Four harness facts cost an hour between them: RNTL 14's
  `render`, `fireEvent` and `act` are **all async**, and an unawaited `render` reads as "`render`
  function has not been called"; a **`jest.mock` factory runs before the file's own `const`
  initialisers**, so `router: mockRouter` freezes `undefined` and every `router.push` is a TypeError
  — delegate through an arrow instead; `isOrganizerEvent` is `'state' in view`, so a fixture's role
  name proves nothing; and **Expo Router's typed routes are a git-ignored generated file**, so a
  route literal naming no screen compiles in CI and fails only where the dev server has run (q687).
- **A sender over people other modules own, and a throttle PostgreSQL counts (`modules/notification/broadcasts`,
  TASK-088a).** When a feature must address **people whose rows belong to other modules** (a group's members, an
  event's RSVPs and queue), the sender owns a **registry** (`BroadcastAudienceRegistry`, a dependency-free provider
  of the `@Global()` owner so every composition root resolves it) and each owner registers a **source**: exists?
  may this account address it? count, keyset `page` on the account id, `among` for a hand-picked list, and its own
  export columns. An unregistered subject is a 404 and a throwing source propagates — sending to the people a
  source _said_ were there beats guessing nobody or everybody. The owner's **authorization rule travels with the
  source** (`permission.group.broadcast` at the group, `EVENT_RSVPS.roleOf` at the event), so the sender reads no
  role. A **sliding-window limit that must neither fail open nor closed** is counted from the feature's own rows
  under **two advisory locks in a fixed order** (sender, then subject), decided by a pure contracts function whose
  `resetsAt` is proved to be the _first_ instant one more fits; the concurrency test asserts the row count and was
  mutation-checked (7 of 10 got through without the lock). Campaign figures come from the sender's own tables, and
  an inbox copy is found by its **deep link, not its notification id** — `trigger` mints a fresh id per call, so a
  retried page would lose the count. An export of people is **quoted and made inert for a spreadsheet**
  (`csvCell`) and carries **no address** unless a document names the consent. Two facts only a live `api-core`
  found: `class-transformer` gives a DTO an **own `undefined` property** for every optional field, which a
  `.strict()` zod parse refuses — hand zod a plain object built from the fields that were sent (`audienceOf`); and
  `CODE_BY_STATUS` had no 422, so every rule refusal in twelve modules said `internal_error` (q695).
- **A board over another module's vocabulary, and a count a lock protects (`modules/social/forum`,
  TASK-088b).** When a feature names "categories" and "cities" and no document lists any, it is filed
  under the **platform's** taxonomy and geo, checked through `CategoryService`/`LocationService` at the
  write and never joined: a second list beside the taxonomy drifts from the one everything else uses, and
  the admin's "taxonomy" becomes a **read** of which ones are in use (with `null` names where a row stopped
  resolving) rather than an editor. A category filter walks the tree in a pure contracts function
  (`forumCategoryScope`, swept against "walk the parents") and falls back to the category alone when the
  tree cannot be read. A flag that **stops new posts only** is asked at the acts that begin something, for
  the **subject's** country (the thread's city, not the writer's), and refuses with 403 `flag` rather than a
  503 whose message the error filter strips. A count **recomputed by subquery** is only right under the
  parent's row lock: with it removed, ten concurrent replies left `reply_count = 2` — each transaction
  counted before the others' rows were visible — so the concurrency test is the lock's only witness and is
  mutation-checked. A surface with **no second reader** (§19's Business column "—") files with trust alone,
  under the `CASE_ENTITY_TYPES` name the feature map already gave it (`talk_post`), and a removal listener
  tries the id against each table it owns.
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
- **A composer over a throttled, service-flagged send, and two things only two browsers found (`apps/web`
  and `apps/business` broadcasts, TASK-088d).** A composer is built from **a rules read on the owner**
  (`GET /broadcasts/rules`: the flag as `open`, the configured lengths, both windows), never from the
  contracts' wire ceilings — 120 characters configured under a 300 ceiling is P83d's trap waiting. A
  module's structured refusal rides in the envelope's **`details`**, not its top-level `fieldErrors`,
  so the reader that maps `details.fieldErrors` (`field` → `path`) and the 429's `resetsAt` lives in
  contracts beside the throttle (`broadcastFieldErrorsOf`, `broadcastThrottleOf`), and a wait is
  **worded by units that are not zero** (`broadcastWaitUnits`: "24 hours", never "24 hours 0
  minutes"). An audience of **0** disables Send with a sentence instead of offering a 422. The
  idempotency key belongs to the **message**: reused on a retry of the same words, replaced when the
  audience or the copy changes. Two facts a browser run found: under `cacheComponents` a page's
  `notFound()` **arrives after a streamed 200**, so a spec asserts the "Page not found" heading, never
  the status; and **WebKit can leave a controlled input empty after `fill()`**, so a spec that sends
  what it typed fills through `expect(...).toPass()` and reads the value back first.
- **A composer that must survive its own refusal, and a same-page write (`apps/web` Talk, TASK-088e).**
  **React 19 resets a `<form action>` once the action settles — a refusal included** — so the answer that asks
  somebody to try again empties what they wrote: the e2e saw a thread refused for the daily allowance come back
  with a blank title, and once the title was held in state, with its **category** back on "Choose…", because a
  reset `<select>` is not restored from React state. A form whose refusal is expected (an allowance, a flag, a 422) dispatches from **`onSubmit` in a transition** (`useForumForm`: `preventDefault`, `new FormData`,
  `startTransition(() => dispatch(data))`), keeps `action` for a browser with no JavaScript, holds its fields in
  state, and takes `pending` from `useActionState` — `useFormStatus` only sees a submission React dispatched. A
  write the **current** page shows (an edit, a withdrawn reply) calls **`refresh()`** from `next/cache` rather
  than rebuilding the URL to `redirect()` to (its `?offset=`, a `#reply-…` anchor); a write whose result is
  **elsewhere** still `redirect()`s. Where the rules are **per place** (the flag and region-scoped lengths),
  the composer page asks for the place first and reads the rules for it, rather than drawing a form bounded by
  lengths from nowhere. A refusal is named by **one contracts function over status and `details.reason`**
  (`forumRefusalOf`), which never guesses a 403 it does not recognise to be the flag; a module's 422 field
  errors are read by the generalised `detailFieldErrorsOf`. Two things the API decided that a surface must not
  paraphrase: a withdrawn **reply is deleted** (flat replies have nothing hanging off them), while a withdrawn
  **thread** stays a tombstone if **any** reply row exists — so "has replies" is the replies read's `total`,
  never the thread's published-only `replyCount`. And the old WebKit rule held a third time: a `fill()` on a
  **required** field WebKit then empties blocks the submit silently — every spec fill reads its value back.
- **A console over rows the platform owns, and a name frozen at send (`apps/admin` official events and Talk,
  `apps/web`, TASK-088f).** P55 built the Events consoles read-only because every event had an owner; an
  **official** event's owner is the community team, so its console **writes** — and draws each lifecycle control
  from the transition table plus the service's own extra guards, over the server's `now`
  (`officialEventActions`: archive only once ended, delete only a draft), swept for every status. Two reads for
  two viewers: the summary from the admin row (the Read-only Auditor sees the page, no control), the edit form
  from the entity's **own** organizer view parsed with the organizer schema alone — a public body would be a
  form that writes blanks over fields it was never shown. A moderation screen for **one row in any status** needs
  a narrow admin read on the owner (`GET /admin/forum/threads/:threadId`): the public read answers `published`
  only, and the thread an appeal is about is the removed one. **A name frozen on a row at send cannot be hidden
  by a page**: `sender_name` rides the push and the inbox copy too, so "present the platform, not the staff
  member" is decided **at the send**, through an optional hook on the registry the sender already asks
  (`BroadcastSubjectDescription.sentAs`), while `sender_user_id` keeps who pressed Send. When a kind becomes
  staff-only, **every consumer list built from the catalogue must shrink with it** — `/events/new` kept
  offering `community` (and `template`) from `EVENT_TYPES` after P88c refused both, so the list is now a
  contracts constant (`CONSUMER_CREATABLE_EVENT_TYPES`) and the organizer controls drop Publish and Copy for
  the kind. A column that "confers nothing" still opens **every door keyed on it**: an Event Boost is bought by
  `organizerUserId` alone, so the staff member who created an official event could promote the platform's event
  on their own card until `assertOrganizerOwned` refused the kind — grep for every check on the column, not
  only the ones the earlier task changed. Admin forms whose refusal is expected dispatch from `onSubmit` (P88e's rule holds in every app);
  and after a same-page redirect the previous render stays mounted and hidden, so every e2e locator on a
  decided row is `.filter({ visible: true })`. A panel that explains rules through another console's permission
  tells a moderator "you do not hold the permission" — honest, and worth a question (q708) when the people
  it hides the switch from are the ones who run the feature.
- **A second client over a forum, and the screen a push lands on (`apps/mobile` Talk and broadcasts,
  TASK-088g).** Before writing the phone's copy of anything the web decided, ask P56's question of every
  helper in the web's `lib/*-view.ts`: a **tree walk** (`categoryOptions`), a **note rule**
  (`requiresNote`) and a **subject link** each could decide differently in a second copy, so each moved to
  contracts (`forumCategoryOptions`, `forumReportNoteRequired`, `broadcastSubjectPath`) and the web
  re-exports them under its old names — one move, no call site touched. Wording stays per surface: the
  phone has no message catalogue, so its sentences are the web's English and `forumProblemOf` is held to
  `forumRefusalOf` by a **sweep that builds one answer per refusal** and asserts a sentence of its own,
  not by a test that pins the list. A **path a push carries is a contract with a file**: the screen for
  `BROADCAST_DEEP_LINK_TEMPLATE` is `app/broadcasts/[broadcastId].tsx`, and a test resolves the template
  through `pathFromDeepLink` and asserts the file exists, because Expo Router's typed routes are not
  checked in CI (q687) and a moved file breaks every push silently. A **route file exports its screen and
  nothing else** — parameter readers go in `src/lib/forum-routes.ts`. A **rule read per place** is state
  **tagged with the input it answers for** (`{ cityId, rules }`, drawn only when the tag matches) rather
  than reset inside an effect — the `set-state-in-effect` lint is right, and a stale answer for the
  previous city is never drawn. A phone form has no `<form action>` to reset it, so **a refusal keeps
  every field for free**; the thing to get right is a sheet that stays open on failure. An **appended
  list re-read after a write** asks for what it showed plus one (`forumRepliesUpTo`: the first page gives
  the total, the rest in parallel, deduplicated by id). A broadcast's recipient row is written by
  **`api-worker`'s fan-out**, so a Detox spec that sends one waits for that row (`awaitBroadcastRecipient`)
  and names the worker in its error, or a missing worker reads as the stranger's 404. And a tooling trap:
  **`node -e "…"` in Bash substitutes every backtick**, silently deleting code spans from comments and
  template literals — write the script to the scratchpad and run it.
- **Figures fifteen modules own, one fact table, and nobody on a row (`modules/analytics`, TASK-089a).** A read
  model **fed by many owners is a registry the owners contribute to**, never a service that reads their tables:
  `AnalyticsSourceRegistry.register({ name, factsFor(from, until) })` in each owner's `onModuleInit`, one grouped
  query at the finest grain, handed to the pure `analyticsFactsOf` so every platform total equals the sum of its
  subjects by construction. The nightly pass **validates each answer against the contracts catalogue** (a source may
  write only its own metrics, subjects, dimensions and units — mutation-checked) and **replaces** that source's rows
  for the bucket in one transaction; a **run table keeps the last success** and records a later failure beside it,
  so a failing owner reads as stale (`null`, listed in `coverage`), never as zero, and a catalogued source nobody
  registered in the process is a recorded failure rather than silence. A **level** (members, MRR, live
  subscriptions) is computed **as of the end of that day** from the rows' own timestamps — "now" stamped onto every
  recomputed day is the bug. A per-person figure the platform must not keep a record of (DAU/WAU/MAU) is a **Redis
  HyperLogLog per UTC day** — it answers "how many" and cannot answer "was this account active" — so no analytics row names
  anybody and **no erasure contributor exists**, which the tests pin. A **public beacon** accepts no client time,
  region, account or referrer (waived `beacon`). **An integration suite over many owners applies every migration**
  by importing each file in `src/migrations` rather than hand-listing classes (P57/P86c's drift), and runs every
  source's SQL against that schema — the one proof a unit test with canned rows cannot give. Two facts only the live
  walk found: **a registry that throws on a duplicate name can take a worker down at boot**, because a dynamic
  module may be instantiated twice in one root (`api-worker` builds `GameModule` twice, q717) — warn and replace,
  `DataRightsRegistry`'s posture; and a Cassandra `USING TTL ?` bound per write is verified with
  `SELECT TTL(<regular column>)`, since a row whose regular columns are all null has nothing to ask.
- **A read model drawn on two consoles, and a beacon whose only effect is a row (`apps/business` Analytics,
  `apps/web`/`apps/mobile` beacons, TASK-089b).** What every surface must agree about in a dashboard — the range
  ("N UTC days ending **yesterday**", the API's own default), how a rate or money is written, which sources a gap
  names — is `@jeiger/contracts`' `analytics-presentation.ts`, and the one component that draws the response is
  shared by the business and group consoles. **Unmeasured is drawn, not zero**: a `null` total is a dash and a
  sentence, an uncomputed day a dashed tick (`BarChart`), a ratio nothing can divide a dash and why. A capability a
  download is behind (`analytics.pro`) is asked with `can()` **before drawing the link** — a 403 on a download
  lands somebody on plain text — and the refusal is worded by the step. A cell on the **shared default plan** is
  every account's, so an e2e sets it for the one test that needs it and restores what it found. A beacon is **one
  pure queue in contracts** (`AnalyticsBeaconQueue`: a view once per visit, every click, bounded, refused shapes
  dropped) flushed at the platform's page hide (`visibilitychange`/`pagehide` + `sendBeacon` through a same-origin
  BFF that forwards the edge headers; `AppState` background and screen blur on the phone), a visit forgotten **a
  tick after** its effect's cleanup so React's double mount is one visit, and the platform travels as a **named**
  client field (`platform`), never a header bag. Its only observable effect is a Cassandra row, so the e2e reads
  the row (`cqlsh` in `jeiger-local-cassandra`) and is mutation-checked by removing the flush. Where a visit came
  from rides the link (`?via=`, `withTrafficSource`), and nothing about a referrer beyond "was it this origin".
  Three things only a device and a live stack found: the phone parsed `GET /businesses/:slug` with the **stored-row**
  schema, so every listing failed on the phone (P51's drift, sixth sighting — a narrow `ListingSchema` of the
  public projection, pinned by a test holding a real response); Detox **must disable synchronization** around a tap
  that hands off to another app, or it waits for a backgrounded app to go idle; and a Python patch that inserts
  non-ASCII text must open files with `encoding='utf-8'` — the default on this machine is cp1252, and Turbopack
  then refuses the file as invalid UTF-8.
- **A console for a read model that names nobody (`apps/admin` Analytics, TASK-089c).** When nine screens differ
  only by which row of a catalogue they draw, they are **one table** (`lib/analytics-consoles.ts`: label,
  dashboard, description, whether it narrows to a subject, its "who led" lists) swept against the nav
  children and the dashboard catalogue in both directions, and each route file is the table's row named. A
  dashboard §40 gives no node is drawn **below** the page that already owns the subject (masonry on Card
  Actions), never as an invented child. A ranking that answers ids only is named from the **owners' public
  reads** — what a visitor sees — and an id no owner publishes says so rather than borrowing privilege to
  find a name. Every label a screen shows for a catalogue key (sections, sources) is a table the test holds
  to the catalogue, or a new key ships as a bare slug. A page that reads the clock (`new Date()` for "ending
  yesterday") before anything dynamic fails `next build` prerendering — `await connection()` first, or read
  `searchParams` before the clock. And when a pending line promises a feature the new module **must not**
  provide (a cohort is a list of people; analytics names nobody), re-point the placeholder at an open
  question rather than build it or leave the wrong task named.
- **Editorial documents, a rule about viewers, and telling every pod (`modules/cms`, TASK-090a).** Things an
  editor writes that share one life (draft → publish → live) are **one table with a `type` and a `key`** and a
  `.strict()` body schema per type in contracts (`CMS_BODY_SCHEMAS`), with **append-only revisions by trigger**
  where somebody may later need to know what a version said (a legal text they accepted). **Publishing is one
  statement**: a CHECK like "a draft has no version" is evaluated per statement, so "allocate the version, then
  go live" was refused by the real database — found only by the integration suite, never by a fake store. A
  page body is **typed blocks, never HTML**, so no surface needs a sanitiser. "Menus for logged-out, member,
  organizer and Pro" are **rules on items**, decided by one pure function over facts the server establishes
  (`cmsVisibleTo`: AND across, OR within, unanswerable does not match), resolving plans and flags **only when a
  rule asks** and hiding the item when they cannot be read. **A cache that lives in each server's memory is
  invalidated on every server**: after commit, a job POSTs the tags (one contracts function, `cmsCacheTagsFor`,
  so sender and receiver cannot spell them twice) to **every address the host resolves to** (a headless
  Service), keeping the name as Host, HMAC-signed with a timestamp (`@jeiger/contracts/cms-crypto`, a subpath so
  the browser barrel never pulls `node:crypto`); unconfigured is a no-op, a pod that does not answer fails the
  job. An acceptance of the current version is checked under a **shared** lock (it must not race a publish, and
  ten thousand acceptances must not queue behind one another), and a concurrency test **forces the overlap**
  with a store that pauses between read and write — the plain `Promise.all` version passed with the lock
  removed. A module another root needs only part of is **split along the deployables** (`CmsDataModule` in both,
  `CmsModule` importing `FeedModule` in `api-core` alone).
- **A cache another deployable invalidates (`apps/web` CMS, `infra/helm`, TASK-090b).** Everything that decides
  whether a read is shared goes in one file (`lib/server/cms.ts`): a **cached** read is anonymous, tagged with the
  tags the sender computes from one contracts function (`cmsCacheTagsFor` ↔ `cmsCacheTag`), and keyed on every
  fact its answer depends on — a signed-out menu can be country-gated, so the edge's `cf-ipcountry` is read
  **outside** the `"use cache"` scope, passed in as an argument and forwarded as that header; a **per-viewer**
  read (a signed-in menu, announcements, `/me/legal`) is React `cache` and never `"use cache"`. A 404 is cached as
  `null`; any other failure **throws out of the scope** so nothing is cached, and the caller picks the fallback
  (a never-published menu draws the built-in one). The receiver is a route handler that **refuses when its secret
  is unset** (503, so the sender's job retries visibly), verifies the **raw bytes**, admits only its own tag
  prefix and calls `revalidateTag(tag, { expire: 0 })` — `updateTag` exists only in Server Actions, and `'max'`
  would serve the replaced text once more. `export const runtime` **fails `next build` under
  `cacheComponents`** although the docs page for it says nothing (Node is the default). A per-pod cache needs a
  **headless** Service (`headless: true` → `<name>-pods`, `clusterIP: None`) or the push reaches one pod; check
  the NetworkPolicy you think you need against what already admits the path (`allow-intra-namespace` did) and
  pin that in a test instead of adding a no-op policy. Locally, name `127.0.0.1`: the worker posts to every
  address a name resolves to and the standalone server binds IPv4 only. The e2e drives the API routes the
  console will call (never `psql`, which skips the queue job under test), **unpublishes shared singletons in
  `afterAll`** (a live `web` menu replaces every other spec's header), restores a flag to the state it read,
  and is mutation-checked by stopping `api-worker`: the second revision must then never arrive.
- **An editor over a typed document tree, and a console that uploads (`apps/admin` CMS, TASK-090c).** When §40
  names more screens than the API has types, **one pure table maps nodes to (type, kinds)** (`lib/cms-consoles.ts`)
  and every node draws the same list/new/document screens with its row; a test holds the kind splits to the
  contracts vocabularies in **both** directions, and the owner gains the **narrow read** that lets each node page
  its own rows (`?kind=`, `draft_json->>'kind'`) rather than filtering someone else's page. A body that is a tree
  (locales × blocks × items × visibility) is **React state posted whole as one JSON field**, parsed by the action
  with the same contracts schema the API applies; the API's field names (`draft.items.2.labels` from a save,
  `items.2.labels` from a publish) are **reduced to body paths** and drawn on the control or row that holds them,
  with a list above the buttons for errors on a closed language tab — never lost. The pressed button travels as
  the submitter (`new FormData(form, submitter)`), and the editor is keyed on `updatedAt` so a redirect remounts
  it while an upload's `router.refresh()` does not. A draft that no longer parses opens as **JSON with the
  reasons**, not a crash. A console that must upload gets **one BFF bound to one owner type** (`cms`), bytes
  forwarded untouched (`rawBody`), CSRF by header — and the picker offers the document's **own gallery**, so a
  picture is always uploaded against a row that exists. Three things only a browser found: `getByLabel` matches
  **`aria-label`s too** (a row's "Move block 1 (Question and answer) up" button made `getByLabel('Question')`
  ambiguous — use `exact`); **zod's union error is "Invalid input"**, useless under a link field, so a union an
  editor fills carries its own `error`; and a link check cannot grep a page for the not-found text, because every
  RSC payload embeds it and an unknown route answers **200** — render each link and read its `h1`. `Date`
  parses nearly anything (`"not a date:00Z"` is a date in V8): a `datetime-local` value is checked against its
  exact shape before it is converted.
- **Consent as a family, a population as a filter, and an address that leaves identity for one caller
  (`modules/notification/campaigns`, TASK-090d).** When a message may only go to people who **agreed** to it,
  consent is a notification **family** (`NOTIFICATION_OPT_IN_CATEGORIES`) decided by **one pure rule**
  (`notificationPreferenceAllows`: transactional ignores toggles, an opt-in family needs consent **and** the
  channel) that the dispatcher asks per recipient per channel — so an opt-out between page and send is
  refused and logged. Grep for the flag you think decides it: `marketingOptIn` had been stored and rendered
  since P09 and **no send path read it**. A population that belongs to two modules (consent here, homes in
  profile) is paged from the **smaller, owned** set (consenters, empty by default) and narrowed by the other
  owner's **filter port** (`PLACE_RESIDENTS.among(place, ids)`: walk each home **up** the tree, bounded by the
  page × depth, never a country's subtree), which cannot enumerate anybody. An **account's own address**
  leaves identity through a closed port with **one caller** (`ACCOUNT_CONTACTS`: verified, active), resolved in
  the process that holds the keys (`api-worker`), never `notification-worker`. A per-subject window is an
  advisory lock + the broadcast throttle's pure decision, proved by a store that **pauses between read and
  insert** (five overlapping sends → one; without the lock, five). A literal CHECK over a catalogue is
  re-created in the watched `${list(X)}` form when it first has to widen. And **the live walk found the gap
  fakes hide**: registration creates no `profiles` row, so an account with no onboarding has no home and is in
  no place — seed a profile, as onboarding would, before believing an empty count.
- **A composer over a mass send, and a consent screen that stops promising (`apps/admin` Campaigns, `apps/web` and
  `apps/mobile` settings, TASK-090e).** A composer whose place is chosen **inside** the form asks its live count
  through a **read-only Server Action** (the route's own read permission), because a navigation to re-read it takes
  the words with it; a search that must navigate (the city search) goes **above** the form and says "search first".
  **Send is offered only from a preview** that re-reads the count, never at 0, and the Idempotency-Key is minted
  **in the submit handler** (a ref read during render is a lint error) and kept while a fingerprint of words,
  channels and place is unchanged. A module refusal gets **one contracts reader over status and
  `details.reason`** (`marketingCampaignRefusalOf`), and a throttle whose scope no earlier reader knows
  (`place`) gets **its own schema** rather than widening the broadcast one. Each refusal says whether anything
  was sent. A settings row stops drawing a switch that **decides nothing** (the six families' `marketingOptIn`)
  and a channel **no template in the family uses** (`notificationFamilyChannels`, derived from the catalogue),
  but **submits the stored value back unchanged**, so saving one row never rewrites a column its owner cannot
  see. Prove that with `new FormData(form)` in the unit test and mutation-check it. Two browser facts: a
  `<label>` that wraps its hint makes the hint part of the **accessible name** (`getByLabel(…, {exact})` fails,
  and so does a screen reader) — label by `htmlFor`, hint outside. A `DataTable`'s **sr-only caption** repeats
  its panel title, so `getByText(title, {exact})` is a strict-mode violation — assert the heading by role. And
  a spec whose proof is a worker's write (the inbox) is **mutation-checked by stopping that worker**, with a
  test timeout longer than its poll.
- Money: integer minor units; every charge resolves via `fee_schedule` (partner > plan > region > global,
  effective-dated); every movement is a `transactions` row; coins in append-only `coin_ledger`; no card data
  touches JEIGER (Stripe Elements / store billing). Webhooks signature-verified and idempotent.
- Invitation links: single-use signed tokens, hashed at rest (`invite_token_hash`), expiring
  (`event.invite_expiry_hours`); form submissions bound to token + participant ID.
- `admin_audit` and game/ledger logs are append-only. Idempotency keys required on payment/invitation endpoints.
- Background work → BullMQ processors with idempotency + retries (settlement, reminders, forfeit resolution,
  indexer, nightly quota reconciliation, 28-day soft-delete → hard erasure across all stores). Extend
  `JeigerWorkerHost` and enqueue through `QueueService.add()`: that is what supplies the shared retry,
  retention and dead-letter policy, and passing an `idempotencyKey` is what makes a redelivered event
  enqueue once.

## Real-time — Colyseus RPS (`apps/game`, PDD §9)

- `RpsRoom` keyed by `gameId`, `maxClients = 2`, joined with short-lived room JWT; commit-reveal
  (`sha256(pick||nonce)`), server validates reveals; cycle deadlines live in Postgres `rps_cycles` + Redis
  TTL and a BullMQ delayed job resolves forfeits with no client connected — the room is a view, not truth.
- `allowReconnection(client, 300s)`; state rehydrates from DB. Outage beyond `rps.outage_grace_minutes`
  falls back to `FIFTY_FIFTY` so event confirmation never blocks. Clients never compute results.
- Virtual goods: compliance guard rejects any item with cash-out semantics; coins non-transferable.

## Frontend — Next.js 16 App Router (`apps/web`, `apps/business`, `apps/admin`)

- Server Components by default; `"use client"` only for interactivity (masonry, forms, R3F scene). Data
  via Server Components/Route Handlers; mutations via Server Actions with zod input validation and an auth
  check inside the action. Client gating calls the same `can()` SDK decision (upgrade prompt vs hide).
- `proxy.ts` (not `middleware.ts`) for auth redirects and header hardening. Cache with `"use cache"`,
  `cacheTag`/`cacheLife`; revalidate with `revalidateTag`/`updateTag`. Turbopack + React Compiler on.
- Cookies `HttpOnly; Secure; SameSite=Lax` set only by API/BFF; CSRF token on cookie-authenticated mutations;
  only `NEXT_PUBLIC_*` reaches the browser; `taint` server-only data.
- User content rendered through React (auto-escaped); rich text sanitized (DOMPurify) before any
  `dangerouslySetInnerHTML`; `next/image` with explicit `remotePatterns`. WCAG 2.1 AA; every card action labelled.
- Tailwind + shadcn/ui; typed routes; route groups `(consumer)` `(dashboard)` `(admin)`; i18n per region
  (timezone, currency, language). Vitest + Testing Library; Playwright e2e.

## Mobile — React Native / Expo (`apps/mobile`)

- Tokens/PII only in `expo-secure-store` / `react-native-keychain`, never `AsyncStorage`. SSL pinning in prod;
  Hermes on; ProGuard/R8; biometrics fall back to device passcode without exposing credentials.
- Deep links `jeiger://` + universal `https://jeiger.app/…` for invitations and Play buttons. Store receipts
  validated server-side; entitlements updated on webhook. R3F via `expo-gl`, 2D fallback per `rps.render_mode`.
  Detox for e2e.

## Media & upload safety (MED-*)

- Multipart only with size limits; validate **magic bytes** (never extension/MIME header); `sharp` with
  `limitInputPixels` + dimension cap against image bombs; strip EXIF; re-encode to WebP/AVIF; video
  transcoded in a worker; private S3-compatible buckets + CDN with signed URLs; moderation pipeline
  (Private Detector / Review-Before-Send) runs before content persists or sends.

## Security & infrastructure (non-negotiable)

- No hardcoded secrets — env/`ConfigService` only; `.env*` git-ignored; rotate on suspected leak.
- Validate every boundary; deny-by-default auth; least-privilege DB roles per deployable; PII column-encrypted
  and log-redacted; sensitive dating fields region-gated and privacy-flagged; age gating enforced server-side.
- Cassandra `PasswordAuthenticator` + role-scoped keyspaces; Redis `requirepass` + `protected-mode yes`;
  Postgres TLS, per-app roles, no superuser from apps. No data store is ever internet-exposed.
- Docker: multi-stage, `USER node`, read-only FS where possible, pinned digests, no secrets in layers.
- Kubernetes (Contabo, namespaces `prod`/`staging`): Sealed Secrets or Vault, NetworkPolicies (only
  api/worker/game pods reach data stores), resource limits, non-root securityContext, PDBs for API and game,
  HPA on CPU + queue depth. Helm rolling deploys; migrations as pre-deploy jobs; new capabilities ship
  behind flags defaulting off. VPS UFW: only 80/443 open to the world, **plus 6443 for the Kubernetes
  API** — GitHub-hosted runners have no stable egress addresses, so the API is defended by anonymous
  auth off, an OIDC authenticator admitting one repository's `deploy.yml`, and namespace-scoped RBAC
  rather than by a firewall (ADR-046 §3, PRD §12 q201). No data store is ever internet-exposed.
- `pnpm audit` in CI; no unresolved high/critical advisories.

## Testing & quality gates (PDD §18)

- Unit (Vitest): apportionment engine (property-based: shares sum to 100%, rounds ≤ max), `can()` resolver,
  fee resolver, event/proposal/RPS state machines (every transition).
- Integration (Testcontainers: Postgres, Redis, Cassandra, OpenSearch): invitation token expiry,
  counter-proposal loop to max rounds, RPS commit-reveal with forged reveals, settlement in Stripe test mode.
- Contract: OpenAPI schema tests for public API tiers. E2E: product → Date Event → RPS → confirmed (Playwright
  web, Detox mobile). Load: masonry pagination, 1,000 concurrent rooms, notification burst (k6).
- Coverage floor 80% on `apps/api`; lint (oxlint) + typecheck clean; no `any`, no `@ts-ignore`.

## GitHub Actions (`.github/workflows`)

- `ci.yml` on push/PR: pnpm install (cached) → lint → typecheck → unit → integration (service containers) →
  build → `pnpm audit` → Docker build (no push). Turborepo remote cache.
- `deploy.yml` on a `v*` tag: build & push to GHCR (SBOM + signed provenance) → Helm upgrade into staging
  → smoke → prod behind a required reviewer. **`docs/RELEASE.md` is the procedure and ADR-046 the reasoning.**
  Its logic is `infra/release/*.sh` so a rollback can be run by hand; the three web images are built **per
  environment** (`NEXT_PUBLIC_*` is baked in by `next build`) while the other five are promoted unchanged;
  a prerelease (`v0.1.0-rc.1`) never reaches production; the cluster is reached with a GitHub OIDC token and
  **no kubeconfig exists in any secret**; and the smoke suite — not Helm — decides the rollback, which is why
  **a migration must be backward-compatible with the release before it** (`helm rollback` runs none).
- Secrets via environment secrets / OIDC; actions pinned by SHA; least-permission `permissions:` per job;
  Dependabot weekly for actions and packages.

## Absolute prohibitions

Never: commit secrets · `*` CORS · tokens in AsyncStorage/localStorage · string-built SQL/CQL · root containers ·
skip `whitelist`/`forbidNonWhitelisted` · float money · mutate audit/ledger/game-log rows · trust client game
results or prices · plan/region conditionals in client code · mark a task complete without evidence ·
install anything but the latest stable · guess an API instead of verifying it.

## Task files

`Pending_Tasks.md`: `- [ ] TASK-### · PRD IDs · scope · acceptance`.
`Completed_Tasks.md`: `- [x] TASK-### · date · PRD IDs · files · verification`. Update both after every task.
