/**
 * Writing a regional-availability answer (`GEO-1`).
 *
 * Split from `geo-feature-rule.test.ts` because the collaborators are
 * different: the read path is the cache and the decision, and this is the
 * repository, the transaction and the audit row. Two properties matter:
 *
 * 1. **The write is an upsert**, because `(feature_key, location_id)` has
 *    exactly one answer and an administrator flipping California from off to on
 *    is editing that answer rather than filing a second one.
 * 2. **The audit row is written inside the same transaction**, and the cache is
 *    dropped only after it commits — the rule CLAUDE.md states for every admin
 *    mutation.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { GeoFeatureRuleInput } from '@jeiger/contracts';

import { GEO_AUDIT_ACTIONS, GEO_RULES_CACHE_KEY } from '../../../src/modules/geo/geo.constants.js';
import {
  GeoFeatureRuleNotFoundError,
  GeoFeatureRuleService,
  GeoRuleLocationNotFoundError,
} from '../../../src/modules/geo/rules/geo-feature-rule.service.js';
import type { LocationStore } from '../../../src/modules/geo/locations/location.store.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import { FakeRedis } from './support/fakes.js';

const LOCATION = '88888888-8888-4888-8888-000000000001';
const RULE_ID = '88888888-8888-4888-8888-000000000003';
const ACTOR = '88888888-8888-4888-8888-0000000000aa';

const INPUT: GeoFeatureRuleInput = {
  featureKey: 'event.create.date',
  locationId: LOCATION,
  allowed: false,
  note: 'Not launched here yet.',
};

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RULE_ID,
    featureKey: 'event.create.date',
    locationId: LOCATION,
    allowed: true,
    note: null,
    updatedBy: null,
    createdAt: new Date('2026-09-08T00:00:00.000Z'),
    updatedAt: new Date('2026-09-08T00:00:00.000Z'),
    ...overrides,
  };
}

interface Harness {
  readonly service: GeoFeatureRuleService;
  readonly redis: FakeRedis;
  readonly audited: { action: string; entityId: string; before: unknown; after: unknown }[];
  /** What `repository.create()` was handed — the row before an id exists. */
  readonly created: Record<string, unknown>[];
  readonly deleted: unknown[];
  readonly findOneArgs: unknown[];
}

function harness(existing: Record<string, unknown> | null = null, locationExists = true): Harness {
  const redis = new FakeRedis();
  const audited: Harness['audited'] = [];
  const created: Record<string, unknown>[] = [];
  const deleted: unknown[] = [];
  const findOneArgs: unknown[] = [];

  const repository = {
    async find() {
      return [];
    },
    async findOne(options: unknown) {
      findOneArgs.push(options);
      return existing;
    },
    create(values: Record<string, unknown>) {
      created.push(values);
      return values;
    },
    async save(values: Record<string, unknown>) {
      return row({ ...values });
    },
    async delete(criteria: unknown) {
      deleted.push(criteria);
      return { affected: 1 };
    },
  };

  const dataSource = {
    getRepository: () => repository,
    async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
      return work({ getRepository: () => repository } as unknown as EntityManager);
    },
  } as unknown as DataSource;

  const store = {
    async findById() {
      return locationExists ? { id: LOCATION } : undefined;
    },
  } as unknown as LocationStore;

  const audit = {
    async record(entry: Harness['audited'][number]) {
      audited.push(entry);
    },
  } as unknown as AuditService;

  return {
    redis,
    audited,
    created,
    deleted,
    findOneArgs,
    service: new GeoFeatureRuleService(dataSource, redis, store, audit),
  };
}

describe('GeoFeatureRuleService.upsert', () => {
  it('refuses a rule naming a location that does not exist', async () => {
    const { service, created } = harness(null, false);

    await expect(service.upsert(INPUT, ACTOR)).rejects.toThrow(GeoRuleLocationNotFoundError);
    // Refused before the transaction opened: nothing was built, nothing saved.
    expect(created).toEqual([]);
  });

  it('creates the first answer for a pair, with no before', async () => {
    const { service, audited, created } = harness(null);

    const written = await service.upsert(INPUT, ACTOR);

    expect(written).toMatchObject({ featureKey: 'event.create.date', locationId: LOCATION });
    expect(created[0]).toEqual({
      featureKey: 'event.create.date',
      locationId: LOCATION,
      allowed: false,
      note: 'Not launched here yet.',
      updatedBy: ACTOR,
    });
    // No id in the created row: this is an insert, not an edit of an existing
    // answer.
    expect(created[0]?.id).toBeUndefined();
    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.ruleUpsert, before: null });
  });

  it('edits the existing answer rather than filing a second one', async () => {
    const { service, audited, created, findOneArgs } = harness(row({ allowed: true }));

    await service.upsert(INPUT, ACTOR);

    expect(findOneArgs[0]).toEqual({
      where: { featureKey: 'event.create.date', locationId: LOCATION },
    });
    expect(created[0]?.id).toBe(RULE_ID);
    expect(audited[0]?.before).toMatchObject({ allowed: true });
    expect(audited[0]?.after).toMatchObject({ allowed: false });
  });

  it('stores a null note when the administrator gave none', async () => {
    const { service, created } = harness(null);

    await service.upsert({ ...INPUT, note: undefined }, ACTOR);
    expect(created[0]?.note).toBeNull();
  });

  it('drops the cache after the write commits', async () => {
    const { service, redis } = harness(null);
    redis.store.set(GEO_RULES_CACHE_KEY, { value: '[]', ttl: 60 });

    await service.upsert(INPUT, ACTOR);
    expect(redis.store.has(GEO_RULES_CACHE_KEY)).toBe(false);
  });
});

describe('GeoFeatureRuleService.remove', () => {
  it('refuses an id that names nothing, and writes no audit row', async () => {
    const { service, audited } = harness(null);

    await expect(service.remove(RULE_ID, ACTOR)).rejects.toThrow(GeoFeatureRuleNotFoundError);
    expect(audited).toEqual([]);
  });

  it('deletes, audits with no after, and drops the cache', async () => {
    const { service, audited, deleted, redis } = harness(row());
    redis.store.set(GEO_RULES_CACHE_KEY, { value: '[]', ttl: 60 });

    await service.remove(RULE_ID, ACTOR);

    expect(deleted).toEqual([{ id: RULE_ID }]);
    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.ruleDelete, after: null });
    expect(redis.store.has(GEO_RULES_CACHE_KEY)).toBe(false);
  });
});

describe('GeoFeatureRuleService.list', () => {
  it('orders a key’s rows together, and narrows when asked', async () => {
    const orders: unknown[] = [];
    const repository = {
      async find(options: unknown) {
        orders.push(options);
        return [row()];
      },
    };
    const service = new GeoFeatureRuleService(
      { getRepository: () => repository } as unknown as DataSource,
      new FakeRedis(),
      {} as unknown as LocationStore,
      {} as unknown as AuditService,
    );

    await service.list();
    await service.list('event.create.date');

    expect(orders[0]).toEqual({ order: { featureKey: 'ASC', createdAt: 'ASC' } });
    expect(orders[1]).toEqual({
      where: { featureKey: 'event.create.date' },
      order: { featureKey: 'ASC', createdAt: 'ASC' },
    });
  });
});
