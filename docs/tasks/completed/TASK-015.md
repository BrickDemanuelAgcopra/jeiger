- [x] TASK-015 · 2026-09-08 · GEO-1, GEO-2 · 55 files (contracts, `modules/geo`, migration, docs) · unit 2111/2111 · integration 230/230 · coverage 91.89% statements / 82.30% branches

  **Prompt:** P15 · **Commits:** `ece6fc5` feat(contracts): the location hierarchy, geo config keys and the availability engine, `210cc36` feat(geo): the location hierarchy, geocoding, resolution and regional availability, `53321fc` test(geo): the four acceptance criteria, the vendor shapes and the fail-closed postures, plus the docs commit below.

  **What shipped**

  `modules/geo` in full: the `GEO-1` hierarchy with PostGIS boundaries, the
  `GEO-2` geocoding proxy behind a three-vendor port, `resolveLocation({gps|ip|saved})`,
  radius search, the per-region timezone/currency/language resolver, service
  areas, the GeoNames import, admin CRUD for all of it, and the _place_ half of
  PDD §6 step 2.

  The thing that matters most is smaller than any of those:
  **`GeoContextMiddleware` writes `request.geo`.** `buildEntitlementContext` and
  `buildFlagContext` have read that field since P08 and **nothing wrote it**, so
  `ctx.country` was `undefined` on every request — every country-scoped flag
  target and `eligibility_rules`' country dimension resolved against an
  unlocatable caller. Nothing was wrong (that is the fail-closed direction) and
  nothing was enforceable either. It is now.

  **Files touched**

  - `packages/contracts/src/` — **new** `geo.ts` (`LOCATION_KINDS` and the rank
    rule, GeoJSON boundary schemas, `ResolveLocationInputSchema`, `RegionSettings`,
    `ServiceArea`, `evaluateGeoFeatureRules`); edited `config-keys.ts` (ten
    `geo.*` keys plus `locale.default_timezone` / `locale.default_language`),
    `rbac.ts` (`permission.location.read` / `.edit`), `index.ts`
  - `packages/contracts/test/` — **new** `geo.test.ts`
  - `apps/api/src/modules/geo/` — **new** `geo.module.ts` (`forRoot({processors})`,
    `@Global()`, and the middleware registration), `geo.constants.ts`,
    `geo.controller.ts`, `dto/geo.dto.ts`,
    `entities/{location,geo-feature-rule,service-area}.entity.ts`,
    `locations/{location.store,location.service,admin-locations.controller}.ts`,
    `geocoding/{geocoding.types,geocoding.service}.ts` +
    `providers/{google,mapbox,nominatim}.adapter.ts`,
    `ip/{ip-geolocation.types,header-ip.adapter,ip-geolocation.service}.ts`,
    `resolve/{location-resolver.service,geo-context.middleware}.ts`,
    `region/region-settings.service.ts`,
    `rules/{geo-feature-rule.service,geo-feature.hook,admin-geo-rules.controller}.ts`,
    `service-areas/{service-area.service,admin-service-areas.controller}.ts`,
    `import/{geonames.types,geonames.source,geonames.parser,location-import.service,location-import.enqueuer,geo-import.jobs,geo-import.processor}.ts`;
    rewritten `README.md`
  - `apps/api/src/` — **new** `migrations/1789000800000-CreateGeoHierarchy.ts`;
    edited `app.module.ts`, `api-worker.module.ts`,
    `infra/database/entity-registry.ts`, `infra/queue/queue.constants.ts`
    (`geo-import`)
  - `apps/api/test/` — **new** `modules/geo/` (13 files plus `support/fakes.ts`
    and `fixtures/geonames.ts`) and `integration/geo.integration.test.ts`;
    edited `admin-routes.e2e.test.ts`, `integration/migrations.integration.test.ts`,
    `vitest.config.ts`
  - Docs — **new** `docs/adr/ADR-022-geo-hierarchy-and-providers.md`,
    `docs/geo/LOCATION_DATASET.md`; edited `docs/adr/README.md`,
    `docs/JEIGER_PRD.md` (§12 questions 36–39 and their §12.1 rows)
  - `apps/api/package.json` — `fflate` 0.8.3, pinned exact

  **Acceptance criteria, executed**

  ```
  pnpm lint          10 tasks successful · oxlint 0 warnings 0 errors on 504 api files
  pnpm typecheck     12 tasks successful
  pnpm test          12 tasks successful · api 2111/2111 in 124 files · contracts 440/440 in 21
  pnpm --filter api test:integration
                     14 files, 230/230 under Testcontainers (Postgres+PostGIS, Redis,
                     Cassandra, OpenSearch, MinIO, Mailpit); `geo.integration.test.ts` 42/42
  pnpm --filter api test:cov
                     Statements 91.89% · Branches 82.30% · Functions 93.11% · Lines 92.93%
  ```

  - **PostGIS query tests (point-in-polygon, radius)** —
    `geo.integration.test.ts`. A point inside the seeded boundary resolves to the
    city, a point _exactly on the line_ resolves to it too (which is the whole
    reason the query is `ST_Covers` rather than `ST_Contains`), a point at sea
    resolves to nothing, and two overlapping boundaries resolve to the narrower.
    Radius returns the two cities inside 50km and not the one at 130, reaches it
    at the 160km ceiling, and answers with both distance algorithms within 0.3%
    of each other.
  - **geocoder cache-hit test** — in both suites, deliberately.
    `geocoding.service.test.ts` proves the _decision_ (a second identical lookup
    must not reach the provider, and three spellings of one address are one
    entry); `geo.integration.test.ts` proves the entry round-trips through a real
    `ioredis` and carries the configured TTL.
  - **`can()` denies with reason `geo` when a rule excludes the user's country**
    — `geo.integration.test.ts`, through the real `GeoEligibilityRegistry` that
    `EntitlementResolver` step 2 calls. Removing the row flips it back; a city
    row overrides its country; another capability is untouched; and a caller
    whose country the request could not establish is denied.

  **Things worth knowing**

  - **The hierarchy is ranked, not chained, and that is a decision.** `GEO-1`
    writes `country → state → … → postcode` as an arrow chain. Read as strict
    nesting, Monaco, Singapore and Vatican City are unrepresentable and so is
    "city directly under country", which is extremely common. The rule is "a
    parent must be broader than its child" — index order in `LOCATION_KINDS`,
    enforced by a database trigger — and it buys a second property for nothing:
    since rank strictly decreases upward and is bounded below by zero, **a parent
    cycle cannot exist**. No recursive check anywhere in the module.
  - **Both provider selections ship as the option that needs no credential**, and
    they ship differently. `geo.geocoder_provider = 'none'` follows
    `security.captcha_provider`, and `GET /geo/geocode` answers **503** rather
    than an empty result set — "switched off" and "no such address" are different
    things, and a client that cannot tell them apart renders the wrong sentence.
    Nothing else degrades: point-in-polygon, radius and `resolveLocation({gps})`
    read the hierarchy. `geo.ip_provider = 'header'` _is_ safe on: it reads what
    the edge already added, needs no credential and makes no outbound call.
  - **No IP-geolocation vendor is integrated, and that is the answer rather than
    an omission.** No document names one, and writing a response contract for a
    service nobody chose would be inventing a requirement. What ships is the port
    plus an edge-header adapter — which also happens to be the only shape that
    keeps ADR-019's "never an IP address, in any form" true as adapters are
    added, because the port takes _headers_. PRD §12 question 36.
  - **TypeORM's driver answers `[rows, rowCount]` for an `UPDATE` and bare `rows`
    for everything else, and the integration suite is what caught it.** Every
    unit test passed against a fake that returned rows directly; the first real
    run failed 35 tests with `Cannot read properties of undefined (reading
'toISOString')`, because `rows.at(0)` was an _array_. Sniffing the shape at
    runtime would work and would depend on a driver detail, so every
    `UPDATE`/`DELETE … RETURNING` is wrapped in a CTE and the statement TypeORM
    sees is a `SELECT`.
  - **`geo.integration.test.ts` builds its schema once and truncates between
    tests**, which is the one place it departs from every other integration file.
    Re-running the migration per test drops and recreates `locations` and its
    GIST indexes forty times across a connection pool, and PostGIS caches an
    index's operator family per backend: a pooled connection that had seen the
    previous table answers the next `ST_Covers` with "no spatial operator found
    for 'st_covers'". Four tests failed that way before the restructure. It is
    also considerably faster.
  - **PostGIS survives `DROP SCHEMA public CASCADE`**, because the extension also
    owns objects in `topology` and `tiger`. That is why the migration's
    `CREATE EXTENSION` check is a _check_ and not an install, and why
    `migrations.integration.test.ts` now filters `geography_columns`,
    `geometry_columns` and `spatial_ref_sys` out of its "creates only the
    migrations table" assertion — otherwise its answer depends on whether the geo
    file ran first, which it does alphabetically.
  - **The rules engine's path resolution is lazy, and the fast path costs no
    query.** `geo_feature_rules` ships empty, so `decide()` loads the cached rule
    set, sees that no rule names the key and returns — one Redis `GET` per gated
    action and `locations` untouched. Paying a hierarchy lookup per `@Requires()`
    on a platform with no rules would have been a query per gated action for
    nothing.
  - **`admin-routes.e2e.test.ts` caught the three new controllers**, which is the
    guard rail working: the sweep's controller inventory failed until they were
    declared, and the other eleven assertions — every admin route names a
    permission, no mutating route is reachable by the Read-only Auditor — passed
    on the first run.
  - **The dataset decision is recorded rather than assumed.** GeoNames under CC BY
    4.0, with the attribution obligation written down against the surfaces that
    must carry it (`docs/geo/LOCATION_DATASET.md`). The `postcode` and
    `neighborhood` tiers are deliberately not imported and arrive by admin upload;
    the gazetteer has no boundaries at all, which is why the GPS resolver falls
    back to the nearest city centroid — without it a freshly imported hierarchy
    would resolve every GPS fix to nothing.
  - **One dependency added:** `fflate` 0.8.3 (MIT), pinned exact. `cities15000` is
    published only as a `.zip` and Node ships no archive reader; the alternative
    is telling an operator to unpack it by hand. `pnpm -r outdated` reported
    nothing at session start, so nothing was upgraded.
  - **`pnpm format:check` was already failing before this task and still is.** The
    57 files P14 recorded as unformatted are unchanged; every file this task
    touched is formatted. It remains a commit of its own.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
