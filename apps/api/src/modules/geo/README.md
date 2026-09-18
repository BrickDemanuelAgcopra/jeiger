# `geo` module

**PRD areas:** `GEO-1`, `GEO-2` · **Implemented by:** P15 · TASK-015 · **Source of truth:** PDD §4, feature map §4 · **Decision:** [ADR-022](../../../../../docs/adr/ADR-022-geo-hierarchy-and-providers.md)

The location hierarchy, geocoding, "where is this caller", regional
timezone/currency/language, service areas, and the _place_ half of PDD §6
step 2. `GEO-3`'s Travel Mode **catalogue** is here (P70, `travel/`): `travel_cities`, the public
`GET /geo/travel-cities`, the audited `/admin/geo/travel-cities` manager and the exported
`TravelCatalogService`. Where a dater _appears_ is `modules/profile`'s (`profile_travel`), and spoof
detection is `modules/trust`'s (`location/`) — ADR-078.

## What other modules use

Five services, all reachable without importing anything — the module is
`@Global()`, for the reason `ConfigModule` and `FlagsModule` are.

| Service                 | For                                                                             |
| ----------------------- | ------------------------------------------------------------------------------- |
| `LocationService`       | the hierarchy, point-in-polygon (`containing`), radius search (`search`)        |
| `LocationResolver`      | `resolveLocation({gps \| ip \| saved})`                                         |
| `RegionSettingsService` | timezone, currency and language for a location — what P28's i18n layer consumes |
| `GeocodingService`      | address ↔ coordinates, through whichever vendor is configured                   |
| `ServiceAreaService`    | "does this business cover this point?"                                          |

`LocationStore`, `GeoFeatureRuleService` and the two rule classes are **not**
exported. A module that could reach the store would write `locations` from
outside this folder; a module that could read `geo_feature_rules` would end up
branching on a country inside itself, which is what CLAUDE.md's absolute
prohibitions forbid in those words. The rules answer one question and they answer
it through `can()`.

## Five things worth knowing before changing anything here

**1. The hierarchy is ranked, not chained.** `GEO-1` writes six tiers as an arrow
chain; read as strict nesting, Monaco and Singapore are unrepresentable. The rule
is "a parent must be broader than its child" — index order in `LOCATION_KINDS` —
and a database trigger enforces it. Because rank strictly decreases upward and is
bounded, **a parent cycle cannot exist**, which is why nothing here walks a chain
looking for one.

**2. A polygon is never inline.** `Location` carries `hasPolygon` and a centroid;
the boundary has its own endpoint. `locations.geom` is `select: false` on the
entity and every spatial statement lives in `LocationStore`. Point-in-polygon is
`ST_Covers`, not `ST_Contains` — the latter is false for a point exactly on a
boundary, so a GPS fix on a city limit would resolve to nothing.

**3. Both provider selections ship as the option that needs no credential.**
`geo.geocoder_provider` is `none` and `GET /geo/geocode` answers **503** until an
administrator picks one — an empty result set would render as "no such address"
for a platform that simply has geocoding switched off. Nothing else degrades:
point-in-polygon, radius search and `resolveLocation({gps})` read the hierarchy.
`geo.ip_provider` is `header`, which reads what the edge already added and makes
no outbound call.

**4. An unlocatable caller is denied, everywhere.** `evaluateGeoFeatureRules` and
`evaluateEligibility` both refuse a restricted capability to a caller with no
country, and every failure in this module resolves that way: an unreadable rule
table throws (the registry turns a throw into a refusal), an unreadable config
row resolves the IP provider to nothing, a missing header resolves to nothing, a
country the platform has not imported resolves to nothing. Anything that quietly
turned "we do not know" into a code would make a market restriction bypassable by
breaking the thing that reports the country.

**5. `geo_feature_rules` is a sibling of `eligibility_rules`, not part of it.**
Both are PDD §6 step 2 and the registry ANDs them. `eligibility_rules` (`AUTH-7`)
is about _people_ — a country's law, an age band — and these rows are about
_places_, where the product has launched. The most specific node on the caller's
path wins; where a key has any `allowed: true` row it becomes an allow-list; an
empty path denies. Resolving the path is **lazy**, so a fresh installation pays
one Redis `GET` per gated action and never queries `locations`.

## The middleware is the point of this module in the pipeline

`GeoContextMiddleware` writes `{country, city}` onto `request.geo`, which
`buildEntitlementContext` and `buildFlagContext` have read since P08 and which
**nothing populated until P15**. Middleware rather than an interceptor because
Nest runs middleware → guards → interceptors and the consumer is a guard. It
reads headers and nothing else; the narrowing from a country code to a _node_ is
`GeoFeatureRuleHook`'s, lazily, and only when a rule exists.

## Layout

```
entities/           locations, geo_feature_rules, service_areas
locations/          LocationStore (all the SQL) · LocationService (rules + audit) · /admin/locations
geocoding/          the GeocodingProvider port, a Redis cache, and google/mapbox/nominatim adapters
ip/                 the IpGeolocationProvider port and the edge-header adapter
resolve/            resolveLocation({gps|ip|saved}) and the middleware that writes request.geo
region/             timezone/currency/language up the ancestor chain, then locale.default_*
rules/              geo_feature_rules, its cache, and the can() hook · /admin/geo-rules
service-areas/      the three shapes and one coverage predicate · /admin/service-areas
import/             the GeoNames import: parser, sources, orchestration, queue
```

## Configuration

Ten `geo.*` keys plus `locale.default_timezone` and `locale.default_language`,
all catalogued in `packages/contracts/src/config-keys.ts` with their sources.
The radius _values_ are `search.default_radius_km` and `search.max_radius_km`,
which ADR-014 already catalogued and which are reused rather than restated — so
the search module and this one cannot disagree about how far "nearby" is. A
per-location exception goes in `override_json`.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder; other modules reach it through the five
  exported services.
- Every mutating endpoint is administrative, carries `@AdminOnly()` **and** names
  its permission (`permission.location.read` / `permission.location.edit`), and
  writes `admin_audit` inside its own transaction. `test/admin-routes.e2e.test.ts`
  sweeps the shipped router and fails one that forgot either.
- No consumer route here mutates anything, which is why none carries
  `@Requires()`.
- Product rules are `config` rows. The one thing that is a _constant_ is
  `GEO_SRID = 4326`: it is what GPS reports, what RFC 7946 mandates and what
  `::geography` assumes, and two columns disagreeing about it would be a bug
  rather than a setting.

## The dataset

GeoNames, CC BY 4.0. Source, files, attribution obligation and what is
deliberately not imported: [`docs/geo/LOCATION_DATASET.md`](../../../../../docs/geo/LOCATION_DATASET.md).
