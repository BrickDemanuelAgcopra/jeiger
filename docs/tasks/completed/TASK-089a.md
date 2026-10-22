- [x] TASK-089a · 2026-09-25 · PRD ANA-1, HOME-6, CS-9, MON-5 · Feature map §34, §39, §40 · Analytics — the API:
      ingestion, the TTL, the rollups, the owning-module sources and every read model. _Split from TASK-089;
      the surfaces are TASK-089b (business, organizer, beacons) and TASK-089c (§40 consoles)._

  **What was built** (ADR-115).
  - **Catalogue and SDK** (`packages/contracts/src/analytics.ts`): 100 metrics (`ANALYTICS_METRICS`: unit, sum/last,
    subjects, dimensions, source), 14 ratios, 11 dashboards, the closed client event list + `TRAFFIC_SOURCES`,
    `AnalyticsBatchSchema`/`buildAnalyticsBatch`, and the pure arithmetic (`rollupEventRows`, `analyticsFactsOf`,
    `sumFacts`, `summariseMetric`, `computeRatios`, `hourOfDayHistogram`). A figure with no producer has no entry (q713).
  - **Ingestion**: `POST /analytics/events` (`@Public()`, 202, ≤25 events, waived `beacon`) — no client time,
    region, account or referrer (q710, q711).
  - **TTL**: every `analytics_events` write is `USING TTL` from `analytics.event_ttl_days` (90; q712 closes q68's
    period), memoised a minute, catalogued default when config fails. `user_id` stays `null`.
  - **DAU/WAU/MAU**: `ActiveUsersService`, a HyperLogLog per UTC day touched by `JwtAuthGuard` (never for an
    impersonated session); no row names a person, so no erasure contributor (q715).
  - **Store**: migration `CreateAnalyticsFacts` — `analytics_facts` (unique NULLS NOT DISTINCT identity, plain
    `${list(X)}` CHECKs, snapshot updated) and `analytics_rollup_runs` (last success survives a later failure).
  - **Rollups** (`analytics` queue, `AnalyticsJobsModule` in `api-worker` only): hourly roll of the previous UTC
    hour (paged partitions); nightly recompute of `analytics.recompute_days` days — stream day = sum of 24 hours,
    active counts, then every contributor source, validated (`validateSourceFacts`) and replaced; an unregistered
    catalogued source is a recorded failure.
  - **Sources** (`AnalyticsSourceRegistry`, one `*-analytics.source.ts` per owner, registered in `onModuleInit`):
    identity, business (product counters), ads, services, restaurant, social, group, event, rsvp, content, commerce
    (ledger by stream/region/plan/surface, gifts, subscriptions + MRR as of the end of the day — q716 — and
    consumables), game, trust, ai, dating.
  - **Read models**: `GET /businesses/:businessId/analytics` (`permission.business.analytics`),
    `GET /groups/:groupId/analytics` (`permission.group.analytics`), their CSV `…/export` behind
    `@Requires('analytics.pro')` (q714), `GET /admin/analytics/dashboards/:dashboard[/export]` and
    `GET /admin/analytics/top` (`@AdminOnly()` + `permission.analytics.view`). UTC days, `null` = not measured,
    `coverage` per source, money per currency (q709).
  - **Found by the live walk**: `api-worker` builds `GameModule` twice, and a registry that threw on a duplicate
    name took the worker down at boot; it now warns and replaces like `DataRightsRegistry` (q717).
  - **Also**: `chore(deps)` — patch/minor upgrades from `pnpm outdated`; held socket.io 4.8.3 (Nest pins it),
    oxlint, rrule-temporal, ui's jsdom, unplugin-swc 2 and the Expo/RN set; `apps/business` needed web's jest-dom
    `expect.extend` fix after the lockfile moved.

  **Files.** `packages/contracts/src/{analytics.ts,config-keys.ts,index.ts}`, `packages/contracts/test/analytics.test.ts`;
  `apps/api/src/modules/analytics/**` (service TTL, active users, ingest, facts store, registry, rollups, read service,
  controllers, DTOs, jobs module, README), `apps/api/src/modules/{identity,business,ads,services,restaurant,social,
group,event,rsvp,content,commerce,game,trust,ai,dating}/analytics/*-analytics.source.ts` + each `*.module.ts`,
  `commerce/finance/finance-read-model.service.ts` (export `monthlyAmountOf`), `common/guards/jwt-auth.guard.ts`,
  `infra/redis/redis.types.ts` (`RedisHyperLogLog`), `infra/queue/queue.constants.ts`, `api-worker.module.ts`,
  `migrations/1789007900000-CreateAnalyticsFacts.ts`; tests `apps/api/test/modules/analytics/{rollups,read-models,
ingest-and-active,sources}.test.ts` + `support/fake-fact-store.ts`, `test/integration/analytics.integration.test.ts`,
  `test/modules/search/analytics-events.test.ts`, `test/infra/port-compatibility.test.ts`, the requires and admin
  sweeps, `test/contract/openapi-surface.json`, `test/quality/check-catalogues.snapshot.json`;
  `infra/helm/jeiger/values.yaml` + snapshots; `apps/admin/src/lib/{nav.ts,server/users.ts}`, `apps/admin/src/app/(admin)/page.tsx`
  and a comment in `apps/business` (TASK-089 → 089b/089c); docs: ADR-115, PRD §12 q709–q717, PDD §4/§5.1/§21,
  feature map §34, CLAUDE.md (mirrored in `.claude/rules/api-platform.md`).

  **Verification.**
  - **Integration** `test/integration/analytics.integration.test.ts`: **5/5** against Testcontainers Postgres and
    Cassandra, with **every** migration applied: TTL verified (`SELECT TTL(entity_type)` between 2 d − 2 min and
    2 d with the key at 2; `user_id` null); every one of the 15 sources' SQL runs on the real schema; stream +
    fixture rows (AI usage, ledger, cases) roll into a day **twice to the same row count**, and the business,
    platform, revenue and events-rps read models return the expected figures (page views 4 by source and hour,
    gross 10,000 / net 500 GBP, take rate 0.05, cases by queue), all nine §40 dashboards parse; the unique index
    refuses a duplicate fact; a failure keeps the last success.
  - **Full `test:integration` did not complete**: started once, it was stopped by Claude Code for low system memory
    during container start-up, before any file ran; not restarted (orphaned Testcontainers removed).
  - **Unit**: analytics 72 (rollups 15, read models 19 — one per dashboard, ingest/active/guard 9, sources 16 — one
    per source, search/analytics-events 7 incl. TTL) + contracts analytics 28 (fast-check). Mutation check: skipping
    `validateSourceFacts` fails "drops what a source may not write".
  - **Live walk** (`api-core` from the user's watcher + my `api-worker`): ingest 202 `{accepted:3}`, 400 for a client
    `at` and an unlisted type; Cassandra rows TTL 7,775,991 s, `user_id` null; worker scheduled both jobs; a manual
    nightly wrote **17/17 sources** for 2026-09-22..24 on the dev database; as a real account with the Analytics role
    all nine dashboards 200 (393 accounts, 53 new on the 24th, 14 events, 19 RSVPs, 12 searches), 403 before the role,
    403 on another business/group, 401 signed out, 400 for a reversed range, a level in `top` and `2026-02-30`;
    hourly rolled the previous hour; an unknown job dead-lettered.
  - **Gates**: `pnpm format:check` green; `pnpm lint` and `pnpm typecheck` 13/13; api unit **8,495 passed**, 1 skipped,
    **11 failed — all in the untracked `test/quality/claude-md.test.ts`** (the unfinished `.claude/rules` move, as at
    P88f/g); config 68, contracts 2,417, web 558, game 49, business 286, admin 366, ui 296, ui-native 324, mobile 326.
