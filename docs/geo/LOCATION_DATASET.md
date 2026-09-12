# The initial location dataset — source, licence and attribution

**Requirement:** `GEO-1` · **Prompt:** P15 · TASK-015 ("import job for an initial
country/state/city dataset (document source + licence)") · **Decision:**
[ADR-022](../adr/ADR-022-geo-hierarchy-and-providers.md) §7

---

## Source

**GeoNames** — <https://www.geonames.org> — published as tab-separated dumps at
<https://download.geonames.org/export/dump/>, which is the default value of the
`geo.import_source_url` configuration key.

GeoNames was chosen because it is the only openly licensed dataset that carries
all four tiers JEIGER needs in one consistent identifier space: a country, its
administrative divisions at two levels, and its cities with coordinates,
population and IANA time zone. The alternatives each fall short of that —
Natural Earth has boundaries and no cities below a threshold, OpenStreetMap
extracts need a full ETL pipeline, and the ISO and UN lists are countries only.

## Licence

**Creative Commons Attribution 4.0** (<https://creativecommons.org/licenses/by/4.0/>).

The obligation is attribution, and it is a real one rather than a formality: any
JEIGER surface that displays imported location data must credit GeoNames. The
consumer web and mobile clients (P28, P34) carry it in the footer and the
about screen respectively; the Super Admin's Locations console (P32) carries it
on the import screen. `docs/geo/LOCATION_DATASET.md` — this file — is the record
that says so.

The licence permits redistribution and derivative works, which covers a mirror:
an operator running `geo.import_source_url` against their own copy of the dump
is doing something the licence allows, and the attribution obligation follows
the data.

## Files read

| File                   | Tier      | Columns used                                                                                                                                    |
| ---------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `countryInfo.txt`      | `country` | ISO (0), Country (4), CurrencyCode (10), Languages (15)                                                                                         |
| `admin1CodesASCII.txt` | `state`   | code (0), name (1), name ascii (2), geonameid (3)                                                                                               |
| `admin2Codes.txt`      | `county`  | concatenated codes (0), name (1), asciiname (2), geonameId (3)                                                                                  |
| `cities15000.zip`      | `city`    | geonameid (0), name (1), asciiname (2), latitude (4), longitude (5), country code (8), admin1 (10), admin2 (11), population (14), timezone (17) |

`cities15000` is cities above 15,000 inhabitants — about 25,000 rows, and the
smallest of GeoNames' three city dumps. `cities5000` and `cities1000` are four
and fifteen times larger; a platform that has not launched anywhere yet does not
need every village in the world first. An operator who wants one passes
`citiesFile` to `POST /admin/locations/import`.

## What is deliberately **not** imported

- **`postcode`.** GeoNames publishes postal codes as a separate dump
  (`allCountries.zip` under `export/zip/`) with different columns and a few
  hundred megabytes of rows, and JEIGER has no surface that needs one yet. The
  tier exists in the schema.
- **`neighborhood`.** Not in the gazetteer at this feature class. Feature map §4
  gives the Super Admin "neighborhood polygons", so these arrive by GeoJSON
  upload through `PUT /admin/locations/:id/boundary`.
- **Boundaries of any kind.** The gazetteer is points, not polygons. Every
  imported row has a centroid and no `geom`, which is why
  `LocationResolver`'s GPS path falls back to the nearest city centroid: without
  that, a freshly imported hierarchy would resolve every GPS fix to nothing.

## What the import does not overwrite

`featured`, `supported` and `override_json` are never written by a refresh.
Marking a city featured (feature map §4 "featured cities") or a location
unsupported has to survive the next dump, or the feature is not worth having.

## Running it

```
POST /api/v1/admin/locations/import
{ "sourceUrl": "https://download.geonames.org/export/dump" }   // optional; defaults to the config row
```

`api-core` enqueues and audits; `api-worker` drains the `geo-import` queue. The
job is idempotent on `external_ref`, so re-running after a partial failure
writes only what is missing.

A `directory` source exists for seed scripts and air-gapped deployments and is
**not reachable over HTTP** — the admin endpoint only ever enqueues a `url` job,
because letting a caller name a path would be a file-read primitive behind an
admin token.

## Attribution text

> Location data © [GeoNames](https://www.geonames.org), licensed under
> [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
