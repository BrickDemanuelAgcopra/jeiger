# JEIGER — Pending Tasks

Seeded by **P01 · TASK-001** from `docs/IMPLEMENTATION_PLAN.md`. One line per prompt in the 110-prompt series; ordering is the dependency order fixed in §0.2, not PRD chapter order.

Format: `- [ ] TASK-### · PRD IDs · scope · acceptance`. PRD IDs come from the plan's Appendix A coverage map. Where a task carries no PRD requirement of its own (repo, infra, CI, release gates), the doc references from its `Refs:` line stand in their place; `—` means the plan cites neither — the case for the four UI-parity and quality-gate prompts whose requirements are covered by the task they mirror.

Rules (§0.4): one prompt per session, `/clear` between them; do not start a task until the previous one is recorded in `Completed_Tasks.md` with evidence; if a task overflows a context window, split it here into `TASK-###a/b/c` and finish them in order — never skip a bullet.

## Part A — Phase 0/1: Foundation & Core Platform

- [x] TASK-001 · CLAUDE.md (Monorepo, Task files) · PDD §16 deployables · Feature map §0 · Repository bootstrap, docs, ADRs, task files · `pnpm install` succeeds with empty apps; `pnpm turbo run lint` passes on the empty graph; both task files exist; ADRs committed.
- [x] TASK-002 · PDD §2, §5.1, §16 · CLAUDE.md (Security & infrastructure, Dependencies) · Local infrastructure & environment schema · `pnpm infra:up` brings all containers healthy; `psql`/`cqlsh`/`redis-cli` connections succeed with the non-root roles only; env schema validation fails fast on a missing key.
- [x] TASK-003 · PDD §6 feature keys, §14 API · CLAUDE.md (Validation, Frontend) · Feature map §29 entitlement matrix · `packages/contracts` and `packages/ui` scaffolds · both packages build, export types, and have ≥1 test; FeatureKey enum has no duplicates (test).
- [x] TASK-004 · CLAUDE.md (Backend) · PDD §14, §15 · `apps/api` NestJS 12 skeleton with global security · `pnpm --filter api dev` boots, `/api/v1/health/live` returns 200, Swagger at `/docs`, a request with an unknown DTO field returns 400 with fieldErrors, traces visible in Jaeger.
- [x] TASK-004b · CLAUDE.md (Frontend: Tailwind + shadcn/ui, `packages/ui`, `packages/config` presets) · PDD §2 Web client · Feature map §0 · Design system import (Claude Design → `packages/ui`): tokens in `packages/config/tailwind-preset.ts` + typed `tokens.ts`, ported consumer-web components, fixtures, Storybook reference implementation, DESIGN.md, ADR-012 · `pnpm --filter ui build|lint|typecheck|test` green; Storybook renders the imported kit from fixtures; axe passes on every story; tokens file is the only place colours/spacing are defined (grep test).
- [x] TASK-004c · CLAUDE.md (Mobile, Dependencies) · PDD §2 Mobile client, §9.3 · Feature map §6, §12, §13 · React Native design system import (`docs/design/Jeiger.zip` → `packages/ui-native`): theme from the shared token source, contract-aligned ProductCard/CostShareTable, MasonryFeed column prop, RPS 2D fallback pieces, Storybook entry, DESIGN.md, ADR-012 update · `pnpm --filter @jeiger/ui-native lint|typecheck|test` green in CI; token-sync test passes; every exported component has a test; no hard-coded colours or sizes outside `theme.ts`; no AsyncStorage.
- [x] TASK-005 · PDD §3, §5.1 · ADR-001..005 · CLAUDE.md (Data, Background work) · Data layer: TypeORM/migrations, Cassandra, Redis, OpenSearch, S3, BullMQ, event bus, Testcontainers · all listed tests pass under Testcontainers; `pnpm db:migrate` creates the `migrations` table only; health `/ready` reports all four stores.
- [x] TASK-006 · CLAUDE.md (GitHub Actions, Docker) · PDD §16 · CI pipeline, Dockerfiles for every deployable, remote cache · CI green on the current repo; `docker build` of each image succeeds locally; `docker run --read-only` starts `api-core` and answers `/health/live`.
- [x] TASK-007 · CFG-1 · `config` module: central settings, config tables, admin audit · unit tests for scope resolution + cache invalidation; migration test proves audit rows are immutable; Swagger shows `/admin/config`.
- [x] TASK-008 · FLAG-1 · `flags` module: feature flags, rollout, targeting · property test: rollout distribution within ±2% at 10k users; targeting matrix unit tests; evaluate endpoint never returns `targeting_json`.
- [x] TASK-009 · NOT-1 · `notification` engine core (NOT-1) · integration test sends an email through the pipeline to Mailpit and logs to Cassandra; throttling and suppression tests; provider failover test (primary adapter throws → secondary delivers).
- [x] TASK-010 · AUTH-1, AUTH-3 · `identity` — registration, login, sessions, verification, reset (AUTH-1 email part, AUTH-3) · integration tests: register→verify→login→refresh→rotate→reuse detected→family revoked; reset invalidates sessions; encrypted columns are unreadable in raw `psql` output.
- [x] TASK-011 · AUTH-1, AUTH-2, AUTH-4, AUTH-5 · `identity` — phone/OTP, social OIDC, Date Mode toggle, CAPTCHA (AUTH-1, AUTH-2, AUTH-5, AUTH-4 CAPTCHA) · OTP tests (expiry, max retries, resend cap, voice fallback path); OIDC tests against mocked providers; Date Mode cannot be enabled without verified phone (403 reason `mode`).
- [x] TASK-012 · AUTH-4, AUTH-6, AUTH-8 · `identity` — 2FA, passkeys, deletion/restore/erasure, GDPR export, audit trail (AUTH-4, AUTH-6, AUTH-8) · integration test proves erasure removes rows in every store; export job produces valid JSON; 2FA + passkey flows pass; lawful-basis off → no location stored.
- [x] TASK-012b · RPS-2, RPS-3, RPS-4 · PDD §9.1, §9.2, §9.3, §21 `rps.*` · Feature map §13 · RPS game design import (Claude Design `ui_kits/rps-mobile` → `packages/ui-native/src/game`, `packages/ui/src/game`, `packages/contracts/src/rps-view-state.ts`) · every state in the PDD §9.1 inventory has a story in both packages; `RpsViewState` schema tests pass; no game component imports networking or computes a winner (grep test); `DESIGN.md` records the screen → state-machine mapping.
- [x] TASK-013 · AUTH-7, CFG-2 · RBAC: internal roles, business roles, organizer roles, admin enforcement & impersonation (CFG-2, AUTH-7) · matrix unit tests; impersonation without reason → 400; every admin mutation writes `admin_audit`; Read-only Auditor cannot mutate anything (test sweep over admin routes).
- [x] TASK-014 · PLAN-1, PLAN-2 · `entitlement` — plans, entitlement matrix, quotas, `can()` resolver, `@Requires`, client SDK (PLAN-1, PLAN-2) · unit tests for every deny reason and their order; quota reset test with fake timers; cache invalidation test; a controller with `@Requires` returns 403 `{reason:'plan', upgradePath}` for a Free user.
- [x] TASK-015 · GEO-1, GEO-2 · `geo` module (GEO-1, GEO-2) · PostGIS query tests (point-in-polygon, radius); geocoder cache-hit test; `can()` denies with reason `geo` when a rule excludes the user's country.
- [x] TASK-016 · PRD TAX-1..4, PROF-3 · PDD §5.2 `profile_fields` · Feature map §2, §3, §35 (content catalogs) · `taxonomy` module + profile field catalog + content catalogs (TAX-1..4, PROF-3 catalog side) · topic merge test re-points references; eligibility hook test; field catalog seed test asserts limits (2/3/3/10).
- [x] TASK-017 · MED-1 · Media pipeline & upload safety (MED-* safety, storage, galleries) · tests: disguised `.png` containing PHP → rejected; image bomb → rejected; EXIF GPS removed; signed URL expires; transcode job produces MP4 + poster.
- [x] TASK-018 · PRD PROF-1..3, PROF-5 · PDD §5.2 `profiles`, `profile_field_values` · Feature map §2 · `profile` module (PROF-1, PROF-2, PROF-3, PROF-5) · validation tests per field type; region test (Opening Moves mandatory in CA); privacy test (hidden field absent from preview); completion % test.
- [ ] TASK-020 · BIZ-3 · Products catalog + product action log (BIZ-3, HOME-3 data side) · tests: minor-unit price validation (no floats); featured quota deny; action log write + aggregate job; theme search.
- [ ] TASK-021 · BIZ-5, BIZ-6 · `search` module + `indexer` worker (SRCH-1, SRCH-3, SRCH-5, BIZ-6 data) · integration tests against OpenSearch container: geo radius + filter combos, synonym hit, typo hit, private entity excluded, reindex idempotent.
- [ ] TASK-022 · REV-1, COL-1 · Collections/Wishlist + Reviews across entities (COL-1, REV-1) · tests: default collections created on registration; collaborative permissions; aggregate hidden below threshold; owner reply permissions.
- [ ] TASK-023 · PRD HOME-1..4, HOME-7 · PDD §7 · Feature map §6 · `feed` module — Product Masonry (HOME-1, HOME-2, HOME-3 minus Gift, HOME-4, HOME-7) · determinism test (same seed → same order), adjacency test, cursor continuity test, k6 baseline recorded in `docs/perf/masonry-baseline.md`.
- [ ] TASK-024 · SOC-1, INB-1 · `social` core — friends, followers, blocks, DMs, business message threads, WS gateways (SOC-1, INB-1 foundation) · Cassandra integration tests (write/read ordering, read state); block test across surfaces; WS auth rejection test; rate-limit test.
- [ ] TASK-025 · TS-1, TS-2 · Trust & Safety core — reports, cases, enforcement, appeals, queues, support console (TS-1, TS-2) · tests: report→case→action→audit chain; restricted user cannot create events (`can()` deny); appeal state machine; moderator role separation.
- [ ] TASK-026 · PAY-1, PLAN-3, MON-1 · `commerce` core — Stripe, subscription lifecycle, Stripe Connect, fee_schedule, ledger, finance read models (PAY-1 web, PLAN-3, MON-1) · Stripe test-mode integration tests (subscription create → webhook → entitlement cache invalidated); fee-resolver property tests; ledger invariant test; replayed webhook is a no-op.
- [ ] TASK-027 · AI-1 · `ai` module core — provider abstraction, guardrails, kill switch, usage/cost (AI-1 foundation) · kill-switch test (all calls short-circuit); quota deny test; cost accounting test with mocked provider; PII scrub test.
- [ ] TASK-028 · CLAUDE.md (Frontend) · PDD §2 · Feature map §0, §1 · `apps/web` consumer scaffold (Next.js 16, auth, layout, can() client, i18n) · Playwright: register→verify→login→logout; only `NEXT_PUBLIC_*` in client bundle (bundle grep test); CSP report-only clean on all pages; axe checks pass on auth pages.
- [ ] TASK-029 · BIZ-5, BIZ-6 · `apps/web` — masonry home, product card actions, business detail, search, collections, reviews, add/claim business · Playwright: browse feed → like → wishlist appears in collection; search filter combos; business page SSR with correct open/closed; axe passes; Lighthouse perf ≥ 85 on home (record).
- [ ] TASK-030 · AUTH-6, AUTH-8, SOC-1 · `apps/web` — profile, settings, privacy, deletion/export, notifications inbox, messaging, friends · Playwright: edit profile → completion % updates; DM round-trip between two users; deletion shows 28-day restore banner; axe passes.
- [ ] TASK-031 · AUTH-7 · `apps/admin` scaffold + System & Users consoles (dashboard, users, support console, config, flags, roles, audit, cron, health, maintenance) · Playwright as Super Admin: toggle a flag and see `/flags/evaluate` change; edit config with audit diff visible; Read-only Auditor sees read-only UI.
- [ ] TASK-032 · GEO-1, GEO-2 · `apps/admin` — Profiles, Locations, Businesses, Products, Home Feed, Content, Trust & Safety, Subscriptions, Notifications · Playwright smoke per section (create category → appears in consumer filters; approve business submission → business live; change entitlement → `can()` result changes).
- [ ] TASK-033 · BIZ-3 · `apps/business` dashboard scaffold + Phase 1 features · Playwright: claim → add product → mark venue-capable → product appears in consumer masonry and venue search; Billing Only role cannot edit listing.
- [ ] TASK-034 · CLAUDE.md (Mobile) · PRD HOME-_, BIZ-5, SRCH-1, PROF-_, SOC-1, NOT-1 · PDD §2 · `apps/mobile` (Expo) scaffold + Phase 1 screens + push adapter · Detox: login → feed → like → collection; push token registered; lint rule forbids `AsyncStorage`; EAS dev build succeeds.
- [ ] TASK-035 · PDD §18 · CLAUDE.md (Testing & quality gates) · PRD §8 NFR · Phase 1 quality gate: coverage, e2e, load, contract, security sweep · all gates green in CI; reports committed.

## Part B — Deployment Track 1: Kubernetes on Contabo, Helm, CD, Observability, first Staging

- [ ] TASK-036 · PDD §16 · CLAUDE.md (Kubernetes, VPS UFW) · ADR-006/007 · Contabo VPS + k3s cluster bootstrap, ingress, TLS, secrets, network policies · `kubectl get nodes` Ready; a test Ingress with TLS serves 200; a pod in `default` cannot reach the data-store namespace (netpol test); redacted UFW status committed.
- [ ] TASK-037 · PDD §16 (StatefulSets, Backups) · CLAUDE.md (data-store hardening) · PDD §20 (Cassandra ops risk) · Data stores on Kubernetes + object storage + backups · all StatefulSets Ready in staging; backup CronJob run succeeds and restore-verify logs row counts; replication-lag metric visible.
- [ ] TASK-038 · PDD §16 · CLAUDE.md (Kubernetes) · Helm charts for all deployables, migrations job, HPA/PDB · `helm install --dry-run` renders cleanly for both envs; migration hook runs before rollout in staging; HPA scales `api-core` under a k6 run.
- [ ] TASK-039 · CLAUDE.md (GitHub Actions) · PDD §16 CI/CD · `deploy.yml` — GHCR images, Helm upgrade staging → prod on approval, smoke tests, rollback · `v0.1.0-rc.1` deploys to staging automatically and prod only after approval; rollback path demonstrated by deliberately failing smoke once.
- [ ] TASK-040 · PDD §17 · PRD §8 Observability · Observability: Prometheus, Grafana, Loki, Tempo, dashboards-as-code, alerts · dashboards render with live staging data; synthetic 5xx burst triggers the burn-rate alert in staging; trace search by `eventId` works.
- [ ] TASK-041 · PDD §19 step 1 · PRD §10 Phase 1 · First staging release (Phase 1), flag rollout, ops checklist · staging Phase 1 fully functional; evidence (Grafana screenshot paths, Playwright report) committed.

## Part C — Phase 2: Groups, Unified Event Engine & Cost Sharing

- [ ] TASK-042 · PRD GRP-1..3 · Feature map §10 · PDD §4 group · `group` module — groups, approval, privacy, membership, roles (GRP-1, GRP-2, GRP-3) · tests: approval state machine; private group excluded from index; role permission matrix enforcement; question limit.
- [ ] TASK-043 · PRD EVT-1/2/3/5/6 · PDD §5.2 `events`, `event_themes`, `event_participants`, §7 step 5 · Feature map §11 · `event` module core — types, create/edit, themes, participants, drafts, calendar lists (EVT-1, EVT-2, EVT-3, EVT-5, EVT-6) · tests: type gating via flags/entitlements; theme max; participant cap and anti-spam; draft from product carries theme; index update.
- [ ] TASK-044 · BIZ-5, BIZ-6, EVT-4, RST-4, INB-1 · Venue binding, venue bookings, business inbox routing (EVT-4, RST-4, INB-1 routing) · tests: booking created at correct trigger per config; capacity block prevents overlapping accept; inbox thread visible to business Manager, not Billing Only.
- [ ] TASK-045 · EVT-7 · `costshare` — schemes, apportionment engine, estimated cost, event & participant state machines (CS-1, CS-2, CS-3, CS-7, EVT-7) · property tests pass; every state transition tested (allowed and forbidden); estimated-cost test with override.
- [ ] TASK-046 · CS-4, CS-5, NOT-2 · Invitations: tokens, public form, in-app form, submit notifications (CS-4, CS-5, NOT-2 invitation triggers) · integration: expired token → 410; reuse → 409; forged → 404; Date Event email contains product image URLs; state transitions on responses.
- [ ] TASK-047 · CS-6 · Counter-proposal loop, organizer decisions, bounded rounds, auto-expiry, funnel metrics (CS-6) · loop-to-max-rounds test; expiry test with fake timers; re-validation test when pct changes; funnel dashboard live.
- [ ] TASK-048 · RSVP-1 · `rsvp` basics (RSVP-1) · tests: capacity enforcement; deadline; plus-one limit; free user sees limited attendee list.
- [ ] TASK-049 · EVT-8, EVT-9 · Recurrence, online/hybrid with Zoom, save event, calendar/.ics/Google (EVT-8, EVT-9 calendar part) · RRULE tests incl. DST; link hidden until RSVP; ics validates with an iCal parser.
- [ ] TASK-050 · GRP-4, EVT-9, SOC-4 · Event photos, reviews, comments, chat; group discussions & statistics (EVT-9 content, SOC-4 event part, GRP-4) · threading/permissions/retention tests; flag off hides review composer; reputation score test.
- [ ] TASK-051 · GRP-4 · `apps/web` + `apps/business` — Groups UI · Playwright: create group → pending → admin approves → member joins with answers → posts discussion.
- [ ] TASK-052 · EVT-7 · `apps/web` — Event creation forms (Meetup/Date), event pages, my events, calendar · Playwright: product card → Date Event → RPS scheme hides inputs → submit → state Sent; Meetup custom % error shown on the right row.
- [ ] TASK-053 · CS-4, CS-5, CS-6 · `apps/web` — Invitation public form `/i/:eventId`, organizer response console · Playwright: participant counter-proposes → organizer rejects → new round → approve → Confirmed.
- [ ] TASK-054 · RST-4 · `apps/business` — Venue requests inbox, theme-product requests, bookings calendar · Playwright: confirmed Date Event → venue request appears → accept → organizer notified.
- [ ] TASK-055 · Feature map §40 (Groups, Events, RSVPs & Attendance) · PRD CS-9 (tables; charts in P89) · `apps/admin` — Groups, Events, Cost-Share Proposals, Venue Bookings, RSVPs consoles · Playwright smoke; scheme edit changes what `/events/new` offers.
- [ ] TASK-056 · PRD EVT-_, CS-_, GRP-* · CLAUDE.md (Mobile deep links) · `apps/mobile` — Groups, events, invitation forms, deep links · Detox: open invitation link → counter-propose → organizer approves (API-assisted).
- [ ] TASK-057 · PDD §18 (token expiry, counter-proposal loop), §19 step 2 · Phase 2 quality gate + staging release + pilot-region enable · evidence committed; pilot region flag matrix documented.

## Part D — Phase 3: RPS Game & Dating

- [ ] TASK-058 · PRD RPS-3/5/6 · PDD §5.2 `rps_games`, `rps_cycles`, §9.1, §9.2, §21 · Feature map §13 · `game` module domain — RPS games/cycles, state machine, commit-reveal, forfeits, result binding, immutable log, outage fallback (RPS-3, RPS-5, RPS-6) · unit tests for every transition and forfeit permutation; forged reveal rejected; timer job resolves with no room; fallback path test; log immutability test.
- [ ] TASK-059 · RPS-2 · `apps/game` — Colyseus `RpsRoom` server (RPS-2, RPS-6) · two clients complete a best-of-3 with commit-reveal; forged reveal rejected; disconnect/reconnect within 300s keeps state; 1,000-room load result recorded.
- [ ] TASK-060 · RPS-4, NOT-2 · RPS timers, notifications, countdown reminders, Game dashboard (RPS-3, RPS-4, NOT-2 rps triggers) · T-10/T-1 reminders scheduled at cycle open and cancelled on commit; notification-burst k6 on cycle open.
- [ ] TASK-061 · RPS-1 · RPS challenge lifecycle from Date Event form (RPS-1) + require-match hook · integration test for PRD §7.1 steps 1–6 with mocked room; reject path.
- [ ] TASK-062 · RPS-2 · `apps/web` — 3D RPS client (React Three Fiber) + 2D fallback · Playwright two contexts complete a match; reduced-motion renders 2D; code-review note confirms no client-side result computation.
- [ ] TASK-063 · RPS-2 · `apps/mobile` — RPS client (expo-gl R3F + 2D) and Play deep link · Detox: simulated challenge push → Play → commit pick.
- [ ] TASK-064 · RPS-7 · RPS history, stats, badges, leaderboard, cheat reports, admin Games (RPS-7) · aggregation job test; leaderboard exclusion test.
- [ ] TASK-065 · DATE-2 · `dating` — people_index, candidate generation, ranking weights, filters (DATE-2) · OpenSearch filter-combo tests; premium deny for Free; ranking determinism.
- [ ] TASK-066 · DATE-1 · `dating` — swipe feed, daily quota, unlimited likes, Backtrack (DATE-1) · quota reset with fake timers; backtrack only reverts a pass; ordering test.
- [ ] TASK-067 · DATE-4 · Matching rules, first-move timers, extend/rematch/unmatch, chat unlock (DATE-4) · rule matrix tests; expiry/extend tests; first-move enforcement in chat gateway.
- [ ] TASK-068 · DATE-3, DATE-5, PAY-2 · Consumables wallet + Liked You, Notes, SuperSwipe, Spotlight, Discover (PAY-2, DATE-5, DATE-3) · ledger invariants; weekly grant + expiry; blurred vs full response shape.
- [ ] TASK-069 · DATE-6 · Suggest a Date → Date Event; Share Date (DATE-6) · non-matched invitee denied when config true; share link reflects venue change; revoke works.
- [ ] TASK-070 · GEO-3, VER-1, VER-2 · Verification: selfie + government ID (Veriff), under-age detection, organizer verification; Travel Mode (VER-1, VER-2 organizer, GEO-3) · review-queue tests; mandatory-region gate; spoof heuristic unit tests.
- [ ] TASK-071 · DATE-7, SOC-2 · Chat extras + Review Before You Send; Snooze & Incognito (SOC-2, DATE-7 part) · RBYS test with mocked model; snooze exclusion in candidate generation.
- [ ] TASK-072 · PRD DATE-1..7, SOC-2, VER-1 · Feature map §15 · `apps/web` — Dating UI · Playwright: mutual like → match → first-move rule → Suggest a Date → prefilled draft.
- [ ] TASK-073 · — · `apps/mobile` — Dating UI · Detox swipe → match → chat.
- [ ] TASK-074 · Feature map §40 (Dating, Trust & Safety ▸ Verification) · `apps/admin` — Dating consoles, verification queue · Playwright smoke; rule change affects match expiry in test.
- [ ] TASK-075 · PDD §18, §19 step 3 · PRD §7.1 · Phase 3 quality gate + staging release (Date Events + RPS for verified users in pilot cities) · evidence committed.

## Part E — Phase 4: Business Suites & Monetization

- [ ] TASK-076 · HOME-5, COL-2, PAY-3, NOT-2 · Gift this — gifts, redemption, refunds, gift fee, wishlist gifting (HOME-5, COL-2, PAY-3 gifts, NOT-2 gift triggers) · Stripe test purchase → redeem → transfer recorded; breakage test; regional fee resolution.
- [ ] TASK-077 · CS-8, PAY-3 · Settlements, payouts, refunds, disputes for cost-share & RPS loser (CS-8, PAY-3) · Stripe test confirm → charge → transfer; T-24h scheduling; dispute hold; ledger invariants.
- [ ] TASK-078 · PAY-1 · Mobile billing: Apple/Google subscriptions & consumables, receipt validation, webhooks (PAY-1 mobile) · sandbox purchase → webhook → entitlement live; replay-safe; restore works.
- [ ] TASK-079 · ADS-1, ADS-2 · `ads` — campaigns, auction, placements, pacing, invalid clicks, boosts, ad-free (ADS-1, ADS-2) · auction ranking tests; pacing; ad-free; sponsored labelled in API.
- [ ] TASK-080 · SVC-1 · `services` — Request a Quote, leads, quotes, project lifecycle, response metrics, appointments (SVC-1) · lead distribution tests; metrics tests; eligibility deny.
- [ ] TASK-081 · BIZ-5, BIZ-6, RST-1 · `restaurant` — reservations, remote waitlist with SMS + AI wait, kiosk basics (RST-1) · availability/interval tests; waitlist ordering + timeout; SMS delivered in test.
- [ ] TASK-082 · PAGE-1 · Page upgrades, business posts, portfolio, branding, sponsors (PAGE-1) · entitlement toggles logo/CTA; post scheduling job test.
- [ ] TASK-083 · SRCH-2, SRCH-4, QA-1 · Q&A + AI RAG Q&A; semantic/NL/voice search; personalized ranking & discovery modules (QA-1, SRCH-2, SRCH-4) · hybrid query tests; RAG answer cites sources; weight change reorders results.
- [ ] TASK-084 · PROF-4, INB-1, AI-1 · AI features: event generation & planner, gift suggestions, profile guidance/Best Photo, summaries/highlights, lead summaries, trash-talk bot (AI-1, PROF-4, EVT-3 AI, INB-1 AI) · each feature: mocked-provider test + quota test; kill switch disables all.
- [ ] TASK-085 · REV-2, REV-3, MED-1, TS-3 · Media AI moderation & automated detection; review recommendation; recognition programs; guest survey (MED-1, TS-3, REV-2, REV-3) · threshold tests per detector with mocked models; recognition rules tests; survey delivery test.
- [ ] TASK-086 · PRD RSVP-2..4 · Feature map §14, §28 · PDD §13 · RSVP waitlist, QR tickets & check-in, paid tickets, organizer Money (RSVP-2, RSVP-3, RSVP-4) · promotion/claim-window tests; QR window; promo limits; Stripe checkout test.
- [ ] TASK-087 · PROF-6, EVT-10 · Event Boost, event templates, Instant Match via QR, recommend profile (EVT-10, PROF-6) · boost reorders ranking; instant match rules; deep link single-use.
- [ ] TASK-088 · SOC-4, NOT-1 · Talk forum, Community Managers, official events, organizer broadcasts (SOC-4 rest, NOT-1 broadcasts) · audience-resolution tests; throttle test.
- [ ] TASK-089 · HOME-6, CS-9, ANA-1, MON-5 · `analytics` — ingestion, aggregation, dashboards for business/organizer/admin/dating (ANA-1, HOME-6, CS-9, MON-5 data) · rollup tests with fixtures; query test per read model; TTL verified.
- [ ] TASK-090 · CMS-1 · `cms` — homepage/masonry rules, landing pages, legal, content catalogs, navigation, campaigns (CMS-1) · publish → cache revalidated; nav visibility rules; legal acceptance recorded.
- [ ] TASK-091 · INT-1, MON-3 · Integrations console, webhooks, public API + developer console + metering (INT-1, MON-3 API tiers) · tier field-masking; rate limits; metering rollup; OpenAPI snapshot per tier.
- [ ] TASK-092 · MON-2, MON-3, MON-5 · Monetization streams configuration & revenue attribution (MON-2, MON-3 partial, MON-5) · 100% of test transactions attributed; price-book resolution; lifetime plan never renews.
- [ ] TASK-093 · — · `apps/business` — Phase 4 dashboard (ads, RAQ, reservations, posts/portfolio, analytics, money, gifts, developer) · Playwright smoke per module with role checks.
- [ ] TASK-094 · — · `apps/web` + `apps/mobile` — Phase 4 consumer UI · Playwright + Detox journeys; axe passes.
- [ ] TASK-095 · CS-9 · `apps/admin` — Phase 4 consoles · Playwright smoke; link-check test proves every §40 item resolves; remaining Phase-5 items marked planned.
- [ ] TASK-096 · PDD §18, §19 step 4 · Phase 4 quality gate + staging → first PROD release · evidence committed; prod dashboards green for 24h.

## Part F — Phase 5: Scale

- [ ] TASK-097 · RST-2 · Guest Manager front-of-house + full Kiosk (RST-2) · floor-plan CRUD; table state machine; add-on gating.
- [ ] TASK-098 · RST-3 · Menu & ordering with Menu Vision and delivery/takeout integrations (RST-3) · menu import from fixture image with mocked vision; commission attribution.
- [ ] TASK-099 · AIP-1 · AI Receptionist / Host phone system (AIP-1) · call-flow tests with mocked telephony/LLM; retention job test.
- [ ] TASK-100 · NET-1 · Pro Networks, registration form builder, segmentation & campaigns (NET-1) · cross-group visibility tests; builder validation; segment resolution.
- [ ] TASK-101 · ADS-3 · Enterprise multi-location, bulk updates, enterprise ads, lead routing, data feeds (ADS-3) · bulk import; routing rules; enterprise placement tests.
- [ ] TASK-102 · RPS-8 · Virtual goods & coin economy for RPS — non-gambling (RPS-8) · compliance-guard tests; ledger invariants; age gate; equip reflected in room schema.
- [ ] TASK-103 · RSVP-5 · Fundraising campaigns & membership dues (RSVP-5) · renewal/retry tests; totals test.
- [ ] TASK-104 · SOC-3 · Voice & video calls (SOC-3) · signalling tests; geo deny.
- [ ] TASK-105 · DATE-7, FLAG-1 · Experiments/A-B & cohorts; Bee AI dating assistant pilot (FLAG-1 experiments, DATE-7 Bee) · deterministic assignment; exposure logging; cohort gating.
- [ ] TASK-106 · MON-3, MON-4 · Certified Partner Program, data licensing, syndicated & email ads, partnerships/affiliates (MON-3 rest, MON-4 partial) · commission engine; anonymisation; affiliate attribution tests.
- [ ] TASK-107 · MON-4 · White-label / multi-brand tenant manager & SDK licensing (MON-4) · tenant isolation tests; SDK metering tests.
- [ ] TASK-108 · — · Phase 5 quality gate + release · evidence committed.

## Part G — Production Hardening, DR, Store Release, Operations

- [ ] TASK-109 · PRD §8 NFR · PDD §15, §16, §20 · CLAUDE.md (Security & infrastructure) · Production hardening: security audit, secrets rotation, DR drills, NFR verification · drills documented with timestamps/outcomes; NFR numbers meet targets or have an ADR with remediation.
- [ ] TASK-110 · CLAUDE.md (Mobile) · PRD §8 Platforms · Mobile store release, runbooks, handover · apps live in both stores; runbooks reviewed; `Pending_Tasks.md` empty.
