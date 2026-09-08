/**
 * The geocoding port (`GEO-2`, feature map §4 "Geocoder/map provider config").
 *
 * Three vendors answer the same two questions — "where is this address?" and
 * "what is at this point?" — with three unrelated JSON shapes. This interface
 * is the shape JEIGER speaks; the adapters translate, and nothing above them
 * knows which vendor answered.
 *
 * `isConfigured()` is the same idea `CaptchaProvider` has and exists for the
 * same failure: turning a provider on before its key is deployed is an ordinary
 * ordering mistake during a rollout, and the right answer is a loud log and a
 * clean "no provider", not five seconds of timeouts on every request.
 */

import type { Coordinates, GeocodeResult, GeocoderProvider } from '@jeiger/contracts';

/** Every provider name but `none` — `none` is the absence of an adapter. */
export type GeocoderVendor = Exclude<GeocoderProvider, 'none'>;

export interface GeocodingProvider {
  readonly name: GeocoderVendor;
  /** False when the credential this vendor needs is not deployed. */
  isConfigured(): boolean;
  /** Free-text address → candidate places, best first. */
  geocode(query: string, limit: number): Promise<GeocodeResult[]>;
  /** A point → the place at it. At most one result for every vendor here. */
  reverse(point: Coordinates): Promise<GeocodeResult[]>;
}

/**
 * The slice of `fetch` the adapters use, so a unit test can supply four lines
 * instead of a network.
 *
 * The same shape `FetchLike` takes in the CAPTCHA adapter, minus the body:
 * every geocoding request here is a GET with the query in the URL.
 */
export type GeoFetch = (
  input: string,
  init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Raised when a provider answers with something that is not a result set. */
export class GeocodingProviderError extends Error {
  constructor(
    readonly provider: GeocoderVendor,
    message: string,
  ) {
    super(`${provider}: ${message}`);
    this.name = 'GeocodingProviderError';
  }
}

/**
 * One GET, with a timeout, decoded as JSON.
 *
 * Shared by the three adapters because the *risk* is shared: Node's global
 * `fetch` has no timeout of its own, so a provider that accepts a connection
 * and never answers holds a request open until the client gives up.
 * `AbortSignal.timeout` bounds it — the argument `SiteVerifyCaptchaProvider`
 * makes, and the reason `geo.geocode_timeout_ms` exists.
 */
export async function requestJson(
  provider: GeocoderVendor,
  fetchImpl: GeoFetch,
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new GeocodingProviderError(provider, `answered HTTP ${String(response.status)}`);
  }

  return response.json();
}

/** A finite number, or null. Providers return strings, numbers and nonsense. */
export function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

/** A non-empty string, or null — so `""` never becomes a locality. */
export function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** An ISO-3166-1 alpha-2 code, upper-cased, or null. */
export function countryCode(value: unknown): string | null {
  const text = nonEmptyString(value);
  return text !== null && /^[A-Za-z]{2}$/u.test(text) ? text.toUpperCase() : null;
}
