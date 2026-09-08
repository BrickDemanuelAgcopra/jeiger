/**
 * Per-category feature eligibility as `can()` sees it — **the P16 acceptance
 * criterion "eligibility hook test"** (`TAX-4`, PDD §6 step 3).
 *
 * The *semantics* — most specific category wins, an `enabled` rule turns a key
 * into an allow-list, a caller with no category is refused — are a pure
 * function and are tested in `packages/contracts/test/taxonomy.test.ts`. What
 * is tested here is everything around it, and four things matter:
 *
 * 1. **The fast path costs no query.** On a fresh installation the table is
 *    empty, so paying a recursive `categories` walk per gated action would be a
 *    query per `@Requires()` for nothing.
 * 2. **Any one qualifying category is enough.** A business filed under
 *    *Restaurants* and *Bars* takes reservations if either does.
 * 3. **An unreadable table denies.** The service throws and
 *    `ModeEligibilityRegistry` turns a throw into a refusal, so a database
 *    outage cannot serve a capability a category is not eligible for.
 * 4. **The hook claims five keys and no more**, so every other capability
 *    short-circuits in the registry without a call.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import type { CategoryFeatureEligibility } from '@jeiger/contracts';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import { ModeEligibilityRegistry } from '../../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import type { CategoryStore } from '../../../src/modules/taxonomy/categories/category.store.js';
import { CategoryEligibilityHook } from '../../../src/modules/taxonomy/eligibility/category-eligibility.hook.js';
import { CategoryEligibilityService } from '../../../src/modules/taxonomy/eligibility/category-eligibility.service.js';
import {
  CATEGORY_ELIGIBILITY_CACHE_KEY,
  CATEGORY_ELIGIBILITY_CACHE_TTL_SECONDS,
} from '../../../src/modules/taxonomy/taxonomy.constants.js';
import type { TaxonomyEvents } from '../../../src/modules/taxonomy/taxonomy.events.js';
import { FakeRedis, RecordingAudit, RecordingTaxonomyEvents } from './support/fakes.js';

const FOOD = 'aaaaaaaa-0000-4000-8000-000000000001';
const RESTAURANTS = 'aaaaaaaa-0000-4000-8000-000000000002';
const BAKERIES = 'aaaaaaaa-0000-4000-8000-000000000003';
const RETAIL = 'aaaaaaaa-0000-4000-8000-000000000004';

/** Broadest first, as the store's `ancestors` returns and the engine expects. */
const TREE: Record<string, string[]> = {
  [FOOD]: [FOOD],
  [RESTAURANTS]: [FOOD, RESTAURANTS],
  [BAKERIES]: [FOOD, BAKERIES],
  [RETAIL]: [RETAIL],
};

function rule(overrides: Partial<CategoryFeatureEligibility> = {}): CategoryFeatureEligibility {
  return {
    id: 'bbbbbbbb-0000-4000-8000-000000000001',
    categoryId: FOOD,
    featureKey: 'reservations',
    enabled: false,
    note: null,
    updatedBy: null,
    updatedAt: '2026-09-08T00:00:00.000Z',
    ...overrides,
  };
}

interface Harness {
  readonly service: CategoryEligibilityService;
  readonly redis: FakeRedis;
  readonly calls: string[];
}

/**
 * A service whose only real collaborators are the cache and the store.
 *
 * The repository is stubbed through `DataSource.getRepository` so `find()`
 * answers from an array: what is under test is the cache, the fan-out over
 * categories and the posture, not TypeORM.
 */
function harness(
  rows: CategoryFeatureEligibility[],
  options: { failFind?: boolean } = {},
): Harness {
  const redis = new FakeRedis();
  const calls: string[] = [];

  const dataSource = {
    getRepository: () => ({
      async find() {
        calls.push('find');
        if (options.failFind === true) throw new Error('the database is unreachable');
        return rows.map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) }));
      },
    }),
  } as unknown as DataSource;

  const store = {
    async ancestors(id: string) {
      calls.push(`ancestors:${id}`);
      return (TREE[id] ?? []).map((node) => ({
        id: node,
        kind: 'business' as const,
        name: node,
        slug: node,
      }));
    },
    async findById() {
      return undefined;
    },
  } as unknown as CategoryStore;

  const service = new CategoryEligibilityService(
    dataSource,
    redis,
    store,
    new RecordingAudit() as unknown as AuditService,
    new RecordingTaxonomyEvents() as unknown as TaxonomyEvents,
  );

  return { service, redis, calls };
}

describe('the empty table', () => {
  it('is eligible for every key and never looks at a category', async () => {
    // Property 1. The migration that created the table changed nothing.
    const { service, calls } = harness([]);

    await expect(service.decide('reservations', [RESTAURANTS])).resolves.toEqual({
      eligible: true,
    });
    expect(calls.filter((call) => call.startsWith('ancestors'))).toEqual([]);
  });

  it('is eligible for a key no rule names, even when other keys have rules', async () => {
    const { service, calls } = harness([rule({ featureKey: 'raq', enabled: true })]);

    await expect(service.decide('reservations', [RETAIL])).resolves.toEqual({ eligible: true });
    expect(calls.filter((call) => call.startsWith('ancestors'))).toEqual([]);
  });
});

describe('a key with rules', () => {
  it('lets the most specific category on the path win', async () => {
    const { service } = harness([
      rule({ id: 'r1', categoryId: FOOD, enabled: false }),
      rule({ id: 'r2', categoryId: RESTAURANTS, enabled: true }),
    ]);

    // "Not for food businesses except restaurants", off two rows.
    await expect(service.decide('reservations', [RESTAURANTS])).resolves.toMatchObject({
      eligible: true,
      categoryId: RESTAURANTS,
    });
    await expect(service.decide('reservations', [BAKERIES])).resolves.toMatchObject({
      eligible: false,
      categoryId: FOOD,
    });
  });

  it('is eligible when any one of the caller’s categories qualifies', async () => {
    // Property 2, and the reading PDD §6 step 5 already takes for permissions.
    const { service } = harness([rule({ id: 'r1', categoryId: RESTAURANTS, enabled: true })]);

    await expect(service.decide('reservations', [RETAIL, RESTAURANTS])).resolves.toMatchObject({
      eligible: true,
    });
  });

  it('stops at the first eligible category rather than walking them all', async () => {
    const { service, calls } = harness([
      rule({ id: 'r1', categoryId: RESTAURANTS, enabled: true }),
    ]);

    await service.decide('reservations', [RESTAURANTS, RETAIL, BAKERIES]);
    expect(calls.filter((call) => call.startsWith('ancestors'))).toEqual([
      `ancestors:${RESTAURANTS}`,
    ]);
  });

  it('refuses a caller whose category the request could not establish', async () => {
    // The refusal that matters: a request with no category is precisely the one
    // a capability restriction exists to stop.
    const { service } = harness([rule({ id: 'r1', categoryId: RESTAURANTS, enabled: true })]);

    await expect(service.decide('reservations', [])).resolves.toEqual({ eligible: false });
  });

  it('refuses a caller with no category even when every rule is an exclusion', async () => {
    const { service } = harness([rule({ id: 'r1', categoryId: RETAIL, enabled: false })]);

    await expect(service.decide('reservations', [])).resolves.toEqual({ eligible: false });
    // …while a category outside every exclusion is still eligible.
    await expect(service.decide('reservations', [RESTAURANTS])).resolves.toEqual({
      eligible: true,
    });
  });
});

describe('the cache', () => {
  it('reads the table once and answers from Redis afterwards', async () => {
    const { service, redis, calls } = harness([rule()]);

    await service.decide('reservations', [RETAIL]);
    await service.decide('reservations', [RETAIL]);

    expect(calls.filter((call) => call === 'find')).toHaveLength(1);
    expect(redis.ttlOf(CATEGORY_ELIGIBILITY_CACHE_KEY)).toBe(
      CATEGORY_ELIGIBILITY_CACHE_TTL_SECONDS,
    );
  });

  it('ignores an entry that no longer satisfies the schema', async () => {
    // A cache is a boundary (CLAUDE.md): a rule set half-decoded is a
    // restriction half-applied.
    const { service, redis, calls } = harness([rule()]);
    await redis.set(CATEGORY_ELIGIBILITY_CACHE_KEY, '[{"nope":true}]', 'EX', 60);

    await service.decide('reservations', [RETAIL]);
    expect(calls).toContain('find');
  });

  it('falls back to the table when Redis cannot be read, and still answers', async () => {
    const { service, redis } = harness([rule({ enabled: true, categoryId: RESTAURANTS })]);
    redis.failGet = true;

    await expect(service.decide('reservations', [RESTAURANTS])).resolves.toMatchObject({
      eligible: true,
    });
  });

  it('survives a Redis that cannot be invalidated', async () => {
    const { service, redis } = harness([]);
    redis.failDel = true;

    await expect(service.invalidate()).resolves.toBeUndefined();
  });
});

describe('the hook', () => {
  it('claims exactly the five capabilities TAX-4 names', async () => {
    // Property 4. A narrow `gates` list is what lets every other key
    // short-circuit in the registry without a call.
    const { service } = harness([]);
    const registry = new ModeEligibilityRegistry();
    const hook = new CategoryEligibilityHook(registry, service);
    hook.onModuleInit();

    expect([...hook.gates]).toEqual([
      'raq',
      'reservations',
      'portfolio',
      'receptionist',
      'venue.book',
    ]);
    expect(registry.modesGating('reservations')).toEqual(['category']);
    expect(registry.modesGating('dating.superswipe')).toEqual([]);
  });

  it('answers per key, because a rule is written per capability', async () => {
    const { service } = harness([
      rule({ id: 'r1', featureKey: 'reservations', categoryId: RESTAURANTS, enabled: true }),
      rule({ id: 'r2', featureKey: 'raq', categoryId: RETAIL, enabled: true }),
    ]);
    const registry = new ModeEligibilityRegistry();
    new CategoryEligibilityHook(registry, service).onModuleInit();

    await expect(
      registry.eligible('reservations', { categoryIds: [RESTAURANTS] }),
    ).resolves.toEqual({ eligible: true });
    await expect(registry.eligible('raq', { categoryIds: [RESTAURANTS] })).resolves.toEqual({
      eligible: false,
      mode: 'category',
    });
  });

  it('refuses when the table cannot be read', async () => {
    // Property 3. The service throws; the registry turns that into a denial,
    // which is the direction an outage has to lean for a capability gate.
    const { service } = harness([rule({ enabled: true, categoryId: RESTAURANTS })], {
      failFind: true,
    });
    const registry = new ModeEligibilityRegistry();
    new CategoryEligibilityHook(registry, service).onModuleInit();

    await expect(
      registry.eligible('reservations', { categoryIds: [RESTAURANTS] }),
    ).resolves.toEqual({ eligible: false, mode: 'category' });
  });

  it('leaves an unclaimed key alone even when the table is unreadable', async () => {
    const { service } = harness([], { failFind: true });
    const registry = new ModeEligibilityRegistry();
    new CategoryEligibilityHook(registry, service).onModuleInit();

    await expect(registry.eligible('dating.superswipe', {})).resolves.toEqual({ eligible: true });
  });
});
