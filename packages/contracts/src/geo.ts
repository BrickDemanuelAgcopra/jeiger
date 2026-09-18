/**
 * Location, geography and regional availability (`GEO-1`, `GEO-2`).
 *
 * `GEO-1` asks for a hierarchy "country → state → county → city → neighborhood
 * → postcode with polygons, featured/unsupported locations"; `GEO-2` for
 * "GPS/IP/saved location, geocoding, map pins, radius search,
 * timezone/currency/language per region". This file is the vocabulary both
 * halves are spoken in: the API validates its boundaries with these schemas,
 * the admin console validates the same payloads before sending them, and the
 * one *decision* in the module — whether a capability is available at a
 * location — is a pure function here rather than a query somewhere.
 *
 * Three choices are worth reading before the code.
 *
 * 1. **A polygon is never inline in a location.** `LocationSchema` carries
 *    `hasPolygon` and a `centroid`, not `geom`. A country's boundary is
 *    megabytes of coordinates; a list endpoint that returned them would be
 *    unusable on any client, and a *cache* of them would be worse. The polygon
 *    has its own endpoint and its own schema (`GeoJsonMultiPolygonSchema`).
 *
 * 2. **The hierarchy is ranked, not chained.** `GEO-1` writes the six kinds as
 *    an arrow chain, and reading that as *strict* nesting would make Monaco,
 *    Singapore and Vatican City — countries with no state tier — unrepresentable,
 *    and would refuse the very common "city directly under country". So the
 *    rule is one line: a parent must be **broader** than its child, which is
 *    `LOCATION_KINDS` index order. Skipping a tier is legal; inverting one is
 *    not, and the database enforces the same thing.
 *
 * 3. **`geo_feature_rules` reads exactly like `eligibility_rules`.** Both are
 *    PDD §6 step 2, both ship empty, and both fail closed. The difference is
 *    the dimension: `eligibility_rules` (`AUTH-7`) states countries and ages,
 *    while these rows name a *node of the hierarchy*, so "not in California"
 *    and "Manhattan only" are writable without enumerating anything. See
 *    `evaluateGeoFeatureRules` for the semantics, which are deliberately the
 *    same three `evaluateEligibility` states.
 */

import { z } from 'zod';
import { FeatureKeySchema, type FeatureKey } from './feature-keys.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The hierarchy
 * ---------------------------------------------------------------------------
 */

/**
 * The six tiers of `GEO-1`, **broadest first**.
 *
 * The order is load-bearing rather than cosmetic: `locationKindRank` is the
 * index, and "a parent must be broader than its child" is the whole of the
 * hierarchy's shape rule. Reordering this array changes what the database will
 * accept, which is why the migration writes the same list into a CHECK
 * constraint rather than trusting the application to remember.
 */
export const LOCATION_KINDS = [
  'country',
  'state',
  'county',
  'city',
  'neighborhood',
  'postcode',
] as const;

export const LocationKindSchema = z.enum(LOCATION_KINDS);
export type LocationKind = z.infer<typeof LocationKindSchema>;

/** How broad a tier is; smaller is broader. See the note on `LOCATION_KINDS`. */
export function locationKindRank(kind: LocationKind): number {
  return LOCATION_KINDS.indexOf(kind);
}

/**
 * May a location of `parentKind` hold a child of `childKind`?
 *
 * Strictly broader, so `country → city` is legal (a country with no state
 * tier), `city → neighborhood` is legal, and `city → country` is not. A
 * postcode sits below every other tier because it is the narrowest addressable
 * unit JEIGER stores, even though a real postcode can straddle two
 * neighborhoods — which is exactly why it is a *leaf* and never a parent.
 */
export function canParentLocation(parentKind: LocationKind, childKind: LocationKind): boolean {
  return locationKindRank(parentKind) < locationKindRank(childKind);
}

/** URL segment for a location: `new-york`, `greater-london`, `sw1a`. */
export const LocationSlugSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'Expected a lower-case kebab-case slug');

/**
 * An IANA time zone identifier (`Europe/Berlin`, `America/New_York`, `UTC`).
 *
 * Shape only. The catalogue of valid zones is `Intl.supportedValuesOf`, which
 * belongs to the runtime that has one rather than to a contract shared with a
 * browser bundle; the API checks membership when it writes a row.
 */
export const TimezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(?:UTC|[A-Za-z]+(?:[_+-][A-Za-z0-9]+)*(?:\/[A-Za-z0-9]+(?:[_+-][A-Za-z0-9]+)*)+)$/u, {
    message: 'Expected an IANA time zone identifier',
  });

/**
 * A BCP-47 language tag, as `profiles.language` and the notification engine's
 * locale fallback already use (`en`, `en-GB`, `pt-BR`).
 */
export const LanguageTagSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u, 'Expected a BCP-47 language tag');

/*
 * ---------------------------------------------------------------------------
 * Coordinates and GeoJSON
 * ---------------------------------------------------------------------------
 */

/**
 * A point on the earth, in the order a human writes one.
 *
 * Named fields rather than a `[lon, lat]` tuple everywhere but inside GeoJSON,
 * because the two orderings are the single most common source of geo bugs and
 * `{latitude, longitude}` cannot be transposed by accident. The tuple form
 * appears exactly where the GeoJSON specification requires it (RFC 7946 §3.1.1
 * fixes it as longitude first) and is converted at that boundary.
 */
export const CoordinatesSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })
  .strict();
export type Coordinates = z.infer<typeof CoordinatesSchema>;

/** RFC 7946 position: `[longitude, latitude]`, altitude tolerated and ignored. */
export const GeoJsonPositionSchema = z
  .tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])
  .rest(z.number());

/** A linear ring: at least four positions, and the last equal to the first. */
export const GeoJsonRingSchema = z
  .array(GeoJsonPositionSchema)
  .min(4)
  .refine(
    (ring) => {
      const first = ring.at(0);
      const last = ring.at(-1);
      return (
        first !== undefined && last !== undefined && first[0] === last[0] && first[1] === last[1]
      );
    },
    { message: 'A linear ring must be closed: the last position repeats the first' },
  );

export const GeoJsonPolygonSchema = z
  .object({
    type: z.literal('Polygon'),
    coordinates: z.array(GeoJsonRingSchema).min(1),
  })
  .strict();
export type GeoJsonPolygon = z.infer<typeof GeoJsonPolygonSchema>;

export const GeoJsonMultiPolygonSchema = z
  .object({
    type: z.literal('MultiPolygon'),
    coordinates: z.array(z.array(GeoJsonRingSchema).min(1)).min(1),
  })
  .strict();
export type GeoJsonMultiPolygon = z.infer<typeof GeoJsonMultiPolygonSchema>;

/**
 * What an administrator may upload as a boundary.
 *
 * A `Polygon` is accepted as well as a `MultiPolygon` because that is what
 * every drawing tool and every open dataset emits for a simple shape; the API
 * promotes it with PostGIS's `ST_Multi` so the column has one type and queries
 * have one case. Nothing else is accepted — a `GeometryCollection` or a
 * `Feature` wrapper is a file the operator exported from the wrong menu, and
 * silently unwrapping it is how the wrong boundary gets stored.
 */
export const LocationBoundarySchema = z.discriminatedUnion('type', [
  GeoJsonPolygonSchema,
  GeoJsonMultiPolygonSchema,
]);
export type LocationBoundary = z.infer<typeof LocationBoundarySchema>;

/** Count the positions in a boundary — the cheap guard against a 40MB upload. */
export function boundaryPointCount(boundary: LocationBoundary): number {
  const polygons = boundary.type === 'Polygon' ? [boundary.coordinates] : boundary.coordinates;
  return polygons.reduce(
    (total, rings) => total + rings.reduce((sum, ring) => sum + ring.length, 0),
    0,
  );
}

/*
 * ---------------------------------------------------------------------------
 * Distance
 * ---------------------------------------------------------------------------
 */

/**
 * Feature map §4's "distance algorithm", as the two things PostGIS actually
 * offers on a `geography`.
 *
 * `geodesic` is `ST_Distance(…, use_spheroid := true)`: the WGS-84 ellipsoid,
 * accurate to millimetres and the PostGIS default. `spherical` is
 * `use_spheroid := false`: a perfect sphere, cheaper and wrong by up to ~0.3%.
 * No document names one, so the config key defaults to the accurate one and an
 * operator whose radius queries dominate a hot path can trade it (PRD §12
 * question 38).
 */
export const DISTANCE_ALGORITHMS = ['geodesic', 'spherical'] as const;
export const DistanceAlgorithmSchema = z.enum(DISTANCE_ALGORITHMS);
export type DistanceAlgorithm = z.infer<typeof DistanceAlgorithmSchema>;

/*
 * ---------------------------------------------------------------------------
 * A location
 * ---------------------------------------------------------------------------
 */

/**
 * `locations.override_json` — the per-node exceptions feature map §4 lists
 * beside "featured cities" and "unsupported locations".
 *
 * Deliberately small. Everything that is a *platform* rule is a `config` row
 * resolved by brand/plan/region (`search.default_radius_km`,
 * `geo.distance_algorithm`); this object exists for the cases a region scope
 * cannot express, which is one *city* differing from its country. Anything not
 * listed here is not overridable, and adding a field is a review rather than a
 * free-text blob nobody can audit.
 */
export const LocationOverridesSchema = z
  .object({
    /** Shown instead of `name` — "NYC" for New York City, "Bay Area" for a metro. */
    displayName: z.string().min(1).max(200).optional(),
    /** Overrides `search.default_radius_km` inside this location. */
    defaultRadiusKm: z.int().positive().max(20_000).optional(),
    /** Overrides `search.max_radius_km` inside this location. */
    maxRadiusKm: z.int().positive().max(20_000).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.defaultRadiusKm === undefined ||
      value.maxRadiusKm === undefined ||
      value.defaultRadiusKm <= value.maxRadiusKm,
    { message: 'defaultRadiusKm must not exceed maxRadiusKm', path: ['defaultRadiusKm'] },
  );
export type LocationOverrides = z.infer<typeof LocationOverridesSchema>;

/**
 * One row of the hierarchy, as every surface reads it.
 *
 * `hasPolygon` rather than the polygon — see choice 1 in the header.
 * `code` holds whatever the tier is naturally keyed by: an ISO-3166-1 alpha-2
 * for a country, an ISO-3166-2/GeoNames admin code for a state or county, the
 * postal code itself for a postcode. It is *not* unique on its own (`CA` is
 * both Canada and California in GeoNames' own data), which is why the unique
 * key is `(parent_id, slug)`.
 */
export const LocationSchema = z
  .object({
    id: IdSchema,
    kind: LocationKindSchema,
    parentId: IdSchema.nullable(),
    name: z.string().min(1).max(200),
    slug: LocationSlugSchema,
    code: z.string().min(1).max(24).nullable(),
    /** Where a map pin goes. Null until a polygon or an import supplies one. */
    centroid: CoordinatesSchema.nullable(),
    /** Whether a boundary is stored; fetch it from the polygon endpoint. */
    hasPolygon: z.boolean(),
    timezone: TimezoneSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    language: LanguageTagSchema.nullable(),
    /** Feature map §4 "featured cities" — what the home feed and pickers lead with. */
    featured: z.boolean(),
    /**
     * Feature map §4 "unsupported locations".
     *
     * `false` means JEIGER is not open here: the location stays in the
     * hierarchy so an address still resolves and a report still says where it
     * came from, but no surface offers it as a place to operate in.
     */
    supported: z.boolean(),
    overrides: LocationOverridesSchema,
    /** `geonames:5128581` for an imported row, null for a hand-made one. */
    externalRef: z.string().min(1).max(120).nullable(),
    population: z.int().nonnegative().nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Location = z.infer<typeof LocationSchema>;

/**
 * The write body. The server supplies `id`, `hasPolygon` and the timestamps;
 * the boundary is uploaded separately because a 5MB body and a 200-byte one do
 * not belong on the same endpoint.
 */
export const LocationInputSchema = z
  .object({
    kind: LocationKindSchema,
    parentId: IdSchema.nullish(),
    name: z.string().trim().min(1).max(200),
    slug: LocationSlugSchema,
    code: z.string().trim().min(1).max(24).nullish(),
    centroid: CoordinatesSchema.nullish(),
    timezone: TimezoneSchema.nullish(),
    currency: CurrencyCodeSchema.nullish(),
    language: LanguageTagSchema.nullish(),
    featured: z.boolean().default(false),
    supported: z.boolean().default(true),
    overrides: LocationOverridesSchema.default({}),
    population: z.int().nonnegative().nullish(),
  })
  .strict()
  .refine((value) => value.kind === 'country' || value.parentId != null, {
    message: 'Only a country may have no parent',
    path: ['parentId'],
  })
  .refine((value) => value.kind !== 'country' || value.parentId == null, {
    message: 'A country has no parent',
    path: ['parentId'],
  });
export type LocationInput = z.infer<typeof LocationInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * Resolution, geocoding and regional settings (`GEO-2`)
 * ---------------------------------------------------------------------------
 */

/** `GEO-2`'s three ways of learning where a caller is. */
export const LOCATION_SOURCES = ['gps', 'ip', 'saved'] as const;
export const LocationSourceSchema = z.enum(LOCATION_SOURCES);
export type LocationSource = z.infer<typeof LocationSourceSchema>;

/**
 * `resolveLocation({gps|ip|saved})`.
 *
 * A discriminated union rather than three optional fields, because "GPS *and*
 * a saved location" has no meaning and a shape that can express it needs a
 * precedence rule nobody wrote down. `ip` carries nothing: the address is the
 * server's to read, never the caller's to assert — the same rule
 * `EntitlementContext` states, and for the same reason.
 */
export const ResolveLocationInputSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('gps'), coordinates: CoordinatesSchema }).strict(),
  z.object({ source: z.literal('ip') }).strict(),
  z.object({ source: z.literal('saved'), locationId: IdSchema }).strict(),
]);
export type ResolveLocationInput = z.infer<typeof ResolveLocationInputSchema>;

/** Where a resolved setting came from, so an admin console can explain it. */
export const SETTING_ORIGINS = ['location', 'ancestor', 'default'] as const;
export const SettingOriginSchema = z.enum(SETTING_ORIGINS);
export type SettingOrigin = z.infer<typeof SettingOriginSchema>;

/**
 * Feature map §4's "Timezones, currency, language per region", resolved.
 *
 * Every field is answered — the fallback chain ends at `locale.default_*`, so
 * there is no "unknown currency" for a client to handle. `origins` says which
 * rung answered, because "why is this priced in USD?" is a support question and
 * the answer is either a row on the city, a row on its country, or the platform
 * default.
 */
export const RegionSettingsSchema = z
  .object({
    locationId: IdSchema.nullable(),
    timezone: TimezoneSchema,
    currency: CurrencyCodeSchema,
    language: LanguageTagSchema,
    origins: z
      .object({
        timezone: SettingOriginSchema,
        currency: SettingOriginSchema,
        language: SettingOriginSchema,
      })
      .strict(),
  })
  .strict();
export type RegionSettings = z.infer<typeof RegionSettingsSchema>;

/** The subset of a location a resolution answers with — never the whole row. */
export const LocationSummarySchema = z
  .object({
    id: IdSchema,
    kind: LocationKindSchema,
    name: z.string(),
    slug: LocationSlugSchema,
    code: z.string().nullable(),
    supported: z.boolean(),
  })
  .strict();
export type LocationSummary = z.infer<typeof LocationSummarySchema>;

/**
 * What `resolveLocation` answers.
 *
 * `location` is null when nothing in the hierarchy contains the point — the sea,
 * or a country nobody has imported yet — and that is a legitimate answer rather
 * than an error. `path` is broadest-first, which is the order a breadcrumb
 * renders and the order the rules engine walks.
 */
export const ResolvedLocationSchema = z
  .object({
    source: LocationSourceSchema,
    location: LocationSummarySchema.nullable(),
    path: z.array(LocationSummarySchema),
    coordinates: CoordinatesSchema.nullable(),
    country: CountryCodeSchema.nullable(),
    city: z.string().nullable(),
    settings: RegionSettingsSchema,
  })
  .strict();
export type ResolvedLocation = z.infer<typeof ResolvedLocationSchema>;

/** Which vendor answers a geocoding request (`geo.geocoder_provider`). */
export const GEOCODER_PROVIDERS = ['none', 'google', 'mapbox', 'nominatim'] as const;
export const GeocoderProviderSchema = z.enum(GEOCODER_PROVIDERS);
export type GeocoderProvider = z.infer<typeof GeocoderProviderSchema>;

/** Which vendor answers "where is this IP" (`geo.ip_provider`). */
export const IP_GEOLOCATION_PROVIDERS = ['none', 'header'] as const;
export const IpGeolocationProviderNameSchema = z.enum(IP_GEOLOCATION_PROVIDERS);
export type IpGeolocationProviderName = z.infer<typeof IpGeolocationProviderNameSchema>;

/**
 * The five request headers an edge — Cloudflare, Fastly, a cloud load balancer
 * — can be configured to add. Names are configurable
 * (`geo.ip_headers`) because every vendor spells them differently.
 */
export const IpHeaderMapSchema = z
  .object({
    country: z.string().min(1).max(64),
    region: z.string().min(1).max(64),
    city: z.string().min(1).max(64),
    latitude: z.string().min(1).max(64),
    longitude: z.string().min(1).max(64),
  })
  .strict();
export type IpHeaderMap = z.infer<typeof IpHeaderMapSchema>;

/** One address a geocoder returned, normalised across the three vendors. */
export const GeocodeResultSchema = z
  .object({
    formattedAddress: z.string().min(1),
    coordinates: CoordinatesSchema,
    country: CountryCodeSchema.nullable(),
    /** Admin level 1 — state, province, region — as the provider named it. */
    region: z.string().nullable(),
    locality: z.string().nullable(),
    postalCode: z.string().nullable(),
  })
  .strict();
export type GeocodeResult = z.infer<typeof GeocodeResultSchema>;

/**
 * A geocoding answer.
 *
 * `cached` is on the wire on purpose: it is what the P15 acceptance criterion
 * asserts, and it is the one thing an operator investigating a provider bill
 * wants to see without a log search.
 */
export const GeocodeResponseSchema = z
  .object({
    provider: GeocoderProviderSchema,
    cached: z.boolean(),
    results: z.array(GeocodeResultSchema),
  })
  .strict();
export type GeocodeResponse = z.infer<typeof GeocodeResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Service areas
 * ---------------------------------------------------------------------------
 */

/**
 * Who owns a service area.
 *
 * The three non-internal `RoleScope` values (`./rbac.ts`), because "an
 * organisation that operates somewhere" is already that vocabulary and a fourth
 * list would drift from it. `businesses`, `groups` and networks are built by
 * P19, P42 and P100, so the column carries no foreign key — the
 * `user_roles.scope_id` precedent.
 */
export const SERVICE_AREA_OWNER_TYPES = ['business', 'group', 'network'] as const;
export const ServiceAreaOwnerTypeSchema = z.enum(SERVICE_AREA_OWNER_TYPES);
export type ServiceAreaOwnerType = z.infer<typeof ServiceAreaOwnerTypeSchema>;

/**
 * Feature map §4's "Service areas" — where a business will actually travel.
 *
 * Exactly one of three shapes, enforced here and by a CHECK constraint: a
 * **named location** ("all of Brooklyn"), a **radius** ("30km around the shop")
 * or an uploaded **boundary**. Allowing two at once would need a precedence
 * rule, and the honest answer to "which wins" is that nobody meant to set both.
 */
export const ServiceAreaSchema = z
  .object({
    id: IdSchema,
    ownerType: ServiceAreaOwnerTypeSchema,
    ownerId: IdSchema,
    label: z.string().min(1).max(120).nullable(),
    locationId: IdSchema.nullable(),
    center: CoordinatesSchema.nullable(),
    radiusM: z.int().positive().nullable(),
    hasPolygon: z.boolean(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ServiceArea = z.infer<typeof ServiceAreaSchema>;

export const ServiceAreaInputSchema = z
  .object({
    ownerType: ServiceAreaOwnerTypeSchema,
    ownerId: IdSchema,
    label: z.string().trim().min(1).max(120).nullish(),
    locationId: IdSchema.nullish(),
    center: CoordinatesSchema.nullish(),
    radiusM: z.int().positive().max(20_000_000).nullish(),
    boundary: LocationBoundarySchema.nullish(),
  })
  .strict()
  .refine(
    (value) => {
      const shapes = [
        value.locationId != null,
        value.center != null && value.radiusM != null,
        value.boundary != null,
      ].filter(Boolean);
      return shapes.length === 1;
    },
    {
      message:
        'A service area is exactly one of: a location, a centre with a radius, or a boundary',
      path: ['locationId'],
    },
  );
export type ServiceAreaInput = z.infer<typeof ServiceAreaInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * Regional availability — PDD §6 step 2
 * ---------------------------------------------------------------------------
 */

/**
 * One `geo_feature_rules` row: "is this capability available at this node?".
 *
 * One key per row rather than an array — the opposite of `eligibility_rules`,
 * and for a reason rather than by oversight. An eligibility rule is *one legal
 * decision covering several capabilities* ("nothing in dating below eighteen"),
 * so a single row is the honest unit and a `UNIQUE` on it would be meaningless.
 * A geo rule is a *market availability switch*, and the question a console asks
 * is always "what is the answer for this key here?" — which needs
 * `UNIQUE (feature_key, location_id)` to have one answer, and cannot have one
 * if a key can appear in two overlapping arrays.
 */
export const GeoFeatureRuleSchema = z
  .object({
    id: IdSchema,
    featureKey: FeatureKeySchema,
    locationId: IdSchema,
    /** `true` = available here, `false` = not. See `evaluateGeoFeatureRules`. */
    allowed: z.boolean(),
    note: z.string().nullable(),
    updatedBy: IdSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type GeoFeatureRule = z.infer<typeof GeoFeatureRuleSchema>;

export const GeoFeatureRuleInputSchema = z
  .object({
    featureKey: FeatureKeySchema,
    locationId: IdSchema,
    allowed: z.boolean(),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .strict();
export type GeoFeatureRuleInput = z.infer<typeof GeoFeatureRuleInputSchema>;

/** The engine's answer; `ruleId` and `locationId` name the row that decided. */
export interface GeoFeatureDecision {
  readonly allowed: boolean;
  readonly ruleId?: string;
  readonly locationId?: string;
}

const AVAILABLE: GeoFeatureDecision = Object.freeze({ allowed: true });

/**
 * Is this capability available where this caller is?
 *
 * `path` is the caller's location and every ancestor, **broadest first** — what
 * `ResolvedLocation.path` carries. Three semantics, each the same shape
 * `evaluateEligibility` chose and each pointed in the same direction:
 *
 * 1. **No rule for the key means available.** The table ships empty, so the
 *    migration that created it changes nothing.
 *
 * 2. **The most specific node on the path wins.** A `false` on the United
 *    States and a `true` on New York City means "not in the US except NYC", and
 *    an operator can read that off two rows. Walking narrowest-first is what
 *    makes the exception expressible at all.
 *
 * 3. **Where a key has any `true` rule, it is an allow-list.** "Launched in
 *    these five cities" is five rows, not two hundred; a caller whose path
 *    touches none of them is refused. Where a key has only `false` rules they
 *    are exceptions, and a caller outside all of them is allowed.
 *
 * And the posture: **an empty path denies** whenever the key has any rule at
 * all. A caller whose country the request could not establish is exactly the
 * caller a market restriction exists to stop, and "we could not tell" is not a
 * reason to serve them.
 */
export function evaluateGeoFeatureRules(
  rules: readonly GeoFeatureRule[],
  featureKey: FeatureKey,
  path: readonly { readonly id: string }[],
): GeoFeatureDecision {
  const relevant = rules.filter((rule) => rule.featureKey === featureKey);
  if (relevant.length === 0) return AVAILABLE;

  // Semantics 2 — narrowest first, so a city overrides its country.
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node === undefined) continue;

    const rule = relevant.find((candidate) => candidate.locationId === node.id);
    if (rule === undefined) continue;

    return rule.allowed
      ? { allowed: true, ruleId: rule.id, locationId: rule.locationId }
      : { allowed: false, ruleId: rule.id, locationId: rule.locationId };
  }

  // Semantics 3 — and the fail-closed posture for an empty path falls out of
  // it: an unlocatable caller matches no allow rule.
  const hasAllowList = relevant.some((rule) => rule.allowed);
  if (hasAllowList) return { allowed: false };

  // Only exceptions exist for this key, and the caller is outside all of them.
  // An unlocatable caller is still refused, because a market this key is
  // switched off in may well be where they are.
  return path.length === 0 ? { allowed: false } : AVAILABLE;
}

/*
 * ===========================================================================
 * Travel Mode (P70 · `GEO-3`, feature map §4 "Change city (premium)" /
 * "Virtual location manager, city catalog, rules")
 * ===========================================================================
 *
 * A dater on Travel Mode is placed in a catalogued city instead of their home
 * location: their own candidate feed is centred there and they appear in that
 * city's. The catalogue is `travel_cities`, a list of `city` nodes an
 * administrator offers — a city is not travel-eligible merely because GeoNames
 * imported it.
 */

/** One catalogued city, as a client lists them. */
export const TravelCitySchema = z
  .object({
    locationId: IdSchema,
    name: z.string(),
    /** ISO alpha-2 above the city, when the hierarchy has one. */
    countryCode: z.string().nullable(),
    centroid: CoordinatesSchema.nullable(),
    enabled: z.boolean(),
  })
  .strict();
export type TravelCity = z.infer<typeof TravelCitySchema>;

export const TravelCityListSchema = z.object({ items: z.array(TravelCitySchema) }).strict();
export type TravelCityList = z.infer<typeof TravelCityListSchema>;

/** `PUT /admin/geo/travel-cities/:locationId`. */
export const TravelCityUpsertSchema = z.object({ enabled: z.boolean() }).strict();
export type TravelCityUpsert = z.infer<typeof TravelCityUpsertSchema>;

/** `PUT /me/dating/travel`. */
export const TravelSetSchema = z.object({ locationId: IdSchema }).strict();
export type TravelSet = z.infer<typeof TravelSetSchema>;

/** `GET /me/dating/travel`. */
export const MyTravelSchema = z
  .object({
    active: z.boolean(),
    city: TravelCitySchema.nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type MyTravel = z.infer<typeof MyTravelSchema>;
