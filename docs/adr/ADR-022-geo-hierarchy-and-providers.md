# ADR-022 — The location hierarchy, the geocoding and IP providers, and regional availability

**Status:** Accepted · **Date:** 2026-09-08 · **Prompt:** P15 · TASK-015
**Requirements:** `GEO-1` (hierarchy country → … → postcode with polygons, featured/unsupported locations), `GEO-2` (GPS/IP/saved location, geocoding, map pins, radius search, timezone/currency/language per region)
**Refs:** PRD §12 · PDD §4 `geo`, §5.1, §5.2, §6 · Feature map §4, §38, §40 · CLAUDE.md (Backend, Data, Security) · Extends [ADR-014](ADR-014-central-settings.md), [ADR-018](ADR-018-phone-oidc-and-modes.md), [ADR-020](ADR-020-rbac-and-impersonation.md), [ADR-021](ADR-021-entitlements-and-quotas.md)

---

## Context

Feature map §4 is seven rows and names five Super Admin settings by description
only: "Geo database CRUD, neighborhood polygons, featured cities, unsupported
locations, overrides", "Geolocation & IP provider settings", "Geocoder/map
provider config", "Radius values, distance algorithm", "Geo feature flags". No
vendor, no algorithm, no dataset and no numbers. `GEO-1` writes the six tiers as
an arrow chain and `GEO-2` names three ways of locating a caller. PDD §5.2
mentions `geom` on `businesses` and nothing about `locations` at all.

Two facts shaped the decisions below.

**PDD §6 step 2 had a registry and no geo in it.** `GeoEligibilityRegistry`
(P13) held exactly one contributor — `eligibility_rules`, which states countries
and ages — and its `city` field carried a comment saying "P15 resolves it".

**Nothing wrote `request.geo`.** `buildEntitlementContext` and
`buildFlagContext` have read it since P08. Until this prompt it was always
absent, so `ctx.country` was `undefined` on every request: every country-scoped
flag target and every eligibility rule resolved against an unlocatable caller.
That is the fail-closed direction, so nothing was *wrong* — but nothing was
enforceable either.

---

## Decision

### 1. The hierarchy is ranked, not chained

`GEO-1` writes `country → state → county → city → neighborhood → postcode`.
Read as a *strict* nesting, Monaco, Singapore and Vatican City — countries with
no state tier — are unrepresentable, and so is the very common "city directly
under country". So the rule is one line: **a parent must be broader than its
child**, which is index order in `LOCATION_KINDS`. Skipping a tier is legal;
inverting one is not.

The database enforces the same rule with a trigger (`locations_parent_must_be_broader`),
and that buys a second property for nothing: since rank strictly decreases on
the way up and is bounded below by zero, **a parent cycle is impossible** — no
recursive check, no depth limit, no `WITH RECURSIVE` guard.

### 2. A polygon is never inline

`LocationSchema` carries `hasPolygon` and a `centroid`, and the boundary has its
own endpoint. A country's outline is megabytes; a list response that carried one
per row would be unusable on any client and a cache entry of one would be worse.
`locations.geom` is declared on the entity for schema parity and is `select:
false`; every spatial read and write goes through `LocationStore`'s explicit
SQL, because `ST_Covers`, `ST_DWithin` and `ST_GeomFromGeoJSON` have no ORM
expression and two access paths are harder to reason about than one.

Point-in-polygon uses **`ST_Covers`, not `ST_Contains`**: the latter is false for
a point lying exactly *on* a boundary, so a GPS fix on a city limit would resolve
to nothing. Both use the same GIST index.

### 3. Both provider selections ship as the option that needs no credential

The `security.captcha_provider` precedent (ADR-018): a vendor is a deployment
decision with a credential attached, and shipping one selected but unconfigured
turns every request into a five-second timeout.

- **`geo.geocoder_provider = 'none'`.** Google and Mapbox need a key; Nominatim
  needs none, but its usage policy caps an application at one request a second
  and requires an identifying `User-Agent`, so selecting it silently for every
  JEIGER installation would be using donated infrastructure without asking.
  Nothing else degrades: point-in-polygon, the radius search and
  `resolveLocation({gps})` read the hierarchy and need no vendor at all.
  `GET /geo/geocode` answers **503** rather than an empty result set, because
  "switched off" and "no such address" are different things and a client that
  cannot tell them apart renders the wrong sentence.
- **`geo.ip_provider = 'header'`**, and this one *is* safe to ship on: it reads
  request headers an edge already adds, makes no outbound call and needs no
  credential. The default names are Cloudflare's; an operator behind a different
  edge renames all five in one config write. Cloudflare's `XX` (unknown) and
  `T1` (Tor) are filtered, because "unknown wearing a two-letter code" is exactly
  what must not look located.

**No IP-geolocation vendor is integrated**, and that is deliberate rather than
unfinished: no document names one, and writing a response contract for a service
nobody chose would be inventing a requirement. The extension point is the
`IpGeolocationProvider` port.

### 4. The port takes headers, never an address

ADR-019 established that JEIGER does not write an IP address anywhere, "in any
form". A port that accepted one would make the next adapter the place that rule
quietly stops holding, so `IpGeolocationProvider.locate()` is handed the request
headers. A vendor lookup that needs the address can read it from them and answer
without storing it.

### 5. `geo_feature_rules` is a sibling of `eligibility_rules`, not part of it

Both are PDD §6 step 2, both ship empty, both fail closed, and both register a
hook into `GeoEligibilityRegistry` — which ANDs them, so either can refuse. They
answer different questions: `eligibility_rules` (`AUTH-7`) is about **people** —
a country's law, an age band — and `geo_feature_rules` is about **places**, where
the product has launched. Different desks write them and they carry different
permissions.

One key per row with `UNIQUE (feature_key, location_id)`, the opposite of
`eligibility_rules.feature_keys`. An eligibility rule is one legal decision
covering several capabilities; this answers "is this key available here?", a
question that must have exactly one answer per place.

Semantics, all three the same shape `evaluateEligibility` chose:

1. no rule for the key means available — the migration changes nothing;
2. the **most specific node** on the caller's path wins, so `false` on the
   United States plus `true` on New York City reads as "not in the US except
   NYC";
3. where a key has any `true` rule it becomes an **allow-list** — "launched in
   these five cities" is five rows, not two hundred.

And the posture: **an empty path denies** whenever the key has any rule at all.
A caller whose country the request could not establish is exactly the caller a
market restriction exists to stop.

Resolving that path is **lazy**: `decide()` loads the cached rule set first and
returns immediately when no rule names the key, so a fresh installation pays one
Redis `GET` per gated action and never touches `locations`.

### 6. `geo.distance_algorithm = 'geodesic'`

The two things PostGIS actually offers on a `geography`: `use_spheroid := true`
(the WGS-84 ellipsoid, accurate to millimetres, PostGIS's own default) and
`false` (a sphere, cheaper and wrong by up to ~0.3%, which is 300m over 100km).
Nothing documents a choice, so the catalogue takes the accurate one and leaves
the trade available per region.

The radius *values* are not new keys: `search.default_radius_km` and
`search.max_radius_km` were catalogued by ADR-014 and are reused, so the search
module and the geo module cannot disagree about how far "nearby" is. What is new
is a **per-location override** (`override_json.defaultRadiusKm` /
`maxRadiusKm`), for the case a region scope cannot express — one city differing
from its country. A caller may ask for a radius but never for one above the
ceiling: it is **clamped, not refused**, because a client asking for 500km on a
platform capped at 160 means "as far as you go".

### 7. The dataset is GeoNames, CC BY 4.0

Recorded in full in [`docs/geo/LOCATION_DATASET.md`](../geo/LOCATION_DATASET.md),
including the attribution obligation. Four files, four phases — countries,
admin1, admin2, cities — and `external_ref` is a **logical** key
(`geonames:country:US`, `geonames:admin1:US.CA`, `geonames:city:5128581`)
derivable from each row's own columns, so no phase needs the previous phase's
surrogate keys and a re-import updates rather than duplicates.

The `neighborhood` and `postcode` tiers are **not** imported: GeoNames' postal
dump is a separate multi-hundred-megabyte set with different columns, and
neighbourhoods are not in the gazetteer at this feature class. Both tiers exist
in the schema and arrive by admin upload.

Two things go wrong on the real data and both are handled rather than hoped
about: a city routinely names an admin2 code that `admin2Codes.txt` does not
list (each city carries every plausible parent narrowest-first, and the narrowest
that *exists* is used), and two places share a slug under one parent (the batch
is replayed row by row with the geoname id appended). The upsert never writes
`featured`, `supported` or `override_json`, so an administrator's edits survive
the next dump refresh.

### 8. `GeoContextMiddleware` is middleware, and that is forced

Nest runs middleware → guards → interceptors, and the consumers of `request.geo`
are a guard (`RequiresGuard`) and the flag evaluator it calls. An interceptor
would run after the decision it is meant to inform. It reads headers and nothing
else — one already-cached config read — because a resolution that touched
`locations` would put a query in front of every unauthenticated 404. Health and
metrics are excluded.

---

## Consequences

- **A fresh installation has no locations**, so every GPS fix and every IP
  resolves to nothing, every geo-restricted capability denies, and everything
  ungated works. That is the reversible direction, and it is asserted by a test.
- **`request.geo` is now populated on every request**, which means country
  targeting on feature flags and `eligibility_rules`' country dimension are
  enforceable for the first time. Any rule written before this prompt that
  depended on `ctx.country` starts applying.
- **Geocoding is off until an administrator picks a provider.** `GET
  /geo/geocode` answers 503. Turning it on is one config write plus a
  credential.
- **The two geo permissions are held by nobody but the Super Admin** (and the
  read half by the derived Read-only Auditor), because none of feature map §38's
  sixteen internal roles is a geo desk. The `permission.eligibility.*` precedent.
- **One new dependency, `fflate`** (MIT, 8kB): `cities15000` is published only as
  a `.zip` and Node ships no archive reader.
- **One new queue, `geo-import`.** Nothing depends on it having run.
- `test/integration/geo.integration.test.ts` builds its schema once and
  truncates between tests rather than re-running the migration per test, because
  PostGIS caches an index's operator family per backend and forty
  drop-and-recreate cycles across a connection pool produce "no spatial operator
  found for 'st_covers'". It is the one integration file that departs from that
  pattern, and the reason is in its header.

---

## PRD §12 questions this answers

| #   | Question                                                                                     | Working default                                                                                                        |
| --- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 36  | Feature map §4 names "Geolocation & IP provider settings" and no vendor. Which?              | **None.** A port with an edge-header adapter (default) and `none`; no third-party integration is invented.             |
| 37  | No document names a geocoding vendor, a selection rule or a cache lifetime.                  | `geo.geocoder_provider = 'none'`; three adapters shipped; a 30-day cache on the answer, which is a fact rather than a decision. |
| 38  | Feature map §4's "distance algorithm" names no algorithm.                                    | `geo.distance_algorithm = 'geodesic'`, with `spherical` available per region.                                          |
| 39  | No document names the source of the initial country/state/city dataset.                      | GeoNames under CC BY 4.0; the `neighborhood` and `postcode` tiers are not imported.                                    |

---

## References

- PRD `GEO-1`, `GEO-2`, §12 questions 36–39
- PDD §4 (`geo`), §5.1 (PostgreSQL + PostGIS), §5.2, §6 (step 2)
- Feature map §4, §38, §40
- [`docs/geo/LOCATION_DATASET.md`](../geo/LOCATION_DATASET.md)
- [`apps/api/src/modules/geo/README.md`](../../apps/api/src/modules/geo/README.md)
- PostGIS: `ST_Covers` vs `ST_Contains`, `ST_DWithin` on `geography`, `ST_PointOnSurface`
- Nominatim usage policy; Mapbox Geocoding v6; Google Geocoding API
