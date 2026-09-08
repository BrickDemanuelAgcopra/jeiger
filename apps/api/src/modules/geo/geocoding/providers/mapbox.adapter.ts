/**
 * Mapbox Geocoding **v6** (`GEO-2`).
 *
 * `GET https://api.mapbox.com/search/geocode/v6/forward?q=` and
 * `.../v6/reverse?longitude=&latitude=`, keyed by `MAPBOX_ACCESS_TOKEN`.
 *
 * v6 rather than v5: v5 (`/geocoding/v5/mapbox.places/…`) is the older endpoint
 * and its `context` is a positional array whose entries are identified by an id
 * prefix, which is a shape that has to be guessed at. v6 answers with a named
 * `context` object — `country.country_code`, `region.name`, `place.name`,
 * `postcode.name` — so this adapter reads fields rather than parsing ids.
 *
 * Unlike Google, an error here is an HTTP status, which `requestJson` already
 * turns into a throw; a query that matches nothing is `200` with an empty
 * `features`. So there is no second status field to check.
 *
 * The `permanent` parameter is deliberately not sent. It defaults to false,
 * which is Mapbox's "temporary" tier: results may be cached for the session but
 * not stored indefinitely. JEIGER caches a geocoding answer for
 * `geo.geocode_cache_ttl_seconds` — thirty days by default — so an operator
 * selecting Mapbox should read its terms and, if they need permanent storage,
 * say so on their account rather than have this adapter assert it for them.
 */

import type { Coordinates, GeocodeResult } from '@jeiger/contracts';

import {
  GeocodingProviderError,
  countryCode,
  finiteNumber,
  nonEmptyString,
  requestJson,
  type GeoFetch,
  type GeocodingProvider,
} from '../geocoding.types.js';

export const MAPBOX_FORWARD_URL = 'https://api.mapbox.com/search/geocode/v6/forward';
export const MAPBOX_REVERSE_URL = 'https://api.mapbox.com/search/geocode/v6/reverse';

/** v6's documented ceilings: 10 forward, 5 reverse. */
export const MAPBOX_MAX_FORWARD_RESULTS = 10;

interface MapboxFeature {
  properties?: {
    full_address?: unknown;
    name?: unknown;
    coordinates?: { longitude?: unknown; latitude?: unknown };
    context?: {
      country?: { country_code?: unknown };
      region?: { name?: unknown };
      place?: { name?: unknown };
      locality?: { name?: unknown };
      postcode?: { name?: unknown };
    };
  };
}

interface MapboxResponse {
  features?: unknown;
}

export class MapboxGeocodingProvider implements GeocodingProvider {
  readonly name = 'mapbox' as const;

  constructor(
    private readonly accessToken: string | undefined,
    private readonly timeoutMs: number,
    private readonly fetchImpl: GeoFetch,
  ) {}

  isConfigured(): boolean {
    return this.accessToken !== undefined && this.accessToken.length > 0;
  }

  async geocode(query: string, limit: number): Promise<GeocodeResult[]> {
    const url = new URL(MAPBOX_FORWARD_URL);
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(Math.min(limit, MAPBOX_MAX_FORWARD_RESULTS)));
    return this.request(url);
  }

  async reverse(point: Coordinates): Promise<GeocodeResult[]> {
    const url = new URL(MAPBOX_REVERSE_URL);
    url.searchParams.set('longitude', String(point.longitude));
    url.searchParams.set('latitude', String(point.latitude));
    return this.request(url);
  }

  private async request(url: URL): Promise<GeocodeResult[]> {
    if (this.accessToken === undefined) {
      throw new GeocodingProviderError(this.name, 'no access token');
    }
    url.searchParams.set('access_token', this.accessToken);

    const payload = (await requestJson(
      this.name,
      this.fetchImpl,
      url.toString(),
      this.timeoutMs,
    )) as MapboxResponse;

    const features = Array.isArray(payload.features) ? (payload.features as MapboxFeature[]) : [];
    return features.map((feature) => toResult(feature)).filter((result) => result !== null);
  }
}

function toResult(feature: MapboxFeature): GeocodeResult | null {
  const properties = feature.properties;
  const latitude = finiteNumber(properties?.coordinates?.latitude);
  const longitude = finiteNumber(properties?.coordinates?.longitude);
  // `full_address` is absent on a country or region feature — a search for
  // "Germany" has a name and no street address — so the name is the fallback
  // rather than a reason to drop the result.
  const formattedAddress =
    nonEmptyString(properties?.full_address) ?? nonEmptyString(properties?.name);
  if (latitude === null || longitude === null || formattedAddress === null) return null;

  const context = properties?.context;
  return {
    formattedAddress,
    coordinates: { latitude, longitude },
    country: countryCode(context?.country?.country_code),
    region: nonEmptyString(context?.region?.name),
    // `place` is Mapbox's city tier; `locality` is a neighbourhood-sized unit
    // *inside* a place, so it is the fallback and never the first choice.
    locality: nonEmptyString(context?.place?.name) ?? nonEmptyString(context?.locality?.name),
    postalCode: nonEmptyString(context?.postcode?.name),
  };
}
