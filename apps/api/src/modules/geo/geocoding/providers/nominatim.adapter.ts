/**
 * Nominatim — OpenStreetMap's geocoder (`GEO-2`).
 *
 * `GET {base}/search?q=&format=json&addressdetails=1&limit=` and
 * `GET {base}/reverse?lat=&lon=&format=json&addressdetails=1`.
 *
 * The one vendor here that needs **no credential**, and the one with a usage
 * policy instead. Three consequences, all of them visible in this file:
 *
 * 1. **`isConfigured()` is always true.** There is nothing to deploy. What an
 *    operator must still decide is *which instance*: `geo.nominatim_base_url`
 *    defaults to the public one, and a production deployment points it at its
 *    own. That is why `geo.geocoder_provider` ships `none` rather than
 *    `nominatim` — see PRD §12 question 37.
 *
 * 2. **A `User-Agent` is mandatory.** The policy requires a header that
 *    identifies the application, and the public instance refuses requests
 *    without one. `geo.nominatim_user_agent` supplies it.
 *
 * 3. **Reverse returns one object, not an array** — and answers
 *    `{"error": "Unable to geocode"}` with HTTP 200 for a coordinate with no
 *    coverage, so an ocean fix must be read as "no result" rather than as a
 *    malformed response.
 */

import type { Coordinates, GeocodeResult } from '@jeiger/contracts';

import {
  countryCode,
  finiteNumber,
  nonEmptyString,
  requestJson,
  type GeoFetch,
  type GeocodingProvider,
} from '../geocoding.types.js';

/** The policy's cap on a free-form search. */
export const NOMINATIM_MAX_RESULTS = 40;

interface NominatimAddress {
  country_code?: unknown;
  state?: unknown;
  province?: unknown;
  region?: unknown;
  city?: unknown;
  town?: unknown;
  village?: unknown;
  municipality?: unknown;
  postcode?: unknown;
}

interface NominatimPlace {
  lat?: unknown;
  lon?: unknown;
  display_name?: unknown;
  address?: NominatimAddress;
  error?: unknown;
}

export class NominatimGeocodingProvider implements GeocodingProvider {
  readonly name = 'nominatim' as const;

  constructor(
    private readonly baseUrl: string,
    private readonly userAgent: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: GeoFetch,
  ) {}

  /** See consequence 1 in the header: there is no credential to be missing. */
  isConfigured(): boolean {
    return true;
  }

  async geocode(query: string, limit: number): Promise<GeocodeResult[]> {
    const url = this.endpoint('search');
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(Math.min(limit, NOMINATIM_MAX_RESULTS)));

    const payload = await this.request(url);
    const places = Array.isArray(payload) ? (payload as NominatimPlace[]) : [];
    return places.map((place) => toResult(place)).filter((result) => result !== null);
  }

  async reverse(point: Coordinates): Promise<GeocodeResult[]> {
    const url = this.endpoint('reverse');
    url.searchParams.set('lat', String(point.latitude));
    url.searchParams.set('lon', String(point.longitude));

    const payload = (await this.request(url)) as NominatimPlace;
    // Consequence 3: an uncovered coordinate is HTTP 200 with an `error` field.
    if (payload.error !== undefined) return [];

    const result = toResult(payload);
    return result === null ? [] : [result];
  }

  private endpoint(path: 'search' | 'reverse'): URL {
    const url = new URL(`${this.baseUrl.replace(/\/+$/u, '')}/${path}`);
    url.searchParams.set('format', 'json');
    url.searchParams.set('addressdetails', '1');
    return url;
  }

  private async request(url: URL): Promise<unknown> {
    return requestJson(this.name, this.fetchImpl, url.toString(), this.timeoutMs, {
      // Consequence 2. The public instance refuses an unidentified caller.
      'user-agent': this.userAgent,
    });
  }
}

function toResult(place: NominatimPlace): GeocodeResult | null {
  const latitude = finiteNumber(place.lat);
  const longitude = finiteNumber(place.lon);
  const formattedAddress = nonEmptyString(place.display_name);
  if (latitude === null || longitude === null || formattedAddress === null) return null;

  const address = place.address ?? {};
  return {
    formattedAddress,
    coordinates: { latitude, longitude },
    country: countryCode(address.country_code),
    // OSM's admin-1 tier is spelled differently by country, so all three are
    // tried in the order of how commonly they carry the state-equivalent.
    region:
      nonEmptyString(address.state) ??
      nonEmptyString(address.province) ??
      nonEmptyString(address.region),
    // Likewise the settlement tier: a village is not tagged `city`, and taking
    // only `city` would return null for most of rural Europe.
    locality:
      nonEmptyString(address.city) ??
      nonEmptyString(address.town) ??
      nonEmptyString(address.village) ??
      nonEmptyString(address.municipality),
    postalCode: nonEmptyString(address.postcode),
  };
}
