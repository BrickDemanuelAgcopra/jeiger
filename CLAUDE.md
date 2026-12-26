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

## Workflow (one operator, owner ruling 2026-10-31)

- **Local Claude commits to `main` and tags `v*`; `deploy.yml` ships to prod; the smoke check rolls back.**
  No pull-request review, no required CI before a deploy, no staging stage, no reviewer on `prod`. `ci.yml`
  runs on every push to `main` for information only. ADR-174 (two operators) is superseded and
  `docs/ops/PROD-OPERATOR.md` is retired.
- Self-review before every commit. Every task ends with a self-review pass: re-read the diff,
  run `pnpm lint typecheck test`, confirm behaviour against the cited PRD ID, and hunt for hallucinations —
  verify every import, decorator, config key and CLI flag against installed `node_modules` or official docs.
- Never mark a task done without executed proof (test output, build log, applied migration).
- Work one task at a time from `docs/tasks/pending/` (`Pending_Tasks.md` is its index). On completion `git mv` its
  file to `docs/tasks/completed/`, tick it and add date, PRD IDs, files touched and verification evidence.
- Run `/clear` when a context cycle is reached (task finished, or context ≥ ~70% full) before starting the next
  task. After clearing, re-read this file, the next task's file, the last task record, and the PRD/PDD sections
  for the next task.
- Conventional Commits with PRD ID: `feat(costshare): counter-proposal rounds [CS-6]`. Small diffs.
- When a new reusable pattern emerges (guard, decorator, hook, query helper, workflow), add it to the
  `.claude/rules/<area>.md` file for its area (see Pattern library below), not to this file.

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
- **Pattern library.** The reusable patterns every earlier task recorded (store ports, `can()` steps,
  registries, locks, money, invitation tokens, console and surface rules…) live in `.claude/rules/*.md`, moved
  verbatim from this file. Each is scoped by `paths:` frontmatter and loads only when matching files are
  touched; when a task spans areas, read every file whose row applies before designing. A new pattern goes
  into the file for its area (create one, with `paths:`, and add a row here if none fits) — never back into
  this file, which `apps/api/test/quality/claude-md.test.ts` holds to 250 lines.

| File                             | Loads for                                                  | Covers                                                                                                                  |
| -------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `api-platform.md`                | `apps/api/**`                                              | infra/data layer, config, flags, notifications, broadcasts, campaigns, identity, RBAC, modes, event bus, analytics, CMS |
| `api-events-community.md`        | event, costshare, rsvp, group, restaurant modules          | events, negotiation, invitations, RSVPs, tickets, groups, venue bookings, templates, official events                    |
| `api-game.md`                    | `modules/game`, `apps/game`                                | RPS engine, Colyseus room, timers, leaderboards                                                                         |
| `api-tournament.md`              | `modules/tournament`, `contracts/src/tournament-*.ts`      | rulesets, completion grant, admission under a lock, draws                                                               |
| `api-dating-social-trust.md`     | dating, social, trust, profile modules                     | swipes, matches, chat, verification, visibility, detectors, forum                                                       |
| `api-commerce-ads.md`            | commerce, ads, services, monetization, entitlement modules | wallet, gifts, settlements, store billing, ads, service leads                                                           |
| `api-business-content-search.md` | business, restaurant, content, search, ai, feed modules    | business pages, reservations, Q&A, reviews, surveys, search, AI                                                         |
| `web-consoles.md`                | `apps/web`, `apps/business`, `apps/admin`, `packages/ui`   | consumer web, business dashboard, admin consoles, CMS cache                                                             |
| `mobile.md`                      | `apps/mobile`, `packages/ui-native`                        | Expo app, native deps, Detox                                                                                            |
| `quality-release.md`             | `apps/api/test`, `infra`, `.github`, e2e                   | phase gates, pilots, release rehearsal                                                                                  |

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
- Deep links `jeiger://` + universal `https://jeiger.com/…` for invitations and Play buttons. Store receipts
  validated server-side; entitlements updated on webhook. The RPS arena is the web's, built into the
  app (`pnpm --filter @jeiger/web build:phone-arena`), 2D fallback per `rps.render_mode`.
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
  rather than by a firewall (ADR-046 §3, PRD §12 q201). **SSH (22) is open to the world too**, by the
  owner's decision (2026-10-16, PRD §12 q185): keys only, no root, fail2ban (`SSH_FROM_ANYWHERE=1`,
  bootstrap README).
  No data store is ever internet-exposed.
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

- `ci.yml` on a push to `main` (and by hand), information only — it gates nothing: pnpm install (cached) →
  lint → typecheck → unit → integration (service containers) → build → `pnpm audit` → Docker build (no push).
- `deploy.yml` on a `v*` tag: build & push to GHCR (SBOM + signed provenance) → Helm upgrade into prod
  → smoke → automatic rollback on a smoke failure. **`docs/RELEASE.md` is the procedure and ADR-046 the reasoning.**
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

`docs/tasks/pending/TASK-###.md`, one file per open task: `- [ ] TASK-### · PRD IDs · scope · acceptance`, then
`Part: <key>` (a heading of the `Pending_Tasks.md` index, which lists no tasks). Closing it: `git mv` the file to
`docs/tasks/completed/TASK-###.md` (append if that ID's file exists) as `- [x] TASK-### · date · PRD IDs · files ·
verification`. Never add task lines to `Pending_Tasks.md` or recreate `Completed_Tasks.md`: a shared file conflicted
between every pair of open PRs (operator, 2026-10-22 and 2026-10-25); `claude-md.test.ts` holds the layout.
