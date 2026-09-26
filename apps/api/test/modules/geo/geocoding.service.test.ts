/**
 * The geocoding proxy: provider selection and the cache (`GEO-2`).
 *
 * **The geocoder cache-hit test is a P15 acceptance criterion**, and it is here
 * rather than in the integration suite because what it asserts is a *decision* —
 * a second identical request must not reach the provider — which a counting
 * fake proves exactly and a real Redis proves no better. The same assertion
 * against a real Redis is in `geo.integration.test.ts`, because a fake cannot
 * show that the entry actually round-trips through `ioredis`.
 *
 * The other half of this file is the posture the module ships with:
 * `geo.geocoder_provider` is `none` by default, and `none` **refuses** rather
 * than answering empty.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_GEOCODE_LIMIT,
  GeocodingService,
  GeocodingUnavailableError,
} from '../../../src/modules/geo/geocoding/geocoding.service.js';
import { GoogleGeocodingProvider } from '../../../src/modules/geo/geocoding/providers/google.adapter.js';
import { NominatimGeocodingProvider } from '../../../src/modules/geo/geocoding/providers/nominatim.adapter.js';
import type { EnvService } from '../../../src/env/env.service.js';
import {
  CountingGeocodingProvider,
  FakeConfigStore,
  FakeRedis,
  SAMPLE_RESULT,
  fakeFetch,
} from './support/fakes.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

/** An `EnvService` that answers with whatever credentials a test deploys. */
function fakeEnv(values: Record<string, string | undefined> = {}): EnvService {
  return {
    optional: (key: string) => values[key],
    get: (key: string) => values[key],
    isProduction: false,
  } as unknown as EnvService;
}

interface Harness {
  readonly service: GeocodingService;
  readonly config: FakeConfigStore;
  readonly redis: FakeRedis;
}

function harness(
  overrides: { config?: Record<string, unknown>; env?: Record<string, string> } = {},
): Harness {
  const config = new FakeConfigStore();
  for (const [key, value] of Object.entries(overrides.config ?? {})) config.set(key, value);

  const redis = new FakeRedis();
  const service = new GeocodingService(
    config as unknown as ConfigStore,
    fakeEnv(overrides.env),
    redis,
    fakeFetch([]),
    openIntegrationGate(),
  );

  return { service, config, redis };
}

/** Replace the built adapter with a counting one, keeping the cache real. */
function withProvider(service: GeocodingService, provider: CountingGeocodingProvider): void {
  const providers = (service as unknown as { providers: Map<string, unknown> }).providers;
  providers.set(provider.name, provider);
}

describe('GeocodingService — provider selection', () => {
  it('refuses rather than answering empty when no provider is selected', async () => {
    // The shipped default. Refusing and answering empty are different things,
    // and a client that cannot tell them apart renders "no such address" for a
    // platform that simply has geocoding switched off.
    const { service } = harness();

    await expect(service.geocode('berlin')).rejects.toThrow(GeocodingUnavailableError);
    await expect(service.reverse({ latitude: 52.5, longitude: 13.4 })).rejects.toThrow(
      /No geocoding provider is selected/u,
    );
  });

  it('refuses when the selected provider has no credential deployed', async () => {
    const { service } = harness({ config: { 'geo.geocoder_provider': 'google' } });

    await expect(service.geocode('berlin')).rejects.toThrow(
      /google geocoding provider is selected but its credential is not deployed/u,
    );
  });

  it('builds the vendor the config row names', async () => {
    const google = harness({
      config: { 'geo.geocoder_provider': 'google' },
      env: { GOOGLE_MAPS_API_KEY: 'k' },
    });
    const built = await (
      google.service as unknown as { build(name: string): Promise<unknown> }
    ).build('google');
    expect(built).toBeInstanceOf(GoogleGeocodingProvider);

    const nominatim = harness({ config: { 'geo.geocoder_provider': 'nominatim' } });
    const builtNominatim = await (
      nominatim.service as unknown as { build(name: string): Promise<unknown> }
    ).build('nominatim');
    expect(builtNominatim).toBeInstanceOf(NominatimGeocodingProvider);
  });

  it('needs no credential for nominatim', async () => {
    const { service } = harness({ config: { 'geo.geocoder_provider': 'nominatim' } });
    const provider = new CountingGeocodingProvider('nominatim');
    withProvider(service, provider);

    await expect(service.geocode('berlin')).resolves.toMatchObject({ provider: 'nominatim' });
  });
});

describe('GeocodingService — the cache', () => {
  let context: Harness;
  let provider: CountingGeocodingProvider;

  beforeEach(() => {
    context = harness({ config: { 'geo.geocoder_provider': 'nominatim' } });
    provider = new CountingGeocodingProvider('nominatim');
    withProvider(context.service, provider);
  });

  it('reaches the provider once for two identical forward lookups', async () => {
    const first = await context.service.geocode('Empire State Building');
    const second = await context.service.geocode('Empire State Building');

    expect(provider.forwardCalls).toBe(1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.results).toEqual([SAMPLE_RESULT]);
  });

  it('normalises whitespace and case, so three spellings are one entry', async () => {
    await context.service.geocode('Empire State Building');
    await context.service.geocode('  empire   state building ');
    await context.service.geocode('EMPIRE STATE BUILDING');

    expect(provider.forwardCalls).toBe(1);
  });

  it('gives the entry the configured TTL', async () => {
    context.config.set('geo.geocode_cache_ttl_seconds', 4242);
    await context.service.geocode('berlin');

    const [key] = [...context.redis.store.keys()];
    expect(key).toMatch(/^geo:v1:geocode:nominatim:[\da-f]{64}$/u);
    expect(context.redis.ttlOf(key ?? '')).toBe(4242);
  });

  it('caches an empty answer, so a typo is not an unbounded stream of billed requests', async () => {
    const empty = new CountingGeocodingProvider('nominatim', []);
    withProvider(context.service, empty);

    await context.service.geocode('qqqqqqqq');
    const second = await context.service.geocode('qqqqqqqq');

    expect(empty.forwardCalls).toBe(1);
    expect(second).toEqual({ provider: 'nominatim', cached: true, results: [] });
  });

  it('keys a different limit separately', async () => {
    await context.service.geocode('berlin', 1);
    await context.service.geocode('berlin', 5);

    expect(provider.forwardCalls).toBe(2);
  });

  it('rounds the reverse key, so GPS jitter is one entry rather than fifty', async () => {
    await context.service.reverse({ latitude: 40.748_401_2, longitude: -73.985_705_9 });
    await context.service.reverse({ latitude: 40.748_402_9, longitude: -73.985_704_1 });

    expect(provider.reverseCalls).toBe(1);
    expect([...context.redis.store.keys()][0]).toBe('geo:v1:reverse:nominatim:40.7484,-73.9857');
  });

  it('separates two providers, so switching vendors does not serve the old formatting', async () => {
    await context.service.geocode('berlin');

    context.config.set('geo.geocoder_provider', 'google');
    const google = new CountingGeocodingProvider('google');
    withProvider(context.service, google);

    const answer = await context.service.geocode('berlin');
    expect(answer.cached).toBe(false);
    expect(google.forwardCalls).toBe(1);
  });

  it('treats an unreadable cache as a miss rather than a failure', async () => {
    context.redis.failGet = true;

    await expect(context.service.geocode('berlin')).resolves.toMatchObject({ cached: false });
    expect(provider.forwardCalls).toBe(1);
  });

  it('answers even when the cache cannot be written', async () => {
    context.redis.failSet = true;

    await expect(context.service.geocode('berlin')).resolves.toMatchObject({ cached: false });
  });

  it('ignores an entry that no longer satisfies the schema', async () => {
    // A cache is a boundary: an entry written by an older format must not reach
    // a client as a half-shaped address.
    const warn = vi.spyOn(
      (context.service as unknown as { logger: { warn(message: string): void } }).logger,
      'warn',
    );
    await context.service.geocode('berlin');
    const [key] = [...context.redis.store.keys()];
    context.redis.store.set(key ?? '', { value: '[{"formattedAddress":42}]', ttl: 60 });

    const answer = await context.service.geocode('berlin');
    expect(answer.cached).toBe(false);
    expect(provider.forwardCalls).toBe(2);
    expect(warn).toHaveBeenCalled();
  });

  it('ignores an entry that is not JSON at all', async () => {
    await context.service.geocode('berlin');
    const [key] = [...context.redis.store.keys()];
    context.redis.store.set(key ?? '', { value: 'not json', ttl: 60 });

    await expect(context.service.geocode('berlin')).resolves.toMatchObject({ cached: false });
  });

  it('clamps the requested result count', async () => {
    const spy = vi.spyOn(provider, 'geocode');

    await context.service.geocode('berlin', 500);
    await context.service.geocode('berlin', 0);

    expect(spy).toHaveBeenNthCalledWith(1, 'berlin', 10);
    expect(spy).toHaveBeenNthCalledWith(2, 'berlin', 1);
  });

  it('defaults the result count when the caller states none', async () => {
    const spy = vi.spyOn(provider, 'geocode');
    await context.service.geocode('berlin');

    expect(spy).toHaveBeenCalledWith('berlin', DEFAULT_GEOCODE_LIMIT);
  });
});
