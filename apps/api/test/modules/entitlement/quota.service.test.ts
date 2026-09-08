/**
 * `QuotaService` — step 6 of the PDD §6 pipeline (`PLAN-2`).
 *
 * This is the P14 acceptance criterion "**quota reset test with fake timers**",
 * and what it asserts is not that a job ran: it is that the allowance refills
 * *because the period start is in the key*. Advance the clock past the boundary
 * and the counter the service reaches for does not exist yet, so the account has
 * a full allowance again with nothing having had to run on time. That is what
 * feature map §29's "credit expiry" means here — unused credit does not carry
 * over because there is nothing to carry.
 *
 * The other property worth its own tests is the failure posture: `consume`
 * fails **closed** and `peek` fails **open**, which looks inconsistent and is
 * not. A consume is the mutation's gate and must not stop applying during a
 * Redis blip; a peek only decides what a screen renders, and the mutation
 * behind the button re-runs the whole pipeline anyway.
 */

/* oxlint-disable no-await-in-loop -- spending an allowance is sequential by
   nature: the whole point of the counter is that two concurrent consumes cannot
   both see the last unit, so a `Promise.all` here would be testing something
   else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  QUOTA_DIRTY_SET,
  QUOTA_COUNTER_GRACE_SECONDS,
} from '../../../src/modules/entitlement/entitlement.constants.js';
import {
  QuotaService,
  QuotaUnavailableError,
  type QuotaRequest,
} from '../../../src/modules/entitlement/quota/quota.service.js';
import { FakeConfigStore, FakeQuotaRedis } from './support/fakes.js';

const USER = '11111111-1111-4111-8111-111111111111';

/** A weekly allowance of three, the shape feature map §29's "SuperSwipes/wk" takes. */
const WEEKLY: QuotaRequest = {
  userId: USER,
  featureKey: 'dating.superswipe',
  limit: 3,
  period: 'weekly',
};

let redis: FakeQuotaRedis;
let config: FakeConfigStore;
let quotas: QuotaService;

beforeEach(() => {
  redis = new FakeQuotaRedis();
  config = new FakeConfigStore();
  quotas = new QuotaService(redis as never, config as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('QuotaService.consume', () => {
  it('spends one unit at a time and reports what is left', async () => {
    expect(await quotas.consume(WEEKLY)).toMatchObject({ allowed: true, remaining: 2, limit: 3 });
    expect(await quotas.consume(WEEKLY)).toMatchObject({ allowed: true, remaining: 1 });
    expect(await quotas.consume(WEEKLY)).toMatchObject({ allowed: true, remaining: 0 });
  });

  it('refuses once the allowance is spent, and says when it refills', async () => {
    for (let i = 0; i < 3; i += 1) await quotas.consume(WEEKLY);

    const refused = await quotas.consume(WEEKLY);
    expect(refused.allowed).toBe(false);
    expect(refused.remaining).toBe(0);
    expect(refused.resetsAt).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u);
  });

  it('hands back its own increment when it overshoots, so the counter converges', async () => {
    for (let i = 0; i < 3; i += 1) await quotas.consume(WEEKLY);
    const [key] = [...redis.counters.keys()];

    await quotas.consume(WEEKLY);
    await quotas.consume(WEEKLY);

    // Two refused requests left the counter at the limit, not at five.
    expect(redis.counters.get(key!)).toBe(3);
  });

  it('never counts an unlimited grant', async () => {
    const outcome = await quotas.consume({ ...WEEKLY, limit: null });

    expect(outcome).toMatchObject({ allowed: true, remaining: null, limit: null });
    expect(redis.counters.size).toBe(0);
  });

  it('refuses a zero allowance without a round trip', async () => {
    const outcome = await quotas.consume({ ...WEEKLY, limit: 0 });

    expect(outcome).toMatchObject({ allowed: false, remaining: 0, limit: 0 });
    expect(redis.counters.size).toBe(0);
  });

  it('fails closed when Redis is unreachable', async () => {
    redis.failing = true;
    await expect(quotas.consume(WEEKLY)).rejects.toBeInstanceOf(QuotaUnavailableError);
  });

  it('sets the TTL only on the increment that creates the counter', async () => {
    await quotas.consume(WEEKLY);
    const [key] = [...redis.counters.keys()];
    const first = redis.ttls.get(key!);

    // A monthly quota whose TTL were pushed out on every request would be a key
    // that never expires.
    redis.ttls.set(key!, 1);
    await quotas.consume(WEEKLY);
    expect(redis.ttls.get(key!)).toBe(1);
    expect(first).toBeGreaterThan(QUOTA_COUNTER_GRACE_SECONDS);
  });
});

describe('QuotaService — the period boundary is the reset', () => {
  it('refills the allowance when the clock crosses into the next week', async () => {
    // Thursday 2026-09-10; the week began Monday the 7th and ends Monday the 14th.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));

    for (let i = 0; i < 3; i += 1) await quotas.consume(WEEKLY);
    expect((await quotas.consume(WEEKLY)).allowed).toBe(false);

    // One second past the boundary. Nothing has run: no scheduler, no job.
    vi.setSystemTime(new Date('2026-09-14T00:00:01.000Z'));

    const afterReset = await quotas.consume(WEEKLY);
    expect(afterReset).toMatchObject({ allowed: true, remaining: 2, limit: 3 });
  });

  it('does not refill a second early', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));
    for (let i = 0; i < 3; i += 1) await quotas.consume(WEEKLY);

    vi.setSystemTime(new Date('2026-09-13T23:59:59.999Z'));
    expect((await quotas.consume(WEEKLY)).allowed).toBe(false);
  });

  it('expires credit rather than carrying it over', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));
    await quotas.consume(WEEKLY); // two left, unused

    vi.setSystemTime(new Date('2026-09-14T00:00:01.000Z'));

    // The new week starts at three, not at five: the two unused units are gone.
    expect(await quotas.consume(WEEKLY)).toMatchObject({ remaining: 2, limit: 3 });
  });

  it('gives daily and weekly grants for one key separate counters', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));

    await quotas.consume(WEEKLY);
    await quotas.consume({ ...WEEKLY, period: 'daily' });

    // The cadence is part of the key, so a count taken against seven days is
    // never read as a count against one.
    expect(redis.counters.size).toBe(2);
  });
});

describe('QuotaService.peek', () => {
  it('reports what is left without spending it', async () => {
    await quotas.consume(WEEKLY);

    expect(await quotas.peek(WEEKLY)).toMatchObject({ allowed: true, remaining: 2 });
    expect(await quotas.peek(WEEKLY)).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('says not-allowed once the allowance is spent', async () => {
    for (let i = 0; i < 3; i += 1) await quotas.consume(WEEKLY);
    expect(await quotas.peek(WEEKLY)).toMatchObject({ allowed: false, remaining: 0 });
  });

  it('fails open, unlike consume, and reports the full allowance', async () => {
    // A peek only decides what a screen renders; the mutation re-runs the
    // pipeline and refuses there. Hiding every metered control during a cache
    // blip would be a worse outage than showing one that then says no.
    redis.failing = true;
    expect(await quotas.peek(WEEKLY)).toMatchObject({ allowed: true, remaining: 3 });
  });

  it('reports an unlimited grant as unlimited', async () => {
    expect(await quotas.peek({ ...WEEKLY, limit: null })).toMatchObject({
      allowed: true,
      remaining: null,
      limit: null,
    });
  });
});

describe('QuotaService.release', () => {
  it('gives a unit back, which is what the interceptor does on a failed handler', async () => {
    await quotas.consume(WEEKLY);
    expect(await quotas.peek(WEEKLY)).toMatchObject({ remaining: 2 });

    await quotas.release(WEEKLY);
    expect(await quotas.peek(WEEKLY)).toMatchObject({ remaining: 3 });
  });

  it('never takes the counter below zero', async () => {
    // A release with no matching consume — a redelivered job, a double throw —
    // must not manufacture allowance for the rest of the period.
    await quotas.release(WEEKLY);
    await quotas.release(WEEKLY);

    const [key] = [...redis.counters.keys()];
    expect(redis.counters.get(key!)).toBe(0);
    expect(await quotas.peek(WEEKLY)).toMatchObject({ remaining: 3 });
  });

  it('does nothing for an unlimited grant', async () => {
    await quotas.release({ ...WEEKLY, limit: null });
    expect(redis.counters.size).toBe(0);
  });

  it('never throws, even when Redis is unreachable', async () => {
    await quotas.consume(WEEKLY);
    redis.failing = true;

    await expect(quotas.release(WEEKLY)).resolves.toBeUndefined();
  });
});

describe('QuotaService — the dirty set', () => {
  it('marks a counter once per period, not once per request', async () => {
    await quotas.consume(WEEKLY);
    await quotas.consume(WEEKLY);

    expect(await quotas.dirtyCount()).toBe(1);
  });

  it('hands the reconciliation the account, the key, the period and the reset time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));
    await quotas.consume(WEEKLY);

    const [entry] = await quotas.takeDirty(10);
    expect(entry).toEqual({
      userId: USER,
      featureKey: 'dating.superswipe',
      periodKey: 'w2026-09-07',
      resetsAt: '2026-09-14T00:00:00.000Z',
    });
  });

  it('popping is what marks a counter done', async () => {
    await quotas.consume(WEEKLY);

    expect(await quotas.takeDirty(10)).toHaveLength(1);
    expect(await quotas.takeDirty(10)).toHaveLength(0);
  });

  it('reads back the counter a dirty entry names', async () => {
    await quotas.consume(WEEKLY);
    await quotas.consume(WEEKLY);

    const [entry] = await quotas.takeDirty(10);
    expect(await quotas.usedOf(entry!)).toBe(2);
  });

  it('drops a malformed member rather than guessing at it', async () => {
    await redis.sadd(QUOTA_DIRTY_SET, 'nonsense');
    expect(await quotas.takeDirty(10)).toEqual([]);
  });

  it('does not fail a request when the set cannot be written', async () => {
    // Marking a counter is bookkeeping for an admin screen. A failure there
    // must not refuse a request the pipeline otherwise allowed.
    const failing = new FakeQuotaRedis();
    const original = failing.sadd.bind(failing);
    failing.sadd = async () => {
      await original(QUOTA_DIRTY_SET);
      throw new Error('redis is down');
    };
    const service = new QuotaService(failing as never, config as never);

    expect(await service.consume(WEEKLY)).toMatchObject({ allowed: true, remaining: 2 });
  });
});

describe('QuotaService — region-scoped period rules', () => {
  it('uses the region’s week start when one is configured', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));

    config.overrides.set('quota.week_starts_on', 'sunday');
    const bounds = await quotas.boundsFor({ ...WEEKLY, region: 'US' });

    expect(bounds.key).toBe('w2026-09-06');
  });

  it('defaults to the catalogue’s Monday when nothing is configured', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T12:00:00.000Z'));

    expect((await quotas.boundsFor(WEEKLY)).key).toBe('w2026-09-07');
  });
});
