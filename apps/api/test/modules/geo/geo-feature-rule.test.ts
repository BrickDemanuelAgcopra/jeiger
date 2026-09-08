/**
 * The regional-availability engine's storage, cache and posture (`GEO-1`,
 * PDD §6 step 2).
 *
 * The *semantics* — most specific node wins, an allow rule turns a key into an
 * allow-list, an unlocatable caller is refused — are a pure function and are
 * tested in `packages/contracts/test/geo.test.ts`. What is tested here is
 * everything around it, and three of those matter:
 *
 * 1. **The fast path costs no query.** On a fresh installation the table is
 *    empty, and paying a `locations` lookup per gated action would be a query
 *    per `@Requires()` for nothing.
 * 2. **An unreadable table denies.** The service throws and the registry turns
 *    a throw into a refusal, so a database outage cannot serve a capability a
 *    market says must not be reachable.
 * 3. **A cache is a boundary.** An entry that no longer satisfies the schema is
 *    ignored rather than half-decoded into a half-applied restriction.
 */

import { describe, expect, it, vi } from 'vitest';
import type { GeoFeatureRule, LocationSummary } from '@jeiger/contracts';

import {
  GEO_RULES_CACHE_KEY,
  GEO_RULES_CACHE_TTL_SECONDS,
} from '../../../src/modules/geo/geo.constants.js';
import { GeoFeatureRuleService } from '../../../src/modules/geo/rules/geo-feature-rule.service.js';
import { GeoFeatureRuleHook } from '../../../src/modules/geo/rules/geo-feature.hook.js';
import { GeoEligibilityRegistry } from '../../../src/modules/entitlement/geo/geo-eligibility.registry.js';
import type { LocationStore } from '../../../src/modules/geo/locations/location.store.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { DataSource } from 'typeorm';
import { FakeRedis } from './support/fakes.js';

const US = 'cccccccc-0000-4000-8000-000000000001';
const CA = 'cccccccc-0000-4000-8000-000000000002';
const SF = 'cccccccc-0000-4000-8000-000000000003';

function rule(overrides: Partial<GeoFeatureRule> = {}): GeoFeatureRule {
  return {
    id: 'dddddddd-0000-4000-8000-000000000001',
    featureKey: 'event.create.date',
    locationId: US,
    allowed: false,
    note: null,
    updatedBy: null,
    updatedAt: '2026-09-08T00:00:00.000Z',
    ...overrides,
  };
}

function summary(id: string, kind: LocationSummary['kind'], code: string | null): LocationSummary {
  return { id, kind, name: id, slug: id, code, supported: true };
}

interface Harness {
  readonly service: GeoFeatureRuleService;
  readonly redis: FakeRedis;
  readonly store: { calls: string[] };
}

/**
 * A service whose only real collaborators are the cache and the store.
 *
 * The repository is stubbed through `DataSource.getRepository`, so `find()`
 * answers from an array — the point of these tests is the cache and the
 * posture, not TypeORM.
 */
function harness(rows: GeoFeatureRule[], options: { cities?: LocationSummary[] } = {}): Harness {
  const redis = new FakeRedis();
  const calls: string[] = [];

  const dataSource = {
    getRepository: () => ({
      async find() {
        calls.push('find');
        return rows.map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) }));
      },
    }),
  } as unknown as DataSource;

  const store = {
    calls,
    async findCountryByCode(code: string) {
      calls.push(`country:${code}`);
      return code.toUpperCase() === 'US' ? { id: US, kind: 'country', code: 'US' } : undefined;
    },
    async ancestors(id: string) {
      calls.push(`ancestors:${id}`);
      if (id === US) return [summary(US, 'country', 'US')];
      if (id === SF) {
        return [
          summary(US, 'country', 'US'),
          summary(CA, 'state', 'US.CA'),
          summary(SF, 'city', null),
        ];
      }
      return [];
    },
    async list() {
      calls.push('list');
      return { items: options.cities ?? [], total: 0 };
    },
  } as unknown as LocationStore & { calls: string[] };

  const audit = { async record() {} } as unknown as AuditService;

  return {
    redis,
    store: store as unknown as { calls: string[] },
    service: new GeoFeatureRuleService(dataSource, redis, store, audit),
  };
}

describe('GeoFeatureRuleService.decide', () => {
  it('answers available and touches no location when the table is empty', async () => {
    const { service, store } = harness([]);

    expect(await service.decide('event.create.date', { country: 'US' })).toEqual({ allowed: true });
    expect(store.calls).toEqual(['find']);
  });

  it('answers available and touches no location when no rule names the key', async () => {
    const { service, store } = harness([rule({ featureKey: 'rps.challenge' })]);

    expect(await service.decide('event.create.date', { country: 'US' })).toEqual({ allowed: true });
    expect(store.calls.filter((call) => call.startsWith('country'))).toEqual([]);
  });

  it('refuses at a country a rule switches off', async () => {
    const { service } = harness([rule({ locationId: US, allowed: false })]);

    expect(await service.decide('event.create.date', { country: 'US' })).toMatchObject({
      allowed: false,
      locationId: US,
    });
  });

  it('lets a city override its country', async () => {
    const { service } = harness(
      [
        rule({ id: 'dddddddd-0000-4000-8000-00000000000a', locationId: US, allowed: false }),
        rule({ id: 'dddddddd-0000-4000-8000-00000000000b', locationId: SF, allowed: true }),
      ],
      { cities: [summary(SF, 'city', null)] },
    );

    const decision = await service.decide('event.create.date', {
      country: 'US',
      city: SF,
    });
    expect(decision).toMatchObject({ allowed: true, locationId: SF });
  });

  it('refuses a caller whose country the request could not establish', async () => {
    const { service } = harness([rule({ allowed: false })]);

    expect(await service.decide('event.create.date', {})).toEqual({ allowed: false });
  });

  it('refuses a caller in a country the platform has not imported', async () => {
    // The market restriction stands rather than being waived by a gap in the
    // dataset.
    const { service } = harness([rule({ allowed: true, locationId: US })]);

    expect(await service.decide('event.create.date', { country: 'MT' })).toEqual({
      allowed: false,
    });
  });

  it('falls back to the country when the named city matches nothing', async () => {
    const { service } = harness([rule({ locationId: US, allowed: false })], { cities: [] });

    expect(
      await service.decide('event.create.date', { country: 'US', city: 'Atlantis' }),
    ).toMatchObject({ allowed: false, locationId: US });
  });
});

describe('GeoFeatureRuleService — the cache', () => {
  it('reads the table once and serves the rest from Redis, with a TTL', async () => {
    const { service, redis, store } = harness([rule()]);

    await service.activeRules();
    await service.activeRules();

    expect(store.calls.filter((call) => call === 'find')).toHaveLength(1);
    expect(redis.ttlOf(GEO_RULES_CACHE_KEY)).toBe(GEO_RULES_CACHE_TTL_SECONDS);
  });

  it('re-reads the table when the cache is unreachable', async () => {
    const { service, redis, store } = harness([rule()]);
    redis.failGet = true;

    await service.activeRules();
    await service.activeRules();

    expect(store.calls.filter((call) => call === 'find')).toHaveLength(2);
  });

  it('ignores an entry that no longer satisfies the schema', async () => {
    const { service, redis } = harness([rule()]);
    const warn = vi.spyOn(
      (service as unknown as { logger: { warn(message: string): void } }).logger,
      'warn',
    );

    await service.activeRules();
    redis.store.set(GEO_RULES_CACHE_KEY, { value: '[{"allowed":"maybe"}]', ttl: 60 });

    expect(await service.activeRules()).toEqual([rule()]);
    expect(warn).toHaveBeenCalled();
  });

  it('ignores an entry that is not JSON', async () => {
    const { service, redis } = harness([rule()]);
    redis.store.set(GEO_RULES_CACHE_KEY, { value: '{{{', ttl: 60 });

    expect(await service.activeRules()).toEqual([rule()]);
  });

  it('survives a Redis that cannot be written to', async () => {
    const { service, redis } = harness([rule()]);
    redis.failSet = true;

    expect(await service.activeRules()).toEqual([rule()]);
  });

  it('logs rather than throws when an invalidation cannot be delivered', async () => {
    const { service, redis } = harness([rule()]);
    redis.failDel = true;
    const error = vi.spyOn(
      (service as unknown as { logger: { error(message: string): void } }).logger,
      'error',
    );

    await expect(service.invalidate()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});

describe('GeoFeatureRuleHook', () => {
  it('registers itself for every feature key', () => {
    const registry = new GeoEligibilityRegistry();
    const { service } = harness([]);
    new GeoFeatureRuleHook(registry, service).onModuleInit();

    expect(registry.hooksGating('event.create.date')).toEqual(['geo_feature_rules']);
    expect(registry.hooksGating('menu_vision')).toEqual(['geo_feature_rules']);
  });

  it('turns a refusal into an ineligible decision naming the hook', async () => {
    const registry = new GeoEligibilityRegistry();
    const { service } = harness([rule({ locationId: US, allowed: false })]);
    new GeoFeatureRuleHook(registry, service).onModuleInit();

    expect(await registry.eligible('event.create.date', { country: 'US' })).toEqual({
      eligible: false,
      hook: 'geo_feature_rules',
    });
  });

  it('denies when the service cannot answer at all', async () => {
    // The posture that matters: the registry turns a throw into a refusal, so
    // an outage cannot serve a capability a market has switched off.
    const registry = new GeoEligibilityRegistry();
    const service = {
      async decide(): Promise<never> {
        throw new Error('the rules table is unreachable');
      },
    } as unknown as GeoFeatureRuleService;
    new GeoFeatureRuleHook(registry, service).onModuleInit();

    expect(await registry.eligible('event.create.date', { country: 'US' })).toEqual({
      eligible: false,
      hook: 'geo_feature_rules',
    });
  });
});
