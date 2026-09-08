/**
 * The eligibility rules engine's storage layer and its `can()` hook (`AUTH-7`).
 *
 * The *semantics* — deny wins, an unanswerable deny still denies, an allow rule
 * turns its keys into an allow-list — are asserted in `@jeiger/contracts`'s own
 * suite, because they are a pure function over rows. What is worth asserting
 * here is what surrounds them: that the whole table is one cached entry, that a
 * write invalidates it, that a corrupt entry is refused rather than half-read,
 * and that the hook claims every feature key so a rule written at noon applies
 * at noon.
 */

import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import {
  ELIGIBILITY_AUDIT_ACTIONS,
  ELIGIBILITY_CACHE_KEY,
  ELIGIBILITY_CACHE_TTL_SECONDS,
  EligibilityRuleNotFoundError,
  EligibilityService,
} from '../../../src/modules/config/eligibility/eligibility.service.js';
import { EligibilityHook } from '../../../src/modules/config/eligibility/eligibility.hook.js';
import { GeoEligibilityRegistry } from '../../../src/modules/entitlement/geo/geo-eligibility.registry.js';
import { FakeKeyValue } from './rbac/support/fakes.js';

const RULE_ID = '11111111-1111-4111-8111-111111111111';

function ruleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RULE_ID,
    featureKeys: ['event.create.date'],
    countries: ['DE'],
    minAgeYears: null,
    maxAgeYears: null,
    effect: 'deny',
    enabled: true,
    note: 'court order 2026/17',
    updatedBy: null,
    createdAt: new Date('2026-09-07T00:00:00.000Z'),
    updatedAt: new Date('2026-09-07T00:00:00.000Z'),
    ...overrides,
  };
}

function build(rows: Record<string, unknown>[] = []) {
  const cache = new FakeKeyValue();
  const stored = [...rows];
  let findCalls = 0;

  const repository = {
    find: vi.fn(async (options?: { where?: { enabled?: boolean } }) => {
      findCalls += 1;
      return options?.where?.enabled === true ? stored.filter((row) => row.enabled) : [...stored];
    }),
  };

  const audits: { action: string; inTransaction: boolean }[] = [];
  const audit = {
    record: vi.fn(async (record: { action: string }, manager?: EntityManager) => {
      audits.push({ action: record.action, inTransaction: manager !== undefined });
    }),
  } as unknown as AuditService;

  const manager = {
    create: (_entity: unknown, row: Record<string, unknown>) => ({ id: 'new-rule', ...row }),
    save: vi.fn(async (_entity: unknown, row: Record<string, unknown>) => {
      const saved = { ...ruleRow(), ...row };
      stored.push(saved);
      return saved;
    }),
    findOne: vi.fn(
      async (_entity: unknown, options: { where: { id: string } }) =>
        stored.find((row) => row.id === options.where.id) ?? null,
    ),
    delete: vi.fn(async (_entity: unknown, where: { id: string }) => {
      const index = stored.findIndex((row) => row.id === where.id);
      if (index >= 0) stored.splice(index, 1);
      return { affected: 1 };
    }),
  } as unknown as EntityManager;

  const dataSource = {
    transaction: vi.fn(async (runner: (manager: EntityManager) => Promise<unknown>) =>
      runner(manager),
    ),
  };

  const service = new EligibilityService(repository as never, dataSource as never, cache, audit);

  return { service, cache, audits, stored, repository, findCalls: () => findCalls };
}

describe('the rule cache', () => {
  it('reads the whole table once and answers from the cache after that', async () => {
    // Every evaluation needs every rule — a rule names its own capabilities —
    // so a query per feature key would be a query per gated action.
    const { service, cache, repository } = build([ruleRow()]);

    await service.decide('event.create.date', { country: 'DE' });
    await service.decide('rps.challenge', { country: 'DE' });

    expect(repository.find).toHaveBeenCalledTimes(1);
    expect(cache.store.has(ELIGIBILITY_CACHE_KEY)).toBe(true);
  });

  it('caches an empty table too', async () => {
    const { service, cache, repository } = build([]);

    expect((await service.decide('event.create.date', {})).eligible).toBe(true);
    expect((await service.decide('event.create.date', {})).eligible).toBe(true);
    expect(repository.find).toHaveBeenCalledTimes(1);
    expect(cache.store.get(ELIGIBILITY_CACHE_KEY)).toBe('[]');
  });

  it('treats an unreadable entry as a miss and re-reads the table', async () => {
    // Validated rather than cast: a rule set half-decoded is a restriction half
    // applied, which is the failure this file exists to prevent.
    const { service, cache, repository } = build([ruleRow()]);
    cache.store.set(ELIGIBILITY_CACHE_KEY, '[{"id":"not-a-rule"}]');

    expect((await service.decide('event.create.date', { country: 'DE' })).eligible).toBe(false);
    expect(repository.find).toHaveBeenCalledTimes(1);
  });

  it('falls back to the table when the cache cannot be read', async () => {
    const { service, cache } = build([ruleRow()]);
    cache.failing = true;

    expect((await service.decide('event.create.date', { country: 'DE' })).eligible).toBe(false);
  });

  it('expires an entry within a minute', () => {
    expect(ELIGIBILITY_CACHE_TTL_SECONDS).toBe(60);
  });
});

describe('writes', () => {
  it('creates a rule, audits it in the same transaction, and drops the cache', async () => {
    const { service, cache, audits } = build([]);
    await service.decide('event.create.date', {});
    expect(cache.store.has(ELIGIBILITY_CACHE_KEY)).toBe(true);

    await service.create(
      {
        featureKeys: ['rps.challenge'],
        countries: ['de'],
        effect: 'deny',
        enabled: true,
      },
      'admin-1',
    );

    expect(audits).toEqual([{ action: ELIGIBILITY_AUDIT_ACTIONS.create, inTransaction: true }]);
    expect(cache.store.has(ELIGIBILITY_CACHE_KEY)).toBe(false);
  });

  it('upper-cases the countries it stores', async () => {
    // The engine compares against an upper-cased context, so a lower-case row
    // would be a rule that silently never matches.
    const { service, stored } = build([]);
    await service.create(
      { featureKeys: ['rps.challenge'], countries: ['de', 'fr'], effect: 'deny', enabled: true },
      null,
    );
    expect(stored.at(-1)?.countries).toEqual(['DE', 'FR']);
  });

  it('records the before and after of an update', async () => {
    const { service, audits } = build([ruleRow()]);
    await service.update(
      RULE_ID,
      { featureKeys: ['event.create.date'], countries: [], effect: 'deny', enabled: false },
      'admin-1',
    );
    expect(audits).toEqual([{ action: ELIGIBILITY_AUDIT_ACTIONS.update, inTransaction: true }]);
  });

  it('refuses to update or delete a rule that does not exist', async () => {
    const { service } = build([]);
    await expect(
      service.update(
        RULE_ID,
        { featureKeys: ['event.create.date'], countries: [], effect: 'deny', enabled: true },
        null,
      ),
    ).rejects.toBeInstanceOf(EligibilityRuleNotFoundError);
    await expect(service.remove(RULE_ID, null)).rejects.toBeInstanceOf(
      EligibilityRuleNotFoundError,
    );
  });

  it('audits a delete with the rule it removed', async () => {
    const { service, audits, stored } = build([ruleRow()]);
    await service.remove(RULE_ID, 'admin-1');

    expect(stored).toHaveLength(0);
    expect(audits).toEqual([{ action: ELIGIBILITY_AUDIT_ACTIONS.delete, inTransaction: true }]);
  });
});

describe('list', () => {
  it('returns disabled rules too, so an operator can see what is switched off', async () => {
    const { service } = build([ruleRow({ enabled: false })]);
    expect(await service.list()).toHaveLength(1);
  });
});

describe('EligibilityHook', () => {
  it('registers itself as claiming every feature key', () => {
    // A rules engine whose rows name their own capabilities cannot enumerate
    // them at boot; enumerating would mean a rule written at noon did not apply
    // until the next deploy.
    const registry = new GeoEligibilityRegistry();
    const { service } = build([]);
    const hook = new EligibilityHook(registry, service);

    hook.onModuleInit();
    // Two unrelated capabilities, neither of which the hook could have listed:
    // its gates are `eligibility_rules.feature_keys`, which change without a
    // deploy.
    expect(registry.hooksGating('event.create.date')).toEqual(['eligibility_rules']);
    expect(registry.hooksGating('gift.send')).toEqual(['eligibility_rules']);
    expect(registry.hooksGating('menu_vision')).toEqual(['eligibility_rules']);
  });

  it('answers the registry with the engine’s decision', async () => {
    const registry = new GeoEligibilityRegistry();
    const { service } = build([ruleRow()]);
    new EligibilityHook(registry, service).onModuleInit();

    expect((await registry.eligible('event.create.date', { country: 'DE' })).eligible).toBe(false);
    expect((await registry.eligible('event.create.date', { country: 'US' })).eligible).toBe(true);
  });

  it('denies when the table cannot be read at all', async () => {
    // The service throws rather than answering eligible, and the registry turns
    // a throw into a denial — so an outage cannot serve a capability a
    // regulator says must not be reachable.
    const registry = new GeoEligibilityRegistry();
    const { service, repository } = build([]);
    repository.find.mockRejectedValueOnce(new Error('the database is on fire'));
    new EligibilityHook(registry, service).onModuleInit();

    expect((await registry.eligible('event.create.date', { country: 'DE' })).eligible).toBe(false);
  });

  it('passes the country and the age through and nothing else', async () => {
    const registry = new GeoEligibilityRegistry();
    const { service } = build([]);
    const decide = vi.spyOn(service, 'decide');
    new EligibilityHook(registry, service).onModuleInit();

    await registry.eligible('event.create.date', {
      userId: 'u1',
      country: 'DE',
      city: 'Berlin',
      ageYears: 30,
    });

    expect(decide).toHaveBeenCalledWith('event.create.date', { country: 'DE', ageYears: 30 });
  });
});
