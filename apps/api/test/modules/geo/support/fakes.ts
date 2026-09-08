/**
 * Fakes for the ports `modules/geo` depends on.
 *
 * They exist for the reason TASK-005's `*.types.ts` ports exist: what most of
 * this module is *for* is a decision — which provider answers, which rung of
 * the fallback chain supplies a currency, whether a market restriction refuses
 * — and asserting a decision should not need a PostgreSQL, a Redis and a
 * network. The parts that genuinely are SQL (`ST_Covers`, `ST_DWithin`, the
 * hierarchy trigger) are asserted against a real PostGIS in
 * `test/integration/geo.integration.test.ts` instead, because a fake cannot
 * prove a spatial index answers correctly.
 */

import type { ConfigContext, ConfigKey, ConfigValueOf, GeocodeResult } from '@jeiger/contracts';
import { configKey } from '@jeiger/contracts';

import type { RedisKeyValue } from '../../../../src/infra/redis/redis.types.js';
import type {
  GeocodingProvider,
  GeoFetch,
} from '../../../../src/modules/geo/geocoding/geocoding.types.js';

/**
 * A `ConfigStore` that serves the catalogue's own defaults, plus overrides.
 *
 * Serving the *catalogue* rather than a hand-written map is deliberate: a test
 * that stated `geo.distance_algorithm = 'geodesic'` inline would keep passing
 * after somebody changed the shipped default, which is exactly the change worth
 * catching.
 */
export class FakeConfigStore {
  readonly reads: string[] = [];
  private readonly overrides = new Map<string, unknown>();
  /** Keys this store refuses to serve, for the fail-closed tests. */
  readonly failing = new Set<string>();

  set(key: string, value: unknown): void {
    this.overrides.set(key, value);
  }

  async get<TKey extends ConfigKey>(
    key: TKey,
    _context: ConfigContext = {},
  ): Promise<ConfigValueOf<TKey>> {
    this.reads.push(key);
    if (this.failing.has(key)) throw new Error(`config ${key} is unreachable`);
    if (this.overrides.has(key)) return this.overrides.get(key) as ConfigValueOf<TKey>;

    const definition = configKey(key);
    if (definition?.default === undefined) throw new Error(`no default for ${key}`);
    return definition.default as ConfigValueOf<TKey>;
  }
}

/** An in-memory `RedisKeyValue`, with a TTL a test can read back. */
export class FakeRedis implements RedisKeyValue {
  readonly store = new Map<string, { value: string; ttl: number }>();
  failGet = false;
  failSet = false;
  failDel = false;

  async get(key: string): Promise<string | null> {
    if (this.failGet) throw new Error('redis is down');
    return this.store.get(key)?.value ?? null;
  }

  async set(key: string, value: string, _token: 'EX', seconds: number): Promise<'OK' | null> {
    if (this.failSet) throw new Error('redis is down');
    this.store.set(key, { value, ttl: seconds });
    return 'OK';
  }

  async del(key: string): Promise<number> {
    if (this.failDel) throw new Error('redis is down');
    return this.store.delete(key) ? 1 : 0;
  }

  ttlOf(key: string): number | undefined {
    return this.store.get(key)?.ttl;
  }
}

/** A geocoding provider that counts calls — the cache-hit test's whole point. */
export class CountingGeocodingProvider implements GeocodingProvider {
  forwardCalls = 0;
  reverseCalls = 0;
  configured = true;

  constructor(
    readonly name: 'google' | 'mapbox' | 'nominatim' = 'nominatim',
    private readonly results: GeocodeResult[] = [SAMPLE_RESULT],
  ) {}

  isConfigured(): boolean {
    return this.configured;
  }

  async geocode(): Promise<GeocodeResult[]> {
    this.forwardCalls += 1;
    return this.results;
  }

  async reverse(): Promise<GeocodeResult[]> {
    this.reverseCalls += 1;
    return this.results;
  }
}

export const SAMPLE_RESULT: GeocodeResult = {
  formattedAddress: '350 5th Ave, New York, NY 10118, USA',
  coordinates: { latitude: 40.7484, longitude: -73.9857 },
  country: 'US',
  region: 'New York',
  locality: 'New York',
  postalCode: '10118',
};

/** A `fetch` that answers from a table of URL substrings, and records the calls. */
export function fakeFetch(
  answers: readonly { match: string; status?: number; body: unknown }[],
): GeoFetch & { calls: { url: string; headers: Record<string, string> }[] } {
  const calls: { url: string; headers: Record<string, string> }[] = [];

  const impl = async (
    url: string,
    init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal },
  ): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> => {
    calls.push({ url, headers: init.headers });

    const answer = answers.find((candidate) => url.includes(candidate.match));
    if (answer === undefined) throw new Error(`no fake answer for ${url}`);

    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => answer.body,
    };
  };

  return Object.assign(impl, { calls });
}
