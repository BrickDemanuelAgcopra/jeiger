/**
 * Cache keys, TTLs and audit vocabulary for `modules/geo`.
 *
 * Every key is versioned (`:v1:`) so an entry's *format* can change without a
 * flush — the convention `ELIGIBILITY_CACHE_KEY` and the entitlement cache
 * already follow.
 *
 * The two TTLs here are three orders of magnitude apart and the gap is the
 * point. A **decision** cache (the availability rules) takes the same 60-second
 * ceiling every other decision cache in this repository takes, because a
 * restriction that stayed lifted for longer than a minute after a write is not
 * something an operator should have to explain. A **fact** cache (a geocoding
 * answer) is bounded by `geo.geocode_cache_ttl_seconds` instead — an address
 * does not move, and every provider bills per request.
 */

/** The whole `geo_feature_rules` table, as one entry. See `GeoFeatureRuleService`. */
export const GEO_RULES_CACHE_KEY = 'geo:v1:feature-rules';

/**
 * How long the cached rule set lives.
 *
 * Sixty seconds, matching `ELIGIBILITY_CACHE_TTL_SECONDS` and the role cache: a
 * write invalidates outright, so this only bounds the damage of a lost
 * invalidation.
 */
export const GEO_RULES_CACHE_TTL_SECONDS = 60;

/** Forward geocoding: `geo:v1:geocode:<provider>:<sha256 of the normalised query>`. */
export const GEOCODE_CACHE_PREFIX = 'geo:v1:geocode';

/** Reverse geocoding, keyed by the rounded coordinate — see `GeocodingService`. */
export const REVERSE_GEOCODE_CACHE_PREFIX = 'geo:v1:reverse';

/**
 * How many decimal places a reverse-geocoding cache key keeps.
 *
 * Four is about 11 metres at the equator — finer than any street address needs
 * and coarse enough that a phone's GPS jitter does not turn one street corner
 * into fifty cache misses and fifty billed provider requests. It is a cache key
 * only: the coordinate the provider is asked about is the caller's, unrounded.
 */
export const REVERSE_GEOCODE_KEY_PRECISION = 4;

/** `admin_audit.action` for every write in this module. */
export const GEO_AUDIT_ACTIONS = {
  locationCreate: 'location.create',
  locationUpdate: 'location.update',
  locationDelete: 'location.delete',
  locationBoundary: 'location.boundary',
  ruleUpsert: 'geo_feature_rule.upsert',
  ruleDelete: 'geo_feature_rule.delete',
  serviceAreaCreate: 'service_area.create',
  serviceAreaUpdate: 'service_area.update',
  serviceAreaDelete: 'service_area.delete',
  importEnqueued: 'location.import',
  // P70 · `GEO-3`: the Travel Mode city catalogue.
  travelCityUpsert: 'travel_city.upsert',
  travelCityDelete: 'travel_city.delete',
} as const;

export const GEO_AUDIT_ENTITY_TYPES = {
  location: 'location',
  rule: 'geo_feature_rule',
  serviceArea: 'service_area',
  travelCity: 'travel_city',
} as const;

/**
 * The SRID every geometry in JEIGER is stored in.
 *
 * WGS-84, which is what GPS reports, what GeoJSON mandates (RFC 7946 §4) and
 * what `::geography` assumes. One SRID across the schema means no query ever
 * needs `ST_Transform`, and no bug can come from two columns disagreeing.
 */
export const GEO_SRID = 4326;

/**
 * The `fetch` the geocoding adapters use.
 *
 * A token rather than a direct reference to `globalThis.fetch`, so a unit test
 * can bind four lines in place of a network. `GeoModule` provides the real one;
 * nothing else in the module reaches the internet.
 */
export const GEO_FETCH = Symbol('GEO_FETCH');
