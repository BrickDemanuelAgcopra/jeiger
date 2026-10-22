# JEIGER — Implementation Plan & Prompt Series

**Prepared:** 2026-09-06 · **For:** local Claude Code sessions (solo developer = Claude) · **Sources:** `docs/JEIGER_PRD.md`, `docs/JEIGER_PDD.md`, `docs/jeiger-feature-map.md`, `CLAUDE.md`

---

## Part 0 — Plan mode: how this series was built

### 0.1 Coverage audit (nothing skipped)

Every PRD requirement ID is assigned to at least one prompt below. The mapping is in **Appendix A**. Every feature-map section (§1–§41) and every PDD §21 config key is covered. P2 / Phase-5 scope (Guest Manager, Kiosk, AI Receptionist, Pro Networks, Enterprise, virtual goods, data licensing, white-label, SDK licensing, affiliates, Bee, calls, fundraising/dues) is included at the end so the launch path is not blocked by post-launch scope.

### 0.2 Ordering principle (non-blocking dependency graph)

The order is dependency-driven, not by PRD chapter. The critical path is:

```
repo + local infra + contracts → api skeleton + data layer + CI/Docker
→ config + flags + admin_audit (everything else reads them)
→ notification engine core (identity needs OTP/email)
→ identity → RBAC → entitlement / can() (every mutating endpoint needs @Requires)
→ geo + taxonomy + media → profile → business + products → search → collections/reviews → masonry feed
→ social DMs → trust & safety core → commerce core (Stripe, fee_schedule, ledger) → ai core
→ web-consumer / web-admin / web-business / mobile (Phase 1 UI)
→ Kubernetes on Contabo + Helm + deploy.yml + observability → STAGING (first deploy, flags off)
→ groups → event engine → venue booking/inbox → cost-share + state machine → invitations → counter-proposal → RSVP basics → Phase 2 UI → release pilot region
→ game domain → Colyseus → timers/notifications → challenge lifecycle → R3F clients → dating engine → matching → consumables + Liked You/Notes/SuperSwipe/Spotlight → Suggest a Date/Share Date → verification → Phase 3 UI → release
→ gifts → settlements/payouts → mobile billing → ads → RAQ → reservations → page upgrades → Q&A/semantic search → AI features → moderation ML → tickets/waitlist/QR → boosts/templates → forum → analytics → CMS → integrations/public API → monetization streams → Phase 4 UI → release (first prod)
→ Phase 5 scale features → production hardening, DR, store release, runbooks
```

Deployment is **interleaved**, not left to the end: Dockerfiles + CI land in Phase 0; the Kubernetes cluster, Helm, deploy pipeline and Grafana land right after Phase 1 so every subsequent phase ships to staging → prod behind flags (PDD §19).

### 0.3 Decisions fixed up-front (record as ADRs in Prompt 01)

| ADR | Decision | Reason |
|---|---|---|
| ADR-001 | ORM = **TypeORM** with `@nestjs/typeorm`, migrations via TypeORM CLI, `synchronize` forbidden | Matches CLAUDE.md prohibition wording; mature PostGIS support. If `pnpm add typeorm@latest` proves incompatible with NestJS 12, record the alternative here before proceeding. |
| ADR-002 | Cassandra via `cassandra-driver`, one keyspace per deployable role, CQL prepared statements only | CLAUDE.md: no string-built CQL |
| ADR-003 | Domain events = Redis Streams with consumer groups (`XADD`/`XREADGROUP`), envelope `{id, type, occurredAt, actorId, payload, traceId}` | PDD §3 |
| ADR-004 | Search = OpenSearch (not Elasticsearch) with `dense_vector` | PDD §2 |
| ADR-005 | Object storage = MinIO (local/staging) → S3-compatible on Contabo Object Storage (prod), signed URLs | PDD §2 |
| ADR-006 | Kubernetes distribution on Contabo = **k3s** (embedded containerd, Traefik disabled, ingress-nginx installed) | Simplest supportable multi-node K8s on VPS |
| ADR-007 | Secrets = **Sealed Secrets** (Vault deferred) | CLAUDE.md allows either |
| ADR-008 | Lint = oxlint (+ typescript-eslint only where oxlint lacks a rule); formatter = Prettier | CLAUDE.md |
| ADR-009 | Open questions PRD §12 get defaults from PDD §21: `date_event.require_match=true`, `event.counter.auto_reverify_venue=false`, product prices authoritative for estimate (organizer override stored), RPS-loser charge dispute → hold + T&S case, selfie mandatory per-region flag (default off), virtual-goods min age = 18 | Unblocks implementation; all are config, can change without deploy |

### 0.4 How to use this series

1. Each prompt = **one Claude Code session** (`/clear` between prompts). Paste the **Session Header** (§0.5) first, then the prompt.
2. Do not start a prompt until the previous one has its `docs/tasks/completed/TASK-###.md` with evidence.
3. Prompt numbers map 1:1 to `TASK-###`. Prompt 01 seeds `Pending_Tasks.md` with all of them.
4. When a prompt is too large for one context window, Claude must split it into sub-tasks `TASK-###a/b/c` in `Pending_Tasks.md` and finish them in order — never skip a bullet.
5. Prerequisites you must provide before the marked prompts: Stripe test keys (P26), Twilio + SendGrid/Brevo test creds (P09), Google/Apple/Facebook OAuth apps (P11), FCM/APNs (P34), Contabo VPS SSH + domain DNS (P36), GHCR/GitHub environment secrets (P39), Zoom OAuth (P49), Veriff sandbox (P70), Apple Developer + Google Play accounts (P78, P110).

### 0.5 Session Header (paste at the top of EVERY prompt)

```
You are the sole senior full-stack engineer, DevOps architect and AI-systems integrator for JEIGER.
Read CLAUDE.md, Pending_Tasks.md, the latest records in docs/tasks/completed/, then the PRD/PDD/feature-map sections cited below.
Rules for this session:
- Work ONLY the task(s) named below. Enter plan mode first: list files you will create/modify, cite the PRD IDs, then implement.
- Install only latest stable (`pnpm add pkg@latest`, exact pins). Run `pnpm outdated` first. Verify every API against node_modules/README or official docs — never guess.
- Every mutating endpoint gets `@Requires('<feature.key>')`; no plan/region conditionals in code; config values only via ConfigService/config table.
- Finish with self-review: re-read the diff, run `pnpm lint typecheck test` (and integration tests where relevant), paste the output, and update Pending_Tasks.md and write docs/tasks/completed/TASK-###.md with date, PRD IDs, files touched, verification evidence.
- If a behaviour is not in the docs, do not invent it: record it under PRD §12 Open Questions and choose the PDD §21 default.
- Conventional Commits with PRD ID, small commits.
```

---

## Part A — Phase 0/1: Foundation & Core Platform

### P01 · TASK-001 · Repository bootstrap, docs, ADRs, task files
**Refs:** CLAUDE.md (Monorepo, Task files) · PDD §16 deployables · Feature map §0
**Prompt:**
Create the JEIGER monorepo exactly as CLAUDE.md specifies: Turborepo + pnpm workspaces with `apps/api`, `apps/game`, `apps/web`, `apps/business`, `apps/admin`, `apps/mobile`, `packages/contracts`, `packages/ui`, `packages/config`, `infra/`, `docs/`. Copy `JEIGER_PRD.md`, `JEIGER_PDD.md`, `jeiger-feature-map.md` into `docs/` and `CLAUDE.md` to root. Add `docs/adr/ADR-001…ADR-009.md` with the decisions listed in `docs/IMPLEMENTATION_PLAN.md` §0.3 (copy this whole prompt-series file into `docs/IMPLEMENTATION_PLAN.md`) and append the ADR-009 defaults to PRD §12. Set root `package.json` (`"type":"module"`, engines = current Node LTS), `pnpm-workspace.yaml`, `turbo.json` with pipelines `dev|build|lint|typecheck|test|test:e2e|db:migrate|db:seed`, `.editorconfig`, `.gitignore` (all `.env*`), `.nvmrc`, root `tsconfig.base.json` (strict, ESM, `noUncheckedIndexedAccess`). Create `Pending_Tasks.md` seeded with TASK-001…TASK-110 (one line each using the prompt titles from the plan: `- [ ] TASK-### · PRD IDs · scope · acceptance`) and an empty `Completed_Tasks.md`. Add Dependabot config (weekly, npm + github-actions). Initialise git, first commit `chore(repo): bootstrap monorepo [TASK-001]`.
**Acceptance:** `pnpm install` succeeds with empty apps; `pnpm turbo run lint` passes on the empty graph; both task files exist; ADRs committed.

### P02 · TASK-002 · Local infrastructure & environment schema
**Refs:** PDD §2, §5.1, §16 · CLAUDE.md (Security & infrastructure, Dependencies)
**Prompt:**
Add `infra/local/docker-compose.yml` providing: PostgreSQL 16 + PostGIS (TLS on, per-app roles `jeiger_api`, `jeiger_worker`, `jeiger_indexer`, `jeiger_game`, no superuser for apps), Cassandra (latest stable; PasswordAuthenticator, role-scoped keyspaces `jeiger_core`, `jeiger_social`, `jeiger_game`, `jeiger_analytics`), Redis 7 (`requirepass`, `protected-mode yes`), OpenSearch (security plugin on), MinIO (private buckets `media-private`, `media-public`), Mailpit (SMTP sink), and an OTel collector + Jaeger/Tempo for local traces. Add `infra/local/init/` SQL/CQL scripts that create roles, keyspaces and extensions (`postgis`, `pgcrypto`, `citext`). Create `packages/config` with shared `tsconfig`, oxlint/eslint, prettier and tailwind presets, plus `env.schema.ts` (zod) listing every env var any app needs (DB URLs, Cassandra contact points, Redis URL, OpenSearch URL, S3 keys, JWT/Ed25519 key paths, Stripe, Twilio, SendGrid/Brevo, FCM/APNs, LLM providers, Maps, Veriff, Zoom, Colyseus URL). Add `.env.example` per app (no real values) and root `pnpm infra:up|down|reset` scripts. Document in `docs/LOCAL_SETUP.md`.
**Acceptance:** `pnpm infra:up` brings all containers healthy; `psql`/`cqlsh`/`redis-cli` connections succeed with the non-root roles only; env schema validation fails fast on a missing key.

### P03 · TASK-003 · `packages/contracts` and `packages/ui` scaffolds
**Refs:** PDD §6 feature keys, §14 API · CLAUDE.md (Validation, Frontend) · Feature map §29 entitlement matrix
**Prompt:**
Build `packages/contracts`: zod schemas (`.strict()`) for shared DTOs (pagination cursor, error envelope `{code, message, fieldErrors[]}`, Decision `{allowed, reason:'flag'|'geo'|'mode'|'plan'|'role'|'quota', upgradePath?, resetsAt?}`), the **FeatureKey** enum listing every gated capability from PDD §6 and feature map §29 (`event.create.meetup`, `event.create.date`, `rps.challenge`, `gift.send`, `dating.likes.unlimited`, `filters.advanced`, `venue.book`, `masonry.featured.buy`, `dating.superswipe`, `dating.spotlight`, `dating.note`, `dating.backtrack`, `dating.extend`, `dating.rematch`, `dating.liked_you.full`, `dating.incognito`, `geo.travel_mode`, `ads.free`, `groups.max`, `events.per_month`, `attendees.max`, `event.online`, `event.hybrid`, `event.recurring`, `event.ticketing`, `group.dues`, `event.ai_generate`, `analytics.pro`, `api.access`, `network.create`, `branding`, `sponsors`, `registration.forms`, `raq`, `reservations`, `portfolio`, `licenses`, `receptionist`, `kiosk`, `highlights`, `ads.campaigns`, `ai.assistant`, `menu_vision`, `attendee_list.full`, `dm.unlimited`, `waitlist.priority`, `fee.exempt`, `photo.insights`, `fast_track`, `badges`, `app_icons`, `first_announcements`, `support.priority`), the **DomainEvent** envelope + typed event-name union (`business.updated`, `product.updated`, `event.published`, `event.participant.responded`, `event.confirmed`, `rps.result`, `match.created`, `gift.redeemed`, `subscription.changed`, `flag.updated`, …), config key constants (PDD §21 + feature map §38 dating rules), and a Standard-Schema export. Build `packages/ui`: Tailwind + shadcn/ui base (Button, Card, Dialog, Form, Sheet, Toast, DataTable, Skeleton, Tabs), theme tokens, `cn()` helper, a11y lint rule set. Add Vitest to both.
**Acceptance:** both packages build, export types, and have ≥1 test; FeatureKey enum has no duplicates (test).

### P04 · TASK-004 · `apps/api` NestJS 12 skeleton with global security
**Refs:** CLAUDE.md (Backend) · PDD §14, §15
**Prompt:**
Scaffold `apps/api` (NestJS 12, ESM, strict TS). Implement: `@nestjs/config` v4 with the zod env schema from `packages/config` (validated at boot; no defaults masking env); `helmet`; explicit CORS allow-list from config; `@nestjs/throttler` with stricter buckets for `/auth/*`, OTP, invitations, `/games`; URI versioning `/api/v1`; global `ValidationPipe({ whitelist:true, forbidNonWhitelisted:true, transform:true })`; `ClassSerializerInterceptor`; pino JSON logging with PII redaction paths (email, phone, tokens, card-ish fields); `@nestjs/swagger` only when `NODE_ENV!=='production'`; Terminus `/health/live` + `/health/ready` (store indicators added in P05); OpenTelemetry via `@nestjs/observe` exporting to the local collector; global exception filter producing the contracts error envelope; request-id + trace-id propagation; a `@Public()` decorator and placeholder global `JwtAuthGuard` (real JWT verification in P10). Routes must use path-to-regexp v8 syntax. Add `src/modules/` folders (empty) for all 27 PDD §4 modules with a README stub each.
**Acceptance:** `pnpm --filter api dev` boots, `/api/v1/health/live` returns 200, Swagger at `/docs`, a request with an unknown DTO field returns 400 with fieldErrors, traces visible in Jaeger.

### P05 · TASK-005 · Data layer: TypeORM/migrations, Cassandra, Redis, OpenSearch, S3, BullMQ, event bus, Testcontainers
**Refs:** PDD §3, §5.1 · ADR-001..005 · CLAUDE.md (Data, Background work)
**Prompt:**
In `apps/api` add `src/infra/`: (1) TypeORM DataSource with PostGIS, `synchronize:false`, migration folder `src/migrations`, CLI scripts `db:migrate`, `db:migrate:revert`, `db:seed`, guard that refuses to run migrations when `DATABASE_URL` host is not local unless `ALLOW_REMOTE_MIGRATIONS=true`; (2) `CassandraModule` (cassandra-driver, prepared-statement helper, per-keyspace clients, CQL migration runner, health indicator); (3) `RedisModule` (ioredis, separate connections for cache, BullMQ, streams; health indicator); (4) `OpenSearchModule` client + index-name helper + index-template runner; (5) `StorageModule` (S3 client, signed URL helper, bucket policy check); (6) `QueueModule` wrapping BullMQ with standard job options (idempotency key, exponential retry, DLQ) and a `@Processor` base class; (7) `EventBusModule` on Redis Streams (ADR-003): `publish(event)`, consumer-group subscriber with ack/pending reclaim, dead-letter stream, typed handlers; (8) `IdempotencyInterceptor` keyed by `Idempotency-Key` header stored in Redis for 24h. Add the Testcontainers harness (`test/setup/containers.ts`) starting Postgres/Redis/Cassandra/OpenSearch for integration tests with a global setup, and an `integration` Vitest project. Write integration tests: migration up/down round-trip, event publish→consume, idempotent replay returns cached response.
**Acceptance:** all listed tests pass under Testcontainers; `pnpm db:migrate` creates the `migrations` table only; health `/ready` reports all four stores.

### P06 · TASK-006 · CI pipeline, Dockerfiles for every deployable, remote cache
**Refs:** CLAUDE.md (GitHub Actions, Docker) · PDD §16
**Prompt:**
Add `.github/workflows/ci.yml`: on push/PR → checkout → pnpm (cached) → `lint` → `typecheck` → unit → integration with service containers (Postgres/PostGIS, Redis, Cassandra, OpenSearch) → `build` → `pnpm audit --audit-level=high` (fail on unresolved high/critical) → Docker build (no push) for every image. Actions pinned by SHA, least-privilege `permissions:` per job, Turborepo remote cache via GitHub secrets. Create multi-stage Dockerfiles in `infra/docker/`: `api-core`, `api-worker`, `notification-worker`, `indexer` (all from `apps/api` with different entrypoints `main.ts`, `worker.ts`, `notification.ts`, `indexer.ts`), `colyseus` (`apps/game`, placeholder until P59), `web-consumer`, `web-business`, `web-admin` (Next standalone output). All: pinned base digests, `USER node`, read-only FS, no secrets in layers, `HEALTHCHECK`. Add `.dockerignore`. Add `docker-compose.apps.yml` to run the built images against `infra/local`.
**Acceptance:** CI green on the current repo; `docker build` of each image succeeds locally; `docker run --read-only` starts `api-core` and answers `/health/live`.

### P07 · TASK-007 · `config` module: central settings, config tables, admin audit
**Refs:** PRD CFG-1 · PDD §5.2 (`config`, `admin_audit`), §21 · Feature map §38
**Prompt:**
Implement `modules/config`: entities `config(key, value_json, scope, updated_by, updated_at)` with scope `global|region:<code>|plan:<id>|brand:<id>`, and `admin_audit(id, actor_id, action, entity_type, entity_id, before_json, after_json, at)` as an **append-only** table (DB trigger rejecting UPDATE/DELETE + a migration test proving it). Provide `ConfigStore.get<T>(key, ctx)` with scope resolution (brand > plan > region > global), Redis cache with invalidation on write, and typed accessors for every PDD §21 key plus feature-map §38 dating rules (`match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`, `dating.daily_like_quota`, `discover.recommended_count`, `discover.refresh_time`, `snooze.durations`, `dating.weights`) and global settings (site name, logo, favicon, brand colours, currency, date/time formats, default radius, result count, rating scale, review min length, media limits, category/service limits, quote expiry, reservation intervals, waitlist limits, messaging limits, throttling, AI models/prompts pointers, moderation thresholds, ranking/recommendation/ad weights, tax, commission/fees pointers, maintenance mode, API versions, cron schedules, file uploads, security). Seed migration with all defaults. Admin endpoints `/admin/config` (CRUD) protected by a placeholder admin guard (real RBAC in P13) and writing `admin_audit`. Add `AuditService.record()` used by all later admin mutations.
**Acceptance:** unit tests for scope resolution + cache invalidation; migration test proves audit rows are immutable; Swagger shows `/admin/config`.

### P08 · TASK-008 · `flags` module: feature flags, rollout, targeting
**Refs:** PRD FLAG-1 · PDD §5.2 `feature_flags`, §6 step 1, §19 · Feature map §37
**Prompt:**
Implement `modules/flags`: `feature_flags(key, state enabled|disabled|beta|rollout, rollout_pct, targeting_json, updated_by)`; targeting by country, city, user type, business category, plan, group, network, device, platform (web/ios/android); deterministic % rollout by hashing `userId+key`; beta cohort list. `FlagsService.isOn(key, ctx)` with Redis cache and stream event `flag.updated` for invalidation. Seed flags **off**: `date_events`, `rps_challenge`, `gift_this`, `masonry_home_v2`, `ai_assistant`, `menu_vision`, `friends_enabled`, `qr_checkin`, `hybrid_events`, `event_reviews`, `member_dues`, `opening_moves`, `ai_photo_feedback`, `travel_mode`, `suggest_a_date`, `bee_pilot`, `calls`, `virtual_goods`, `talk_forum`, `fundraising`. Admin CRUD `/admin/flags` (audited). Public `/flags/evaluate` returning only the caller's resolved booleans (no targeting rules leak). Leave an `experiments` table stub for P105.
**Acceptance:** property test: rollout distribution within ±2% at 10k users; targeting matrix unit tests; evaluate endpoint never returns `targeting_json`.

### P09 · TASK-009 · `notification` engine core (NOT-1)
**Refs:** PRD NOT-1 · PDD §12 · Feature map §32 (Account/Reviews/Business/Events/Dating families, User preferences)
**Prompt:**
Implement `modules/notification` and the `notification-worker` entrypoint: entities `notification_templates(key, channel, locale, subject, body, deep_link_tpl, enabled, sender, delay_policy, audience_rule, frequency_cap, throttle_json, version)`, `notification_preferences(user_id, category, email, sms, push, inbox, marketing_opt_in)`, `suppression_list`, in-app `inbox_items`; Cassandra `notification_log`. Pipeline exactly as PDD §12: trigger → template lookup → audience → preference/suppression → localization → render (Handlebars/MJML for email) → channel fan-out → delay (immediate/scheduled/batched) → throttle (Redis) → provider adapter → delivery log → retry. BullMQ queues per channel. Provider adapters behind interfaces: Twilio (SMS + voice OTP), SendGrid **and** Brevo (failover order in config), FCM/APNs (push adapter completed in P34), Inbox. Local: SMTP → Mailpit, SMS → console adapter. Seed templates for the Account family (registration, verification, OTP, security alert, deletion, billing failure, renewal) in `en` with placeholder keys for every other family in feature map §32 (Reviews & content, Business, Events, Dating, New). Endpoints: `/me/notifications` (inbox list, mark read), `/me/notification-preferences`, admin `/admin/notifications/templates` (versioned, audited), unsubscribe-link handling, deep links `jeiger://` + `https://jeiger.com/…`. Emit metrics (delivery success by provider).
**Acceptance:** integration test sends an email through the pipeline to Mailpit and logs to Cassandra; throttling and suppression tests; provider failover test (primary adapter throws → secondary delivers).

### P10 · TASK-010 · `identity` — registration, login, sessions, verification, reset (AUTH-1 email part, AUTH-3)
**Refs:** PRD AUTH-1, AUTH-3 · PDD §5.2 `users`, §15 Auth · Feature map §1 · CLAUDE.md (Auth)
**Prompt:**
Implement `modules/identity` core: `users`, `credentials` (Argon2id), `sessions/devices` (device binding, user-agent, IP hashed), refresh-token family with rotation + reuse detection (revoke family on reuse), Ed25519-signed short-lived access JWT (kid rotation supported), real `JwtAuthGuard` replacing the placeholder, `@CurrentUser()` decorator, email verification tokens (hashed, expiring), password reset (hashed tokens, single-use, invalidates sessions), password/security policies from config, login/logout, `POST /auth/sessions/revoke-all`, device list. Registration by email; phone path prepared for P11; registration enable/disable by country & platform (config). All secrets via ConfigService; PII columns (email, phone) column-encrypted (pgcrypto or app-level AES-GCM with key from config) with a deterministic blind index for lookups. Throttler buckets on `/auth/*`. Notifications: verification + reset via P09 templates.
**Acceptance:** integration tests: register→verify→login→refresh→rotate→reuse detected→family revoked; reset invalidates sessions; encrypted columns are unreadable in raw `psql` output.

### P11 · TASK-011 · `identity` — phone/OTP, social OIDC, Date Mode toggle, CAPTCHA (AUTH-1, AUTH-2, AUTH-5, AUTH-4 CAPTCHA)
**Refs:** PRD AUTH-1, AUTH-2, AUTH-5 · Feature map §1 · PDD §15
**Prompt:**
Add: phone registration/change with OTP (config-driven length, expiry, retry, resend limits, voice-call fallback via Twilio adapter; codes in Redis with attempt counters; per-phone and per-IP throttles); social login via OIDC for Google, Apple (with Apple name/email first-login capture) and Facebook using `openid-client` — provider config (keys, enabled) stored in config `oauth.providers` and editable in admin; account linking rules; CAPTCHA verification (provider abstraction: Turnstile/hCaptcha/reCAPTCHA, config-selected) on registration and OTP resend; **Date Mode** toggle `profiles.dating_enabled` requiring verified phone, with defined effects: off → hidden from dating candidate generation, match timers paused, chats remain readable (mode lifecycle rules in config `dating.mode_off_effects`). Register a mode-eligibility hook for `can()` (Date Mode required for `dating.*`, `event.create.date`, `rps.challenge`). Emit `user.mode_changed`.
**Acceptance:** OTP tests (expiry, max retries, resend cap, voice fallback path); OIDC tests against mocked providers; Date Mode cannot be enabled without verified phone (403 reason `mode`).

### P12 · TASK-012 · `identity` — 2FA, passkeys, deletion/restore/erasure, GDPR export, audit trail (AUTH-4, AUTH-6, AUTH-8)
**Refs:** PRD AUTH-4, AUTH-6, AUTH-8 · PDD §15 Compliance · CLAUDE.md (28-day soft-delete job) · Feature map §1 (account recovery via support)
**Prompt:**
Add TOTP 2FA (enrol/verify/recovery codes; optional for consumers, config `auth.business_2fa = optional|required` for business accounts), WebAuthn passkeys (`@simplewebauthn/server` — verify latest API) with biometric-fallback semantics, account deletion with `deleted_at` + `restore_until = now()+28d`, restore endpoint, immediate-erasure request, business account closure, support-assisted account recovery request, and a BullMQ nightly job that hard-erases past-window accounts across Postgres, Cassandra (all user-keyed tables), OpenSearch and object storage (record an erasure receipt in `admin_audit`). GDPR/CCPA export job producing a signed, expiring download (JSON + media manifest) with a `data_requests` table (subject-access-request manager for admin). Cassandra `user_audit_trail` (login, device, location-where-lawful with `lawful_basis` flag from config per country) and `/me/activity` endpoint.
**Acceptance:** integration test proves erasure removes rows in every store; export job produces valid JSON; 2FA + passkey flows pass; lawful-basis off → no location stored.

### P13 · TASK-013 · RBAC: internal roles, business roles, organizer roles, admin enforcement & impersonation (CFG-2, AUTH-7)
**Refs:** PRD CFG-2, AUTH-7 · Feature map §38 (roles, support console), §10 (organizer roles), §1 (suspension/impersonation)
**Prompt:**
Implement the RBAC engine in `modules/config`: `roles(id, scope internal|business|group|network, key, label)`, `permissions(key)`, `role_permissions`, `user_roles(user_id, role_id, scope_id NULL)`. Seed the 16 internal roles (Super Admin, Business Verification, Content Moderator, Review Moderator, Customer Support, Advertising, Restaurant, Finance/Billing, Community Manager, AI, Analytics, Enterprise Account Manager, Developer/API, Security, Trust & Safety, Read-only Auditor), business roles (Owner → Administrator → Manager → Marketing → Customer Service → Restaurant Host → Analyst → Billing Only) and organizer roles (Primary Organizer, Co-Organizer, Assistant Organizer, Event Organizer, Event Host, Network Admin) with a permission matrix (`permission.group.edit`, `permission.event.cancel`, …) derived from feature map §10/§38. `@Roles()` + `RolesGuard`, `rbac.allows(roles, featureKey)` registered with `can()`. Admin user console endpoints: search by id/phone/email, suspend/ban/unban/reinstate with reason, country/age eligibility rules engine (`eligibility_rules` table, wired into geo/mode hooks), **impersonation** requiring a reason, issuing a scoped short-lived token, banner flag in JWT, fully audited (start/stop). Team invite/remove for business accounts with per-location access, job title, per-module access.
**Acceptance:** matrix unit tests; impersonation without reason → 400; every admin mutation writes `admin_audit`; Read-only Auditor cannot mutate anything (test sweep over admin routes).

### P14 · TASK-014 · `entitlement` — plans, entitlement matrix, quotas, `can()` resolver, `@Requires`, client SDK (PLAN-1, PLAN-2)
**Refs:** PRD PLAN-1, PLAN-2, §5.3 · PDD §6, §5.2 (`plans`, `entitlements`, `user_subscriptions`, `quotas`) · Feature map §29
**Prompt:**
Implement `modules/entitlement`: `plans(id, audience consumer|business|organizer, name, description, price_json, interval weekly|monthly|annual|lifetime, geo_pricing_json, trial_days, intro_offer_json, addons_json, upgrade_path, grace_days, tax_json, category_eligibility, country_eligibility, store_products_json, status)`, `entitlements(plan_id, feature_key, value_json)`, `user_subscriptions`, `quotas(user_id, feature_key, used, resets_at)`; seed the plan builder with Free · Plus · Boost · Premium · Premium+ and Free page · Upgrade package · Ads · Guest Manager · AI Receptionist/Host · Starter/Standard/Pro organizer · Enterprise and the **full entitlement matrix** from feature map §29 (every FeatureKey in `packages/contracts`, including Date Event, RPS challenge, gifts, events per month). Implement the PDD §6 `can()` pipeline as `EntitlementResolver`: flag → geo eligibility → mode-eligibility hooks (registered by identity/taxonomy modules) → entitlement resolve (union of active plans + add-ons, Redis cache TTL ≤60s, invalidated on `subscription.changed`) → RBAC → quota consume in Redis with daily/weekly reset scheduler and nightly reconciliation to `quotas`; credit expiry. Ship `@Requires(key)` guard + interceptor that attaches the Decision, and `GET /me/can?keys=…` batch endpoint for client gating (upgrade prompt vs hide). Add the `entitlement` client SDK in `packages/contracts`.
**Acceptance:** unit tests for every deny reason and their order; quota reset test with fake timers; cache invalidation test; a controller with `@Requires` returns 403 `{reason:'plan', upgradePath}` for a Free user.

### P15 · TASK-015 · `geo` module (GEO-1, GEO-2)
**Refs:** PRD GEO-1, GEO-2 · PDD §4 geo · Feature map §4
**Prompt:**
Implement `modules/geo`: hierarchy `locations(id, kind country|state|county|city|neighborhood|postcode, parent_id, name, slug, geom, centroid, timezone, currency, language, featured, supported, override_json)` with PostGIS indexes; geocoding/reverse-geocoding proxy behind a provider interface (Google/Mapbox/Nominatim selected in config, Redis-cached); `resolveLocation({gps|ip|saved})` with IP-provider abstraction; radius search helper (`ST_DWithin`) and distance-algorithm config; per-region timezone/currency/language resolver used by i18n; import job for an initial country/state/city dataset (document source + licence); admin CRUD for the hierarchy, GeoJSON polygon upload, featured cities, unsupported locations, radius values, overrides; service areas. Register geo eligibility with `can()` (`geo_feature_rules(feature_key, location_id, allowed)`); country-level feature flags map here.
**Acceptance:** PostGIS query tests (point-in-polygon, radius); geocoder cache-hit test; `can()` denies with reason `geo` when a rule excludes the user's country.

### P16 · TASK-016 · `taxonomy` module + profile field catalog + content catalogs (TAX-1..4, PROF-3 catalog side)
**Refs:** PRD TAX-1..4, PROF-3 · PDD §5.2 `profile_fields` · Feature map §2, §3, §35 (content catalogs)
**Prompt:**
Implement `modules/taxonomy`: `categories(id, kind business|group|event|product, parent_id, name, slug, icon, image, synonyms[], seo_json, status)`; `topics` (event max 5 / group topics, trending config, merge tool preserving references, disable); `attribute_groups → attributes → options` with `filter_mapping_json` (consumed by search) covering amenities, services, payment methods, accessibility, parking, Wi-Fi, pet, tipping, ambience, dietary, price level; `category_feature_eligibility(category_id, feature_key, enabled)` (RAQ, reservations, portfolio, receptionist, venue) registered as a mode-eligibility hook in `can()`; **profile field catalog** `profile_fields(key, type, required, filterable, premium, region_rules_json, rec_signal, visibility_default, max_selections, options_json)` seeded with every field in feature map §2 (birthdate, gender, pronouns, relationship status, life phase, job area, education, occupation, height, languages; lifestyle drinking/smoking/exercise/star sign/children/religion/political views; orientation, who-I-want-to-date, intentions max 2; interests, favourite interest, qualities admired, causes & communities, "Looking to"; prompts max 3 + photo prompts; Opening Moves max 3 with CA-mandatory rule; Spotify max 10; ethnicity regional show/hide). Content catalogs: prompts, interests, Opening Moves, qualities, causes, "looking to", Question Game questions, snooze/away statuses, report reasons (stub for P25). Admin CRUD for all, audited. Emit `taxonomy.updated`.
**Acceptance:** topic merge test re-points references; eligibility hook test; field catalog seed test asserts limits (2/3/3/10).

### P17 · TASK-017 · Media pipeline & upload safety (MED-* safety, storage, galleries)
**Refs:** CLAUDE.md (Media & upload safety) · PRD MED-1 (upload/galleries part) · PDD §2 Media · Feature map §17
**Prompt:**
Implement `modules/content/media`: multipart upload with size limits from config; **magic-byte** validation (never extension/MIME header); `sharp` with `limitInputPixels` + dimension caps; EXIF strip; re-encode to WebP/AVIF + thumbnail set; video accepted then transcoded in `api-worker` (ffmpeg, config-capped duration/bitrate) with poster frame; private buckets + signed URL issuance (short TTL) and CDN-ready public variant path; `media(id, owner_type, owner_id, kind, variants_json, caption, label, before_after, position, status pending|approved|rejected, moderation_json)`; galleries (browse, full-screen data, popular photos ranking, slideshow order) and reorder endpoints; report media → T&S; moderation hook interface (`ModerationPipeline.run(media)`) that P85 fills with AI detectors — until then a rules-only pass. Per-entity limits (count/format/size/compression) from config. Deletion propagates to storage.
**Acceptance:** tests: disguised `.png` containing PHP → rejected; image bomb → rejected; EXIF GPS removed; signed URL expires; transcode job produces MP4 + poster.

### P18 · TASK-018 · `profile` module (PROF-1, PROF-2, PROF-3, PROF-5)
**Refs:** PRD PROF-1..3, PROF-5 · PDD §5.2 `profiles`, `profile_field_values` · Feature map §2
**Prompt:**
Implement `modules/profile`: unified public profile (display name with naming rules, bio, media library ≤N reorderable, video, home location, language), dating extension stored as `profile_field_values(user_id, field_id, value_json, visibility)` validated against the P16 catalog (types, options, max selections, region availability, required-when-Date-Mode), sensitive fields (ethnicity, orientation, religion, politics) region-gated and privacy-flagged; privacy settings (hide groups/interests, DM controls `anyone|matches|friends|none`, field-level privacy); badges (`user_badges` with Elite, Meetup+, verified, ID-verified…; badge manager admin with approve/revoke); member-since / RSVP count / review count stats with visibility config; completion % rules engine (config weights) recomputed on change; profile preview endpoint (as seen by others, honouring privacy); Spotify connect (OAuth in config, max 10 artists); business owner/rep profile fields. Emit `profile.updated`.
**Acceptance:** validation tests per field type; region test (Opening Moves mandatory in CA); privacy test (hidden field absent from preview); completion % test.

### P19 · TASK-019 · `business` — listings, hours engine, add/claim, verification, venue capability (BIZ-1, BIZ-2, BIZ-4, BIZ-7, VER-2 business/licence)
**Refs:** PRD BIZ-1, BIZ-2, BIZ-4, BIZ-7, VER-2 · PDD §5.2 `businesses` · Feature map §7, §8, §30
**Prompt:**
Implement `modules/business`: `businesses` (name, slug, description, specialties, history, meet-the-owner, address, geom pin, service area polygon, phone, website, email, price_level, years_in_business, attributes via taxonomy, payment methods, accessibility, status), **hours engine** (regular, special/holiday, temporary/permanent closure, reopening; `isOpenNow(tz)`; holiday templates; approve closure/reopen), submissions queue (add-a-business with duplicate-detection engine: name+geo+phone similarity, coordinate validation, email verify), claim + ownership transfer/relinquish (approval queue), name-change approval, verification workflows (business, Verified License) with `verifications` table gated to the Business Verification role, suggested edits / duplicate / fraud reports (edit-review + investigation queues → T&S cases in P25), rebrand/relocation workflows (new-listing vs existing decision), badges (Hot & New, status badges, Business Highlights placeholder, response-quality placeholder). **Venue capability**: `venue_capable`, `venue_capacity`, `venue_pricing_json`, `venue_availability_json`, per-category eligibility via P16 hook; `GET /businesses/venues?q=&near=` search over venue-capable profiles (Postgres now; OpenSearch in P21/P44). Places-style API field config placeholder for P91. Emit `business.updated`, `business.claimed`.
**Acceptance:** hours-engine unit tests across DST/holidays; duplicate-detection test; claim approval flow test; venue search respects category eligibility.

### P20 · TASK-020 · Products catalog + product action log (BIZ-3, HOME-3 data side)
**Refs:** PRD BIZ-3 · PDD §5.2 `products`, §7 step 4 (`product_action_log`) · Feature map §6, §7
**Prompt:**
Implement `modules/business/products`: `products(id, business_id, name, description, price minor-units, currency, category_id, tags[], images[] (media ids), stock_status, featured, status)`, CRUD with business RBAC, featured limit per plan (`@Requires('masonry.featured.buy')` for paid featured), product moderation queue + image policies for admin; Cassandra `product_action_log(product_id, day, ts, user_id, type like|wishlist|rate|gift|create_event|share|visit)` and Postgres aggregate counters (`product_stats`) updated by a debounced BullMQ job; `POST /products/:id/actions` accepting `like|wishlist|rate|share|visit|create_event` (gift wired in P76), each `@Requires` as applicable, with per-user like limits from config; `GET /products/search?q=` for Theme search (Postgres now, OpenSearch in P21); click tracking for Visit Site with URL moderation. Emit `product.updated`.
**Acceptance:** tests: minor-unit price validation (no floats); featured quota deny; action log write + aggregate job; theme search.

### P21 · TASK-021 · `search` module + `indexer` worker (SRCH-1, SRCH-3, SRCH-5, BIZ-6 data)
**Refs:** PRD SRCH-1, SRCH-3, SRCH-5, BIZ-6 · PDD §11, §5.1 OpenSearch · Feature map §5
**Prompt:**
Implement `modules/search` and the `indexer` entrypoint: indexes `business_index`, `product_index`, `group_index`, `event_index`, `people_index` (mapping only; dating fill in P65) with `geo_point`, `dense_vector` (unused until P83), synonym and typo-tolerance analyzers; CDC via event-bus consumers (`business.updated`, `product.updated`, `event.published`, `group.updated`, `profile.updated`) with upsert/delete and a full-reindex CLI; filter mapping generated from taxonomy `attributes/options` at index time so admin-added attributes become filterable; query parser for keyword/category/location/near-me/map-bounds; business filters (open now via hours engine at index refresh + query time, price, rating, distance, reservation, waitlist, RAQ, delivery, takeout, accessibility, outdoor seating, happy hour, dog-friendly, Wi-Fi, parking) and event/group filters (date, online/in-person, distance, category, time of day); sponsored/featured slots with explicit `sponsored:true` labelling (editorial featured now; ads module in P79); search-visibility toggles (private groups/events excluded); infinite-scroll pagination; search analytics to Cassandra `analytics_events` (query analytics for admin); admin settings (synonyms, typo tolerance, index rules, editorial featured). Result cards carry rating, review count, price, categories, distance, open/closed, badges, highlights, media (BIZ-6).
**Acceptance:** integration tests against OpenSearch container: geo radius + filter combos, synonym hit, typo hit, private entity excluded, reindex idempotent.

### P22 · TASK-022 · Collections/Wishlist + Reviews across entities (COL-1, REV-1)
**Refs:** PRD COL-1, REV-1 · PDD §4 content · Feature map §16, §18
**Prompt:**
Implement in `modules/content`: `collections` (default "Want to go" + **Wishlist** auto-created per user; custom collections with name/description/notes, public/private, share link, follow, collaborative invite/remove, notifications, report; limits/naming rules from config; featured/city collections + Explore Weekly editorial hooks for CMS), `collection_items(entity_type business|product|event, entity_id)`; `reviews(entity_type business|product|event|group, entity_id, user_id, rating 1–5, text, media[], status, recommended bool default true, helpful_count)`, sorting (default/recency/highest/lowest), filters, helpful votes, owner public/private replies with edit/delete, report → T&S case (P25), min length/rating scale from config, aggregate rating with minimum-threshold-before-display, "what people liked / went wrong" feedback taxonomy for group/event reviews, review analytics read model. Card actions `wishlist` and `rate` from P20 now persist here. Emit `review.created`, `collection.updated`.
**Acceptance:** tests: default collections created on registration; collaborative permissions; aggregate hidden below threshold; owner reply permissions.

### P23 · TASK-023 · `feed` module — Product Masonry (HOME-1, HOME-2, HOME-3 minus Gift, HOME-4, HOME-7)
**Refs:** PRD HOME-1..4, HOME-7 · PDD §7 · Feature map §6
**Prompt:**
Implement `modules/feed`: ranking `score = w_featured·featured + w_fresh·recency + w_geo·proximity + w_quality·image_quality + w_engagement·(likes+wishlists+events)` with weights in config; per-region daily seed `masonry_seed:{region}:{date}` for deterministic shuffle; featured interleave at `masonry_featured_ratio`, never adjacent from the same business; cursor pagination `base64(seed,lastScore,lastProductId)`; card payload (image variants, business name, price, share URL with deep link, visit URL, action availability from `can()`); `POST /events/drafts { fromProductId, type: meetup|date }` stored as `event_drafts` with the theme seeded, returning draft id (P43 takes ownership); admin `/admin/feed/rules` (featured weight, seed rotation, freshness, geo, column/breakpoint config, CMS hero/sections hook) and featured-products list; gate the whole v2 feed behind `masonry_home_v2`. k6 pagination load script.
**Acceptance:** determinism test (same seed → same order), adjacency test, cursor continuity test, k6 baseline recorded in `docs/perf/masonry-baseline.md`.

### P24 · TASK-024 · `social` core — friends, followers, blocks, DMs, business message threads, WS gateways (SOC-1, INB-1 foundation)
**Refs:** PRD SOC-1, INB-1 · PDD §5.1 Cassandra `messages`, `conversation_timeline`, §14 WebSocket · Feature map §19, §24
**Prompt:**
Implement `modules/social`: friends (request/accept/decline/remove, list, friends' event activity, nearby discovery behind `friends_enabled`, privacy, disable), followers (users, collections, businesses; limits), block/report (block hides both directions everywhere: search, dating, groups, events); conversations (`conversations` Postgres: kinds `direct`, `group`, `member_organizer`, `user_business` with `business_id`, later `match`, `event`), Cassandra `messages` + `conversation_timeline` (read state, archive, mute, leave), retention job from config, spam rate limits in Redis, DM entitlement (`dm.unlimited`), attachments via media module, WebSocket namespaces `/ws/chat` (Socket.IO gateway, JWT handshake, room per conversation, typing/read receipts) and `/ws/notifications`. Business threads expose `/business/:id/inbox` with status taxonomy (new/open/replied/archived/spam), search, attachments, AI-summary field (filled in P84), CRM-sync hook, anti-spam — venue/theme requests attach in P44.
**Acceptance:** Cassandra integration tests (write/read ordering, read state); block test across surfaces; WS auth rejection test; rate-limit test.

### P25 · TASK-025 · Trust & Safety core — reports, cases, enforcement, appeals, queues, support console (TS-1, TS-2)
**Refs:** PRD TS-1, TS-2 · PDD §5.2 `cases` · Feature map §31, §38 (support console)
**Prompt:**
Implement `modules/trust`: `report_reasons` CMS (per entity type), `reports`, unified `cases(entity_type, entity_id, reporter_id, reason_id, priority, assignee_id, status, evidence_json, actions_json, notes, appeal_status)` covering every entity (user, business, group, event, message, comment, discussion, media, review, response, Q&A, collection, listing, Talk post, call, product, gift), routing/escalation rules, tiered review, appeals; enforcement-actions service: ignore, warn, remove content, suspend, ban, suspend/close group, cancel event, restrict messaging/event creation, freeze payments (flag consumed by commerce), refund attendees (hook), revoke badges — each emits `trust.action` and writes immutable `admin_audit`; group-approval and business-submission queues integrate here with policy scan; moderation history per user; support console read APIs (user search, account/verification/subscription/entitlement status, restricted match & conversation viewer with audit, device/login/location history, moderation history, appeals, refunds, data requests). `POST /reports` from any client.
**Acceptance:** tests: report→case→action→audit chain; restricted user cannot create events (`can()` deny); appeal state machine; moderator role separation.

### P26 · TASK-026 · `commerce` core — Stripe, subscription lifecycle, Stripe Connect, fee_schedule, ledger, finance read models (PAY-1 web, PLAN-3, MON-1)
**Refs:** PRD PAY-1, PLAN-3, MON-1 · PDD §13, §5.2 `fee_schedule`, `transactions` · Feature map §28, §29 lifecycle
**Prompt:**
Implement `modules/commerce` + `modules/monetization` fee engine: Stripe customers, saved payment methods (Stripe Elements client tokens only), billing profiles, subscriptions (create/upgrade/downgrade with proration, cancel with reasons, renewals, grace period, snooze keeps subscription, failed-payment recovery/dunning from config, purchase history), Stripe Connect Express onboarding for businesses/organizers (payout accounts, country restrictions, currencies); signature-verified idempotent webhooks (`invoice.*`, `customer.subscription.*`, `payment_intent.*`, `charge.dispute.*`, `account.updated`) updating `user_subscriptions` and emitting `subscription.changed`; `fee_schedule(stream, region, plan_id, partner_id, effective_date, fee_type pct|fixed|tiered, value, currency, min, max, active)` with `resolveFee()` specificity partner > plan > region > global, effective-dated; `transactions` ledger rows for every movement with `fee_amount`, `stream`, `surface`; coupons/trials/intro offers; refunds; freeze-payments check from T&S; Super Admin finance read models (GMV, revenue by type, refunds, chargebacks, failures, retries, coupons, taxes, credits, invoices PDF via worker, MRR/ARR, payouts, reconciliation, fraud alerts, webhook logs). Integer minor units everywhere.
**Acceptance:** Stripe test-mode integration tests (subscription create → webhook → entitlement cache invalidated); fee-resolver property tests; ledger invariant test; replayed webhook is a no-op.

### P27 · TASK-027 · `ai` module core — provider abstraction, guardrails, kill switch, usage/cost (AI-1 foundation)
**Refs:** PRD AI-1 · PDD §4 ai, §11 embeddings · Feature map §33
**Prompt:**
Implement `modules/ai`: provider abstraction for LLM chat, embeddings, vision, STT, TTS (adapters: OpenAI-compatible, Anthropic, Google; selection + keys in config; verify each SDK's latest API), prompt registry (`ai_prompts(key, version, template, model, params, plan_required, daily_limit, token_limit)`), guardrails (input/output filters, PII scrubbing, max tokens), per-user/plan quotas via `can()` keys (`ai.assistant`, `event.ai_generate`), global kill switch `ai.enabled` and per-feature flags, usage/cost/error logging to Cassandra `analytics_events` + Postgres daily aggregates, admin endpoints (usage, cost, errors, logs, models/prompts), generic `AiService.run(promptKey, vars, ctx)`. No product features yet (semantic search P83, generation P84, moderation P85).
**Acceptance:** kill-switch test (all calls short-circuit); quota deny test; cost accounting test with mocked provider; PII scrub test.

### P28 · TASK-028 · `apps/web` consumer scaffold (Next.js 16, auth, layout, can() client, i18n)
**Refs:** CLAUDE.md (Frontend) · PDD §2 · Feature map §0, §1
**Prompt:**
Scaffold `apps/web`: Next.js 16 App Router, Turbopack, React Compiler, typed routes, Tailwind + `packages/ui`, route group `(consumer)`; `proxy.ts` for auth redirects + security headers (CSP with nonces, HSTS); BFF route handlers that set `HttpOnly; Secure; SameSite=Lax` cookies from API tokens and refresh silently; CSRF token on cookie-authenticated mutations; Server Components by default, Server Actions with zod (contracts) + in-action auth check; `useCan()` hook calling `/me/can` with cache; i18n per region (timezone, currency, language) using `next-intl` (verify latest); `next/image` with explicit `remotePatterns`; DOMPurify for rich text; `taint` for server-only data; WCAG AA baseline (skip links, focus rings, labelled controls); error/loading boundaries; Vitest + Testing Library + Playwright configs; auth pages: register (email / phone+OTP, CAPTCHA), login, social buttons, verify email, reset password, 2FA/passkey, Date Mode toggle in settings. `"use cache"` + `cacheTag/cacheLife` wired for public pages; `.well-known/apple-app-site-association` and `assetlinks.json` routes.
**Acceptance:** Playwright: register→verify→login→logout; only `NEXT_PUBLIC_*` in client bundle (bundle grep test); CSP report-only clean on all pages; axe checks pass on auth pages.

### P29 · TASK-029 · `apps/web` — masonry home, product card actions, business detail, search, collections, reviews, add/claim business
**Refs:** PRD HOME-1..4, BIZ-2, BIZ-5, BIZ-6, BIZ-7, SRCH-1/3/5, COL-1, REV-1 · Feature map §5, §6, §8, §9, §16, §18
**Prompt:**
Build consumer pages: **Home** masonry (client component, responsive breakpoints from admin config, infinite scroll with cursor, skeletons; card with image/business/price, **Share** and **Visit Site** icons, meatball menu Like / Wishlist / Rate / Gift this (rendered per Decision until `gift_this` flag + `can()` allow — P76) / **Create Event ▸ Meetup Event | Date Event** → `POST /events/drafts` → navigate to `/events/new?draft=` placeholder (form built in P52); every card action has an aria-label; upgrade prompt vs hide by Decision). **Search** page with map + list, all business/event/group filters, sponsored labels, suggestions, infinite scroll, AI review-highlight slot (filled P84). **Business detail** (SSR, SEO metadata, JSON-LD LocalBusiness) with header (badges, logo slot, open/closed), hours, photo gallery, products grid ("View products"), reviews with sorting/helpful/replies, action buttons Call / Directions / Website / Message (opens business thread) / Request Quote / Book / Reserve / Join Waitlist / Order / Save / Share / Check-in / **Create Event here** (draft with venue preselected) — each shown only when `can()`/eligibility allows; unbuilt ones flag-gated. **Collections** pages (default + custom, share/collaborate/follow). Review composer with media upload. Add-a-business, claim, suggest-edit, duplicate/fraud report forms.
**Acceptance:** Playwright: browse feed → like → wishlist appears in collection; search filter combos; business page SSR with correct open/closed; axe passes; Lighthouse perf ≥ 85 on home (record).

### P30 · TASK-030 · `apps/web` — profile, settings, privacy, deletion/export, notifications inbox, messaging, friends
**Refs:** PRD PROF-1/2/5, AUTH-6, AUTH-8, NOT-1, SOC-1 · Feature map §1, §2, §19, §32
**Prompt:**
Build: profile editor (media library reorder, video, bio, location, language; dating extension form generated from the field catalog with region/visibility/limit rules; Spotify connect; completion % and preview-as-others), privacy settings, badges, public profile page with stats; account settings (email/phone change, password, 2FA, passkeys, sessions/devices, Date Mode, delete/restore, immediate erasure, data export request, activity history); notification preferences (per-category email/SMS/push/inbox, marketing opt-in/unsubscribe) and in-app inbox; messaging UI (conversation list, thread, WS live updates, attachments, archive/mute/leave/block/report), friends/followers pages, nearby friends (flagged). Universal-link handler routes `/i/*` and `/play/*` as placeholders.
**Acceptance:** Playwright: edit profile → completion % updates; DM round-trip between two users; deletion shows 28-day restore banner; axe passes.

### P31 · TASK-031 · `apps/admin` scaffold + System & Users consoles (dashboard, users, support console, config, flags, roles, audit, cron, health, maintenance)
**Refs:** PRD CFG-1, CFG-2, FLAG-1, AUTH-7 · Feature map §38, §40 (System, Users)
**Prompt:**
Scaffold `apps/admin` (same stack/security as P28, route group `(admin)`, internal-role gate via `/me/roles`, optional IP allow-list, enforced 2FA for staff). Implement the full navigation tree of feature map §40 (every top-level and sub-item present; unbuilt sections render a "planned in TASK-###" page). Build: Dashboard (KPIs from health/analytics stubs), **Users** (Consumers, Business Owners/Staff, Organizers, Plus/Premium, Elite/Recognitions, Verification, Suspended/Banned; search, profile viewer, suspend/ban/reinstate, impersonate with reason + banner, device/login/location history, eligibility rules, registration config by country/platform, OAuth provider config), **Support console**, **System** (Feature Flags manager with targeting UI, Experiments placeholder, Global Settings editor with scope, Roles & Permissions matrix editor, Audit Logs viewer with before/after diff, Security, Cron jobs list, Health, Maintenance mode).
**Acceptance:** Playwright as Super Admin: toggle a flag and see `/flags/evaluate` change; edit config with audit diff visible; Read-only Auditor sees read-only UI.

### P32 · TASK-032 · `apps/admin` — Profiles, Locations, Businesses, Products, Home Feed, Content, Trust & Safety, Subscriptions, Notifications
**Refs:** PRD TAX-*, GEO-1, PROF-3, BIZ-2, BIZ-4, HOME-6/7, TS-*, PLAN-1/2, NOT-1 · Feature map §40
**Prompt:**
Build admin sections: **Profiles** (Field Catalog editor, Interests/Topics, Prompts & Opening Moves, Media limits/moderation); **Locations** (Countries/States/Cities/Neighborhoods with GeoJSON upload, Service Areas, featured/unsupported); **Businesses** (All/Pending/Claimed, submission queue with duplicate suggestions, Verification & Licenses, Duplicates & Edits, rebrand/relocation, Categories/Services/Amenities/Attributes with filter mapping, Venues eligibility, Products moderation); **Home Feed** (Masonry Rules, Featured Products, Card Actions counts); **Content** (Reviews moderation, Photos/Videos queue, Collections/Wishlists, featured/city collections); **Trust & Safety** (Reports, Moderation Queue with case detail/actions/appeals, report-reason CMS, Rules, History); **Subscriptions** (Plan builder, Entitlements matrix grid, Quotas, Consumables placeholder, Pricing/Geo, Trials/Coupons, History); **Notifications** (Templates editor with preview/versioning/localization, Email/SMS/Push provider settings, Inbox, Triggers list, category manager).
**Acceptance:** Playwright smoke per section (create category → appears in consumer filters; approve business submission → business live; change entitlement → `can()` result changes).

### P33 · TASK-033 · `apps/business` dashboard scaffold + Phase 1 features
**Refs:** PRD BIZ-1..4, CFG-2 (business RBAC), INB-1, PLAN-1/3, PAY-1, AUTH-4 · Feature map §7, §8, §24, §28, §29, §38
**Prompt:**
Scaffold `apps/business` (route group `(dashboard)`, business-role gate, location switcher, dashboard language). Build: registration/claim onboarding, listing editor (all BIZ-1 fields, map pin, service area, attributes, name-change request, closure/reopen request), hours manager, media/gallery, **Products** (CRUD, images, featured with entitlement prompt), **Venue** settings (available-as-venue, capacity, pricing, availability calendar), team management (invite, roles Owner→Billing Only, per-location and per-module access, job title), unified **Inbox** (threads, status, spam, archive, search, attachments), reviews & replies (public/private), plan/billing page (Stripe Elements, subscribe/upgrade/cancel, invoices, Connect payout onboarding), business activity log, data export, 2FA per policy, business verification/licence submission.
**Acceptance:** Playwright: claim → add product → mark venue-capable → product appears in consumer masonry and venue search; Billing Only role cannot edit listing.

### P34 · TASK-034 · `apps/mobile` (Expo) scaffold + Phase 1 screens + push adapter
**Refs:** CLAUDE.md (Mobile) · PRD HOME-*, BIZ-5, SRCH-1, PROF-*, SOC-1, NOT-1 · PDD §2
**Prompt:**
Scaffold `apps/mobile` with Expo (latest SDK, Expo Router, TypeScript strict, Hermes), consuming `packages/contracts`; tokens only in `expo-secure-store`; SSL pinning config for prod; biometrics with passcode fallback; deep links `jeiger://` + universal links `https://jeiger.com/*`; push via FCM/APNs (`expo-notifications`) registering device tokens and completing the P09 push adapter; Detox setup; EAS build profiles (dev/staging/prod) with ProGuard/R8. Screens: auth (email/phone OTP, social, 2FA), home masonry (FlashList, all card actions incl. Create Event → draft), search with map and filters, business detail with all action buttons, collections, reviews, profile editor (catalog-driven), settings (Date Mode, privacy, deletion/export), notifications inbox + preferences, messaging (WS), friends.
**Acceptance:** Detox: login → feed → like → collection; push token registered; lint rule forbids `AsyncStorage`; EAS dev build succeeds.

### P35 · TASK-035 · Phase 1 quality gate: coverage, e2e, load, contract, security sweep
**Refs:** PDD §18 · CLAUDE.md (Testing & quality gates) · PRD §8 NFR
**Prompt:**
Raise `apps/api` coverage to ≥80% (report committed to `docs/quality/phase1-coverage.txt`); Playwright e2e for consumer/business/admin Phase 1 journeys; Detox suite; k6 masonry pagination at 10× expected traffic with p95 recorded; OpenAPI contract snapshot test; `pnpm audit` clean; security checklist (OWASP ASVS L2 items for auth, session, access control, input validation, file upload, logging) recorded with fixes in `docs/security/phase1-review.md`; a test that reflects over all routes and asserts every mutating controller has `@Requires`; lint rules for no `any` / `@ts-ignore`. Fix everything found.
**Acceptance:** all gates green in CI; reports committed.

---

## Part B — Deployment Track 1: Kubernetes on Contabo, Helm, CD, Observability, first Staging

### P36 · TASK-036 · Contabo VPS + k3s cluster bootstrap, ingress, TLS, secrets, network policies
**Refs:** PDD §16 · CLAUDE.md (Kubernetes, VPS UFW) · ADR-006/007
**Prompt:**
Write `infra/k8s/bootstrap/` as idempotent scripts + docs: harden each Contabo VPS (non-root user, SSH keys only, fail2ban, unattended-upgrades, **UFW allowing only 80/443** publicly plus node-to-node on the private network), install k3s (servers + agents, Traefik disabled, embedded etcd if ≥3 servers), ingress-nginx (WebSocket upgrades, sticky-session annotation for Colyseus), cert-manager (Let's Encrypt HTTP-01 + DNS-01 option), Sealed Secrets controller + `kubeseal` workflow docs, namespaces `prod`/`staging`, default-deny NetworkPolicies with allow rules so only api/worker/game pods reach data stores, resource quotas, Pod Security Standards (restricted), metrics-server. Document DNS (`jeiger.com`, `api.`, `business.`, `admin.`, `game.`, `staging.*`).
**Acceptance:** `kubectl get nodes` Ready; a test Ingress with TLS serves 200; a pod in `default` cannot reach the data-store namespace (netpol test); redacted UFW status committed.

### P37 · TASK-037 · Data stores on Kubernetes + object storage + backups
**Refs:** PDD §16 (StatefulSets, Backups) · CLAUDE.md (data-store hardening) · PDD §20 (Cassandra ops risk)
**Prompt:**
Add `infra/k8s/data/`: PostgreSQL primary + streaming replica (choose CloudNativePG vs Bitnami; justify in ADR-010; TLS, per-app roles, nightly base backup + WAL archiving to object storage, PITR restore doc), Cassandra 3-node StatefulSet (PasswordAuthenticator, role-scoped keyspaces, strict TTLs on log tables, snapshot CronJob), Redis with Sentinel (`requirepass`, protected-mode), OpenSearch 3-node with security plugin, MinIO or Contabo Object Storage credentials with versioning and lifecycle rules, and a `backup-verify` CronJob restoring the latest Postgres backup into a scratch namespace and logging row counts. Node anti-affinity, PVC storage classes, resource limits. No LoadBalancer services for stores.
**Acceptance:** all StatefulSets Ready in staging; backup CronJob run succeeds and restore-verify logs row counts; replication-lag metric visible.

### P38 · TASK-038 · Helm charts for all deployables, migrations job, HPA/PDB
**Refs:** PDD §16 · CLAUDE.md (Kubernetes)
**Prompt:**
Create `infra/helm/jeiger/` umbrella chart with templates for `api-core`, `api-worker`, `notification-worker`, `indexer`, `colyseus` (placeholder image until P59; sticky-session Service), `web-consumer`, `web-business`, `web-admin`: Deployments with non-root `securityContext`, read-only root FS, requests/limits, liveness/readiness from Terminus, HPA on CPU + BullMQ queue depth (KEDA or custom metrics — decide, document), PDBs for api and game, pre-install/pre-upgrade hook Job running Postgres migrations + Cassandra CQL migrations + OpenSearch index templates, ConfigMaps for non-secret config, SealedSecret references, Ingress per host with WebSocket annotations, `values-staging.yaml` / `values-prod.yaml`. `helm lint` + `helm template` snapshot tests in CI.
**Acceptance:** `helm install --dry-run` renders cleanly for both envs; migration hook runs before rollout in staging; HPA scales `api-core` under a k6 run.

### P39 · TASK-039 · `deploy.yml` — GHCR images, Helm upgrade staging → prod on approval, smoke tests, rollback
**Refs:** CLAUDE.md (GitHub Actions) · PDD §16 CI/CD
**Prompt:**
Add `.github/workflows/deploy.yml` on `v*` tags: build & push all images to GHCR (sha + semver tags, SBOM + provenance attestation), `helm upgrade --install` to `staging` via a GitHub Environment (OIDC/short-lived kubeconfig), smoke tests (health, login, feed fetch, admin flags read), then `prod` job gated by required reviewers; automatic rollback on failed smoke; result notification via webhook. Actions pinned by SHA; least-privilege permissions. Add `docs/RELEASE.md` (tagging, rollback, hotfix).
**Acceptance:** `v0.1.0-rc.1` deploys to staging automatically and prod only after approval; rollback path demonstrated by deliberately failing smoke once.

### P40 · TASK-040 · Observability: Prometheus, Grafana, Loki, Tempo, dashboards-as-code, alerts
**Refs:** PDD §17 · PRD §8 Observability
**Prompt:**
Deploy kube-prometheus-stack, Loki (alloy), Tempo; wire OTel from api/game/web to Tempo; pino → Loki with PII redaction verified; BullMQ exporter; Postgres/Cassandra/Redis/OpenSearch exporters. Grafana dashboards as code (`infra/observability/dashboards/*.json`) matching PDD §17: API (p50/p95, error rate, RPS per module, entitlement deny reasons), Queues, Game (placeholders until P59), Event funnel (placeholders until P47), Commerce, Data stores, Notification delivery. Alerts: SLO burn-rate for 99.9% API, queue age > 5 min, game timer job failures, webhook failures, replication lag, disk. Alertmanager → email/Slack. Traces carry `eventId`, `gameId`, hashed `userId`.
**Acceptance:** dashboards render with live staging data; synthetic 5xx burst triggers the burn-rate alert in staging; trace search by `eventId` works.

### P41 · TASK-041 · First staging release (Phase 1), flag rollout, ops checklist
**Refs:** PDD §19 step 1 · PRD §10 Phase 1
**Prompt:**
Cut `v0.1.0`, deploy to staging via P39, seed staging with taxonomy/geo/plans/config/flags, create test accounts for every role, run the full Playwright suite against staging, enable `masonry_home_v2` at 10% then 100% and confirm dashboards; verify AASA/assetlinks; verify email/SMS via real providers in test mode; write `docs/ops/CHECKLIST-release.md` and `docs/ops/RUNBOOK-incident.md` v1.
**Acceptance:** staging Phase 1 fully functional; evidence (Grafana screenshot paths, Playwright report) committed.

---

## Part C — Phase 2: Groups, Unified Event Engine & Cost Sharing

### P42 · TASK-042 · `group` module — groups, approval, privacy, membership, roles (GRP-1, GRP-2, GRP-3)
**Refs:** PRD GRP-1..3 · Feature map §10 · PDD §4 group
**Prompt:**
Implement `modules/group`: `groups` (name, custom URL slug rules, description, cover, location, topics, category, currency, social links, albums, visibility public|private with hide options for member list/descriptions/locations/discussions/albums and permanent privacy change), approval workflow (pending → approved/rejected with policy scan, duplicate detection, flagged keywords, reviewer notes → T&S queue), membership (join/leave, open vs approval, pending queue, photo requirement, ≤5 membership questions with answers, member directory, remove/ban/reinstate, custom titles, member activity), organizer roles from P13 with assign/transfer/force-transfer/close/restore/delete, `groups.max` entitlement, allowed domains config, search indexing (`group.updated`) honouring privacy, notifications (join request/approval). 
**Acceptance:** tests: approval state machine; private group excluded from index; role permission matrix enforcement; question limit.

### P43 · TASK-043 · `event` module core — types, create/edit, themes, participants, drafts, calendar lists (EVT-1, EVT-2, EVT-3, EVT-5, EVT-6)
**Refs:** PRD EVT-1/2/3/5/6 · PDD §5.2 `events`, `event_themes`, `event_participants`, §7 step 5 · Feature map §11
**Prompt:**
Implement `modules/event`: `events` per PDD schema with `type` enum covering in-person, online, hybrid, repeating, network, paid, free, fundraising, template, community, elite_only, **meetup**, **date**; each type individually flaggable (`event_type_rules(type, flag_key, feature_key)`) and gated via `@Requires('event.create.<type>')`; group-bound or standalone (Date/product-card events standalone); create/edit/cancel/delete/copy/draft/publish-announcement with limits from config (character limits, editor rules, file limits, scheduling limits, max topics 5, speakers/hosts with host permissions, cancellation rules, restore/archive); `event_themes` search-and-add with admin max (`event.max_theme_products`); participants (`event_participants` name/email/phone, invite non-members, `event.max_participants`, contact validation, per-organizer anti-spam throttles); take ownership of `POST /events/drafts` (`fromProductId` seeds theme, `venueBusinessId` preselect, `matchId` reserved for P69); personal calendar lists (attending/hosting/saved/past); `events.per_month` quota; emit `event.published|updated|cancelled`; index `event_index`. AI-generation endpoint stub delegating to P84.
**Acceptance:** tests: type gating via flags/entitlements; theme max; participant cap and anti-spam; draft from product carries theme; index update.

### P44 · TASK-044 · Venue binding, venue bookings, business inbox routing (EVT-4, RST-4, INB-1 routing)
**Refs:** PRD EVT-4, RST-4, INB-1 · PDD §8.5 · Feature map §11, §22, §24
**Prompt:**
Add `venue_bookings(id, event_id, business_id, slot_start, slot_end, party_size, status requested|accepted|declined|proposed_time|cancelled, proposed_slot, capacity_blocked, preorder_json, notes)`; trigger on `event.confirmed` (or `event.sent` when `venue.request_on_send=true`); route into the business inbox as a **Venue request** thread (P24) with Accept / Decline / Propose-time actions; theme-product usage notifications land in the same inbox; capacity blocking against `venue_capacity`/availability; pre-order of themed products recorded; `@Requires('venue.book')`; organizer notified on decision; venue search via OpenSearch with category eligibility + availability hint; "Create Event here" path from business detail. Emit `venue.booking.updated`.
**Acceptance:** tests: booking created at correct trigger per config; capacity block prevents overlapping accept; inbox thread visible to business Manager, not Billing Only.

### P45 · TASK-045 · `costshare` — schemes, apportionment engine, estimated cost, event & participant state machines (CS-1, CS-2, CS-3, CS-7, EVT-7)
**Refs:** PRD CS-1/2/3/7, EVT-7 · PDD §8.1–8.3, §21 (`costshare.pct_steps`) · Feature map §12
**Prompt:**
Implement `modules/costshare`: `cost_share_schemes` catalog seeded with Meetup schemes ORGANIZER_ALL / EQUAL / CUSTOM and Date schemes RPS_CHALLENGE / ORGANIZER_ALL / FIFTY_FIFTY / CUSTOM (`enabled_regions`, `plan_required`, RPS toggle per region/plan); apportionment engine exactly as PDD §8.3 with `costshare.pct_steps` and structured field errors; estimated cost = venue pricing + Σ product price×qty (product prices authoritative per ADR-009) with organizer override stored alongside; apportionment table read model; **event state machine** Draft → Sent → PartiallyAccepted → Confirmed / Cancelled / Expired with guards and transition log, `invite_expires_at` + expiry job, organizer cancel; participant state machine Invited → Accepted/Rejected/CounterProposed; RPS_CHALLENGE hides other cost inputs (server rejects pct inputs for that scheme; 2 persons enforced). Property-based tests (fast-check): shares sum to 100%, steps respected, rounds ≤ max.
**Acceptance:** property tests pass; every state transition tested (allowed and forbidden); estimated-cost test with override.

### P46 · TASK-046 · Invitations: tokens, public form, in-app form, submit notifications (CS-4, CS-5, NOT-2 invitation triggers)
**Refs:** PRD CS-4, CS-5, NOT-2 · PDD §8.4, §12, §15 · CLAUDE.md (Invitation links)
**Prompt:**
On event submit: per participant generate 256-bit `invite_token`, store SHA-256 in `invite_token_hash`, single-use, expiry from `event.invite_expiry_hours`; signed URL `https://jeiger.com/i/{eventId}?t=…`; `POST /events/:id/participants/send` with idempotency key; notifications `event.invitation` via email + SMS with event details, apportionment table and **product pictures for Date Events** (email template with images; SMS with short link); public API `GET /i/:eventId?t=` (rate-limited, returns event summary + form schema) and `POST /i/:eventId/respond` with action approve|reject|counter (counter payload: pct, starts_at, venue_id) bound to token + participant id; in-app equivalent for logged-in users bypassing token via session; each response emits `event.participant.responded` → organizer notification (`event.decision` family); state machine updates (first accept → PartiallyAccepted; all accept → Confirmed; all reject → Cancelled). Seed templates `event.invitation`, `event.counter_proposal`, `event.decision`.
**Acceptance:** integration: expired token → 410; reuse → 409; forged → 404; Date Event email contains product image URLs; state transitions on responses.

### P47 · TASK-047 · Counter-proposal loop, organizer decisions, bounded rounds, auto-expiry, funnel metrics (CS-6)
**Refs:** PRD CS-6 · PDD §8.2, §8.4, §21 (`event.counter_proposal_max_rounds`, `event.counter.auto_reverify_venue`) · Feature map §12
**Prompt:**
Implement `proposal_rounds` per PDD: counter → round row (`round_no++`), organizer `POST /events/:id/proposals/:roundId/approve|reject`; approve updates event terms (pct/date/venue) and re-validates apportionment — if other participants' shares change they are re-invited for the changed terms; reject returns participant to Invited for a new round until `event.counter_proposal_max_rounds` → Rejected; per-round expiry (BullMQ delayed) and event-level auto-expiry; venue counter-proposal optionally re-requests availability when `event.counter.auto_reverify_venue=true`; notifications for each step; organizer response console read model (`GET /events/:id/responses`); emit funnel `analytics_events` (created→sent→accepted→confirmed, counter rounds, expiry) and fill the Grafana Event-funnel dashboard.
**Acceptance:** loop-to-max-rounds test; expiry test with fake timers; re-validation test when pct changes; funnel dashboard live.

### P48 · TASK-048 · `rsvp` basics (RSVP-1)
**Refs:** PRD RSVP-1 · Feature map §14 · PDD §4 rsvp
**Prompt:**
Implement `modules/rsvp`: RSVP Yes/Maybe/cancel, plus-ones with guest limits, capacity, opening date, deadline, RSVP questions, basic registration forms (Pro builder in P100), organizer add/remove attendees, edit guest counts, attendee list with entitlement-based detail (`attendee_list.full`), first-timers / shared-interests / age-gender insights under privacy aggregation rules, notifications (RSVP confirm, reminders, saved-event update), `attendees.max` entitlement, statuses. Waitlist/tickets/check-in in P86, dues/fundraising in P103.
**Acceptance:** tests: capacity enforcement; deadline; plus-one limit; free user sees limited attendee list.

### P49 · TASK-049 · Recurrence, online/hybrid with Zoom, save event, calendar/.ics/Google (EVT-8, EVT-9 calendar part)
**Refs:** PRD EVT-8, EVT-9 · Feature map §11
**Prompt:**
Recurrence engine (RRULE: daily/weekly/monthly/custom, edit one vs series, cancel occurrence/series, max repeats config, materialised-occurrence job), online/hybrid events (`hybrid_events` flag, meeting URL, password, instructions, hide-link-until-RSVP, provider whitelist, Zoom OAuth creating meetings), save event, personal calendar endpoints, `.ics` export (per event + tokenised personal feed), Google Calendar push (OAuth). Entitlements `event.online|hybrid|recurring`.
**Acceptance:** RRULE tests incl. DST; link hidden until RSVP; ics validates with an iCal parser.

### P50 · TASK-050 · Event photos, reviews, comments, chat; group discussions & statistics (EVT-9 content, SOC-4 event part, GRP-4)
**Refs:** PRD EVT-9, SOC-4, GRP-4 · Feature map §10, §11, §19
**Prompt:**
Event photos/albums (media module), event reviews (`event_reviews` flag), event comments (threaded replies, likes, delete, report, notifications, retention) and event chat (conversation kind `event`); group discussions (create/reply/like/follow/delete/lock/report, sorting, moderation queue, notifications), group statistics read model, organizer reputation scoring (quality score, thresholds, Super Organizer badge criteria, Featured Organizer, revocation). Moderation hooks to T&S.
**Acceptance:** threading/permissions/retention tests; flag off hides review composer; reputation score test.

### P51 · TASK-051 · `apps/web` + `apps/business` — Groups UI
**Refs:** PRD GRP-1..4 · Feature map §10
**Prompt:**
Consumer group pages (browse/search, group page with events, members, discussions, join with questions, privacy-aware rendering) and organizer surfaces in `apps/business` (create/edit group, approval status, membership queue, roles assignment, ban/reinstate, custom titles, statistics, discussions moderation, transfer/close, branding placeholder).
**Acceptance:** Playwright: create group → pending → admin approves → member joins with answers → posts discussion.

### P52 · TASK-052 · `apps/web` — Event creation forms (Meetup/Date), event pages, my events, calendar
**Refs:** PRD EVT-1..9, CS-1..3, HOME-4, BIZ-5 · PRD §7.1/§7.2 · Feature map §11, §12
**Prompt:**
Build `/events/new` consuming drafts: title / rich description (sanitized) / photo / date-time-duration-timezone / topics (≤5) / hosts & speakers / **Venue** (search over venue-capable businesses with availability hint) / address + map / "how to find us" / **Theme** (product search with "+" up to admin max) / participants (name/email/phone rows, cap) / **cost-sharing selector** rendering the schemes allowed for the type via `can()` — Meetup: organizer-all / equal / custom with live apportionment table and 10% steps validation; Date (exactly 2 persons): **RPS Challenge** (hides other cost inputs), organizer-all, 50-50, custom; estimated cost auto-computed and editable; recurring + online/hybrid options behind flags; AI description button (flag-gated until P84); draft save, copy, submit with idempotency. Event page (state badge, theme products, venue, participants status, apportionment, RSVP, photos, reviews, comments, chat, save, add-to-calendar/.ics/Google). My events / calendar views.
**Acceptance:** Playwright: product card → Date Event → RPS scheme hides inputs → submit → state Sent; Meetup custom % error shown on the right row.

### P53 · TASK-053 · `apps/web` — Invitation public form `/i/:eventId`, organizer response console
**Refs:** PRD CS-5, CS-6 · PDD §8.4
**Prompt:**
Public invitation route (no auth; token in query; event summary, product pictures for Date Events, apportionment table, Approve / Reject / **Counter-propose** form with new %, date, venue search; expired/used states), in-app version for logged-in participants, organizer response console (per-participant status, counter-proposal cards with approve/reject, round counter vs max, expiry countdown, re-send).
**Acceptance:** Playwright: participant counter-proposes → organizer rejects → new round → approve → Confirmed.

### P54 · TASK-054 · `apps/business` — Venue requests inbox, theme-product requests, bookings calendar
**Refs:** PRD RST-4, INB-1 · Feature map §22, §24
**Prompt:**
Venue request threads with Accept / Decline / Propose time, capacity view, pre-ordered themed products, bookings calendar, theme-usage notifications, inbox routing-rules UI.
**Acceptance:** Playwright: confirmed Date Event → venue request appears → accept → organizer notified.

### P55 · TASK-055 · `apps/admin` — Groups, Events, Cost-Share Proposals, Venue Bookings, RSVPs consoles
**Refs:** Feature map §40 (Groups, Events, RSVPs & Attendance) · PRD CS-9 (tables; charts in P89)
**Prompt:**
Admin: Groups (All, Pending Approval with policy-scan output, Private, Roles, Discussions, Group Reviews), Events (All, Meetup Events, Date Events, Community/Elite, Online/Hybrid/Recurring, Paid placeholder, Templates placeholder, **Cost-Share Proposals** with round history, **Venue Bookings**, scheme catalog editor with % steps and region/plan toggles, event-type rules/flags, editor/character limits), RSVPs & Attendance (RSVPs list; Waitlists/Tickets/QR/No-shows placeholders).
**Acceptance:** Playwright smoke; scheme edit changes what `/events/new` offers.

### P56 · TASK-056 · `apps/mobile` — Groups, events, invitation forms, deep links
**Refs:** PRD EVT-*, CS-*, GRP-* · CLAUDE.md (Mobile deep links)
**Prompt:**
Mobile: groups (browse/join/discuss), event creation form (parity with P52, native pickers, venue/theme search), event page, my events/calendar, invitation deep link `jeiger://i/{eventId}?t=` and universal link → in-app form (approve/reject/counter), organizer response screen, RSVP. Detox flows.
**Acceptance:** Detox: open invitation link → counter-propose → organizer approves (API-assisted).

### P57 · TASK-057 · Phase 2 quality gate + staging release + pilot-region enable
**Refs:** PDD §18 (token expiry, counter-proposal loop), §19 step 2
**Prompt:**
Add missing integration tests, Playwright/Detox journeys for PRD §7.2, funnel dashboard verified, coverage ≥80%, cut `v0.2.0`, deploy to staging, enable Meetup Events + cost sharing for a pilot region via flags/geo rules, run the release checklist.
**Acceptance:** evidence committed; pilot region flag matrix documented.

---

## Part D — Phase 3: RPS Game & Dating

### P58 · TASK-058 · `game` module domain — RPS games/cycles, state machine, commit-reveal, forfeits, result binding, immutable log, outage fallback (RPS-3, RPS-5, RPS-6)
**Refs:** PRD RPS-3/5/6 · PDD §5.2 `rps_games`, `rps_cycles`, §9.1, §9.2, §21 · Feature map §13
**Prompt:**
Implement `modules/game`: `rps_games`, `rps_cycles` per PDD; state machine Created → InProgress → (cycles) → Finished / Cancelled / Fallback; `CommitRevealService` (`sha256(pick||nonce)`, validate reveals, reject mismatches and late reveals); cycle resolution: both pick → resolve; one picks → cycle forfeit to picker; neither → `rps.double_no_pick` policy (replay once then cancel by default; `challengee_wins` option); best-of from `rps.best_of`, window from `rps.cycle_minutes`; **authoritative timers**: `closes_at` in Postgres + Redis TTL mirror + BullMQ delayed job at `closes_at` resolving forfeits with no client connected; append-only Cassandra `rps_game_log` for every commit/reveal/resolution; result → costshare binding winner 0% / loser 100% → `event.confirmed` → emit `rps.result`; outage fallback: game-server heartbeat missing for `rps.outage_grace_minutes` → scheme FIFTY_FIFTY + notification, event proceeds; room-JWT issuer (`userId`, `gameId`, short TTL). Internal service-token endpoints for the Colyseus server.
**Acceptance:** unit tests for every transition and forfeit permutation; forged reveal rejected; timer job resolves with no room; fallback path test; log immutability test.

### P59 · TASK-059 · `apps/game` — Colyseus `RpsRoom` server (RPS-2, RPS-6)
**Refs:** PDD §9.2 · CLAUDE.md (Real-time) · PRD RPS-2
**Prompt:**
Scaffold `apps/game` (Colyseus latest, TS strict): `RpsRoom` keyed by `gameId`, `maxClients=2`, join requires room JWT (verify Ed25519 public key), matchmaking by game id only (no lobby), schema state (cycle no, deadlines, scores, phase commit|reveal|resolved, opponent connected, equipped skins), messages `commit`, `reveal`, `emote`; server never trusts client results — persists commits/reveals via P58 internal API and reads authoritative state; `allowReconnection(client, 300)` + rehydration from DB on (re)start; heartbeat to Redis for outage detection; metrics (active rooms, reconnects, forfeits, resolution latency); real Dockerfile + Helm values (sticky sessions); load harness for 1,000 concurrent rooms.
**Acceptance:** two clients complete a best-of-3 with commit-reveal; forged reveal rejected; disconnect/reconnect within 300s keeps state; 1,000-room load result recorded.

### P60 · TASK-060 · RPS timers, notifications, countdown reminders, Game dashboard (RPS-3, RPS-4, NOT-2 rps triggers)
**Refs:** PRD RPS-3, RPS-4, NOT-2 · PDD §9.2 Notifications, §21 (`rps.reminders`)
**Prompt:**
Templates and scheduling for `rps.challenge`, `rps.accepted`, `rps.declined`, `rps.cycle_opened` (every cycle), `rps.countdown` at `rps.reminders` offsets (cancelled on commit), `rps.result`, `rps.fallback`, challenge expiry — email/SMS/push with **Play** deep link (`jeiger://play/{gameId}` / `https://jeiger.com/play/{gameId}`); fill the Grafana Game dashboard (rooms, forfeits, cycle latency, outage fallbacks).
**Acceptance:** T-10/T-1 reminders scheduled at cycle open and cancelled on commit; notification-burst k6 on cycle open.

### P61 · TASK-061 · RPS challenge lifecycle from Date Event form (RPS-1) + require-match hook
**Refs:** PRD RPS-1, CS-2 · PDD §9.1 · PRD §7.1 · PDD §21 `date_event.require_match`
**Prompt:**
Date Event with scheme RPS_CHALLENGE → invitee **Accept** (P46 form) creates game (`game.created`) and notifies both with Play links; **Reject** → event Cancelled + organizer notified; `@Requires('rps.challenge')` + `rps_challenge` flag + region/plan toggle from scheme catalog; `date_event.require_match` hook interface (P67 supplies the match check; until then invitees limited per config).
**Acceptance:** integration test for PRD §7.1 steps 1–6 with mocked room; reject path.

### P62 · TASK-062 · `apps/web` — 3D RPS client (React Three Fiber) + 2D fallback
**Refs:** PRD RPS-2 · PDD §9.3, §21 (`rps.render_mode`) · Feature map §13
**Prompt:**
`/play/[gameId]`: Colyseus client hook (join with room JWT, reconnect), R3F scene (arena, two hands, countdown ring bound to server deadline, pick UI R/P/S → local nonce → commit → reveal on request, result animation, sound/mute, emotes), skins from a virtual-goods catalog stub (P102), 2D fallback by `rps.render_mode`/device, accessibility (keyboard picks, reduced motion), Play deep-link handling.
**Acceptance:** Playwright two contexts complete a match; reduced-motion renders 2D; code-review note confirms no client-side result computation.

### P63 · TASK-063 · `apps/mobile` — RPS client (expo-gl R3F + 2D) and Play deep link
**Prompt:** Mobile Play screen with R3F on `expo-gl` (verify compatibility), 2D fallback, push tap → deep link → room join, reconnect, haptics/sound.
**Acceptance:** Detox: simulated challenge push → Play → commit pick.

### P64 · TASK-064 · RPS history, stats, badges, leaderboard, cheat reports, admin Games (RPS-7)
**Refs:** PRD RPS-7 · Feature map §13, §16 (RPS badges), §40 Games
**Prompt:** History/stats read models (wins/losses/forfeits/streaks), badges via badge manager, leaderboard (regional, weekly/all-time, opt-out/Incognito respected), gamification config, cheat-report feed (mismatched reveals, timing anomalies) → T&S; web + mobile screens; admin Games (RPS Rooms, Rules `rps.*`, Results & Forfeits, Leaderboards, Cheat Reports, asset/skin manager placeholder).
**Acceptance:** aggregation job test; leaderboard exclusion test.

### P65 · TASK-065 · `dating` — people_index, candidate generation, ranking weights, filters (DATE-2)
**Refs:** PRD DATE-2 · PDD §10 · Feature map §15
**Prompt:** Candidate engine: `people_index` documents (Date Mode on, verified, catalog fields, geo, preferences), hard filters (age, gender/orientation, verified, not blocked/passed/matched, Snooze/Incognito), basic filters (age, distance, gender, verified, languages, similar interests), premium filters via `@Requires('filters.advanced')` (height, exercise, education, religion, politics, drinking, smoking, children, intentions), regional ethnicity filter (US/CA via geo rules), "show others if I run out" relaxation, weighted ranking from `dating.weights` with Premium+ priority and fast-track likes, Redis-cached pages.
**Acceptance:** OpenSearch filter-combo tests; premium deny for Free; ranking determinism.

### P66 · TASK-066 · `dating` — swipe feed, daily quota, unlimited likes, Backtrack (DATE-1)
**Refs:** PRD DATE-1 · PDD §10 Swipes
**Prompt:** Swipes → Cassandra `swipe_actions`; like quota `INCR like_quota:{userId}` with TTL to reset, `dating.likes.unlimited` bypass, Backtrack (undo last pass only), exclusion of blocked/passed, pagination, admin feed config (quota manager, reset scheduler, interaction rules).
**Acceptance:** quota reset with fake timers; backtrack only reverts a pass; ordering test.

### P67 · TASK-067 · Matching rules, first-move timers, extend/rematch/unmatch, chat unlock (DATE-4)
**Refs:** PRD DATE-4 · PDD §10 Match timers · Feature map §15
**Prompt:** Mutual like → `matches` (unique pair) → `match.created` → locked conversation kind `match`; first-move rules by gender/orientation/nonbinary (config rules engine), Opening-Move bypass, `match.default_expiry_hours` expiry via delayed job, extend +`match.extend_hours` up to `match.extend_limit` (`dating.extend`), rematch (`dating.rematch`), unmatch (hide + report option); Date Mode off pauses timers; supply the `date_event.require_match` check to P61. Notifications: new match, expiring match, message.
**Acceptance:** rule matrix tests; expiry/extend tests; first-move enforcement in chat gateway.

### P68 · TASK-068 · Consumables wallet + Liked You, Notes, SuperSwipe, Spotlight, Discover (PAY-2, DATE-5, DATE-3)
**Refs:** PRD PAY-2, DATE-5, DATE-3 · Feature map §15, §28 · PDD §13 Ledger
**Prompt:** Consumables in commerce: `consumable_skus` (packs, regional pricing, expiry), `wallet_balances` + append-only `wallet_ledger`, weekly credit grants from entitlements with reset scheduler and expiry, Stripe purchase (store purchase in P78). Dating: **Liked You** (blurred for Free, full for `dating.liked_you.full`, Notes & SuperSwipes prioritised, filters, instant match), **Notes** (150 chars, weekly quota, purchasable, RBYS hook from P71), **SuperSwipe**, **Spotlight** (ranking multiplier for duration), **Discover** (daily 09:00 refresh job, `discover.recommended_count`, compatibility weights, like/not-for-me/Note/SuperSwipe).
**Acceptance:** ledger invariants; weekly grant + expiry; blurred vs full response shape.

### P69 · TASK-069 · Suggest a Date → Date Event; Share Date (DATE-6)
**Refs:** PRD DATE-6 · PDD §10 · Feature map §15
**Prompt:** From a match: `POST /events/drafts { type:'date', matchId }` seeds both participants (`suggest_a_date` flag/geo experiment); **Share Date**: after `event.confirmed`, updatable shareable link (expiring, revocable) with time/venue/match name for trusted contacts, auto-updated on event changes; notifications; admin Share Date manager.
**Acceptance:** non-matched invitee denied when config true; share link reflects venue change; revoke works.

### P70 · TASK-070 · Verification: selfie + government ID (Veriff), under-age detection, organizer verification; Travel Mode (VER-1, VER-2 organizer, GEO-3)
**Refs:** PRD VER-1, VER-2, GEO-3 · Feature map §30, §4 · PDD §15
**Prompt:** Selfie verification (upload → AI face compare → human review queue → badge; retries/rejection/risk-triggered re-verification; under-age detection → T&S; regional mandatory rule gating Date Mode), government ID + selfie via provider abstraction (Veriff webhook, accepted docs per country, ID badge), "ask match to verify", organizer verification workflow. **Travel Mode**: virtual dating location (`geo.travel_mode`), city catalog, spoof detection (GPS vs IP vs velocity → T&S flag), `travel_mode` flag.
**Acceptance:** review-queue tests; mandatory-region gate; spoof heuristic unit tests.

### P71 · TASK-071 · Chat extras + Review Before You Send; Snooze & Incognito (SOC-2, DATE-7 part)
**Refs:** PRD SOC-2, DATE-7 · Feature map §19, §15
**Prompt:** GIF provider, voice notes (audio path in media pipeline), Question Game (catalog + custom), verification-request message type, **Review Before You Send** (ai safety model: warn / require edit / block, thresholds in config, runs before persist), Snooze Mode (durations catalog, keeps chats, Away status, feed/timer exclusion), Incognito (`dating.incognito`).
**Acceptance:** RBYS test with mocked model; snooze exclusion in candidate generation.

### P72 · TASK-072 · `apps/web` — Dating UI
**Refs:** PRD DATE-1..7, SOC-2, VER-1 · Feature map §15
**Prompt:** Swipe deck with quota/Backtrack, filters with upgrade prompts, Discover, Liked You, Notes/SuperSwipe/Spotlight with wallet, matches with timers/extend/rematch, chat with Opening Moves/GIFs/voice/Question Game/RBYS, Suggest a Date → Date Event form, Share Date panel, selfie/ID verification, Travel Mode, Snooze, Incognito, safety centre.
**Acceptance:** Playwright: mutual like → match → first-move rule → Suggest a Date → prefilled draft.

### P73 · TASK-073 · `apps/mobile` — Dating UI
**Prompt:** Parity with P72 (gesture deck, camera selfie verification, push-driven match/expiry alerts, IAP placeholders wired in P78). Detox flows.
**Acceptance:** Detox swipe → match → chat.

### P74 · TASK-074 · `apps/admin` — Dating consoles, verification queue
**Refs:** Feature map §40 (Dating, Trust & Safety ▸ Verification)
**Prompt:** Dating (People Feed config, Discover scheduler, Matching Rules, Liked You paywall rules, Notes/SuperSwipes/Spotlights catalog, Travel/Snooze/Incognito, Share Date, Bee/Experiments placeholder), Verification queue with compare view and under-age escalations, Subscriptions ▸ Consumables.
**Acceptance:** Playwright smoke; rule change affects match expiry in test.

### P75 · TASK-075 · Phase 3 quality gate + staging release (Date Events + RPS for verified users in pilot cities)
**Refs:** PDD §18, §19 step 3 · PRD §7.1
**Prompt:** Full PRD §7.1 e2e (Playwright + Detox), RPS load result, dating funnel dashboards, coverage, `v0.3.0`, staging deploy, enable `date_events` + `rps_challenge` for verified users in pilot cities; legal sign-off checklist for virtual goods recorded (coins stay off).
**Acceptance:** evidence committed.

---

## Part E — Phase 4: Business Suites & Monetization

### P76 · TASK-076 · Gift this — gifts, redemption, refunds, gift fee, wishlist gifting (HOME-5, COL-2, PAY-3 gifts, NOT-2 gift triggers)
**Refs:** PRD HOME-5, COL-2, PAY-3, NOT-2 · PDD §13 Gifts, §21 (`gift.expiry_days`) · Feature map §6, §18, §39
**Prompt:** `gifts` per PDD (recipient user/email/phone, `redeem_code_hash`, expiry), PaymentIntent with gift fee from `fee_schedule` stream `gift`, `@Requires('gift.send')` + `gift_this` flag, `gift.received` notification with redeem code + deep link, business fulfil/redeem (`gift.redeemed` → Connect payout minus commission), refund policy + disputes → T&S, breakage job after `gift.expiry_days`, gift limits config, **gift registry** from shared Wishlist (`wishlist.item_gifted`); enable meatball **Gift this** on web/mobile, business Gifts screen, admin Money ▸ Gifts.
**Acceptance:** Stripe test purchase → redeem → transfer recorded; breakage test; regional fee resolution.

### P77 · TASK-077 · Settlements, payouts, refunds, disputes for cost-share & RPS loser (CS-8, PAY-3)
**Refs:** PRD CS-8, PAY-3 · PDD §13 Settlement, §21 (`event.charge_at`) · ADR-009
**Prompt:** Settlement job on `event.confirmed`: PaymentIntents per participant for `share_pct × final_cost` at `event.charge_at` (on_confirm | T-24h | after_event), RPS loser 100%, saved method or hosted pay link with reminders, venue payout via Connect minus commission (stream `venue_booking`), venue deposits, cancellation refunds per venue rules, disputes → hold + T&S case, organizer Money view, business payouts view, admin Money ▸ Cost-Share Settlements/Refunds/Payouts/Disputes, failed-payment recovery.
**Acceptance:** Stripe test confirm → charge → transfer; T-24h scheduling; dispute hold; ledger invariants.

### P78 · TASK-078 · Mobile billing: Apple/Google subscriptions & consumables, receipt validation, webhooks (PAY-1 mobile)
**Refs:** PRD PAY-1, PLAN-1 · PDD §13 Mobile billing
**Prompt:** App Store Server API + Google Play Developer API: `plans.store_products_json` SKU mapping, server-side validation, App Store Server Notifications v2 + Google RTDN (signature-verified, idempotent) updating subscriptions/wallet and emitting `subscription.changed`, restore purchases, grace/billing-retry states, store-price parity; mobile purchase flows (verify current Expo IAP guidance).
**Acceptance:** sandbox purchase → webhook → entitlement live; replay-safe; restore works.

### P79 · TASK-079 · `ads` — campaigns, auction, placements, pacing, invalid clicks, boosts, ad-free (ADS-1, ADS-2)
**Refs:** PRD ADS-1, ADS-2 · PDD §13 Ad auction · Feature map §26, §39
**Prompt:** Advertisers, campaigns (budgets, geo/keyword/category/interest targeting, objective, creatives + moderation, AI optimisation hook, pause/cancel), placements (home masonry, search, event/group pages, mobile, product feed) CPM/CPC, auction `rank = bid × quality × relevance` from cached campaign state, CPC floors/ceilings + packages via `fee_schedule`/catalog, pacing via Redis budgets, invalid-click filtering, impression/click limits, attribution + reporting, billing via commerce; SKUs **Event Boost**, **Spotlight**, **Featured masonry placement**; `ads.free` hides ads; sponsored slots labelled in search/feed. `@Requires('ads.campaigns')`.
**Acceptance:** auction ranking tests; pacing; ad-free; sponsored labelled in API.

### P80 · TASK-080 · `services` — Request a Quote, leads, quotes, project lifecycle, response metrics, appointments (SVC-1)
**Refs:** PRD SVC-1 · Feature map §21
**Prompt:** Category eligibility, dynamic questionnaire builder, project submission with photos + AI service suggestion, send to one/multiple businesses with lead-distribution rules (Nearby Jobs), responses (quote amount, availability, message), comparison, lifecycle (save/status/hire/close/cancel/broadcast), response time/rate/quality metrics + Guaranteed program rules, appointment scheduling (calendar/URL, provider abstraction), inbox integration, `@Requires('raq')`.
**Acceptance:** lead distribution tests; metrics tests; eligibility deny.

### P81 · TASK-081 · `restaurant` — reservations, remote waitlist with SMS + AI wait, kiosk basics (RST-1)
**Refs:** PRD RST-1 · Feature map §22
**Prompt:** Reservations engine (availability by shifts/intervals/party rules/seating areas, guaranteed area, holds, confirm/modify/cancel, reminders, no-show tracking, booking links, card hold via SetupIntent, cancellation policies, partner booking APIs abstraction), remote waitlist (join, party size, AI wait estimate with heuristic fallback, live status/position, SMS updates, table-ready, cancel, no-show timeout), kiosk self-check-in basics; dashboard screens; consumer Reserve/Join Waitlist; `@Requires('reservations')`; venue bookings reserve against the same inventory.
**Acceptance:** availability/interval tests; waitlist ordering + timeout; SMS delivered in test.

### P82 · TASK-082 · Page upgrades, business posts, portfolio, branding, sponsors (PAGE-1)
**Refs:** PRD PAGE-1 · Feature map §25
**Prompt:** Upgrade-package entitlements (`highlights`, logo, custom CTA, remove competitor ads, slideshow, Verified License) in business detail rendering; business posts (updates/promotions/seasonal/new products, photos, CTA, schedule, expiry, feed reach, email promotion via notification campaigns, moderation); portfolio (albums, before/after, cost, timeline, CTA, AI organisation stub) with category eligibility; group/network branding; sponsors (approval, URL policy, order, visibility). Dashboard + admin screens.
**Acceptance:** entitlement toggles logo/CTA; post scheduling job test.

### P83 · TASK-083 · Q&A + AI RAG Q&A; semantic/NL/voice search; personalized ranking & discovery modules (QA-1, SRCH-2, SRCH-4)
**Refs:** PRD QA-1, SRCH-2, SRCH-4 · PDD §11 · Feature map §5, §20
**Prompt:** Business Q&A (ask/answer, multiple answers, helpful votes, follow, notifications, owner indicator, report, category enablement, role labelling); AI RAG Q&A with citations; embeddings in indexer (`dense_vector`), hybrid BM25 + kNN with admin blend, NL query parsing, voice search (STT), suggestions/trending; personalised ranking with admin weights; Recommended / Hot & New / Popular / "People also search for" / suggested events/groups/interests / "Near you".
**Acceptance:** hybrid query tests; RAG answer cites sources; weight change reorders results.

### P84 · TASK-084 · AI features: event generation & planner, gift suggestions, profile guidance/Best Photo, summaries/highlights, lead summaries, trash-talk bot (AI-1, PROF-4, EVT-3 AI, INB-1 AI)
**Refs:** PRD AI-1, PROF-4 · Feature map §33
**Prompt:** Using P27: event description generation (`event.ai_generate`, limits), AI event planner (venue/products/cost split suggestions), gift suggestions, profile guidance + photo feedback + Best Photo (`ai_photo_feedback`, cohorts), business summaries/review highlights/Popular Offerings/AI snippets in result cards, AI lead summaries in inbox, optional RPS trash-talk bot (flag), AI usage/cost dashboard; web/mobile/admin surfaces; prompts editable in admin.
**Acceptance:** each feature: mocked-provider test + quota test; kill switch disables all.

### P85 · TASK-085 · Media AI moderation & automated detection; review recommendation; recognition programs; guest survey (MED-1, TS-3, REV-2, REV-3)
**Refs:** PRD MED-1, TS-3, REV-2, REV-3 · Feature map §16, §17, §31
**Prompt:** Fill the moderation pipeline: Private Detector (blur with view-anyway/delete/block/report), weapon/QR/celebrity/stolen-photo detection, dish classification, Menu Vision stub (P98), AI-stitched videos/narration placeholder; detectors: spam, fake profile, fake review, scam, hate/harassment, Deception Detector (risk scoring, model versioning), duplicate listings/groups, location spoofing — tunable thresholds, feedback dashboards; review recommendation engine + Review of the Day; recognition programs (Elite Gold/Black, check-in badges, achievements, first-to-review, Super Organizer, Meetup+, RPS badges) rule engine; guest experience survey (SMS, NPS, custom questions, AI sentiment/summary). Admin AI ▸ Safety Models, T&S ▸ Spam/Fraud/Deception, Restaurants ▸ Surveys.
**Acceptance:** threshold tests per detector with mocked models; recognition rules tests; survey delivery test.

### P86 · TASK-086 · RSVP waitlist, QR tickets & check-in, paid tickets, organizer Money (RSVP-2, RSVP-3, RSVP-4)
**Refs:** PRD RSVP-2..4 · Feature map §14, §28 · PDD §13
**Prompt:** Waitlist (auto on capacity, position, `waitlist.priority` weighting, auto-promotion + claim window, organizer override/reorder, templates); QR tickets/attendee QR (signed), scanner valid 1h before → 24h after, manual check-in, statuses, bulk updates, attendance history, retention; paid tickets (tiers, early-bird, promo codes with limits/expiry, service fee via `fee_schedule`, `fee.exempt`, Stripe checkout, refunds, payouts, disputes); organizer Money page. `qr_checkin` flag; `event.ticketing`. Web/mobile (ticket wallet, organizer scanner) + dashboard + admin RSVPs ▸ Waitlists/Tickets/QR/No-shows.
**Acceptance:** promotion/claim-window tests; QR window; promo limits; Stripe checkout test.

### P87 · TASK-087 · Event Boost, event templates, Instant Match via QR, recommend profile (EVT-10, PROF-6)
**Refs:** PRD EVT-10, PROF-6 · Feature map §11, §2
**Prompt:** Boost purchase flow (ads SKU, budget/targeting, approval, featured override), templates (create/apply/versioning, Pro entitlement), Instant Match via event QR (identity service, access rules, match only when both in Date Mode), recommend-profile deep link (single-use, referral analytics, sharing flag).
**Acceptance:** boost reorders ranking; instant match rules; deep link single-use.

### P88 · TASK-088 · Talk forum, Community Managers, official events, organizer broadcasts (SOC-4 rest, NOT-1 broadcasts)
**Refs:** PRD SOC-4, NOT-1 · Feature map §19, §32
**Prompt:** Talk forum (categories/cities, threads, replies, report, `talk_forum`), Community Manager permissions + official community events CMS, organizer broadcasts (all members / attendees / RSVP segments / custom / network, throttling, export) with campaign tracking.
**Acceptance:** audience-resolution tests; throttle test.

### P89 · TASK-089 · `analytics` — ingestion, aggregation, dashboards for business/organizer/admin/dating (ANA-1, HOME-6, CS-9, MON-5 data)
**Refs:** PRD ANA-1, HOME-6, CS-9, MON-5 · Feature map §34 · PDD §5.1
**Prompt:** Ingestion API/SDK → Cassandra `analytics_events` (TTL), hourly/nightly rollups to Postgres; read models: Business (page views, impressions, ad clicks, website clicks, calls, messages, quotes, reservations, waitlist, directions, orders, leads, response metrics, spend, CPC, conversions, traffic source, day/hour, competitor insights, multi-location, product likes/wishlists/ratings/gifts, events booked as venue, theme usage), Organizer (members, growth, events, RSVPs, attendance, no-shows, waitlist, ratings, revenue, dues, tickets, comparisons, exports), Super Admin (users DAU/WAU/MAU, businesses, groups, events, RSVPs, reviews, searches, leads, messaging, ads, subscriptions MRR/ARR/ARPU/churn, consumables, AI usage/cost, moderation, fraud, geography, API, health, recommendation CTR, event funnel, counter-proposal rate, RPS games/forfeits, gift GMV, revenue by stream), Dating funnels, global masonry visualisations by product/business/category/region/time.
**Acceptance:** rollup tests with fixtures; query test per read model; TTL verified.

### P90 · TASK-090 · `cms` — homepage/masonry rules, landing pages, legal, content catalogs, navigation, campaigns (CMS-1)
**Refs:** PRD CMS-1 · Feature map §35
**Prompt:** Homepage editorial (hero, sections, featured categories/businesses/products/events/groups/cities, Hot & New, collections, city guides, stories, banners, testimonials), landing pages, FAQ/help/about/careers/blog/contact, legal with versioning/consent tracking + SEO, content-catalog localisation, navigation manager (web/mobile/footer; logged-out/member/organizer/Pro; role/plan/country/flag visibility) consumed by web/mobile, announcements & seasonal campaigns. Rendering in `apps/web` with `"use cache"` + `revalidateTag` on publish.
**Acceptance:** publish → cache revalidated; nav visibility rules; legal acceptance recorded.

### P91 · TASK-091 · Integrations console, webhooks, public API + developer console + metering (INT-1, MON-3 API tiers)
**Refs:** PRD INT-1, MON-3 · Feature map §36, §39 · PDD §14
**Prompt:** Provider registry (maps, OpenSearch, Stripe, Apple/Google billing, Twilio, SendGrid/Brevo, FCM/APNs, LLM/vision/STT/TTS, POS, CRM, Zapier, Zoom, reservation/ordering providers, Mailchimp, CAPTCHA, Veriff, GIF, RTC, analytics/BI, S3, CDN, **Colyseus**) with encrypted keys, rate limits, priority/failover, outbound webhooks (retries, logs), error logs. Public API: applications, API keys + OAuth clients/scopes, versions, per-tier rate limits (Base/Enhanced/Premium plans), field exposure per tier (Places-style, Leads, Events, Products), metering + monthly rollup, overage via `fee_schedule` `api_overage`, invoicing, abuse controls, developer portal (keys, usage, billing, docs). Contract tests per tier.
**Acceptance:** tier field-masking; rate limits; metering rollup; OpenAPI snapshot per tier.

### P92 · TASK-092 · Monetization streams configuration & revenue attribution (MON-2, MON-3 partial, MON-5)
**Refs:** PRD MON-2, MON-3, MON-5 · Feature map §39
**Prompt:** Seed `fee_schedule` for every launch stream (ad CPC/CPM, page upgrades, consumer/organizer subscriptions, consumables, ticket/dues fees, commissions for venue bookings/gifts/cost-share/RPS-loser, gift fees) with region/plan variants; bundles & **lifetime plans** (non-renewing perpetual entitlement, refund policy, store SKU mapping), **dynamic pricing engine** (price books per country/currency/platform, price tests, promo/intro offers, parity rules, scheduled changes), per-group Pro pricing with free Starter eligibility, pay-to-remove-ads conversion tracking, premium value drivers (support-tier routing, early-access flags), boost SKUs; attribution on every `transactions` row (`stream`, `region`, `plan_id`, `surface`, `partner_id`); dashboards by stream/region/plan/surface, GMV vs net, LTV, ARPU/ARPPU, take-rate, forecasting; admin Monetization ▸ Revenue Streams / Dynamic Pricing / Lifetime Plans.
**Acceptance:** 100% of test transactions attributed; price-book resolution; lifetime plan never renews.

### P93 · TASK-093 · `apps/business` — Phase 4 dashboard (ads, RAQ, reservations, posts/portfolio, analytics, money, gifts, developer)
**Prompt:** Ads wizard + analytics; RAQ leads/quotes/projects; Reservations & Waitlist consoles; Posts/Portfolio/Branding/Sponsors; Analytics (all business metrics); Money (payouts, gifts, settlements, tickets); Gifts fulfilment; per-module role access; Developer portal.
**Acceptance:** Playwright smoke per module with role checks.

### P94 · TASK-094 · `apps/web` + `apps/mobile` — Phase 4 consumer UI
**Prompt:** Gift this flow + wishlist gifting, ticket purchase/wallet/QR, RAQ + quote comparison, Reserve/Waitlist with live status, Q&A + AI Q&A, Talk forum, event boost (organizer), consumables wallet (web Stripe, mobile store), ad slots with labelling and ad-free, CMS-driven homepage/navigation, legal consent screens, voice search.
**Acceptance:** Playwright + Detox journeys; axe passes.

### P95 · TASK-095 · `apps/admin` — Phase 4 consoles
**Refs:** Feature map §40
**Prompt:** Money (all), Advertising (all), Services Marketplace (all), Restaurants (Reservations, Waitlists, Surveys), Content (Q&A, Business Posts, Talk, Comments), AI (all sub-pages), Analytics (all audiences), CMS (all), Integrations (all), Monetization (Revenue Streams, Ad Auction & CPC, Commissions & Rev-Share, API Plans & Metering, Dynamic Pricing), Discovery (Search, Ranking, Filters, Trending, Recommendations, Featured), Social (Messages, Friends, Followers, Blocks).
**Acceptance:** Playwright smoke; link-check test proves every §40 item resolves; remaining Phase-5 items marked planned.

### P96 · TASK-096 · Phase 4 quality gate + staging → first PROD release
**Refs:** PDD §18, §19 step 4
**Prompt:** Integration/e2e for gifts, settlements, tickets, ads, RAQ, reservations; contract tests; coverage; `v0.4.0`; staging then **prod** via approval; Phase 4 flags enabled progressively; go-live checklist executed (hardening completed in P109).
**Acceptance:** evidence committed; prod dashboards green for 24h.

---

## Part F — Phase 5: Scale

### P97 · TASK-097 · Guest Manager front-of-house + full Kiosk (RST-2)
**Refs:** PRD RST-2 · Feature map §22
**Prompt:** Tables, floor-plan editor, assignment, table/course statuses, server sections, party management, visit notes, guestbook/guest profiles, email capture, two-way texting, to-go, shifts (copy), calendar/list views, auto-remove, usage analytics, traffic attribution, daily reports; POS integration abstraction; Kiosk full (device entitlement, languages, requests, AI wait, position, SMS alert, host sync); paid add-on entitlements per location; venue bookings map to tables/rooms.
**Acceptance:** floor-plan CRUD; table state machine; add-on gating.

### P98 · TASK-098 · Menu & ordering with Menu Vision and delivery/takeout integrations (RST-3)
**Refs:** PRD RST-3 · Feature map §22, §39
**Prompt:** Menus (categories, items, prices, dish photos, dietary attributes, popular dishes), Menu Vision import (ai vision, `menu_vision` flag), ordering integration registry (delivery/takeout/catering) with commission via `fee_schedule`, consumer Order button, dashboard menu manager, admin Menus/Ordering.
**Acceptance:** menu import from fixture image with mocked vision; commission attribution.

### P99 · TASK-099 · AI Receptionist / Host phone system (AIP-1)
**Refs:** PRD AIP-1 · Feature map §23
**Prompt:** Programmable Voice provider abstraction: dedicated number, forwarding, greeting, agent name/voice (TTS), FAQ/RAG answers, lead qualification, message taking, transfer, spam filtering, recording + transcription + AI summary, SMS appointment/takeout links, call analytics, languages; Host mode (reservation booking/modify/cancel, waitlist add, current wait, dietary questions) integrated with P81/P97; add-on entitlement; retention/security rules.
**Acceptance:** call-flow tests with mocked telephony/LLM; retention job test.

### P100 · TASK-100 · Pro Networks, registration form builder, segmentation & campaigns (NET-1)
**Refs:** PRD NET-1 · Feature map §27
**Prompt:** Networks (profile, branding, links, unlimited groups, network admins, local organizers, sponsors), network/cross-group events and messaging, member analytics/exports, network API keys; form builder (all field types, required/conditional/consent, sensitive-field restrictions, retention, export permissions) replacing P48 basic forms; segmentation & campaigns; `network.create`; admin Enterprise & Networks ▸ Pro Networks/Segments.
**Acceptance:** cross-group visibility tests; builder validation; segment resolution.

### P101 · TASK-101 · Enterprise multi-location, bulk updates, enterprise ads, lead routing, data feeds (ADS-3)
**Refs:** PRD ADS-3 · Feature map §26, §27
**Prompt:** Organization/brand accounts (parent-child), location grouping, bulk updates via import engine, user/location permissions, multi-location analytics & surveys, lead routing, CRM/API data feeds, enterprise ads (Enhanced Profiles, Showcase, Spotlight, Audiences, display/video/CTV/audio placeholders, retargeting, co-branded, dynamic content, Conversion API, Store Visits, call tracking), enterprise contract manager + invoicing terms.
**Acceptance:** bulk import; routing rules; enterprise placement tests.

### P102 · TASK-102 · Virtual goods & coin economy for RPS — non-gambling (RPS-8)
**Refs:** PRD RPS-8 · PDD §9.4 · Feature map §13, §39 · ADR-009
**Prompt:** `virtual_goods` (skins, arena themes, animations, emotes, badges; rarity/drop rates), `user_inventory`, append-only `coin_ledger` with snapshots, earn rules and purchase via commerce (web + store SKUs), **compliance guard** rejecting cash-out semantics and blocking coin transfers except cosmetic gifting, age gate ≥18, `virtual_goods` flag with legal sign-off checklist, equip flow in P62/P63 clients, admin Monetization ▸ Virtual Goods and Games ▸ asset/skin manager.
**Acceptance:** compliance-guard tests; ledger invariants; age gate; equip reflected in room schema.

### P103 · TASK-103 · Fundraising campaigns & membership dues (RSVP-5)
**Refs:** PRD RSVP-5 · Feature map §14, §28
**Prompt:** Fundraising (campaign, goal, pledges, donor list, totals, provider integration, `fundraising` flag), dues (amount, frequency, trial, renewals, paid/unpaid, waive, refund, reminders, failed-payment retry), `group.dues` + `member_dues` flag, fees via `fee_schedule`, organizer Money completion, admin Money ▸ Tickets/Dues/Donations.
**Acceptance:** renewal/retry tests; totals test.

### P104 · TASK-104 · Voice & video calls (SOC-3)
**Refs:** PRD SOC-3 · Feature map §19
**Prompt:** RTC provider abstraction (verify latest options), signalling over `/ws/chat`, no number exchange, geo availability, limits, abuse reporting, quality monitoring, `calls` flag; web + mobile call UI; admin Social ▸ Calls.
**Acceptance:** signalling tests; geo deny.

### P105 · TASK-105 · Experiments/A-B & cohorts; Bee AI dating assistant pilot (FLAG-1 experiments, DATE-7 Bee)
**Refs:** PRD FLAG-1, DATE-7 · Feature map §37, §15
**Prompt:** Experiment manager (variants, cohorts, exposure logging, results read model), example experiments (Bee pilot, Suggest a Date, Liked You layouts); Bee: questionnaire CMS, assistant console, no-swipe matching for an invite-only cohort behind `bee_pilot` + geo flag.
**Acceptance:** deterministic assignment; exposure logging; cohort gating.

### P106 · TASK-106 · Certified Partner Program, data licensing, syndicated & email ads, partnerships/affiliates (MON-3 rest, MON-4 partial)
**Refs:** PRD MON-3, MON-4 · Feature map §39
**Prompt:** Certified Partner Program builder per category (criteria, audits, badge, membership fee, referral commission % or fixed, fair-price estimate config, payout/claw-back, disputes); data licensing (dataset catalog, anonymisation/consent rules, delivery feeds/exports, invoicing, audit); syndicated/off-platform ads (network integrations, rev-share, reporting); email/newsletter ad inventory (slots, frequency caps, premium suppression); partnerships & affiliates (registry, affiliate links, tracking codes, cookie windows, payouts, fraud checks). All fees via `fee_schedule`.
**Acceptance:** commission engine; anonymisation; affiliate attribution tests.

### P107 · TASK-107 · White-label / multi-brand tenant manager & SDK licensing (MON-4)
**Refs:** PRD MON-4, §3.2 · Feature map §39
**Prompt:** Tenant/brand manager (domain, theme, feature set, pricing, payment accounts) layered on flag/config `brand:` scopes, brand-aware rendering in web/mobile, cross-brand reporting; SDK licence manager (keys, metering, rev-share) exposing RPS/matching/review engines via the public API gateway. ADR-011 documents tenant isolation.
**Acceptance:** tenant isolation tests; SDK metering tests.

### P108 · TASK-108 · Phase 5 quality gate + release
**Prompt:** Tests, contracts, coverage, `v0.5.0`, staging → prod, flags on per legal/ops sign-off, feature map → PRD → PDD sync (feature map first per CLAUDE.md).
**Acceptance:** evidence committed.

---

## Part G — Production Hardening, DR, Store Release, Operations

### P109 · TASK-109 · Production hardening: security audit, secrets rotation, DR drills, NFR verification
**Refs:** PRD §8 NFR · PDD §15, §16, §20 · CLAUDE.md (Security & infrastructure)
**Prompt:** Full-store GDPR erasure verification in prod-like env; secrets rotation drill (JWT kid rollover, DB passwords, provider keys); backup restore + PITR drill with timings; Cassandra snapshot restore; failover tests (Postgres replica promotion, Redis Sentinel, OpenSearch node loss, Colyseus pod loss → reconnect → 50-50 fallback); NFR verification with k6/Lighthouse: masonry first paint < 1.5s on simulated 4G, search p95 < 500ms, RPS pick round-trip < 200ms in-region, 1,000 rooms; SLO dashboards + burn-rate alerts verified; `pnpm audit` + Trivy image scans clean; CSP enforce mode; OWASP ASVS L2 + MASVS checklist executed with fixes. Record in `docs/security/prod-hardening.md` and `docs/ops/DR.md`.
**Acceptance:** drills documented with timestamps/outcomes; NFR numbers meet targets or have an ADR with remediation.

### P110 · TASK-110 · Mobile store release, runbooks, handover
**Refs:** CLAUDE.md (Mobile) · PRD §8 Platforms
**Prompt:** EAS production builds, TestFlight + Play internal → production, store listings, privacy manifests/data-safety forms, universal links verified on devices, crash reporting (PII-scrubbed), OTA update policy; finalise runbooks (`docs/ops/`: incident, on-call, release, rollback, scaling, cost monitoring, provider-outage playbooks for Stripe/Twilio/email/LLM, game-server outage → fallback verification), admin user guide, developer onboarding guide; final feature map → PRD → PDD sync; close `Pending_Tasks.md`.
**Acceptance:** apps live in both stores; runbooks reviewed; `Pending_Tasks.md` empty.

---

## Appendix A — PRD requirement → prompt coverage

| PRD ID | Prompts | PRD ID | Prompts |
|---|---|---|---|
| AUTH-1 | P10, P11 | AUTH-2 | P11 |
| AUTH-3 | P10 | AUTH-4 | P11 (CAPTCHA), P12 |
| AUTH-5 | P11 | AUTH-6 | P12, P30 |
| AUTH-7 | P13, P31 | AUTH-8 | P12, P30 |
| PROF-1/2/3/5 | P16, P18, P30, P34 | PROF-4 | P84 |
| PROF-6 | P87 | TAX-1..4 | P16, P32 |
| GEO-1/2 | P15, P32 | GEO-3 | P70 |
| SRCH-1/3/5 | P21, P29 | SRCH-2/4 | P83 |
| HOME-1/2/3/4/7 | P20, P23, P29, P34 | HOME-5 | P76 |
| HOME-6 | P89 | BIZ-1/2/4/7 | P19, P33 |
| BIZ-3 | P20, P33 | BIZ-5/6 | P21, P29, P44, P81 |
| GRP-1/2/3 | P42, P51 | GRP-4 | P50, P51 |
| EVT-1/2/3/5/6 | P43, P52 | EVT-4 | P44 |
| EVT-7 | P45, P52 | EVT-8 | P49 |
| EVT-9 | P49, P50 | EVT-10 | P87 |
| CS-1/2/3/7 | P45 | CS-4/5 | P46, P53 |
| CS-6 | P47, P53 | CS-8 | P77 |
| CS-9 | P89, P95 | RPS-1 | P61 |
| RPS-2 | P59, P62, P63 | RPS-3/5/6 | P58, P60 |
| RPS-4 | P60 | RPS-7 | P64 |
| RPS-8 | P102 | RSVP-1 | P48 |
| RSVP-2/3/4 | P86 | RSVP-5 | P103 |
| DATE-1 | P66 | DATE-2 | P65 |
| DATE-3/5 | P68 | DATE-4 | P67 |
| DATE-6 | P69 | DATE-7 | P71, P105 |
| REV-1 | P22 | REV-2/3 | P85 |
| MED-1 | P17, P85 | COL-1 | P22 |
| COL-2 | P76 | SOC-1 | P24, P30 |
| SOC-2 | P71 | SOC-3 | P104 |
| SOC-4 | P50, P88 | QA-1 | P83 |
| SVC-1 | P80 | RST-1 | P81 |
| RST-2 | P97 | RST-3 | P98 |
| RST-4 | P44, P54 | AIP-1 | P99 |
| INB-1 | P24, P44, P84 | PAGE-1 | P82 |
| ADS-1/2 | P79 | ADS-3 | P101 |
| NET-1 | P100 | PAY-1 | P26 (web), P78 (mobile) |
| PAY-2 | P68 | PAY-3 | P76, P77 |
| PLAN-1/2 | P14 | PLAN-3 | P26 |
| VER-1 | P70 | VER-2 | P19, P70 |
| TS-1/2 | P25 | TS-3 | P85 |
| NOT-1 | P09, P88 | NOT-2 | P46, P60, P76 |
| AI-1 | P27, P84 | ANA-1 | P89 |
| CMS-1 | P90 | INT-1 | P91 |
| FLAG-1 | P08, P105 | CFG-1 | P07 |
| CFG-2 | P13 | MON-1 | P26 |
| MON-2 | P92 | MON-3 | P91, P92, P106 |
| MON-4 | P106, P107 | MON-5 | P89, P92 |

**PDD §21 config keys:** all seeded in P07; consumed in P45–P47 (`event.*`, `costshare.pct_steps`, `venue.request_on_send`, `date_event.require_match`), P58–P60 (`rps.*`), P62/P63 (`rps.render_mode`), P23 (`masonry_featured_ratio`), P76 (`gift.expiry_days`), P77 (`event.charge_at`).

**Feature-map §40 navigation:** fully realised across P31, P32, P55, P64, P74, P95, plus Phase-5 pages in P97–P107.

## Appendix B — Phase → version → release prompt

| Phase | Prompts | Tag | Release prompt |
|---|---|---|---|
| 0/1 Foundation | P01–P35 | v0.1.0 | P41 (after infra P36–P40) |
| 2 Events & Cost Sharing | P42–P56 | v0.2.0 | P57 |
| 3 RPS & Dating | P58–P74 | v0.3.0 | P75 |
| 4 Business & Monetization | P76–P95 | v0.4.0 | P96 (first prod) |
| 5 Scale | P97–P107 | v0.5.0 | P108 |
| Hardening & Stores | P109–P110 | v1.0.0 | — |
