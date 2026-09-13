# ADR-048 — A staging seed each module contributes to, thirty-four accounts whose passwords are derived rather than stored, and a guard that had to stop keying on `NODE_ENV`

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P41 · TASK-041a
- **Refs:** PDD §19 step 1 (Rollout) · PRD §10 Phase 1 · PRD `AUTH-1`, `AUTH-3`,
  `AUTH-7`, `CFG-1`, `CFG-2`, `FLAG-1`, `GEO-1`, `TAX-1`/`TAX-2`/`TAX-4`,
  `PLAN-1`, `PLAN-2`, `BIZ-5`, `BIZ-6`, `MED-1` ·
  CLAUDE.md (Backend module rule, Security & infrastructure) ·
  ADR-021 (why `entitlements` ships empty) · ADR-026 (nobody can bootstrap the
  first Owner) · ADR-046 (the release pipeline and its gate) ·
  PRD §12 questions 33, 197, 204 (resolved), 211–214 (new) ·
  `apps/api/src/infra/staging-seed/`, `packages/contracts/src/staging-accounts.ts`,
  `infra/helm/jeiger/templates/seed-job.yaml`, `infra/release/smoke.sh`

## Context

PDD §19 step 1 is one sentence — "Ship Phase 1 with `date_events`,
`rps_challenge`, `gift_this` flags **off**; masonry behind `masonry_home_v2` at
10% → 100%" — and it could not be carried out, because there was no environment
to carry it out in.

`pnpm db:seed` seeds **reference data**: the catalogued config keys, the RBAC
matrix, the flags (all off), the fourteen plans, the notification templates, the
eleven attribute families, the thirty profile fields. Deliberately, it seeds
nothing else. The consequences, each of them a decision recorded somewhere else
and correct on its own:

- **`entitlements` ships empty** (ADR-021, PRD §12 q33), so on a freshly migrated
  database _every gated capability denies with reason `plan`_, asserted by
  `plan-defaults.test.ts`.
- **`user_roles` is never touched by a deploy** (`rbac-defaults.ts`), so nobody
  holds an internal role — and `POST /admin/roles` is itself behind
  `@AdminOnly()` and `@RequiresPermission('permission.role.assign')`. There is no
  sequence of HTTP requests that produces the first administrator. The console is
  locked from the inside; the documented answer was `psql`. ADR-026 recorded the
  same shape for business Owners.
- **No locations**, so `businesses.location_id` has nothing to point at and PDD
  §6 step 2 has nothing to evaluate.
- **No categories**, so no business can be listed at all.
- **No accounts**, so `infra/release/smoke.sh` has run
  `SMOKE_ALLOW_ANONYMOUS=true` since P39 and has never proven that a session comes
  back. PRD §12 q204: "nobody owns creating them".

And `seed.ts`'s own header had claimed since P07 that it runs "as a post-deploy
step in staging". Nothing ran it.

## Decision

### 1. The seed is a registry, not a script that knows every table

`StagingSeedRegistry` in `apps/api/src/infra/staging-seed/`, `@Global()`. Nine
contributors — `geo`, `taxonomy`, `config`, `flags`, `identity`, `entitlement`,
`business`, `content.media`, `rbac` — each registering itself in its **own**
module's `onModuleInit`.

The same shape as `DataRightsRegistry` and `ModeEligibilityRegistry`, for the
reason CLAUDE.md gives in as many words: a single seeder inserting locations,
categories, entitlements, users, media, products and role grants would have to
know the columns of nine modules' tables. That is the thing the module rule
forbids, and it rots in a specific way — every later prompt that adds a table
would have to remember to edit a file in somebody else's module, and **nothing
would fail if it did not**. The environment would simply be missing that data,
which looks exactly like a feature that is not finished.

Three details are load-bearing rather than decorative.

**`needs` is checked before a contributor runs.** Contributors are ordered _and_
dependent: the grants need the user ids, the listings need a location and a
category, the media rows need the product ids. Ordering alone would let a
contributor read a handle that is not there. So each declares the ledger kinds it
reads and the registry refuses to run it — naming the contributor and the kind —
when they are absent. Without that check the failure is a `null` in an `INSERT`
and a report that says success.

**A failure stops the run**, which is the opposite of the data-rights registry's
choice. There, one module's outage must not strand an account whose PostgreSQL
rows are already gone. Here the trade reverses: continuing past a failure produces
a half-seeded environment whose later contributors either fail confusingly or
succeed against missing subjects. Every contributor is idempotent, which is what
makes "fix it and run it again" safe.

**The graph is `AppModule`.** The one real defect in the sibling data-rights
registry is that it "is built from whatever the process instantiated: a module
absent from `api-worker.module.ts` is a module whose rows survive an erasure,
silently". Building the seed's graph from the graph that already serves traffic
removes that failure mode by construction rather than making it detectable.
`composition-roots.test.ts` immediately caught the predictable cost —
`notification-worker` instantiates `ConfigModule` and therefore needs the registry
— which is exactly the bug that test was written for in P12.

### 2. Passwords are derived from one secret, not stored anywhere

`STAGING_ACCOUNTS` in `packages/contracts` is **generated from `ROLES`**: one
account per catalogued role (16 internal + 8 business + 6 organizer) plus two
plain consumers. A role added to the matrix in a later prompt is an account the
seed creates with nobody remembering to add one, and
`staging-accounts.test.ts` asserts the count against the three published totals.

Each password is `HKDF-SHA256(STAGING_SEED_SECRET, accountKey)`. The two
alternatives were both rejected for concrete reasons:

- **Committed passwords** put thirty-four working credentials in git. "Staging
  only" holds until the day somebody reuses the pattern, and CLAUDE.md's "no
  hardcoded secrets" carves out no environment.
- **Random per run** reissues `SMOKE_USER_PASSWORD` on every release, so the next
  release's gate fails on a login that is working.

Derivation gives both properties at once: a rerun reproduces every credential,
nothing committed can sign anybody in, rotating the secret rotates all
thirty-four, and changing one account's catalogue key rotates exactly that one.

It deliberately does **not** reuse `KeyMaterial`. Those five subkeys protect
production PII; deriving a staging password from the same master would put a
leaked staging credential one HKDF away from the blind-index key, which no
requirement asks for.

An account that already exists is **skipped, not updated**. A rerun must not reset
the password of an account somebody is using, and must not resurrect one that
P12's erasure removed on purpose. The cost — rotating the secret does not
re-password existing accounts — is reported rather than hidden.

### 3. `NODE_ENV` is the wrong signal, and the guard said otherwise until it was run

The obvious guard is "refuse `NODE_ENV=production`", and it is wrong:
`global.nodeEnv` is `production` in **both** environments, because that is what
puts Node itself in production mode. Keyed on it, the guard would have refused the
staging seed hook on every release, with a failure that reads as a broken seeder
rather than a guard doing what it was told.

The signal that distinguishes the two is the chart's own `global.env`, already
what stamps `jeiger.app/env` on every object. `jeiger.seedEnv` passes it as
`JEIGER_ENV`.

Three independent controls, because this Job creates a Super Admin whose password
is derivable from one secret:

1. `JEIGER_ENV` naming production is refused **with no override**.
2. `STAGING_SEED_ALLOW=true` must be set — an operator stating an intention, the
   shape `ALLOW_REMOTE_MIGRATIONS` already has. The chart sets it on the seed hook
   and nowhere else, asserted by `helm-chart.test.ts`.
3. The chart **refuses to render** the hook for a `prod` release, so
   `--set seed.enabled=true` against production is a Helm template error rather
   than a Job. This is the only control that acts before a Job exists.

A run with no `JEIGER_ENV` and control 2 satisfied is allowed: that is a developer
against their own database, and making it impossible would push everybody back to
`psql`.

### 4. Unlimited, not a guessed matrix

Every cell the entitlement contributor writes is at its most permissive legal
value: `true`, `{limit: null}`, `{limit: null, period: 'monthly'}` — `null` being
"unlimited" by `LimitSchema`'s own definition. The cells are **derived from
`FEATURE_KEY_META`** and filtered by audience, so the matrix cannot fall behind
the catalogue and a key whose `kind` changes cannot leave a row of the wrong
shape.

This is deliberately not an attempt at the launch matrix. Picking `3` groups and
`10` events a month would be inventing the commercial model in a seed script,
where it would be quietly copied into production by whoever needed a starting
point. Unlimited is obviously a fixture and cannot be mistaken for a decision.

For the same reason no **price** is written and no plan's status is changed:
`plan-defaults.ts` refuses to seed prices because "an upsert would reset a plan's
price … un-selling a product, silently, during a deploy", and a staging seed
inventing `$9/month` would be the first place anybody looked for the real number.
`organizer_starter` therefore stays `draft` and unpriced, and its subscribers are
entitled anyway — `activePlanIds` consults `status` only for an _audience
default_.

`organizer` has no default plan at all (`PLAN_CATALOGUE` marks none `isDefault`),
so the six organizer accounts hold an explicit `store: 'admin'` subscription. That
gap is pre-existing and is now visible.

### 5. `.well-known` is checked for shape, because an empty document is the failure

`apps/web` has served `/.well-known/apple-app-site-association` and
`/.well-known/assetlinks.json` since P30, and the chart declared **none** of the
three values they read — so every environment served `{"applinks":{"details":[]}}`
and `[]`. That is the correct answer when no app is associated and
indistinguishable from a deployment that forgot: iOS and Android decline an empty
association silently, every deep link opens the browser, and the first report is a
user saying the link does not work.

So `platform.mobile` is a values block, a `consumerEnvSchema` declares the three
values on the consumer surface only (PDD §12's universal links are on that
origin), and `smoke.sh` checks the **shape** of both documents on every release: a
non-empty `applinks.details` with an `appIDs` entry, and a statement with a
`package_name` and at least one fingerprint.

An empty document is a **warning**, not a failure — it is the legitimate state of
every environment today, and failing a release for it would teach everybody to
ignore a red line, which is the argument the `colyseus` exemption already makes. A
404, a 500, or a present-and-malformed document is a failure.

The check was mutation-tested against three stub origins before being believed,
and the test found a defect in the check itself: a `sed` backreference written as a
literal `0x01`, so the PASS line printed no identifier and passed anyway. P40's
lesson, in a new place — a check that cannot observe success reports a failure for
ever; one that cannot observe failure is worse.

## Consequences

- **`db:seed:staging` is the bootstrap of the platform.** Every future prompt that
  needs a role, a business or a browsable catalogue in staging gets one, and the
  first Super Admin is no longer a `psql` session.
- **PRD §12 q204 is closed.** The deploy gate ran its positive path for the first
  time: `POST /auth/login` returns a session, `GET /me/can` runs the whole PDD §6
  pipeline authenticated, and `GET /admin/flags` proves a real internal role.
- **`security.mfa_required_for_internal_roles` is `false` in staging**, written by
  the config contributor. With it on, `POST /auth/login` answers the Super Admin
  with an `MfaChallengeResponse` and no tokens, which PRD §12 q204 already
  identified as indistinguishable from a broken login. The better answer — enrol a
  TOTP secret derived from `STAGING_SEED_SECRET` and let the gate compute the code
  — needs a TOTP implementation in `smoke.sh` and in the Playwright fixtures.
  PRD §12 q211.
- **`notification.web_base_url` is written from the chart's own consumer host.**
  It ships `https://jeiger.app` — production — so before this every verification,
  reset and unsubscribe link a staging environment sent pointed at production,
  where the token does not exist.
- **The six organizer accounts hold no role.** A `group.*` role must name the group
  it is held on and there is no `groups` table until P42; `user_roles.scope_id`
  carries no foreign key, so a synthetic id _would_ insert and would be a grant on
  a group that does not exist. The accounts exist, the grants are reported as
  deferred, and each names the prompt that completes it.
- **The media rows describe objects that were never uploaded.** Every database
  consumer works — the feed counts the product, the card hydrates, the variant map
  resolves — and the image 404s, which PRD §12 q197 already records as true of all
  public media in every environment.
- **A pilot region had to be chosen and no document names one.** `CA` is the only
  country code any document in the repository states (feature map §2's Opening
  Moves rule, resolved as Canada in q42), so choosing it is a derivation rather
  than an invention. The contributor skips itself entirely once a real GeoNames
  import exists. PRD §12 q212.
- **Seven category names and six topic names are invented copy in one
  environment.** `seed.ts` refuses to seed content catalogues because "'Amenities'
  is a requirement, 'Outdoor seating' is copy", and that argument is about the
  _shipped_ catalogue. A staging fixture is disposable data behind three refusals;
  the alternative is a staging where no business can be listed. PRD §12 q213.
- **The seed hook is post-install and therefore not a gate.** `--wait` does not
  wait for it, so on a **first** install the smoke gate may run before the accounts
  exist. From the second release onward they do. PRD §12 q214.

## References

- `apps/api/src/infra/staging-seed/` — the registry, ledger, guard, credentials
  and the CLI.
- `packages/contracts/src/staging-accounts.ts` — the account catalogue.
- `infra/helm/jeiger/templates/seed-job.yaml` — the post-install hook.
- `infra/release/smoke.sh` — `check_app_links`, and the positive path.
- `apps/api/src/modules/notification/scripts/provider-probe.ts` — `notify:probe`.
- `infra/release/evidence/p41a-staging-seed.txt` — the executed transcript.
