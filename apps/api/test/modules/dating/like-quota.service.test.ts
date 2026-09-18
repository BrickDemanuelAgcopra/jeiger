/**
 * How the like ceiling is resolved (P66 · `DATE-1`; ADR-074 §2): the highest
 * `dating.daily_like_quota` across the account's active plans, each read
 * plan > region > global; unset everywhere is a refusal, not a number.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import { LikeQuotaService } from '../../../src/modules/dating/swipes/like-quota.service.js';
import { QuotaService } from '../../../src/modules/entitlement/quota/quota.service.js';
import { FakeQuotaRedis } from '../entitlement/support/fakes.js';
import { FakeResolver, VIEWER } from './support/dating-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const FREE = '11111111-1111-4111-8111-111111111111';
const PREMIUM = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-09-17T12:00:00.000Z');
const actor = {
  userId: VIEWER,
  entitlement: { userId: VIEWER, audience: 'consumer' as const, country: 'US' },
};

let config: FakeScopedConfig;
let resolver: FakeResolver;
let redis: FakeQuotaRedis;
let service: LikeQuotaService;

beforeEach(() => {
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  resolver = new FakeResolver();
  resolver.deny('dating.likes.unlimited');
  redis = new FakeQuotaRedis();
  service = new LikeQuotaService(
    new QuotaService(redis as never, config as never),
    config as never,
    resolver as never,
  );
});

describe('LikeQuotaService.limitFor', () => {
  it('resolves the global row when the account holds no plan', async () => {
    config.set('dating.daily_like_quota', 'global', 10);
    expect(await service.limitFor(actor)).toBe(10);
  });

  it('takes the highest value across the active plans, plan over region over global', async () => {
    config.set('dating.daily_like_quota', 'global', 10);
    config.set('dating.daily_like_quota', 'region:US', 15);
    config.set('dating.daily_like_quota', `plan:${PREMIUM}`, 40);
    resolver.planIds = [FREE, PREMIUM];
    expect(await service.limitFor(actor)).toBe(40);

    resolver.planIds = [FREE];
    expect(await service.limitFor(actor)).toBe(15);
  });

  it('refuses when no row exists at any scope, naming the key', async () => {
    resolver.planIds = [FREE];
    await expect(service.limitFor(actor)).rejects.toMatchObject({
      reason: 'unavailable',
      details: { reason: 'unconfigured' },
    });
  });

  it('lets any other config failure out', async () => {
    config.unavailable = () => new Error('postgres is down');
    await expect(service.limitFor(actor)).rejects.toThrow('postgres is down');
  });
});

describe('consume, peek, release', () => {
  it('counts under quota:v1:{user}:dating.likes:d<day> with a daily period in the region zone', async () => {
    config.set('dating.daily_like_quota', 'global', 2);
    const receipt = await service.consume(actor, NOW);
    expect(receipt.status).toEqual({
      unlimited: false,
      limit: 2,
      remaining: 1,
      resetsAt: '2026-09-18T00:00:00.000Z',
    });
    expect(receipt.request).toMatchObject({
      featureKey: 'dating.likes',
      period: 'daily',
      region: 'US',
    });
    expect([...redis.counters.keys()]).toEqual([`quota:v1:${VIEWER}:dating.likes:d2026-09-17`]);

    expect((await service.peek(actor, NOW)).remaining).toBe(1);
    await service.release(receipt.request, NOW);
    expect((await service.peek(actor, NOW)).remaining).toBe(2);
  });

  it('answers unlimited without a counter and without reading the ceiling', async () => {
    resolver.denied.clear();
    const receipt = await service.consume(actor, NOW);
    expect(receipt).toEqual({
      status: { unlimited: true, limit: null, remaining: null, resetsAt: null },
      request: null,
    });
    expect(redis.counters.size).toBe(0);
    await expect(service.release(null, NOW)).resolves.toBeUndefined();
  });
});
