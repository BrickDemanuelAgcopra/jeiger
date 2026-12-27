---
paths:
  - 'apps/api/**'
---

# API platform: infra, config, flags, notifications, identity, RBAC, modes, event bus

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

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
- **Experiments (`modules/flags/experiments`, TASK-105a, ADR-160).** An arm is read through
  `ExperimentsReader` (`assignmentFor`/`expose`, exported by the `@Global()` `FlagsModule`), and
  `null` means "render the status quo". A new experiment _place_ is a catalogue entry in
  `EXPERIMENT_SURFACES` (its flag, its arms with the control first, its goals) shipped with the code
  that reads the arm; an experiment is an admin row on it. **The surface flag is the cohort gate** —
  never add an audience check of your own beside it. Call `expose()` where the arm is actually shown
  (the server recomputes the arm; a client never states one), and never branch on an arm returned by
  `assignments()` without exposing it, or the results count people who never saw the change. A new
  goal is a handler on `ExperimentConversionsConsumer` that knows whose conversion the event is. A change to
  part of a flag's record (one id into `targeting.cohort`) is `FlagsService.update(key, mutate, actor)`,
  which reads and writes under the row lock (TASK-105b).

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
  credentials exist; SMS is Telnyx in production (unavailable without its keys, ADR-175) and a console sink everywhere else. `api-core`
  triggers, `notification-worker` delivers: `NotificationModule.forRoot({processors})` is the split,
  and its `BullModule.registerQueue` is what makes a `@Processor()` an actual BullMQ worker — without
  it every job waits forever and nothing says so.
  **An alert to a business's members (TASK-309):** recipients are `permissionHoldersAt(rbac, permission,
businessId)`, the link is one of `DASHBOARD_DEEP_LINK_TEMPLATES`. **A new variable in live copy takes two
  releases:** the renderer is strict and `helm rollback` runs no migration, so ship the sender first and
  the migration that uses the variable in the release after.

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
- **A blocking read owns its connection (`infra/event-bus`, TASK-072 follow-up, PRD §12 q432).** Redis serves one
  connection's commands strictly in order, so anything parked on `BLOCK` delays every command queued behind it.
  `EventBusRegistry` gives **each consumer a `duplicate()` of the `streams` connection** (the publisher already had
  one): 23 consumers sharing one socket had made a domain event wait 3.5–6 min for its listener; now it is
  milliseconds (`match.created` 98 ms after the like). Shutdown halts every loop, **disconnects each consumer
  connection**, then awaits the loops. Anything new that blocks on Redis (`BLPOP`, `XREAD … BLOCK`, a BullMQ-style
  worker) gets its own duplicate with the same `error` listener — never a shared role connection.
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
- **A saved rule over people several modules own (`modules/notification/broadcasts/segments`, TASK-100e).**
  When a definition combines facts from several owners (memberships, check-ins, interests), the vocabulary is a
  closed discriminated union in contracts and each owner registers a **resolver for its kinds** into a
  dependency-free registry (`SegmentRuleRegistry`, warn-and-replace on a duplicate): `validate` returns field
  problems only the owner can judge, bound to the rule's position (`rules.1.groupIds`), and `filter` is **handed
  candidates and narrows them** — the population is always the subject's own paged members, so no rule can
  enumerate anybody and a network's distinct audience stays distinct. A conjunction asks each rule only about the
  previous rule's survivors. A send **freezes the rules on the row** and each fan-out page re-asks them against
  live data, so an edit changes the next campaign and a departure is still respected. A resolver that feeds a
  send must **throw** on a failed read — do not reuse an advisory port that answers empty on error
  (`PROFILE_ATTRIBUTES`), or a page is silently sent to fewer people. A new controller beside one that owns
  `/:id` takes **its own path** (`/broadcast-segments`), not a literal under the other's.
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
- **A subject that spans another subject's rows, in a fact table (`modules/analytics`, `group/networks`,
  TASK-100c).** When a parent (a Pro Network) needs figures whose rows belong to three owners keyed by the
  child (`group_id` on events, RSVPs, members), **do not sum the children's facts at read time** — a person in
  three children is counted three times, and today's membership rewrites history. Add the parent as a **subject**
  (re-create the subject CHECK, the P75 rule) and let each owner tag its own rows: the module that owns the
  membership exports one per-day port (`NETWORK_ANALYTICS.networksOfGroupsDuring(from, until)`, from the
  membership's own `joined_at`/`ended_at`), each source asks it **once per day** and adds the parent to the row's
  `subjects`, and `analyticsFactsOf` fans it out, so the platform total is unchanged by construction. A figure
  about **people** across children is counted by the membership's owner over `(parent, person)` sets: the level is
  the end-of-day set, and joined/left are the **difference between the start and end sets** (`FULL JOIN`), so
  nothing double-counts and a same-day join-and-leave is neither. Prove it in the all-migrations suite with a
  person in two children, a child leaving and one joining mid-day, a parent-level row, a child in no parent and a
  second parent. **A mutation that makes the SQL invalid proves nothing**: dropping the clause that binds `$1` made
  PostgreSQL refuse the query ("could not determine data type"), which fails the test for the wrong reason — mutate
  the meaning (`AND false`), keep every parameter bound.
- **A catalogued default must be a fixed point of its own schema (`packages/contracts` config, TASK-099d).**
  `insertConfigDefaults` seeds the default **raw**, and `ConfigStore.get` parses the stored row with the key's
  schema, so a schema that **transforms** (a `.trim()`, a coercion) makes a seeded database answer something
  other than the default every unit test sees through a fake store. Host mode's `inArea` shipped as
  `" in {{area}}"` and was spoken "7:00 PMin Patio" on every seeded database. `config-keys.test.ts` now asserts
  `schema.parse(default)` deep-equals the default for every key; a sentence that needs a space gets it from
  the code that joins it, and a test of the stored path feeds the harness `parseConfigValue(key, default)`.
- **A request-wide dimension every rule must honour, read ambiently (`common/brand-scope.ts`,
  `monetization/brands`, TASK-107a, ADR-011).** When a fact about the request (its white-label brand)
  must change what **every** product rule and flag answers, do not thread a parameter through hundreds of
  call sites — one forgotten caller silently answers as the core. Resolve it **once in a middleware**
  (registered like `GeoContextMiddleware`, probes excluded) and run the rest of the request inside an
  `AsyncLocalStorage` scope (`runInBrand(slug, next)`); the few **readers** (`ConfigStore.get`,
  `FlagsService`) fall back to `currentBrand()` only when their caller named none, so an explicit value
  still wins and work outside a request (jobs, consumers, boot) is the core unless it names the brand.
  Prove it with **interleaved requests** that sleep between reads (sixty, three brands) and with a
  mutation that calls `next()` outside the scope. A dimension the client can name (a header) is a
  **storefront, not a credential**: never let it decide an entitlement or a price on its own. Look a
  per-request lookup up in **one cached snapshot**, never a key per header value (made-up `Host`
  headers would fill Redis with tombstones), invalidated after every committed write. A list of
  overrides a tenant may write is a **closed contracts list** over existing catalogue keys
  (`BRAND_OPERATOR_SETTINGS`), written through `ConfigStore.set` at the tenant's scope — no settings
  table of its own — and a tenant's feature set can only **subtract** (`brand.disabled_features`); an
  unreadable set turns every flag off.
- **Binding a person to a tenant the request names (`identity`, `commerce/ledger`, `monetization/fees`,
  TASK-107b, ADR-170).** Once a request-wide dimension a client can name (a brand header) can change
  what a **person** is charged, bind the person, not the request: a **home tenant column fixed at
  creation** by a trigger, taken from the middleware's verdict on the request context (never a header or
  body), and **one pure rule** (`sessionBrandAllowed`) asked wherever a session is opened, refreshed and
  used — the guard reads it off the row it already loads. Keep "nothing resolved" (`undefined`, the kill
  switch: binds nothing) distinct from "the core" (`null`). Refuse a sign-in on the wrong tenant only
  **after** the credentials are proved, and refuse a refresh **before** the token is spent; a flow that
  finishes later (a second factor) must carry the tenant it began on, or it is a bypass. For money, decide
  "whose tenant is this movement" with one pure rule in a fixed order (caller's answer → **the paying
  account's home** → the request's → none) and **price by the same answer you record**; keep the ambient
  fallback in the resolver for the callers that resolve their own fee in-request, and prove that path
  separately — the ledger names the tenant explicitly, so a suite over the ledger alone left the ambient
  path's mutation alive. An entity column added for the tenant breaks every integration suite that
  **hand-lists migrations** and loads that entity: split the migration per owning table so each suite
  takes only what it has.
- **A one-shot script boots its own narrow root, never a deployable's (`search/scripts`, TASK-108j).** A
  migration hook or CLI that needs a few services builds a root of **exactly those services and the stores they
  read** (`EnsureIndexesModule`), not `IndexerModule`/`ApiWorkerModule`: a deployable's root carries its
  `@Processor()` workers (which take due jobs the moment the context inits), its job schedulers (upserted on
  bootstrap) and its `@OnDomainEvent` consumers (which join their groups) — so the script's effect depends on
  what the queue held. Leave out `QueueModule`/`EventBusModule` and the dynamic module that registers the queue,
  and hold it with a `compile()` probe for `WorkerHost` instances, `DOMAIN_EVENT_DECORATOR` methods and a
  resolvable `QueueService`, run against the old root too so the probe cannot pass vacuously; the integration
  proof seeds a due job and asserts it is still `waiting` with `attemptsMade` 0.
- **A script that needs a deployable's whole registry boots that root in script mode (`infra/script-mode`,
  TASK-108o).** When the work needs what a root's modules _register_ (every search document source, every seed
  contributor), a narrow root is a second list. The sources alone pulled in ten feature modules full of consumers
  and queue users. Boot the deployable's own root instead, with `import '…/infra/script-mode/enter-script-mode.js'`
  as the **first import after `reflect-metadata`**. It is one process-wide switch, read where every module already
  goes, so nothing opts in: `QueueModule`'s `manualRegistration` (no `@Processor()` becomes a `Worker`; it is copied
  when the module file loads, which is why the import must come first, and `QueueService` throws if it did not),
  `QueueService.queueFor` (no `upsertJobScheduler`, `add` still enqueues), and `EventBusRegistry` (no group, no
  loop). Prove it by **importing the real script in an integration test** (its top-level code is the run). Assert
  its own output line so an empty boot cannot pass, then delete the switch import and watch it fail. Clear every
  consumer group first, or groups another file left make "none joined" vacuous. `test/infra/script-mode.test.ts`
  holds which files may import the switch.
- **A store that half-implements an API: capture it, replay it, and ask the world (`infra/storage`, TASK-108m).**
  Before deciding how to read a vendor's answer, **run the pinned image, provisioned the way the data plane
  provisions it, and capture the raw status, headers and body with the deployable's own credential**. Staging's
  `Unknown` was a body-less 403 that root never sees. Keep the capture beside the test and **replay it byte for byte
  through the real SDK client** (a `requestHandler` answering from the file), so the SDK's own naming is under test.
  **A negative from a half-implementation is not evidence**: MinIO says `IsPublic FALSE` of a public bucket. Believe
  its "public", and prove "private" another way. Widen the refusals that move a check on **by named code or HTTP
  status, never to "anything unparsed"**. **Ask the world only for what the world's answer can prove**: an
  unsigned `GET` of a fresh key nobody wrote returns `404 NoSuchKey` or 2xx → public, but its `403 AccessDenied` proves
  anonymous _listing_ refused, not reads. S3 answers a missing key with 403 to a caller holding `s3:GetObject` without
  `s3:ListBucket`, the ordinary public-read misconfiguration, so the 403 is `indeterminate`. The prod review caught
  this. The pinned MinIO happens to answer that bucket 404, so a GetObject-only fixture passes on the old code too:
  **check that a test fails on the old code before calling it the guard**. Here the guard is media-private read with
  the pre-grant credential, where the old code logs `is private`. A sound "private" comes from
  a **read-only metadata grant** that makes the exact answer readable: on MinIO, with no ACLs, "no bucket policy"
  (q1217, `provision.sh`), applied to the data plane by the owner. The probe writes nothing, and an integration test
  asserts no object version or delete marker appeared.
- **A security control that must hold across pods, and one that calls a third party (`security/`, `identity/crypto`,
  TASK-109a2).** A limit kept in process memory is multiplied by the replica count: the throttler's counters live in
  Redis (`RedisThrottlerStorage`, one Lua script for the count **and** the block, on the `cache` role) and a Redis
  failure falls back **per call** to the package's in-memory storage — the old per-pod limit, neither open (a
  stuffing window) nor closed (an outage of sign-in). Prove "shared" with **two Nest apps on one Redis** and a
  mutation that removes the storage. A check that calls a vendor in a user's path is **off unless an env URL is
  set** (`PWNED_PASSWORDS_URL`), so local runs, CI and tests never send anything, sends the **least** that answers
  the question (five hex characters of a SHA-1, padded), and **fails open** with a log line; it is a port the
  hasher takes `@Optional()`, so every hand-built hasher in a test keeps working. A response header every
  credentialed response needs (`no-store`) is **Express middleware before the guards**, so a 401 carries it — an
  interceptor never sees a guard's refusal. A floor raised for setting a secret is **not** raised for presenting
  one (`LOGIN_PASSWORD_MIN_LENGTH` stays 8), or the rise locks people out of what they already have.
- **A store behind a failover proxy: both sides reconnect, and the test models the proxy's delay
  (`infra/redis`, `redis-haproxy`, TASK-108w).** A proxy that picks the primary by health check moves
  only **new** connections; a long-lived socket (BullMQ, a parked `XREADGROUP`) stays on the demoted node,
  and every write answers `READONLY` until the pod restarts (staging rc.7). Fix both halves: the proxy
  cuts sessions when a server is marked down (`on-marked-down shutdown-sessions`), and the client
  reconnects on the error itself (`redisOptionsFor`'s `reconnectOnError` returns `2` on a message
  starting `READONLY`, which `duplicate()` carries to every derived connection). Each half recovered a
  client on its own in the TASK-108w probes; both ship so that neither a proxy not yet rolled nor a client
  not yet released leaves the platform stuck. Redis 8 **closes** a client parked on a blocking read when
  its node is demoted, and ioredis reconnects in ~200 ms, inside the proxy's ~6 s detection window, back to
  the demoted node. So a
  failover test needs a forwarder that **routes new connections only and switches late**; one that
  switched instantly let the parked consumer recover with no fix at all. Send each consumer's
  post-failover message on a fresh connection, so a producer's failure cannot hide the consumer's.
- **A vendor's keys are optional, and its webhook signs bytes and a clock (`common/telnyx`, TASK-111,
  ADR-175).** A provider swap never adds a **required** env key: every key is `.optional()`, each
  capability names the subset it needs (`isConfigured()`, `canCall()`, `readiness()`), and a deployable
  boots with none of them and reports that capability unavailable — proved per deployable in
  `composition-roots.test.ts` and `env.schema.test.ts`. A webhook signed over the **raw body** is verified
  from `request.rawBody` (never a re-serialised parse), with the vendor's own timestamp window applied in
  **both** directions and its header names, key format and window read from its docs and its SDK's source
  (`verifyTelnyxSignature`, ±300 s); a replay inside the window is the handler's idempotency key's job, so
  test forged, stale and **redelivered** deliveries separately. Tests sign with a key pair made up per process
  (`test/support/telnyx-signing.ts`) and CI with one made up per run — never a committed key. A vendor that
  keeps webhook URLs on an application rather than a number gets **one application per number**, so the port's
  per-number URLs survive; a reference that needs two vendor ids stores both (`<application>/<number>`), and
  a provisioning step that fails after creating something removes it. Retire a catalogue key by keeping it in
  the CHECK the migration writes (`RETIRED`), so the release before still writes it after a rollback.
- **Measure boot at the CPU request, and keep the ESM hook narrow (`telemetry/esm-hook.ts`, TASK-108x).** A pod on
  a busy node gets its CPU **request**, not its limit, so a startup budget is set from a boot measured on the real
  image under `--cpus=<request>` (0.2 for api-core's 200m), timed to the first 200 from `/health/live` and polled
  from the host (a `docker exec node` poll spends the container's own CPU). The OpenTelemetry ESM loader hook,
  registered off-thread with no `include`, parsed every module the app imports and was half of api-core's boot
  (96 s at 0.2 CPU against 36 s with no preload). It now intercepts only `INSTRUMENTED_MODULES` and runs in-thread
  (`import-in-the-middle/register-hooks.mjs`, Node ≥ 24.11.1): 48 s, same spans. **A new instrumentation means its
  module in that list**, which `esm-hook.test.ts` enforces from each instrumentation's own module list. Prove a
  telemetry change by comparing the span names Jaeger records for the same requests before and after. Registering
  no hook at all also boots fast, but it silently drops every express span.
- **Never re-parse a ValidationPipe instance with a `.strict()` zod schema (TASK-196; P57, TASK-100e).** With
  `transform: true` a `@Body()`/`@Query()` is an instance of its DTO class, and at `target: ES2023` every declared
  field — `userId?: string` too — is an **own property, `undefined` when unsent**, on it and on every nested
  `@Type()` DTO. A strict object, or a strict branch of a discriminated union, whose shape lacks such a key refuses
  the whole request (`unrecognized_keys`). It shipped three times: P57's invitation approve/reject, then
  `POST /gifts` and `POST /me/store/{purchases,restore}` (TASK-196, every call a 400 on prod). Parse
  `asSubmitted(body)` (`common/dto/as-submitted.ts`, shallow — call it again on each nested DTO the schema checks
  strictly), never `body`, and never loosen `.strict()` or `forbidNonWhitelisted` instead. A route test must
  drive the body through `createValidationPipe().transform(json, { type: 'body', metatype: Dto, data: '' })`
  (`gift-send-pipe.test.ts`, `store-pipe.test.ts`): calling the controller with a plain object proves nothing.
- **One family, many kinds of business: scope the member, walk the ancestors (`modules/taxonomy`, TASK-291).**
  When a link table scopes a **group** (`category_attribute_groups`) and the seeded group now holds members only
  some categories want (a barber's and a plumber's services), add a **member-level link** beside it
  (`category_attributes`) rather than splitting the group, and decide with **one pure contracts rule over the
  category's ancestor path** (`scopeAttributeTree`): a group applies when linked anywhere on the path, a member
  with **no** rows applies wherever its group does (so everything an administrator made before the table keeps
  working), a member with rows only where one is on the path. The store answers the three inputs
  (`CategoryStore.attributeScope`: path, groups, the links of those groups' members) and every caller that
  narrowed by group passes the scope instead — the public tree, the admin tree, the search panel. A seeder for
  rows an administrator edits writes `ON CONFLICT DO NOTHING` **and** writes children and links only for the
  parents **this run created** (`INSERT … RETURNING key`), so a re-seed restores neither a removed option nor a
  removed link; categories are found by `(kind, root slug, leaf slug)` with inner joins, so a missing one is
  skipped rather than failing the migration. A seed that cites a document is held to it by a test that reads
  the document (`yelp-attribute-defaults.test.ts` → `docs/research/yelp-attributes.md`).
