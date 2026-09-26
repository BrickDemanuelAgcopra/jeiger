/**
 * The two producers P89 adds (`ANA-1`).
 *
 * - **Ingestion**: every event in a batch is recorded with the entity type its
 *   event implies, the edge's country (never the client's), the platform
 *   header, the server's time — and nobody's account. The controller hands the
 *   contracts' `.strict()` schema a plain object, so a DTO's own `undefined`
 *   fields (P88a) do not turn a valid batch into a 400.
 * - **Active accounts**: one `PFADD` per account per day per pod, the day's key
 *   set to expire on its first member, a failure that forgets the account so
 *   the next request retries, and WAU/MAU as unions of seven and thirty days.
 *   `JwtAuthGuard` counts an authenticated request unless an administrator is
 *   impersonating.
 */

import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { JwtAuthGuard } from '../../../src/common/guards/jwt-auth.guard.js';
import {
  ActiveUsersService,
  activeKeyOf,
} from '../../../src/modules/analytics/active-users.service.js';
import { AnalyticsIngestController } from '../../../src/modules/analytics/analytics.controller.js';
import type { AnalyticsEventsService } from '../../../src/modules/analytics/analytics-events.service.js';
import { AnalyticsIngestService } from '../../../src/modules/analytics/ingest/analytics-ingest.service.js';
import type { IdentityService } from '../../../src/modules/identity/identity.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const PRODUCT = '00000000-0000-4000-8000-0000000000d1';
const NOW = new Date('2026-09-23T10:15:00.000Z');

function ingest() {
  const record = vi.fn(async (_event: unknown) => undefined);
  const service = new AnalyticsIngestService({ record } as unknown as AnalyticsEventsService);
  return { record, service };
}

describe('AnalyticsIngestService', () => {
  it('records each event with its implied entity, the edge country and the server time', async () => {
    const { record, service } = ingest();
    const answer = await service.ingest(
      {
        events: [
          { type: 'business.call_click', entityId: BIZ, source: 'map' },
          { type: 'product.view', entityId: PRODUCT },
        ],
      },
      { country: 'GB', platform: 'ios' },
      NOW,
    );
    expect(answer).toEqual({ accepted: 2 });
    expect(record.mock.calls.map(([event]) => event)).toEqual([
      {
        type: 'business.call_click',
        entityType: 'business',
        entityId: BIZ,
        region: 'GB',
        properties: { source: 'map', platform: 'ios' },
        at: NOW,
      },
      {
        type: 'product.view',
        entityType: 'product',
        entityId: PRODUCT,
        region: 'GB',
        properties: { platform: 'ios' },
        at: NOW,
      },
    ]);
  });

  it('drops a country that is not an alpha-2 code rather than storing it', async () => {
    const { record, service } = ingest();
    await service.ingest(
      { events: [{ type: 'business.page_view', entityId: BIZ }] },
      { country: 'not-a-country', platform: undefined },
      NOW,
    );
    expect(record.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ region: null, properties: {} }),
    );
  });
});

describe('AnalyticsIngestController', () => {
  it('parses a DTO whose optional fields arrived as own undefined properties', async () => {
    const ingestService = { ingest: vi.fn(async () => ({ accepted: 1 })) };
    const controller = new AnalyticsIngestController(
      ingestService as unknown as AnalyticsIngestService,
    );
    // What class-transformer produces for an event with no `source`.
    const body = {
      events: [{ type: 'business.page_view' as const, entityId: BIZ, source: undefined }],
    };
    await controller.events(
      { geo: { country: 'DE' }, headers: { 'x-jeiger-platform': 'web' } },
      body,
    );
    expect(ingestService.ingest).toHaveBeenCalledWith(
      { events: [{ type: 'business.page_view', entityId: BIZ }] },
      { country: 'DE', platform: 'web' },
    );
  });
});

class FakeHll {
  readonly sets = new Map<string, Set<string>>();
  readonly expiries = new Map<string, number>();
  readonly calls: string[] = [];
  failing = false;

  async pfadd(key: string, ...members: string[]): Promise<number> {
    this.calls.push(`pfadd ${key}`);
    if (this.failing) throw new Error('redis down');
    const set = this.sets.get(key) ?? new Set();
    const before = set.size;
    for (const member of members) set.add(member);
    this.sets.set(key, set);
    return set.size > before ? 1 : 0;
  }

  async pfcount(...keys: string[]): Promise<number> {
    const union = new Set<string>();
    for (const key of keys) for (const member of this.sets.get(key) ?? []) union.add(member);
    return union.size;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.expiries.set(key, seconds);
    return 1;
  }
}

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setImmediate(resolve));
};

describe('ActiveUsersService', () => {
  it('adds an account once per day per pod and sets the day’s expiry', async () => {
    const redis = new FakeHll();
    const service = new ActiveUsersService(redis);
    service.touch('ada', NOW);
    service.touch('ada', NOW);
    service.touch('bo', NOW);
    await settle();
    expect(redis.calls).toEqual([
      `pfadd ${activeKeyOf('2026-09-23')}`,
      `pfadd ${activeKeyOf('2026-09-23')}`,
    ]);
    expect(redis.expiries.get(activeKeyOf('2026-09-23'))).toBe(32 * 86_400);

    service.touch('ada', new Date('2026-09-24T00:01:00.000Z'));
    await settle();
    expect(redis.sets.get(activeKeyOf('2026-09-24'))).toEqual(new Set(['ada']));
  });

  it('never throws, and retries an account whose add failed', async () => {
    const redis = new FakeHll();
    redis.failing = true;
    const service = new ActiveUsersService(redis);
    expect(() => service.touch('ada', NOW)).not.toThrow();
    await settle();
    redis.failing = false;
    service.touch('ada', NOW);
    await settle();
    expect(redis.sets.get(activeKeyOf('2026-09-23'))).toEqual(new Set(['ada']));
  });

  it('counts a week and a month as the union of their days', async () => {
    const redis = new FakeHll();
    await redis.pfadd(activeKeyOf('2026-09-23'), 'ada');
    await redis.pfadd(activeKeyOf('2026-09-20'), 'ada', 'bo');
    await redis.pfadd(activeKeyOf('2026-09-01'), 'cy');
    await redis.pfadd(activeKeyOf('2026-08-01'), 'dee');
    const counts = await new ActiveUsersService(redis).countsFor('2026-09-23');
    expect(counts).toEqual({ dau: 1, wau: 2, mau: 3 });
  });

  it('counts a window as the union of its days, and refuses one older than the keys are kept (TASK-092h)', async () => {
    const redis = new FakeHll();
    await redis.pfadd(activeKeyOf('2026-09-01'), 'ada', 'bo');
    await redis.pfadd(activeKeyOf('2026-09-10'), 'ada', 'cy');
    await redis.pfadd(activeKeyOf('2026-09-11'), 'dee');
    const service = new ActiveUsersService(redis);

    expect(await service.accountsBetween('2026-09-01', '2026-09-10', '2026-09-23')).toBe(3);
    expect(await service.accountsBetween('2026-09-01', '2026-09-11', '2026-09-23')).toBe(4);
    // 2026-08-23 is 31 days before the 23rd: its key may already be gone.
    expect(await service.accountsBetween('2026-08-23', '2026-09-10', '2026-09-23')).toBeNull();
    expect(await service.accountsBetween('2026-08-24', '2026-09-10', '2026-09-23')).toBe(3);
    // A window into the future, or backwards, counts nothing it could vouch for.
    expect(await service.accountsBetween('2026-09-20', '2026-09-24', '2026-09-23')).toBeNull();
    expect(await service.accountsBetween('2026-09-10', '2026-09-01', '2026-09-23')).toBeNull();
  });
});

const principal = (impersonatedBy: string | null): Principal =>
  ({ id: 'ada', impersonatedBy }) as unknown as Principal;

describe('JwtAuthGuard counting active accounts', () => {
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer t' } }) }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
  const reflector = { getAllAndOverride: () => false } as unknown as Reflector;

  it('counts the account an ordinary session belongs to', async () => {
    const touch = vi.fn();
    const identity = { authenticate: async () => principal(null) } as unknown as IdentityService;
    await new JwtAuthGuard(reflector, identity, {
      touch,
    } as unknown as ActiveUsersService).canActivate(context);
    expect(touch).toHaveBeenCalledWith('ada');
  });

  it('does not count an administrator acting as the account', async () => {
    const touch = vi.fn();
    const identity = {
      authenticate: async () => principal('admin-1'),
    } as unknown as IdentityService;
    await new JwtAuthGuard(reflector, identity, {
      touch,
    } as unknown as ActiveUsersService).canActivate(context);
    expect(touch).not.toHaveBeenCalled();
  });

  it('still authenticates in a process without the counter', async () => {
    const identity = { authenticate: async () => principal(null) } as unknown as IdentityService;
    await expect(new JwtAuthGuard(reflector, identity).canActivate(context)).resolves.toBe(true);
  });
});
