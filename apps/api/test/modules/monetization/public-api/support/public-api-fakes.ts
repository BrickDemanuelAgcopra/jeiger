/** Fixtures and fakes shared by the public API's unit tests (P91). */

import type { ConfigStore } from '../../../../../src/modules/config/config-store.service.js';
import type {
  ApiApplicationRow,
  ApiPlanRow,
  PublicApiRedis,
} from '../../../../../src/modules/monetization/public-api/public-api.types.js';

export const BUSINESS = '0b0b0b0b-0000-4000-8000-000000000001';
export const OTHER_BUSINESS = '0b0b0b0b-0000-4000-8000-000000000002';
export const APPLICATION = '0a0a0a0a-0000-4000-8000-000000000001';
export const PLAN = '0c0c0c0c-0000-4000-8000-000000000001';
export const ACTOR = '0d0d0d0d-0000-4000-8000-000000000001';

const AT = new Date('2026-09-01T00:00:00.000Z');

export function planRow(overrides: Partial<ApiPlanRow> = {}): ApiPlanRow {
  return {
    id: PLAN,
    slug: 'base',
    name: 'Base',
    description: null,
    status: 'active',
    includedCallsPerMonth: 1_000,
    rateLimitPerMinute: 3,
    scopes: ['places:read', 'events:read'],
    fields: { places: ['name', 'phone'], events: ['title'] },
    priceMinor: 0,
    currency: 'USD',
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

export function applicationRow(overrides: Partial<ApiApplicationRow> = {}): ApiApplicationRow {
  return {
    id: APPLICATION,
    businessId: BUSINESS,
    networkId: null,
    apiPlanId: PLAN,
    name: 'CRM sync',
    description: null,
    status: 'active',
    suspendedReason: null,
    suspendedAt: null,
    billingStatus: 'current',
    apiVersion: '1',
    createdBy: ACTOR,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

/** A Map-backed Redis with exactly the commands `PublicApiRedis` names. `broken` makes every call throw. */
export class FakeRedis implements PublicApiRedis {
  readonly strings = new Map<string, string>();
  readonly hashes = new Map<string, Map<string, number>>();
  readonly sets = new Map<string, Set<string>>();
  readonly ttls = new Map<string, number>();
  broken = false;

  private guard(): void {
    if (this.broken) throw new Error('redis is down');
  }

  async incr(key: string): Promise<number> {
    this.guard();
    const next = Number(this.strings.get(key) ?? 0) + 1;
    this.strings.set(key, String(next));
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.guard();
    this.ttls.set(key, seconds);
    return 1;
  }

  async get(key: string): Promise<string | null> {
    this.guard();
    return this.strings.get(key) ?? null;
  }

  async set(key: string, value: string, _ex: 'EX', seconds: number): Promise<'OK'> {
    this.guard();
    this.strings.set(key, value);
    this.ttls.set(key, seconds);
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    this.guard();
    let removed = 0;
    for (const key of keys) if (this.strings.delete(key)) removed += 1;
    return removed;
  }

  async hincrby(key: string, field: string, increment: number): Promise<number> {
    this.guard();
    const hash = this.hashes.get(key) ?? new Map<string, number>();
    const next = (hash.get(field) ?? 0) + increment;
    hash.set(field, next);
    this.hashes.set(key, hash);
    return next;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    this.guard();
    return Object.fromEntries(
      [...(this.hashes.get(key) ?? new Map<string, number>())].map(([field, value]) => [
        field,
        String(value),
      ]),
    );
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    this.guard();
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) set.add(member);
    this.sets.set(key, set);
    return set.size - before;
  }

  async spop(key: string, count: number): Promise<string[]> {
    this.guard();
    const set = this.sets.get(key) ?? new Set<string>();
    const popped = [...set].slice(0, count);
    for (const member of popped) set.delete(member);
    return popped;
  }
}

/** A `ConfigStore` answering from a map, falling back to the given defaults. */
export function fakeConfig(values: Record<string, unknown>): ConfigStore {
  return {
    get: async (key: string) => {
      if (!(key in values)) throw new Error(`the test did not configure ${key}`);
      return values[key];
    },
  } as unknown as ConfigStore;
}

export const DEFAULT_CONFIG = {
  'api.supported_versions': ['1'],
  'api.deprecated_versions': [],
  'business.api_fields': ['name', 'phone', 'website'],
  'public_api.page_size_max': 100,
  'public_api.oauth_token_ttl_seconds': 3_600,
  'public_api.applications_max_per_business': 2,
  'public_api.credentials_max_per_application': 2,
  'public_api.base_url': 'https://api.example',
} as const;
