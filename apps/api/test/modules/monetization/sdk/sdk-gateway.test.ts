/* oxlint-disable no-await-in-loop -- each case is resolved alone, in order, so its refusal is its own. */
/**
 * The engines' front door (TASK-107c · ADR-172 §6): the order the caller is
 * held to, an API key refused before any lookup, the licensee's cached
 * standing, the limiter failing closed, the meter never failing a call, and the
 * interceptor counting only what was served.
 */

import { randomBytes } from 'node:crypto';

import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { hashBearerToken } from '../../../../src/common/bearer-token.js';
import type { FlagsService } from '../../../../src/modules/flags/flags.service.js';
import type {
  SdkLicensee,
  SdkLicenseesPort,
} from '../../../../src/modules/monetization/affiliates/sdk-licensees.port.js';
import { SdkCallerResolver } from '../../../../src/modules/monetization/sdk/gateway/sdk-caller.resolver.js';
import {
  SdkKeyGuard,
  SdkMeterInterceptor,
} from '../../../../src/modules/monetization/sdk/gateway/sdk-key.guard.js';
import { SdkMeterService } from '../../../../src/modules/monetization/sdk/gateway/sdk-meter.service.js';
import { SdkRateLimiterService } from '../../../../src/modules/monetization/sdk/gateway/sdk-rate-limiter.service.js';
import { sdkRedisKeys } from '../../../../src/modules/monetization/sdk/sdk.constants.js';
import type { SdkStore } from '../../../../src/modules/monetization/sdk/sdk.store.js';
import {
  SdkGatewayError,
  type SdkCaller,
  type SdkKeyRow,
  type SdkLicenceRow,
  type SdkUsageDailyRow,
} from '../../../../src/modules/monetization/sdk/sdk.types.js';
import { FakeRedis } from '../public-api/support/public-api-fakes.js';

const NOW = new Date('2026-10-08T12:00:00Z');
const SECRET = `jsk_${randomBytes(32).toString('base64url')}`;
const PARTNER = '0d0d0d0d-0000-4000-8000-000000000001';

function licenceRow(overrides: Partial<SdkLicenceRow> = {}): SdkLicenceRow {
  return {
    id: '0c0c0c0c-0000-4000-8000-000000000001',
    partnerId: PARTNER,
    name: 'Arcade',
    engines: ['rps', 'reviews'],
    rateLimitPerMinute: 5,
    startsOn: '2026-10-01',
    endsOn: null,
    state: 'active',
    stateReason: null,
    billingStatus: 'current',
    payerUserId: null,
    activatedAt: NOW,
    endedAt: null,
    createdBy: null,
    updatedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function keyRow(overrides: Partial<SdkKeyRow> = {}): SdkKeyRow {
  return {
    id: '0b0b0b0b-0000-4000-8000-000000000001',
    licenceId: licenceRow().id,
    name: 'server',
    prefix: SECRET.slice(0, 12),
    allowedCidrs: [],
    status: 'active',
    lastUsedAt: null,
    createdBy: null,
    revokedBy: null,
    createdAt: NOW,
    revokedAt: null,
    ...overrides,
  };
}

const ACTIVE_PARTNER: SdkLicensee = {
  partnerId: PARTNER,
  kind: 'integration',
  state: 'active',
  name: 'Arcade Co',
  businessId: '0a0a0a0a-0000-4000-8000-000000000001',
};

function harness(
  options: {
    caller?: SdkCaller | null;
    partner?: SdkLicensee | null;
    flag?: boolean;
  } = {},
) {
  const lookups: string[] = [];
  const touches: string[] = [];
  const store = {
    async callerByHash(hash: string) {
      lookups.push(hash);
      return options.caller === undefined
        ? { key: keyRow(), licence: licenceRow() }
        : options.caller;
    },
    async touchKey(id: string) {
      touches.push(id);
    },
  } as unknown as SdkStore;
  const partnerReads: string[] = [];
  const licensees: SdkLicenseesPort = {
    async partner(id) {
      partnerReads.push(id);
      return options.partner === undefined ? ACTIVE_PARTNER : options.partner;
    },
    async partnerOfBusiness() {
      return null;
    },
  };
  const flags = { isOn: vi.fn(async () => options.flag ?? true) } as unknown as FlagsService;
  const redis = new FakeRedis();
  const resolver = new SdkCallerResolver(store, flags, redis, licensees);
  return { resolver, lookups, touches, partnerReads, redis };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SdkGatewayError) return error.reason;
    throw error;
  }
  return 'served';
}

describe('SdkCallerResolver', () => {
  it('serves a live key of a licence in force, for a licensed engine, and touches it', async () => {
    const { resolver, lookups, touches } = harness();
    const caller = await resolver.resolve(SECRET, '203.0.113.9', 'rps', NOW);
    expect(caller.licence.id).toBe(licenceRow().id);
    expect(lookups).toEqual([hashBearerToken(SECRET)]);
    expect(touches).toEqual([keyRow().id]);
  });

  it('asks the switch first, before any lookup', async () => {
    const { resolver, lookups } = harness({ flag: false });
    expect(await refusal(resolver.resolve(SECRET, undefined, 'rps', NOW))).toBe('switched_off');
    expect(lookups).toEqual([]);
  });

  it('refuses a public API key, a malformed one and none without looking anything up', async () => {
    const { resolver, lookups } = harness();
    for (const credential of [
      `jk_${randomBytes(32).toString('base64url')}`,
      'jsk_short',
      undefined,
    ]) {
      expect(await refusal(resolver.resolve(credential, undefined, 'rps', NOW))).toBe(
        'invalid_credential',
      );
    }
    expect(lookups).toEqual([]);
  });

  it('refuses an unknown or revoked key', async () => {
    expect(
      await refusal(harness({ caller: null }).resolver.resolve(SECRET, undefined, 'rps', NOW)),
    ).toBe('invalid_credential');
    const revoked = { key: keyRow({ status: 'revoked', revokedAt: NOW }), licence: licenceRow() };
    expect(
      await refusal(harness({ caller: revoked }).resolver.resolve(SECRET, undefined, 'rps', NOW)),
    ).toBe('invalid_credential');
  });

  it('holds the caller to the licence, the licensee, the engine and the address, in that order', async () => {
    const cases: [
      Partial<SdkLicenceRow>,
      SdkLicensee | null,
      Partial<SdkKeyRow>,
      string,
      string,
    ][] = [
      [{ state: 'suspended', stateReason: 'x' }, null, {}, 'matching', 'licence_not_in_force'],
      [{ startsOn: '2026-10-09' }, null, {}, 'rps', 'licence_not_in_force'],
      [{ endsOn: '2026-10-07' }, null, {}, 'rps', 'licence_not_in_force'],
      [{}, { ...ACTIVE_PARTNER, state: 'suspended' }, {}, 'matching', 'licensee_not_active'],
      [{}, { ...ACTIVE_PARTNER, kind: 'affiliate' }, {}, 'rps', 'licensee_not_active'],
      [{}, null, {}, 'rps', 'licensee_not_active'],
      [{}, ACTIVE_PARTNER, { allowedCidrs: ['10.0.0.0/8'] }, 'matching', 'engine_not_licensed'],
      [{}, ACTIVE_PARTNER, { allowedCidrs: ['10.0.0.0/8'] }, 'rps', 'address_not_allowed'],
    ];
    for (const [licence, partner, key, engine, expected] of cases) {
      const { resolver } = harness({
        caller: { key: keyRow(key), licence: licenceRow(licence) },
        partner,
      });
      expect(
        await refusal(resolver.resolve(SECRET, '203.0.113.9', engine as 'rps', NOW)),
        expected,
      ).toBe(expected);
    }
  });

  it('serves the last day of the term and the first', async () => {
    for (const licence of [{ endsOn: '2026-10-08' }, { startsOn: '2026-10-08' }]) {
      const { resolver } = harness({ caller: { key: keyRow(), licence: licenceRow(licence) } });
      expect(await refusal(resolver.resolve(SECRET, undefined, 'rps', NOW))).toBe('served');
    }
  });

  it('caches the licensee’s standing for a minute, both ways, and asks the registry when Redis fails', async () => {
    const active = harness();
    await active.resolver.resolve(SECRET, undefined, 'rps', NOW);
    await active.resolver.resolve(SECRET, undefined, 'rps', NOW);
    expect(active.partnerReads).toHaveLength(1);
    expect(active.redis.strings.get(sdkRedisKeys.licensee(PARTNER))).toBe('active');
    expect(active.redis.ttls.get(sdkRedisKeys.licensee(PARTNER))).toBe(60);

    const suspended = harness({ partner: { ...ACTIVE_PARTNER, state: 'suspended' } });
    await refusal(suspended.resolver.resolve(SECRET, undefined, 'rps', NOW));
    await refusal(suspended.resolver.resolve(SECRET, undefined, 'rps', NOW));
    expect(suspended.partnerReads).toHaveLength(1);

    const down = harness();
    down.redis.broken = true;
    expect(await refusal(down.resolver.resolve(SECRET, undefined, 'rps', NOW))).toBe('served');
    expect(down.partnerReads).toHaveLength(1);
  });

  it('writes last-used at most every five minutes, and never fails a call over it', async () => {
    const recent = harness({
      caller: {
        key: keyRow({ lastUsedAt: new Date(NOW.getTime() - 60_000) }),
        licence: licenceRow(),
      },
    });
    await recent.resolver.resolve(SECRET, undefined, 'rps', NOW);
    expect(recent.touches).toEqual([]);

    const failing = harness();
    (failing.resolver as unknown as { store: { touchKey: () => Promise<void> } }).store.touchKey =
      async () => {
        throw new Error('db down');
      };
    expect(await refusal(failing.resolver.resolve(SECRET, undefined, 'rps', NOW))).toBe('served');
  });
});

describe('SdkRateLimiterService', () => {
  it('admits the limit a minute, then refuses with when it lifts', async () => {
    const limiter = new SdkRateLimiterService(new FakeRedis());
    const first = await limiter.take('l1', 2, NOW);
    expect(first).toMatchObject({ limit: 2, remaining: 1 });
    await limiter.take('l1', 2, NOW);
    await expect(limiter.take('l1', 2, NOW)).rejects.toMatchObject({
      reason: 'rate_limited',
      details: { limit: 2, resetsAt: '2026-10-08T12:01:00.000Z' },
    });
    // Another licence has its own window.
    await expect(limiter.take('l2', 2, NOW)).resolves.toMatchObject({ remaining: 1 });
  });

  it('fails closed without Redis', async () => {
    const redis = new FakeRedis();
    redis.broken = true;
    await expect(new SdkRateLimiterService(redis).take('l1', 2, NOW)).rejects.toMatchObject({
      reason: 'unmetered',
    });
  });
});

/** A meter over a store that records each copy, or fails it. */
function meterWith(redis: FakeRedis, upserts: SdkUsageDailyRow[][], failing = false) {
  const store = {
    async upsertDaily(rows: SdkUsageDailyRow[]) {
      if (failing) throw new Error('db down');
      upserts.push(rows);
    },
  } as unknown as SdkStore;
  return new SdkMeterService(redis, store);
}

describe('SdkMeterService', () => {
  it('counts per licence and engine, marks the pair dirty, and never throws', async () => {
    const redis = new FakeRedis();
    const meter = meterWith(redis, []);
    await meter.record('l1', 'rps', NOW);
    await meter.record('l1', 'rps', NOW);
    await meter.record('l1', 'reviews', NOW);
    expect(await redis.hgetall(sdkRedisKeys.meter('2026-10-08', 'l1'))).toEqual({
      rps: '2',
      reviews: '1',
    });
    expect([...(redis.sets.get(sdkRedisKeys.meterDirty()) ?? [])]).toEqual(['2026-10-08|l1']);
    redis.broken = true;
    await expect(meter.record('l1', 'rps', NOW)).resolves.toBeUndefined();
  });

  it('flushes engines only, and puts the pairs back when the copy fails', async () => {
    const redis = new FakeRedis();
    const upserts: SdkUsageDailyRow[][] = [];
    await redis.hincrby(sdkRedisKeys.meter('2026-10-08', 'l1'), 'rps', 3);
    await redis.hincrby(sdkRedisKeys.meter('2026-10-08', 'l1'), 'tarot', 9);
    await redis.sadd(sdkRedisKeys.meterDirty(), '2026-10-08|l1', 'garbage');
    expect(await meterWith(redis, upserts).flush(10)).toEqual({ flushed: 1, more: false });
    expect(upserts).toEqual([[{ licenceId: 'l1', day: '2026-10-08', engine: 'rps', calls: 3 }]]);

    await redis.sadd(sdkRedisKeys.meterDirty(), '2026-10-08|l1');
    await expect(meterWith(redis, [], true).flush(10)).rejects.toThrow('db down');
    expect([...(redis.sets.get(sdkRedisKeys.meterDirty()) ?? [])]).toEqual(['2026-10-08|l1']);
    expect(await meterWith(redis, []).flush(10)).toEqual({ flushed: 1, more: false });
    expect(await meterWith(redis, []).flush(10)).toEqual({ flushed: 0, more: false });
  });
});

/* ------------------------------------------------------- guard and meter */

function context(
  engine: string | undefined,
  request: Record<string, unknown>,
  headers: Map<string, string>,
) {
  const reflector = { getAllAndOverride: () => engine } as unknown as Reflector;
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ setHeader: (name: string, value: string) => headers.set(name, value) }),
    }),
  } as unknown as ExecutionContext;
  return { reflector, ctx };
}

describe('SdkKeyGuard and SdkMeterInterceptor', () => {
  it('sets the rate headers, attaches the caller, and maps a refusal to its status', async () => {
    const { resolver } = harness();
    const headers = new Map<string, string>();
    const request: Record<string, unknown> = { headers: { 'x-jeiger-api-key': SECRET } };
    const { reflector, ctx } = context('rps', request, headers);
    const guard = new SdkKeyGuard(reflector, resolver, new SdkRateLimiterService(new FakeRedis()));
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(request['sdkCaller']).toBeDefined();
    expect(headers.get('RateLimit-Limit')).toBe('5');

    const refused = harness({ caller: null });
    const denied = new SdkKeyGuard(
      reflector,
      refused.resolver,
      new SdkRateLimiterService(new FakeRedis()),
    );
    const error = await denied.canActivate(ctx).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(401);
  });

  it('answers 429 with Retry-After past the limit', async () => {
    const { resolver } = harness({
      caller: { key: keyRow(), licence: licenceRow({ rateLimitPerMinute: 1 }) },
    });
    const headers = new Map<string, string>();
    const { reflector, ctx } = context(
      'rps',
      { headers: { authorization: `Bearer ${SECRET}` } },
      headers,
    );
    const guard = new SdkKeyGuard(reflector, resolver, new SdkRateLimiterService(new FakeRedis()));
    await guard.canActivate(ctx);
    const error = await guard.canActivate(ctx).catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(headers.get('RateLimit-Remaining')).toBe('0');
    expect(headers.get('Retry-After')).toBeDefined();
  });

  it('refuses a route that names no engine — a wiring bug, not a refusal', async () => {
    const { resolver } = harness();
    const { reflector, ctx } = context(undefined, { headers: {} }, new Map());
    const guard = new SdkKeyGuard(reflector, resolver, new SdkRateLimiterService(new FakeRedis()));
    await expect(guard.canActivate(ctx)).rejects.toThrow('names no engine');
  });

  it('meters a served call, and not one whose handler failed', async () => {
    const recorded: string[] = [];
    const meter = {
      record: async (id: string, engine: string) => void recorded.push(`${id}:${engine}`),
    } as unknown as SdkMeterService;
    const caller = { key: keyRow(), licence: licenceRow() };
    const { reflector, ctx } = context('reviews', { headers: {}, sdkCaller: caller }, new Map());
    const interceptor = new SdkMeterInterceptor(reflector, meter);

    await lastValueFrom(
      interceptor.intercept(ctx, { handle: () => of({ ok: true }) } as CallHandler),
    );
    await expect(
      lastValueFrom(
        interceptor.intercept(ctx, {
          handle: () => throwError(() => new Error('engine refused')),
        } as CallHandler),
      ),
    ).rejects.toThrow('engine refused');
    expect(recorded).toEqual([`${licenceRow().id}:reviews`]);
  });
});
