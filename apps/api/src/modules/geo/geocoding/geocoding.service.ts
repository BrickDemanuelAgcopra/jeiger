/**
 * The geocoding proxy (`GEO-2`, feature map §4).
 *
 * One method each way, a provider chosen by `geo.geocoder_provider`, and a
 * Redis cache in front of both. The three vendor differences live in the
 * adapters; what lives here is everything that is the same whichever one is
 * selected.
 *
 * **Why there is a cache at all.** Every provider bills per request and every
 * one of them rate-limits. An address does not move, so a geocoding answer is a
 * *fact* rather than a *decision* — which is why its TTL is
 * `geo.geocode_cache_ttl_seconds` (thirty days by default) rather than the
 * sixty seconds every decision cache in this repository takes. The key carries
 * the provider name, so switching vendors does not serve the old one's
 * formatting.
 *
 * **Why the reverse key is rounded and the request is not.** A phone's GPS
 * jitters by metres between reads, so keying a reverse lookup on the raw
 * coordinate would miss the cache on every call from a stationary device and
 * bill for each. The key is rounded to `REVERSE_GEOCODE_KEY_PRECISION`
 * (~11m); the coordinate sent to the provider is the caller's own.
 *
 * **P91c: failover (ADR-120).** The selected provider is tried first; a
 * provider an administrator gave a failover priority in
 * `integration_providers` answers when it throws. None has one by default.
 *
 * **`none` is refused, not answered empty.** When no provider is selected —
 * the shipped default — this raises rather than returning `[]`, because those
 * two are different things and a client that cannot tell them apart will render
 * "no such address" for a platform that simply has geocoding switched off. The
 * controller turns it into a 503. Nothing else in the module degrades:
 * point-in-polygon and radius search read the hierarchy and need no vendor.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  Coordinates,
  GeocodeResponse,
  GeocodeResult,
  GeocoderProvider,
  IntegrationProviderKey,
} from '@jeiger/contracts';
import { GeocodeResultSchema } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  IntegrationRegistry,
  type IntegrationGate,
} from '../../config/integrations/integration-registry.service.js';
import {
  GEOCODE_CACHE_PREFIX,
  GEO_FETCH,
  REVERSE_GEOCODE_CACHE_PREFIX,
  REVERSE_GEOCODE_KEY_PRECISION,
} from '../geo.constants.js';
import { GoogleGeocodingProvider } from './providers/google.adapter.js';
import { MapboxGeocodingProvider } from './providers/mapbox.adapter.js';
import { NominatimGeocodingProvider } from './providers/nominatim.adapter.js';
import type { GeoFetch, GeocodingProvider } from './geocoding.types.js';

/** Raised when `geo.geocoder_provider` is `none`, or the selected one has no credential. */
export class GeocodingUnavailableError extends Error {
  constructor(readonly provider: GeocoderProvider) {
    super(
      provider === 'none'
        ? 'No geocoding provider is selected. Set geo.geocoder_provider.'
        : `The ${provider} geocoding provider is selected but its credential is not deployed.`,
    );
    this.name = 'GeocodingUnavailableError';
  }
}

/** How many candidates a forward lookup returns when the caller asks for none. */
export const DEFAULT_GEOCODE_LIMIT = 5;
export const MAX_GEOCODE_LIMIT = 10;

@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);

  /** Built once per provider name; each holds a credential and a URL. */
  private readonly providers = new Map<string, GeocodingProvider>();

  constructor(
    private readonly config: ConfigStore,
    private readonly env: EnvService,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    /**
     * A token rather than `globalThis.fetch` reached for inside the method, so
     * a unit test supplies four lines instead of a network. `GeoModule` binds
     * it to the real `fetch`; it cannot be a defaulted constructor parameter,
     * because Nest resolves every parameter of a provider from the container
     * and `Function` is not a provider.
     */
    @Inject(GEO_FETCH) private readonly fetchImpl: GeoFetch,
    /** P91c: the provider registry — failover order, per-minute ceiling, error log. */
    @Inject(IntegrationRegistry) private readonly integrations: IntegrationGate,
  ) {}

  /** Free-text address → candidate places, best first. */
  async geocode(query: string, limit = DEFAULT_GEOCODE_LIMIT): Promise<GeocodeResponse> {
    const chain = await this.chain();
    const capped = Math.min(Math.max(limit, 1), MAX_GEOCODE_LIMIT);
    // Normalised so "  Berlin " and "berlin" are one cache entry rather than
    // three; the provider is sent the normalised form too, because whitespace
    // and case change no vendor's answer.
    const normalised = query.trim().replaceAll(/\s+/gu, ' ').toLowerCase();
    return this.firstAnswer(chain, 'geocode', (provider) => ({
      key: `${GEOCODE_CACHE_PREFIX}:${provider.name}:${digest(`${normalised}|${String(capped)}`)}`,
      fetch: async () => provider.geocode(normalised, capped),
    }));
  }

  /** A point → the place at it. */
  async reverse(point: Coordinates): Promise<GeocodeResponse> {
    const chain = await this.chain();
    return this.firstAnswer(chain, 'reverse', (provider) => ({
      key:
        `${REVERSE_GEOCODE_CACHE_PREFIX}:${provider.name}:` +
        `${point.latitude.toFixed(REVERSE_GEOCODE_KEY_PRECISION)},` +
        `${point.longitude.toFixed(REVERSE_GEOCODE_KEY_PRECISION)}`,
      fetch: async () => provider.reverse(point),
    }));
  }

  /* ---------------------------------------------------------------- private */

  /**
   * P91c: try the chain in order. Each provider's own cache first (its key
   * carries its name), then its per-minute ceiling, then the vendor; a throw
   * is logged to the integration error log and the next provider answers. With
   * one provider — the shipped state — a throw propagates exactly as before.
   */
  private async firstAnswer(
    chain: readonly GeocodingProvider[],
    operation: 'geocode' | 'reverse',
    request: (provider: GeocodingProvider) => {
      readonly key: string;
      readonly fetch: () => Promise<GeocodeResult[]>;
    },
  ): Promise<GeocodeResponse> {
    let lastError: unknown;
    for (const provider of chain) {
      const { key, fetch } = request(provider);
      // oxlint-disable-next-line no-await-in-loop -- failover is sequential by definition.
      const cached = await this.readCache(key);
      if (cached !== undefined) return { provider: provider.name, cached: true, results: cached };

      const integrationKey = `geocoder.${provider.name}` as IntegrationProviderKey;
      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (!(await this.integrations.acquire(integrationKey))) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(integrationKey, operation, 'rate_limited');
        lastError = new GeocodingUnavailableError(provider.name);
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const results = await fetch();
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.writeCache(key, results);
        return { provider: provider.name, cached: false, results };
      } catch (error) {
        lastError = error;
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await this.integrations.recordError(integrationKey, operation, error);
        if (chain.length > 1) {
          this.logger.warn(
            `geocoder ${provider.name} failed, trying the next: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
        }
      }
    }
    throw lastError instanceof Error ? lastError : new GeocodingUnavailableError('none');
  }

  /**
   * The adapters to try, in order, or a throw.
   *
   * `none` is the off switch and nothing fails over from it. Otherwise the
   * selected provider comes first — unless an administrator disabled it — then
   * whatever `integration_providers` gives a failover priority (P91c; none by
   * default), each kept only if its credential is deployed. A selected
   * provider whose credential is missing is still an `error` log line, for
   * `CaptchaService`'s reason: a deployment mistake should be loud, whether or
   * not a secondary happens to rescue it.
   */
  private async chain(): Promise<GeocodingProvider[]> {
    const name = await this.config.get('geo.geocoder_provider');
    if (name === 'none') throw new GeocodingUnavailableError('none');

    const keys = await this.integrations.order('geocoder', [
      `geocoder.${name}` as IntegrationProviderKey,
    ]);
    const chain: GeocodingProvider[] = [];
    for (const key of keys) {
      const vendor = key.slice('geocoder.'.length) as Exclude<GeocoderProvider, 'none'>;
      // oxlint-disable-next-line no-await-in-loop -- built once per vendor, then cached.
      const provider = await this.providerFor(vendor);
      if (provider.isConfigured()) {
        chain.push(provider);
      } else if (vendor === name) {
        this.logger.error(
          `geo.geocoder_provider is "${name}" but its credential is not deployed; ` +
            'geocoding is unavailable until it is, or until the key is set back to "none".',
        );
      }
    }
    if (chain.length === 0) throw new GeocodingUnavailableError(name);
    return chain;
  }

  private async providerFor(name: Exclude<GeocoderProvider, 'none'>): Promise<GeocodingProvider> {
    const existing = this.providers.get(name);
    if (existing !== undefined) return existing;
    const created = await this.build(name);
    this.providers.set(name, created);
    return created;
  }

  private async build(name: Exclude<GeocoderProvider, 'none'>): Promise<GeocodingProvider> {
    const timeoutMs = await this.config.get('geo.geocode_timeout_ms');

    switch (name) {
      case 'google': {
        return new GoogleGeocodingProvider(
          this.env.optional('GOOGLE_MAPS_API_KEY'),
          timeoutMs,
          this.fetchImpl,
        );
      }
      case 'mapbox': {
        return new MapboxGeocodingProvider(
          this.env.optional('MAPBOX_ACCESS_TOKEN'),
          timeoutMs,
          this.fetchImpl,
        );
      }
      case 'nominatim': {
        return new NominatimGeocodingProvider(
          await this.config.get('geo.nominatim_base_url'),
          await this.config.get('geo.nominatim_user_agent'),
          timeoutMs,
          this.fetchImpl,
        );
      }
    }
  }

  private async readCache(key: string): Promise<GeocodeResult[] | undefined> {
    let raw: string | null;
    try {
      raw = await this.cache.get(key);
    } catch {
      // A cache miss, not a failure: the provider is the truth and asking it
      // again is always correct — it just costs a request.
      return undefined;
    }
    if (raw === null) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }

    // Validated rather than cast. A cache is a boundary (CLAUDE.md), and an
    // entry written by an older format would otherwise reach a client as a
    // half-shaped address.
    const results = GeocodeResultSchema.array().safeParse(parsed);
    if (!results.success) {
      this.logger.warn('a geocoding cache entry was unreadable and was ignored');
      return undefined;
    }
    return results.data;
  }

  private async writeCache(key: string, results: readonly GeocodeResult[]): Promise<void> {
    try {
      const ttl = await this.config.get('geo.geocode_cache_ttl_seconds');
      // An empty result is cached too, and on purpose: "this address does not
      // exist" is exactly the query a client retries, and not caching it turns
      // every typo into an unbounded stream of billed requests.
      await this.cache.set(key, JSON.stringify(results), 'EX', ttl);
    } catch {
      // A cache that cannot be written is a more expensive request, not a
      // failed one.
    }
  }
}

/** A stable, bounded cache key for an arbitrary-length address. */
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
