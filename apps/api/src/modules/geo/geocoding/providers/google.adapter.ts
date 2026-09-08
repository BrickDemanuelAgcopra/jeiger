/**
 * Google's Geocoding API (`GEO-2`).
 *
 * `GET https://maps.googleapis.com/maps/api/geocode/json` with `address=` or
 * `latlng=`, keyed by `GOOGLE_MAPS_API_KEY`.
 *
 * Two things about this vendor shape the adapter:
 *
 * 1. **HTTP 200 is not success.** Google answers `200 OK` with
 *    `status: "REQUEST_DENIED"` for a bad key and `"OVER_QUERY_LIMIT"` for an
 *    exhausted quota, so a response check alone would turn a billing problem
 *    into "no results found" — a failure that looks exactly like an address
 *    that does not exist. `ZERO_RESULTS` is the one non-`OK` status that is a
 *    legitimate empty answer.
 *
 * 2. **The address is a bag of components, not fields.** Country, region,
 *    locality and postcode are entries in `address_components` identified by
 *    their `types`, and the country's ISO-3166-1 alpha-2 lives in `short_name`
 *    where every other component wants `long_name`.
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

export const GOOGLE_GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

/** The one non-`OK` status that means "the request worked and matched nothing". */
const EMPTY_STATUS = 'ZERO_RESULTS';

interface GoogleComponent {
  long_name?: unknown;
  short_name?: unknown;
  types?: unknown;
}

interface GoogleResult {
  formatted_address?: unknown;
  geometry?: { location?: { lat?: unknown; lng?: unknown } };
  address_components?: unknown;
}

interface GoogleResponse {
  status?: unknown;
  error_message?: unknown;
  results?: unknown;
}

export class GoogleGeocodingProvider implements GeocodingProvider {
  readonly name = 'google' as const;

  constructor(
    private readonly apiKey: string | undefined,
    private readonly timeoutMs: number,
    private readonly fetchImpl: GeoFetch,
  ) {}

  isConfigured(): boolean {
    return this.apiKey !== undefined && this.apiKey.length > 0;
  }

  async geocode(query: string, limit: number): Promise<GeocodeResult[]> {
    // Google has no `limit` parameter; it returns what it returns and the cap
    // is applied here so every provider honours the same contract.
    return (await this.request({ address: query })).slice(0, limit);
  }

  async reverse(point: Coordinates): Promise<GeocodeResult[]> {
    const latlng = `${String(point.latitude)},${String(point.longitude)}`;
    return (await this.request({ latlng })).slice(0, 1);
  }

  private async request(params: Record<string, string>): Promise<GeocodeResult[]> {
    if (this.apiKey === undefined) throw new GeocodingProviderError(this.name, 'no API key');

    const url = new URL(GOOGLE_GEOCODE_URL);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('key', this.apiKey);

    const payload = (await requestJson(
      this.name,
      this.fetchImpl,
      url.toString(),
      this.timeoutMs,
    )) as GoogleResponse;

    const status = nonEmptyString(payload.status);
    if (status === EMPTY_STATUS) return [];
    if (status !== 'OK') {
      // The message is Google's own and names the actual problem — a referrer
      // restriction, a disabled API, an exhausted quota. Losing it would leave
      // an operator with "geocoding returned nothing" and no next step.
      throw new GeocodingProviderError(
        this.name,
        `${status ?? 'no status'}${
          nonEmptyString(payload.error_message) === null
            ? ''
            : ` — ${String(payload.error_message)}`
        }`,
      );
    }

    const results = Array.isArray(payload.results) ? (payload.results as GoogleResult[]) : [];
    return results.map((result) => toResult(result)).filter((result) => result !== null);
  }
}

function toResult(result: GoogleResult): GeocodeResult | null {
  const latitude = finiteNumber(result.geometry?.location?.lat);
  const longitude = finiteNumber(result.geometry?.location?.lng);
  const formattedAddress = nonEmptyString(result.formatted_address);
  // A result with no coordinate is not a place. Dropping it is better than
  // inventing 0,0 — which is in the Atlantic and would pass every schema.
  if (latitude === null || longitude === null || formattedAddress === null) return null;

  const components = Array.isArray(result.address_components)
    ? (result.address_components as GoogleComponent[])
    : [];

  return {
    formattedAddress,
    coordinates: { latitude, longitude },
    country: countryCode(componentOf(components, 'country', 'short_name')),
    region: componentOf(components, 'administrative_area_level_1', 'long_name'),
    locality: componentOf(components, 'locality', 'long_name'),
    postalCode: componentOf(components, 'postal_code', 'long_name'),
  };
}

/** The first component carrying `type`, read from the field this tier needs. */
function componentOf(
  components: readonly GoogleComponent[],
  type: string,
  field: 'long_name' | 'short_name',
): string | null {
  const match = components.find(
    (component) => Array.isArray(component.types) && component.types.includes(type),
  );
  return match === undefined ? null : nonEmptyString(match[field]);
}
